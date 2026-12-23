// Loopback-only contract fixture. No external services or real accounts.

import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { command } from "./contracts.ts";

const dir = mkdtempSync(join(tmpdir(), "handoff-"));
function start() {
  const db = new DatabaseSync(join(dir, "store"));
  db.exec(
    "create table if not exists jobs(id text primary key,version int,state text);create table if not exists delivery(id text primary key)",
  );
  const server = http.createServer(async (req, res) => {
    const reply = (status, value) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(value));
    };
    if (req.url !== "/fixture") return reply(404, {});
    if (req.method === "POST") {
      let body = "";
      for await (const chunk of req) body += chunk;
      let c;
      try {
        c = JSON.parse(body);
      } catch {
        return reply(400, {});
      }
      if (c.action === "create") db.exec("insert or ignore into jobs values('t',1,'approval')");
      else {
        if (
          !command.safeParse(c).success ||
          c.task !== "t" ||
          c.effect !== "k" ||
          c.action !== "approve"
        )
          return reply(400, {});
        db.exec("begin immediate");
        const n = db
          .prepare(
            "update jobs set version=version+1,state='completed' where id='t' and version=? and state='approval'",
          )
          .run(c.version).changes;
        if (n) db.exec("insert into delivery values('report')");
        db.exec("commit");
        if (!n) return reply(409, { error: "conflict" });
      }
    }
    reply(
      200,
      db
        .prepare("select *, (select count(*) from delivery) as deliveries from jobs where id='t'")
        .get() ?? {},
    );
  });
  server.on("close", () => db.close());
  return server.listen(process.argv.includes("--serve") ? 41871 : 0, "127.0.0.1");
}
let server = start();
await once(server, "listening");
if (process.argv.includes("--serve")) console.log("http://127.0.0.1:41871/fixture");
else {
  const client = () => async (body) =>
    fetch(
      "http://127.0.0.1:" + server.address().port + "/fixture",
      body ? { method: "POST", body: JSON.stringify(body) } : {},
    );
  const desktop = client(),
    web = client(),
    mobile = client();
  assert.equal((await (await desktop({ action: "create" })).json()).version, 1);
  assert.equal((await (await web()).json()).state, "approval");
  await new Promise((r) => server.close(r));
  server = start();
  await once(server, "listening");
  const c = { action: "approve", task: "t", effect: "k", nonce: "n", version: 1 };
  const replies = await Promise.all([mobile(c), web({ ...c, nonce: "n2" })]);
  assert.deepEqual(replies.map((x) => x.status).sort(), [200, 409]);
  assert.deepEqual(await (await web()).json(), {
    id: "t",
    state: "completed",
    version: 2,
    deliveries: 1,
  });
  await new Promise((r) => server.close(r));
  rmSync(dir, { recursive: true });
  console.log("HTTP restart, 3 clients, approval race 200/409, one delivery OK");
}
