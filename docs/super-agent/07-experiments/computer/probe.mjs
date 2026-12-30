import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";

const { Config, Sandbox, SandboxNotFoundError } = await import("@cubesandbox/sdk");

const workdir = await mkdtemp(join(tmpdir(), "exp-08-"));
const file = join(workdir, "synthetic.bin");
const bytes = Buffer.from([0, 137, 195, 255, 10]);
const command = "printf 'stdout\\n'; printf 'stderr\\n' >&2; exit 7";
const input = "fixture-input\n";
const box = {
  sandboxID: "exp-08",
  templateID: "fixture",
  domain: "cube.test",
  trafficAccessToken: "fixture-traffic",
  envdAccessToken: "fixture-envd",
};
let exists = false;
let terminal;

function json(response, data, status = 200) {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(data));
}

function frame(response, event, flags = 0) {
  const payload = Buffer.from(JSON.stringify(event));
  const header = Buffer.alloc(5);
  header[0] = flags;
  header.writeUInt32BE(payload.length, 1);
  response.write(Buffer.concat([header, payload]));
}

function processStream(response, child, outputKey) {
  response.writeHead(200, { "content-type": "application/connect+json" });
  frame(response, { event: { start: { pid: child.pid } } });
  for (const [stream, key] of [
    [child.stdout, outputKey],
    [child.stderr, "stderr"],
  ]) {
    stream.on("data", (bytes) =>
      frame(response, {
        event: { data: { [key]: bytes.toString("base64") } },
      }),
    );
  }
  child.on("close", (exitCode) => {
    frame(response, { event: { end: { exitCode, exited: true } } });
    frame(response, {}, 2);
    response.end();
  });
}

async function serve(request, response) {
  const url = new URL(request.url, "http://127.0.0.1");
  const route = request.method + " " + url.pathname;
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  if (url.pathname.startsWith("/sandboxes")) {
    assert.equal(request.headers.authorization, "Bearer fixture-api");
    if (route === "POST /sandboxes") {
      assert.deepEqual(JSON.parse(body), {
        templateID: "fixture",
        timeout: 60,
        allow_internet_access: false,
        network: { allowPublicTraffic: false },
      });
      assert.equal(exists, false);
      exists = true;
      return json(response, box, 201);
    }
    if (!exists) return json(response, { message: "sandbox missing" }, 404);
    switch (route) {
      case "POST /sandboxes/exp-08/connect":
        return json(response, box);
      case "POST /sandboxes/exp-08/timeout":
        assert.deepEqual(JSON.parse(body), { timeout: 90 });
        return json(response, {});
      case "DELETE /sandboxes/exp-08":
        exists = false;
        return json(response, {});
    }
  }

  if (!exists || request.headers["cube-traffic-access-token"] !== "fixture-traffic") {
    return json(response, { message: "access denied" }, 403);
  }
  assert.equal(request.headers.host, "49983-exp-08.cube.test");
  assert.equal(request.headers["e2b-traffic-access-token"], "fixture-traffic");
  assert.equal(request.headers["x-access-token"], "fixture-envd");
  switch (route) {
    case "POST /process.Process/Start": {
      assert.equal(body[0], 0);
      assert.equal(body.readUInt32BE(1), body.length - 5);
      const { process, pty } = JSON.parse(body.subarray(5));
      assert.equal(
        request.headers.authorization,
        "Basic " + Buffer.from("rakazo:").toString("base64"),
      );
      assert.equal(process.cmd, "/bin/bash");
      if (pty) {
        assert.deepEqual(pty.size, { rows: 24, cols: 80 });
        assert.deepEqual(process.args, ["-i", "-l"]);
        const readLine =
          "stty -echo; test -t 0 || exit 1; printf 'READY\\n'; read -r line; printf 'ACK:%s\\n' \"$line\"";
        terminal = spawn("/usr/bin/script", ["-qefc", readLine, "/dev/null"], { cwd: workdir });
        processStream(response, terminal, "pty");
      } else {
        assert.deepEqual(process.args, ["-l", "-c", command]);
        processStream(response, spawn("/bin/bash", ["-c", command], { cwd: workdir }), "stdout");
      }
      return;
    }
    case "POST /process.Process/SendInput": {
      const payload = JSON.parse(body);
      assert.deepEqual(payload, {
        process: { pid: terminal.pid },
        input: { pty: Buffer.from(input).toString("base64") },
      });
      terminal.stdin.write(input);
      return json(response, {});
    }
    case "POST /files":
      assert.equal(url.searchParams.get("path"), file);
      assert.equal(url.searchParams.get("username"), "rakazo");
      assert.equal(request.headers["content-type"], "application/octet-stream");
      await writeFile(file, body, { flag: "wx" });
      return json(response, {});
    case "GET /files":
      assert.equal(url.searchParams.get("username"), "rakazo");
      if (url.searchParams.get("path") === file + ".missing") {
        return json(response, { message: "file missing" }, 404);
      }
      assert.equal(url.searchParams.get("path"), file);
      response.writeHead(200, { "content-type": "application/octet-stream" });
      return response.end(await readFile(file));
    default:
      throw new Error("unexpected fixture request " + route);
  }
}

let fixtureError;
const server = createServer((request, response) => {
  serve(request, response).catch((error) => {
    fixtureError = error;
    if (response.headersSent) response.destroy();
    else json(response, { message: "fixture assertion failed" }, 500);
  });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const config = new Config({
  apiUrl: "http://127.0.0.1:" + port,
  apiKey: "fixture-api",
  templateId: "fixture",
  proxyNodeIp: "127.0.0.1",
  proxyPort: port,
  proxyScheme: "http",
  sandboxDomain: "cube.test",
  requestTimeoutMs: 3000,
});
const user = "rakazo";
const clients = [];
try {
  assert.equal(process.getuid(), 1000);
  assert.ok(
    Object.values(networkInterfaces())
      .flat()
      .every((address) => address.internal),
  );
  const sandbox = await Sandbox.create({
    config,
    timeout: 60,
    allowInternetAccess: false,
    network: { allowPublicTraffic: false },
  });
  clients.push(sandbox);
  assert.equal(sandbox.getHost(6080), "6080-exp-08.cube.test");
  const result = await sandbox.commands.run(command, { user, timeoutMs: 3000 });
  assert.equal(result.exitCode, 7);
  assert.equal(result.stdout, "stdout\n");
  assert.equal(result.stderr, "stderr\n");
  console.log("PASS command stdout, stderr and non-zero exit");

  const pty = await sandbox.pty.create({ rows: 24, cols: 80 }, { user, timeoutMs: 3000 });
  let output = "";
  let sent = false;
  for await (const chunk of pty) {
    output += chunk.toString();
    if (!sent && output.includes("READY\r\n")) {
      sent = true;
      await pty.sendStdin(input);
    }
  }
  assert.equal(pty.exitCode, 0);
  assert.match(output, /ACK:fixture-input\r\n/);
  console.log("PASS interactive PTY input and output");

  await sandbox.files.write(file, bytes, { user });
  assert.deepEqual(await readFile(file), bytes);
  const reconnected = await Sandbox.connect(sandbox.sandboxId, { config });
  clients.push(reconnected);
  const artifact = await reconnected.files.read(file, { user, format: "stream" });
  assert.deepEqual(Buffer.from(await new Response(artifact).arrayBuffer()), bytes);
  await assert.rejects(reconnected.files.read(file + ".missing", { user }), /file missing/);
  assert.equal((await fetch(config.apiUrl + "/files")).status, 403);
  console.log(
    "PASS byte-exact file write, reconnect and stream; missing file and missing token refused",
  );

  await reconnected.setTimeout(90);
  await reconnected.kill();
  await assert.rejects(Sandbox.connect(sandbox.sandboxId, { config }), SandboxNotFoundError);
  console.log("PASS timeout request, deletion and stale reference refusal");
} finally {
  for (const client of clients) client.close();
  terminal?.kill();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(workdir, { recursive: true, force: true });
}
if (fixtureError) throw fixtureError;
