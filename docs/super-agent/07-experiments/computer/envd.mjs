import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { Config, Sandbox } from "@cubesandbox/sdk";

assert.equal(process.getuid(), 1000);
assert.ok(Object.values(networkInterfaces()).flat().every((address) => address.internal));
const port = 49983;
const origin = "http://127.0.0.1:" + port;
const config = new Config({
  apiUrl: origin, apiKey: "fixture", templateId: "fixture", proxyNodeIp: "127.0.0.1",
  proxyPort: port, proxyScheme: "http", sandboxDomain: "cube.test", requestTimeoutMs: 8000,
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
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ accessToken, defaultUser: user, defaultWorkdir: "/tmp" }),
  });
  assert.ok(init.ok);
  report.health = health.status;
  report.init = init.status;
  const cmd = await sandbox.commands.run("id -u; printf 'problem' >&2; exit 7", { user, timeoutMs: 8000 });
  assert.equal(cmd.stdout, "1000\n");
  assert.equal(cmd.stderr, "problem");
  assert.equal(cmd.exitCode, 7);
  report.command = { stdout: cmd.stdout.trim(), stderr: cmd.stderr, exit: cmd.exitCode };

  const pty = await sandbox.pty.create({ rows: 24, cols: 80 }, { user, timeoutMs: 12000 });
  await pty.resize({ rows: 31, cols: 97 });
  await pty.sendStdin("test -t 0 && stty size && printf 'interactive:%s\\n' \"$(id -u)\"; exit 0\n");
  let output = "";
  for await (const chunk of pty) output += chunk.toString();
  assert.match(output, /31 97\r?\n/);
  assert.match(output, /interactive:1000\r?\n/);
  assert.equal(pty.exitCode, 0);
  report.pty = { tty: true, size: "31 97", uid: 1000, exit: pty.exitCode };

  const bytes = Buffer.from([0, 137, 195, 255, 10]);
  const newPath = await fetch(origin + "/files?username=rakazo&path=%2Ftmp%2Fnew.bin", {
    method: "POST", body: bytes,
    headers: { "X-Access-Token": accessToken, "content-type": "application/octet-stream" },
  });
  if (newPath.ok) assert.deepEqual(await readFile("/tmp/new.bin"), bytes);
  report.newPath = { status: newPath.status, verified: newPath.ok };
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
  report.file = { bytes: got.length, sha256: createHash("sha256").update(got).digest("hex"),
    missingRejected: true, noToken: unauthenticated.status, wrongToken: wrong.status };

  const detached = await sandbox.pty.create({ rows: 24, cols: 80 }, { user, timeoutMs: 10000 });
  const pid = detached.pid;
  detached.disconnect();
  const survivor = await sandbox.commands.run("kill -0 " + pid, { user, timeoutMs: 5000 });
  assert.equal(survivor.exitCode, 0);
  const rejoined = await sandbox.pty.connect(pid, { user, timeoutMs: 8000 });
  assert.equal(await rejoined.kill(), true);
  for await (const chunk of rejoined) void chunk;
  await assert.rejects(detached.sendStdin("echo forbidden\n"));
  report.close = { disconnectLeftProcessAlive: true, reconnected: true, kill: true, staleInputRejected: true };

  const route = await sandbox.commands.run("ip route show default; ip -6 route show default", { user });
  assert.equal(route.exitCode, 0);
  assert.equal(route.stdout.trim(), "");
  report.defaultRoutes = 0;
  console.log(JSON.stringify(report, null, 2));
} finally {
  sandbox.close();
}
