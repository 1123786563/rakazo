import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { networkInterfaces } from "node:os";
import { setTimeout as delay } from "node:timers/promises";

const { Config, Sandbox, SandboxNotFoundError } = await import("@cubesandbox/sdk");

assert.equal(process.getuid(), 1000);
assert.ok(
  Object.values(networkInterfaces())
    .flat()
    .every((address) => address.internal),
);
const observed = [];
let live = false;
let busy = true;
const id = "exp08fixture";
const master = createServer(async (req, res) => {
  const path = new URL(req.url, "http://127.0.0.1").pathname;
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : {};
  const route = req.method + " " + path;
  const entry = { route };
  observed.push(entry);
  const response = { requestID: "fixture", ret: { ret_code: 0, ret_msg: "" } };
  const reject = (code) => {
    response.ret = { ret_code: code, ret_msg: "fixture" };
  };
  if (route === "POST /cube/sandbox") {
    live = true;
    entry.timeout = body.timeout;
    entry.network = body.cube_network_config;
    response.sandbox_id = id;
    response.traffic_access_token = "synthetic-traffic";
  } else if (!live) {
    reject(130404);
  } else if (route === "GET /cube/sandbox/info") {
    response.data = [
      {
        sandbox_id: id,
        template_id: "fixture",
        status: 1,
        traffic_access_token: "synthetic-traffic",
      },
    ];
  } else if (route === "POST /cube/sandbox/network") {
    entry.network = body.cube_network_config;
  } else if (route === "POST /cube/sandbox/timeout") {
    entry.timeout = body.timeout;
  } else if (route === "DELETE /cube/sandbox") {
    entry.sync = body.sync;
    if (busy) {
      reject(130490);
      busy = false;
    } else live = false;
  } else reject(130400);
  entry.code = response.ret.ret_code;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify(response));
});
master.listen(0, "127.0.0.1");
await once(master, "listening");
const apiUrl = "http://127.0.0.1:3000";
const masterUrl = "http://127.0.0.1:" + master.address().port;
const key = "synthetic-api";
const child = spawn(
  "/opt/cube-api",
  ["--bind", "127.0.0.1:3000", "--cubemaster-url", masterUrl, "--sandbox-domain", "cube.test"],
  { env: { CUBE_API_KEY: key, CUBE_API_LOG_CONSOLE: "true" }, stdio: "ignore" },
);
const clients = [];
const config = new Config({ apiUrl, apiKey: key, templateId: "fixture", requestTimeoutMs: 6000 });
const internal = (path, method, value) =>
  fetch(apiUrl + path, {
    method,
    headers: { authorization: "Bearer " + key, "content-type": "application/json" },
    body: value === undefined ? undefined : JSON.stringify(value),
  });
const report = { master: observed };
try {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("CubeAPI 启动失败");
    if ((await fetch(apiUrl + "/health").catch(() => null))?.ok) break;
    await delay(100);
  }
  report.missingKey = (await fetch(apiUrl + "/sandboxes", { method: "POST", body: "{}" })).status;
  assert.equal(report.missingKey, 401);
  assert.equal(observed.length, 0);
  const box = await Sandbox.create({
    config,
    timeout: 60,
    allowInternetAccess: false,
    network: { allowPublicTraffic: false },
  });
  clients.push(box);
  assert.equal(box.sandboxId, id);
  assert.equal(box.trafficAccessToken, "synthetic-traffic");
  report.createTokens = { traffic: !!box.trafficAccessToken, envd: !!box.envdAccessToken };
  assert.equal(report.createTokens.envd, false);
  assert.equal(observed[0].timeout, 60);
  assert.deepEqual(observed[0].network, {
    allowInternetAccess: false,
    allowPublicTraffic: false,
    rules_present: null,
  });
  const current = await Sandbox.connect(id, { config });
  clients.push(current);
  assert.equal(current.sandboxId, id);
  report.reconnected = true;
  await current.setTimeout(89.5);
  assert.equal(observed.at(-1).timeout, 90);
  const before = observed.length;
  await assert.rejects(current.updateNetwork({ allowOut: ["example.invalid"] }), {
    statusCode: 400,
  });
  const route = "/sandboxes/" + id + "/network";
  report.invalidDomainPolicy = (
    await internal(route, "PUT", { allowOut: ["example.invalid"] })
  ).status;
  assert.equal(report.invalidDomainPolicy, 400);
  assert.equal(observed.length, before);
  const closed = { allowPublicTraffic: false, allowInternetAccess: false };
  await current.updateNetwork({ ...closed, allowOut: ["example.invalid"] });
  assert.deepEqual(observed.at(-1).network, {
    ...closed,
    rules_present: null,
    allowOut: ["example.invalid"],
  });
  await current.updateNetwork({});
  const reset = observed.at(-1).network;
  assert.equal(reset.allowInternetAccess, undefined);
  assert.equal(reset.allowPublicTraffic, undefined);
  assert.equal(reset.allowOut, undefined);
  await current.updateNetwork(closed);
  assert.deepEqual(observed.at(-1).network, { ...closed, rules_present: null });
  const busyDelete = await internal("/sandboxes/" + id, "DELETE");
  report.deleteBusy = {
    status: busyDelete.status,
    retryAfter: busyDelete.headers.get("retry-after"),
  };
  assert.deepEqual(report.deleteBusy, { status: 503, retryAfter: "2" });
  assert.ok(live);
  await current.kill();
  assert.equal(observed.at(-1).sync, true);
  assert.equal(live, false);
  await assert.rejects(Sandbox.connect(id, { config }), SandboxNotFoundError);
  report.staleRefused = true;
  console.log(JSON.stringify(report, null, 2));
} catch (error) {
  console.error(JSON.stringify(report));
  throw error;
} finally {
  for (const client of clients) client.close();
  child.kill();
  master.closeAllConnections();
  await new Promise((done) => master.close(done));
}
