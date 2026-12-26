import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { collect } from "./branch.mjs";

const [dir, mode, cut] = process.argv.slice(2);
const state = new DatabaseSync(join(dir, "job.db"));
const mailbox = new DatabaseSync(join(dir, "recipient.db"));
const goal = state.prepare("SELECT * FROM goal").get();
const sources = JSON.parse(goal.sources);
const hash = (text) => createHash("sha256").update(text).digest("hex");
const record = (event, detail = "") =>
  state.prepare("INSERT INTO history VALUES (?, ?)").run(event, detail);
const quit = (reason) => {
  state.prepare("UPDATE goal SET outcome = ?").run(reason);
  record("exit", reason);
  process.exit(0);
};

async function read(source) {
  record("start", source);
  try {
    const note = await collect({ dir, source, allowed: sources });
    record("finish", source);
    return note;
  } catch (error) {
    record("blocked", source);
    throw error;
  }
}

async function fanOut() {
  const workers = sources.map(
    (source) =>
      new Worker(new URL("./branch.mjs", import.meta.url), {
        workerData: { dir, source, allowed: [source] },
      }),
  );
  try {
    const ready = await Promise.all(workers.map((w) => once(w, "message")));
    for (const [r] of ready) {
      if (r.scope.length !== 1 || r.scope[0] !== r.ready) throw Error("scope");
      record("start", r.ready);
    }
    const done = workers.map(async (w, i) => {
      const response = once(w, "message");
      w.postMessage("read");
      const [body] = await response;
      record(body.error ? "blocked" : "finish", sources[i]);
      if (body.error) throw Error(body.error);
      return body.note;
    });
    return await Promise.allSettled(done);
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
}
if (goal.outcome === "delivered" || goal.outcome === "uncertain") process.exit(0);
if (goal.route !== "P") quit("clarify");
if (!goal.report) {
  let settled;
  if (mode === "workers") settled = await fanOut();
  else if (mode === "parallel") settled = await Promise.allSettled(sources.map(read));
  else {
    settled = [];
    for (const source of sources) settled.push(...(await Promise.allSettled([read(source)])));
  }
  if (settled.some((s) => s.status === "rejected")) quit("partial");
  const notes = settled.map((s) => s.value);
  if (
    new Set(notes.map((x) => x.source)).size !== sources.length ||
    notes.some((n) => hash(JSON.stringify(n)) !== JSON.parse(goal.manifest)[n.source])
  )
    quit("review");
  const latest = notes.toSorted((a, b) => b.date.localeCompare(a.date))[0];
  const report = [
    "# 三份更新对照",
    "",
    ...notes.map(
      (n) =>
        "- " +
        n.company +
        " · " +
        n.date +
        " · " +
        n.update +
        " · " +
        n.category +
        " [" +
        n.source +
        "]",
    ),
    "",
    "三项变化分别涉及" +
      notes.map((n) => n.category).join("、") +
      "。最近发布的是" +
      latest.company +
      "的" +
      latest.update +
      "。",
  ].join("\n");
  const file = join(dir, "report.md");
  writeFileSync(file + ".new", report);
  renameSync(file + ".new", file);
  const proof = hash(readFileSync(file));
  const updated = state
    .prepare("UPDATE goal SET report=?, outcome='ready' WHERE revision=? AND active=1")
    .run(proof, goal.revision);
  if (!updated.changes) quit("superseded");
  record("saved", proof);
  if (cut === "save") process.kill(process.pid, "SIGKILL");
}
const current = state.prepare("SELECT * FROM goal").get();
if (!current.active || current.revision !== current.plannedRevision) quit("superseded");
if (hash(readFileSync(join(dir, "report.md"))) !== current.report) quit("review");
const key = current.id + ":" + current.plannedRevision + ":inbox";
if (current.outcome === "sending" && current.capability === "none") quit("uncertain");
state.prepare("UPDATE goal SET outcome='sending'").run();
const receipt = mailbox.prepare("SELECT proof FROM inbox WHERE id=?").get(key);
if (!receipt) {
  record("send", key);
  mailbox.prepare("INSERT INTO inbox VALUES (?,?)").run(key, current.report);
  if (cut === "receipt") process.kill(process.pid, "SIGKILL");
} else {
  record("lookup", key);
  if (receipt.proof !== current.report) quit("review");
}
quit("delivered");
