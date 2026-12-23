import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTLS } from "node:https";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { compilePlan } from "../dispatch/plan.mjs";
import { transition } from "./dispatch.mjs";

process.umask(0o077);
const dir = process.env.BOARD_HOME || join(homedir(), ".rakazo-board");
mkdirSync(dir, { recursive: true, mode: 0o700 });
const read = (name) => readFileSync(new URL(name, import.meta.url));
const board = read("../board.html").toString();
const payload = JSON.parse(
  board.match(/<script id="data" type="application\/json">(.+?)<\/script>/s)[1],
);
const { rows } = payload;
const plan = compilePlan(payload);
const owners = [...new Set(rows.map((t) => t.owner))].sort();
const codes = new Map();
for (const owner of owners) {
  const file = join(dir, `${owner}.txt`);
  if (!existsSync(file))
    writeFileSync(file, `${owner}-${randomBytes(20).toString("base64url")}\n`, { flag: "wx" });
  codes.set(readFileSync(file, "utf8").trim(), owner);
}
const db = new DatabaseSync(join(dir, "board.sqlite"));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS changes (
 n INTEGER PRIMARY KEY, task TEXT NOT NULL, actor TEXT NOT NULL,
 state TEXT NOT NULL, at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS by_task ON changes(task,n);
CREATE TABLE IF NOT EXISTS dispatch_records (n INTEGER PRIMARY KEY REFERENCES changes(n), data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS plan (id TEXT PRIMARY KEY, owner TEXT, deps TEXT);`);
const signature = rows.map(({ id, owner, depends }) => ({ id, owner, deps: depends }));
const prior = db.prepare("SELECT * FROM plan ORDER BY rowid").all();
if (!prior.length) {
  db.exec("BEGIN");
  const add = db.prepare("INSERT INTO plan VALUES (?,?,?)");
  for (const t of signature) add.run(t.id, t.owner, t.deps);
  db.exec("COMMIT");
} else if (JSON.stringify(prior) !== JSON.stringify(signature)) {
  throw Error("排班归属或依赖已变化，请为新排班使用独立 BOARD_HOME。");
}
// The first Agent handoff pins the execution contract, including write scopes and checks.
const pinned = db
  .prepare(
    "SELECT json_extract(data, '$.planId') AS planId FROM dispatch_records ORDER BY n LIMIT 1",
  )
  .get();
if (pinned && pinned.planId !== plan.key)
  throw Error("已有 Agent 交接，任务内容已改变。请核对计划版本，勿覆盖进度。");
const snapshot =
  db.prepare(`SELECT task,state,n,at,data FROM changes LEFT JOIN dispatch_records USING(n)
 WHERE n IN (SELECT max(n) FROM changes GROUP BY task)`);
function state() {
  const marks = {},
    dispatch = {},
    versions = {};
  let revision = 0;
  for (const { task, state, n, at, data } of snapshot.all()) {
    if (state !== "ready") marks[task] = state;
    versions[task] = n;
    if (data) {
      const { baseline, note, proof } = JSON.parse(data);
      dispatch[task] = { baseline, note, proof, at: `${at.replace(" ", "T")}Z` };
    }
    revision = Math.max(revision, n);
  }
  return { marks, versions, revision, planId: plan.key, dispatch };
}
const subscribers = new Set();
function change(actor, input) {
  const { id } = input;
  const task = plan.tasks.get(id);
  if (!task || actor !== task.owner) return [403, "只能操作分配给自己的任务"];
  db.exec("BEGIN IMMEDIATE");
  try {
    const next = transition(plan, actor, input, state());
    if (next.error) return [409, next.error];
    const row = db
      .prepare("INSERT INTO changes(task,actor,state) VALUES (?,?,?)")
      .run(id, actor, next.state);
    if (next.record)
      db.prepare("INSERT INTO dispatch_records(n,data) VALUES (?,?)").run(
        row.lastInsertRowid,
        JSON.stringify({ ...next.record, planId: plan.key }),
      );
    db.exec("COMMIT");
    for (const stream of subscribers) stream.write("data: {}\n\n");
    return [200, { actor, ...state() }];
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}
const pages = new Map([
  ["/", ["text/html; charset=utf-8", board]],
  ["/planning/README.md", ["text/plain; charset=utf-8", read("../planning/README.md")]],
  ["/planning/load.md", ["text/plain; charset=utf-8", read("../planning/load.md")]],
  ["/planning/acceptance.md", ["text/plain; charset=utf-8", read("../planning/acceptance.md")]],
  [
    "/planning/project-plan.xlsx",
    [
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      read("../planning/project-plan.xlsx"),
    ],
  ],
]);
for (const { id, owner } of rows) {
  const path = "/tasks/" + owner + "/" + id + ".md";
  pages.set(path, ["text/markdown; charset=utf-8", read(".." + path)]);
}
const tls = process.env.BOARD_CERT && process.env.BOARD_KEY;
const host = process.env.BOARD_HOST || "127.0.0.1";
if (host !== "127.0.0.1" && !tls) throw Error("远程访问需要 BOARD_CERT 和 BOARD_KEY");
async function serve(req, res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  const json = (code, data) => {
    res.writeHead(code, { "Content-Type": "application/json" });
    res.end(JSON.stringify(data));
  };
  if (
    req.headers.origin &&
    req.headers.origin !== `${req.socket.encrypted ? "https" : "http"}://${req.headers.host}`
  )
    return json(403, "请求来源无效");
  if (req.url === "/favicon.ico") {
    res.writeHead(204);
    return res.end();
  }
  const actor = codes.get(req.headers.authorization?.replace(/^Bearer /, ""));
  if (!actor) {
    if (req.method === "GET" && req.url === "/" && !req.headers.authorization) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(read("login.html"));
    }
    return json(401, "领取码无效");
  }
  if (req.method === "GET") {
    if (req.url === "/state") return json(200, { actor, ...state() });
    if (req.url === "/notifications.subscribe") {
      res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
      subscribers.add(res);
      res.write("data: {}\n\n");
      res.on("close", () => subscribers.delete(res));
      return;
    }
    const page = pages.get(req.url);
    if (page) {
      res.writeHead(200, { "Content-Type": page[0] });
      return res.end(page[1]);
    }
  }
  if (req.method === "POST" && req.url === "/change") {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) return json(413, "请求过大");
    }
    let input;
    try {
      input = JSON.parse(body);
    } catch {
      return json(400, "请求格式错误");
    }
    if (!input || typeof input !== "object") return json(400, "请求格式错误");
    return json(...change(actor, input));
  }
  json(404, "无此页面");
}
const handler = (req, res) =>
  serve(req, res).catch((err) => {
    console.error(err.message);
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
const server = tls
  ? createTLS(
      { cert: readFileSync(process.env.BOARD_CERT), key: readFileSync(process.env.BOARD_KEY) },
      handler,
    )
  : createServer(handler);
setInterval(() => {
  for (const s of subscribers) s.write(": alive\n\n");
}, 20000).unref();
server.listen(Number(process.env.BOARD_PORT || 41872), host, () =>
  console.log("Board", server.address().port),
);

if (tls && host !== "127.0.0.1" && process.env.BOARD_LOCAL_PORT) {
  createServer(handler).listen(Number(process.env.BOARD_LOCAL_PORT), "127.0.0.1");
}
