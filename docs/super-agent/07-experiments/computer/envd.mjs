import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { Config, Sandbox } from "@cubesandbox/sdk";

assert.equal(process.getuid(), 1000);
assert.ok(
  Object.values(networkInterfaces())
    .flat()
    .every((address) => address.internal),
);
const port = 49983;
const origin = "http://127.0.0.1:" + port;
const config = new Config({
  apiUrl: origin,
  apiKey: "fixture",
  templateId: "fixture",
  proxyNodeIp: "127.0.0.1",
  proxyPort: port,
  proxyScheme: "http",
  sandboxDomain: "cube.test",
  requestTimeoutMs: 8000,
});
const user = "rakazo";
const accessToken = "synthetic-envd";
const name = "/tmp/export.bin";
const data = { sandboxID: "fixture", templateID: "fixture", envdAccessToken: accessToken };
const sandbox = new Sandbox(data, config);
const report = { uid: process.getuid(), interfaces: Object.keys(networkInterfaces()) };

try {
  const health = await fetch(origin + "/health");
  assert.equal(health.status, 204);
  const init = await fetch(origin + "/init", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ accessToken, defaultUser: user, defaultWorkdir: "/tmp" }),
  });
  assert.ok(init.ok);
  report.health = health.status;
  report.init = init.status;
  const cmd = await sandbox.commands.run("id -u; printf 'problem' >&2; exit 7", {
    user,
    timeoutMs: 8000,
  });
  assert.equal(cmd.stdout, "1000\n");
  assert.equal(cmd.stderr, "problem");
  assert.equal(cmd.exitCode, 7);
  report.command = { stdout: cmd.stdout.trim(), stderr: cmd.stderr, exit: cmd.exitCode };

  const pty = await sandbox.pty.create({ rows: 24, cols: 80 }, { user, timeoutMs: 12000 });
  await pty.resize({ rows: 31, cols: 97 });
  await pty.sendStdin(
    "test -t 0 && stty size && printf 'interactive:%s\\n' \"$(id -u)\"; exit 0\n",
  );
  let output = "";
  for await (const chunk of pty) output += chunk.toString();
  assert.match(output, /31 97\r?\n/);
  assert.match(output, /interactive:1000\r?\n/);
  assert.equal(pty.exitCode, 0);
  report.pty = { tty: true, size: "31 97", uid: 1000, exit: pty.exitCode };

  const bytes = Buffer.from([0, 137, 195, 255, 10]);
  const newPath = await fetch(origin + "/files?username=rakazo&path=%2Ftmp%2Fnew.bin", {
    method: "POST",
    body: bytes,
    headers: { "X-Access-Token": accessToken, "content-type": "application/octet-stream" },
  });
  if (newPath.ok) {
    assert.deepEqual(await readFile("/tmp/new.bin"), bytes);
    await sandbox.files.write("/tmp/sdk-new.bin", bytes, { user });
    assert.deepEqual(await readFile("/tmp/sdk-new.bin"), bytes);
  } else {
    assert.equal(newPath.status, 403);
    await assert.rejects(readFile("/tmp/new.bin"), { code: "ENOENT" });
    await assert.rejects(
      sandbox.files.write("/tmp/sdk-new.bin", bytes, { user }),
      (error) => {
        // The guest may reject the request before undici finishes streaming the body.
        if (error?.cause?.code === "EPIPE") {
          report.newFileTransport = "EPIPE";
          return true;
        }
        return /Failed to write/.test(error.message);
      },
    );
    await assert.rejects(readFile("/tmp/sdk-new.bin"), { code: "ENOENT" });
  }
  assert.ok(process.env.EXP08_FS_CONTROL);
  report.newPath = {
    status: newPath.status,
    sdkCreated: newPath.ok,
    unshareControl: process.env.EXP08_FS_CONTROL,
  };
  await sandbox.files.write(name, bytes, { user });
  assert.deepEqual(await readFile(name), bytes);
  const script = "printf '\\000\\377' >> " + name;
  const changed = await sandbox.commands.run(script, { user, timeoutMs: 8000 });
  assert.equal(changed.exitCode, 0);
  const stream = await sandbox.files.read(name, { user, format: "stream" });
  const got = Buffer.from(await new Response(stream).arrayBuffer());
  assert.deepEqual(got, Buffer.from([0, 137, 195, 255, 10, 0, 255]));
  await assert.rejects(sandbox.files.read(name + ".missing", { user }));
  const url = origin + "/files?username=rakazo&path=" + encodeURIComponent(name);
  const unauthenticated = await fetch(url);
  const wrong = await fetch(url, { headers: { "X-Access-Token": "wrong" } });
  assert.equal(unauthenticated.status, 401);
  assert.equal(wrong.status, 401);
  report.file = {
    bytes: got.length,
    sha256: createHash("sha256").update(got).digest("hex"),
    missingRejected: true,
    noToken: unauthenticated.status,
    wrongToken: wrong.status,
  };

  const make = await sandbox.commands.run("printf 'step,status\\n1,done\\n' > /tmp/delivery.csv", {
    user,
  });
  assert.equal(make.exitCode, 0);
  const csv = Buffer.from(await sandbox.files.read("/tmp/delivery.csv", { user, format: "bytes" }));
  assert.equal(csv.toString(), "step,status\n1,done\n");
  report.syntheticCsv = csv.toString("base64");

  const detached = await sandbox.pty.create({ rows: 24, cols: 80 }, { user, timeoutMs: 10000 });
  const pid = detached.pid;
  detached.disconnect();
  const survivor = await sandbox.commands.run("kill -0 " + pid, { user, timeoutMs: 5000 });
  assert.equal(survivor.exitCode, 0);
  const rejoined = await sandbox.pty.connect(pid, { user, timeoutMs: 8000 });
  await detached.sendStdin("printf 'continued:%s\\n' \"$(id -u)\"\n");
  const events = rejoined[Symbol.asyncIterator]();
  let continued = "";
  while (!continued.includes("continued:1000")) {
    const next = await events.next();
    assert.equal(next.done, false);
    continued += next.value.toString();
  }
  report.close = {
    disconnectLeftProcessAlive: true,
    reconnected: true,
    detachedInputAccepted: true,
  };
  if (process.env.EXP08_NO_KILL === "1") {
    await assert.rejects(rejoined.kill(), { statusCode: 500 });
    assert.equal((await sandbox.commands.run("kill -0 " + pid, { user })).exitCode, 0);
    report.close.killDenied = 500;
    await rejoined.sendStdin("exit 0\n");
  } else {
    assert.equal(await rejoined.kill(), true);
    report.close.kill = true;
  }
  for await (const chunk of events) void chunk;
  await assert.rejects(detached.sendStdin("echo forbidden\n"));
  report.close.staleInputRejected = true;

  const route = await sandbox.commands.run("ip route show default; ip -6 route show default", {
    user,
  });
  assert.equal(route.exitCode, 0);
  assert.equal(route.stdout.trim(), "");
  report.defaultRoutes = 0;
  console.log(JSON.stringify(report, null, 2));
} finally {
  sandbox.close();
}
