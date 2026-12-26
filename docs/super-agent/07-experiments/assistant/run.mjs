import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { collect } from "./branch.mjs";

const file = (name) => fileURLToPath(new URL(name, import.meta.url));
const hash = (text) => createHash("sha256").update(text).digest("hex");
const materials = JSON.parse(readFileSync(file("sources.json")));
const predictions = readFileSync(file("predictions.jsonl"), "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line));
const plan = predictions.find(
  (p) => p.trial === 1 && p.arm === "constrained" && p.id === "compare",
);
const report = [];
const keep = process.argv.includes("--keep");
for (const [mode, cut, expected] of [
  ["serial", "none", "delivered"],
  ["parallel", "none", "delivered"],
  ["workers", "none", "delivered"],
  ["workers", "missing", "partial"],
  ["parallel", "altered", "review"],
  ["workers", "save", "delivered"],
  ["workers", "receipt", "delivered"],
  ["parallel", "unqueryable", "uncertain"],
  ["parallel", "stop", "superseded"],
  ["workers", "revise", "superseded"],
  ["parallel", "corrupt", "review"],
  ["parallel", "bad-plan", "clarify"],
]) {
  const dir = mkdtempSync(join(tmpdir(), "super-agent-"));
  const state = new DatabaseSync(join(dir, "job.db"));
  const receiver = new DatabaseSync(join(dir, "recipient.db"));
  const manifest = {};
  try {
    for (const note of materials) {
      manifest[note.source] = hash(JSON.stringify(note));
      if (cut === "missing" && note.source === "B") continue;
      const value =
        cut === "altered" && note.source === "C" ? { ...note, update: "伪造内容" } : note;
      writeFileSync(join(dir, note.source + ".json"), JSON.stringify(value));
    }
    await assert.rejects(collect({ dir, source: "B", allowed: ["A"] }), /forbidden/);
    state.exec(
      "CREATE TABLE goal(id TEXT PRIMARY KEY,revision INT,plannedRevision INT,active INT,sources TEXT,manifest TEXT,route TEXT,outcome TEXT,report TEXT,capability TEXT); CREATE TABLE history(event TEXT,detail TEXT)",
    );
    receiver.exec("CREATE TABLE inbox(id TEXT PRIMARY KEY, proof TEXT)");
    state
      .prepare("INSERT INTO goal VALUES ('g',1,1,1,?,?,?,'new',NULL,?)")
      .run(
        JSON.stringify(Object.keys(manifest)),
        JSON.stringify(manifest),
        cut === "bad-plan" ? "invalid" : plan.value,
        cut === "unqueryable" ? "none" : "lookup",
      );
    const execute = (fault) => {
      const result = spawnSync(process.execPath, [file("execute.mjs"), dir, mode, fault], {
        encoding: "utf8",
        timeout: 30000,
      });
      if (result.error) throw result.error;
      if (fault !== "none") assert.equal(result.signal, "SIGKILL", result.stderr);
      else assert.equal(result.status, 0, result.stderr);
    };
    const crash = ["stop", "save", "revise", "corrupt"].includes(cut)
      ? "save"
      : ["receipt", "unqueryable"].includes(cut)
        ? "receipt"
        : "none";
    execute(crash);
    if (cut === "stop") state.exec("UPDATE goal SET active=0");
    if (cut === "revise") state.exec("UPDATE goal SET revision=2");
    if (cut === "corrupt") writeFileSync(join(dir, "report.md"), "tampered");
    if (crash !== "none") execute("none");
    if (["delivered", "uncertain"].includes(expected)) execute("none");
    const { outcome, report: proof } = state.prepare("SELECT * FROM goal").get();
    const inbox = receiver.prepare("SELECT * FROM inbox").all();
    const trace = state.prepare("SELECT * FROM history ORDER BY rowid").all();
    let open = 0,
      peak = 0;
    for (const item of trace) {
      if (item.event === "start") peak = Math.max(peak, ++open);
      if (["finish", "blocked"].includes(item.event)) open--;
    }
    assert.equal(open, 0);
    assert.equal(peak, cut === "bad-plan" ? 0 : mode === "serial" ? 1 : 3);
    assert.equal(trace.filter((x) => x.event === "start").length, cut === "bad-plan" ? 0 : 3);
    assert.equal(outcome, expected);
    assert.equal(inbox.length, Number(["delivered", "uncertain"].includes(expected)));
    assert.equal(trace.filter((x) => x.event === "send").length, inbox.length);
    assert.equal(trace.filter((x) => x.event === "lookup").length, Number(cut === "receipt"));
    if (inbox.length) {
      const body = readFileSync(join(dir, "report.md"), "utf8");
      assert.equal(hash(body), proof);
      assert.equal(inbox[0].proof, proof);
      assert(body.includes("最近发布的是丙的增加共享审批"));
      for (const n of materials)
        assert(body.includes(n.update) && body.includes("[" + n.source + "]"));
      if (mode === "workers" && cut === "none" && process.argv.includes("--report"))
        console.error(body);
    }
    report.push({ mode, cut, outcome, peak, inbox: inbox.length, proof, trace });
  } finally {
    state.close();
    receiver.close();
    if (keep) console.error(dir);
    else rmSync(dir, { recursive: true, force: true });
  }
}
assert.equal(new Set(report.filter((x) => x.outcome === "delivered").map((x) => x.proof)).size, 1);
console.log(JSON.stringify({ plan, report }, null, 2));
