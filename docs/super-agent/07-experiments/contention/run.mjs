import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";

const { Client } = createRequire(new URL("../../../../packages/db/package.json", import.meta.url))(
  "pg",
);
const lib = createRequire(
  resolve(process.argv[2] ?? ".tmp/sa-audit/providers/computer", "package.json"),
);
const { Config, Sandbox, SandboxNotFoundError } = lib("@cubesandbox/sdk");
const credentials = (port) =>
  new Config({
    apiUrl: "http://127.0.0.1:" + port,
    apiKey: "fixture-api",
    templateId: "fixture",
    proxyNodeIp: "127.0.0.1",
    proxyPort: port,
    proxyScheme: "http",
    sandboxDomain: "cube.test",
    requestTimeoutMs: 4000,
  });
const create = (config, task) =>
  Sandbox.create({
    config,
    timeout: 60,
    allowInternetAccess: false,
    network: { allowPublicTraffic: false },
    metadata: { allocation: task },
  });
if (process.argv[3] === "orphan") {
  const sandbox = await create(credentials(Number(process.argv[4])), "orphan");
  assert(sandbox.sandboxId);
  process.kill(process.pid, "SIGKILL");
}
const connectionString = validateDatabase(process.env.CI_POSTGRES_URL, "A");
const clients = await Promise.all(
  Array.from({ length: 4 }, async () => {
    const c = new Client({ connectionString, connectionTimeoutMillis: 5000 });
    await c.connect();
    return c;
  }),
);
const [db, other, observer, recovery] = clients;
const result = {
  sdk: "0.9.1",
  database: (await db.query("show server_version")).rows[0].server_version.split(" ")[0],
  control: "loopback-fixture",
  log: [],
};
const live = new Map();
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  const route = req.method + " " + url.pathname;
  const reply = (code, payload) => {
    res.writeHead(code, { "content-type": "application/json" });
    res.end(JSON.stringify(payload));
  };
  const chunks = [];
  for await (const buf of req) chunks.push(buf);
  result.log.push(route);
  if (req.headers.authorization !== "Bearer fixture-api")
    return reply(403, { message: "wrong key" });
  if (route === "POST /sandboxes") {
    const body = JSON.parse(Buffer.concat(chunks));
    assert.equal(body.timeout, 60);
    assert.equal(body.allow_internet_access, false);
    assert.equal(body.network.allowPublicTraffic, false);
    const box = {
      sandboxID: "cube-" + live.size,
      metadata: body.metadata,
      templateID: "fixture",
      domain: "cube.test",
      envdAccessToken: "test-only",
      trafficAccessToken: "test-only",
      state: "running",
    };
    live.set(box.sandboxID, box);
    return reply(201, box);
  }
  if (route === "GET /sandboxes")
    return reply(
      200,
      [...live.values()].map(({ sandboxID, state, templateID, metadata }) => ({
        sandboxID,
        state,
        templateID,
        metadata,
      })),
    );
  const ref = url.pathname.split("/")[2];
  const item = live.get(ref);
  if (!item) return reply(404, { message: "sandbox missing" });
  if (req.method === "GET" && url.pathname === "/sandboxes/" + ref) return reply(200, item);
  if (route.endsWith("/pause")) {
    item.state = "paused";
    return reply(200, {});
  }
  if (route.endsWith("/connect")) {
    item.state = "running";
    return reply(200, item);
  }
  if (req.method === "DELETE") {
    live.delete(ref);
    return reply(200, {});
  }
  return reply(400, { message: "unexpected operation" });
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
const config = credentials(port);
const handles = [];
async function bind(instance) {
  const box = await instance;
  handles.push(box);
  return box;
}
try {
  await db.query(`CREATE SCHEMA competition;
 CREATE TABLE competition.jobs (machine text primary key,holder text, epoch int NOT NULL DEFAULT 0,inputs int NOT NULL DEFAULT 0,phase text NOT NULL DEFAULT 'ready');
 INSERT INTO competition.jobs(machine) VALUES ('local'),('independent');
 CREATE TABLE competition.allocation(id text PRIMARY KEY,phase text,instance text);`);
  const acquire = (c, key, user) =>
    c.query(
      "UPDATE competition.jobs SET holder=$2,epoch=epoch+1 WHERE machine=$1 AND holder IS NULL AND phase='ready' RETURNING epoch",
      [key, user],
    );
  const action = (c, user, epoch) =>
    c.query(
      "UPDATE competition.jobs SET inputs=inputs+1 WHERE machine='local' AND holder=$1 AND epoch=$2 AND phase='ready' RETURNING epoch",
      [user, epoch],
    );
  await db.query("BEGIN");
  assert.equal((await acquire(db, "local", "job-a")).rowCount, 1);
  const race = acquire(other, "local", "job-b");
  // The first transaction still owns the row. The independent resource must not be serialized.
  await observer.query("SET statement_timeout = '2s'");
  assert.equal((await acquire(observer, "independent", "job-c")).rowCount, 1);
  await db.query("COMMIT");
  result.contenders = [1, (await race).rowCount, 1];
  assert.deepEqual(result.contenders, [1, 0, 1]);
  await db.query(
    "INSERT INTO competition.allocation VALUES('lease-a','creating',NULL),('orphan','creating',NULL)",
  );
  const box = await bind(create(config, "lease-a"));
  await db.query(
    "UPDATE competition.allocation SET phase='active',instance=$1 WHERE id='lease-a'",
    [box.sandboxId],
  );
  await box.pause();
  assert.equal(live.get(box.sandboxId).state, "paused");
  await db.query(
    "UPDATE competition.jobs SET phase='paused',epoch=2,holder='human' WHERE machine='local'",
  );
  const beat = async (w, e) => (await action(other, w, e)).rowCount;
  const old = await beat("job-a", 1);
  const paused = await beat("human", 2);
  const reopened = await bind(Sandbox.connect(box.sandboxId, { config }));
  assert.equal(reopened.sandboxId, box.sandboxId);
  await db.query("UPDATE competition.jobs SET phase='ready' WHERE machine='local'");
  const h = await beat("human", 2);
  await db.query(
    "UPDATE competition.jobs SET phase='observe',epoch=3,holder='job-a' WHERE machine='local'",
  );
  const stale = await beat("human", 2);
  const blind = await beat("job-a", 3);
  await observer.query(
    "UPDATE competition.jobs SET phase='ready' WHERE machine='local' AND epoch=3 AND phase='observe'",
  );
  const active = await beat("job-a", 3);
  result.inputs = [old, paused, h, stale, blind, active];
  assert.deepEqual(result.inputs, [0, 0, 1, 0, 0, 1]);
  const child = spawn(
    process.execPath,
    [
      fileURLToPath(import.meta.url),
      process.argv[2] ?? ".tmp/sa-audit/providers/computer",
      "orphan",
      String(port),
    ],
    { env: { PATH: process.env.PATH }, stdio: ["ignore", "ignore", "inherit"], timeout: 15000 },
  );
  const [code, signal] = await once(child, "exit");
  assert.equal(code, null);
  assert.equal(signal, "SIGKILL");
  result.exit = signal;
  const recover = async (c) =>
    (
      await c.query(
        "UPDATE competition.allocation SET phase='reconciling' WHERE id='orphan' AND phase='creating' RETURNING id",
      )
    ).rowCount;
  const claims = await Promise.all([recover(observer), recover(recovery)]);
  result.cleanupClaims = claims.sort();
  assert.deepEqual(result.cleanupClaims, [0, 1]);
  const found = (await Sandbox.list(config)).filter((b) => b.metadata?.allocation === "orphan");
  assert.equal(found.length, 1);
  assert.notEqual(found[0].sandboxID, box.sandboxId);
  const leftover = await bind(Sandbox.connect(found[0].sandboxID, { config }));
  await leftover.kill();
  await recovery.query(
    "UPDATE competition.allocation SET phase='released' WHERE id='orphan' AND phase='reconciling'",
  );
  result.stillActive = [...live.keys()];
  assert.deepEqual(result.stillActive, [box.sandboxId]);
  await reopened.kill();
  await assert.rejects(Sandbox.connect(box.sandboxId, { config }), SandboxNotFoundError);
  result.remaining = live.size;
  assert.equal(live.size, 0);
  assert.equal(result.log.filter((m) => m === "POST /sandboxes").length, 2);
  result.released = (
    await db.query("SELECT count(*)::int AS n FROM competition.allocation WHERE phase='released'")
  ).rows[0].n;
  assert.equal(result.released, 1);
  console.log(JSON.stringify(result, null, 2));
} finally {
  for (const h of handles) h.close();
  server.closeAllConnections();
  server.close();
  await Promise.all(clients.map((c) => c.end()));
}
