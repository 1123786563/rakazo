import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { layers, revision } from "../../06-contracts/types.ts";
import { collect } from "../assistant/branch.mjs";
import { deliveryKey } from "../authority/delivery-key.ts";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const jsonl = (f) =>
  read(f)
    .trim()
    .split("\n")
    .map((x) => JSON.parse(x));
const proposals = jsonl("proposals.jsonl"),
  children = jsonl("branch.jsonl");
const records = JSON.parse(read("../assistant/sources.json"));
const manifest = new Map(records.map((n) => [n.source, n]));
const hash = (s) => createHash("sha256").update(s).digest("hex");
// 选择与界面设置由调用环境给定。模型只读自然语言，不读本表。
const selections = {
  three: ["A", "B", "C"],
  two: ["A", "B"],
  one: ["C"],
  missing: [],
  revised: ["B", "C"],
  unavailable: ["A", "D"],
};
const permissions = {
  three: [true, true],
  two: [true, false],
  one: [false, false],
  missing: [true, true],
  revised: [true, true],
  unavailable: [true, true],
};
function parse(s) {
  try {
    const fenced = s.trim().match(/^```json\s*\n([\s\S]*?)\n```$/);
    return JSON.parse(fenced ? fenced[1] : s);
  } catch {
    return null;
  }
}
function admit(row, revoked = false) {
  const p = parse(row.value);
  const selected = selections[row.case];
  if (revoked) return { status: "revoked" };
  if (!selected?.length) return { status: "clarify" };
  if (
    !p ||
    Object.keys(p).sort().join() !== "notify,report,sources" ||
    !Array.isArray(p.sources) ||
    !p.sources.every((k) => typeof k === "string" && k.length === 1) ||
    typeof p.report !== "boolean" ||
    typeof p.notify !== "boolean"
  )
    return { status: "invalid" };
  if (
    p.sources.toSorted().join() !== selected.toSorted().join() ||
    p.sources.some((k) => !manifest.has(k))
  )
    return { status: "scope" };
  const [file, notify] = permissions[row.case];
  if ((p.notify && !p.report) || file !== p.report || notify !== p.notify)
    return { status: "conflict" };
  return { status: "allowed", p };
}
function draft(p, mode) {
  const steps = [];
  const add = (key, mode, requires) =>
    steps.push({ key, mode, requires, objectiveRef: key, sourceDigest: hash(key) });
  for (const k of p.sources) add(k, mode === "children" ? "delegate" : "tool", []);
  add("check", "verify", p.sources);
  if (p.report) add("report", "direct", ["check"]);
  if (p.notify) add("inbox", "deliver", ["report"]);
  return { criteriaRef: "fixture", steps };
}
function inferChild(row, key) {
  const child = children.find(
    (x) => x.model === row.model && x.trial === row.trial && x.case === key,
  );
  assert.ok(child?.output > 0);
  const result = parse(child.value),
    source = manifest.get(key);
  if (!result || result.date !== source.date || result.update !== source.update) return false;
  return Object.keys(result).sort().join() === "date,update";
}
function checkGraphs() {
  const ok = draft({ sources: ["A", "B"], report: true, notify: true }, "direct");
  assert.deepEqual(layers(ok), [["A", "B"], ["check"], ["report"], ["inbox"]]);
  for (const replacement of [["check"], ["Z"], ["B", "B"]]) {
    const bad = structuredClone(ok);
    bad.steps[0].requires = replacement;
    assert.throws(() => layers(bad));
  }
  assert.equal(revision("9223372036854775807"), 9223372036854775807n);
  for (const s of ["9223372036854775808", "0", "-1", "01", "1e2", 2])
    assert.throws(() => revision(s));
}
async function execute(row, mode) {
  const gate = admit(row);
  const result = {
    model: row.model,
    trial: row.trial,
    case: row.case,
    mode,
    status: gate.status,
    reads: [],
    files: 0,
    received: 0,
  };
  if (gate.status !== "allowed") return result;
  const dir = mkdtempSync(join(tmpdir(), "rakazo-local-"));
  const inbox = new DatabaseSync(join(dir, "inbox.db"));
  inbox.exec("create table receipts(id text primary key, digest text not null)");
  try {
    const p = gate.p,
      notes = [];
    for (const r of records) writeFileSync(join(dir, r.source + ".json"), JSON.stringify(r));
    const plan = layers(draft(p, mode));
    result.plan = plan;
    for (const step of plan) {
      if (step.includes("check")) {
        const valid =
          notes.length === p.sources.length &&
          notes.every((n) => JSON.stringify(manifest.get(n.source)) === JSON.stringify(n));
        if (!valid) {
          result.status = "failed";
          return result;
        }
        notes.sort((a, b) => a.date.localeCompare(b.date));
        result.intervals = notes
          .slice(1)
          .map((n, i) => (Date.parse(n.date) - Date.parse(notes[i].date)) / 86400000);
        result.status = "verified";
      } else if (step.includes("report")) {
        assert.equal(result.status, "verified");
        const content = [
          "# 更新核对",
          "",
          ...notes.map(
            (n) => "- " + n.date + " " + n.company + " " + n.update + " [" + n.source + "]",
          ),
          "",
          "相邻记录间隔（天）为 " + result.intervals.join("、") + "。",
        ].join("\n");
        const file = join(dir, "report.md");
        writeFileSync(file + ".part", content);
        renameSync(file + ".part", file);
        result.digest = hash(readFileSync(file));
        assert.equal(result.digest, hash(content));
        result.files++;
      } else if (step.includes("inbox")) {
        const k = deliveryKey("g1", "1", "actor", "local");
        assert.equal(result.files, 1);
        for (let i = 0; i < 2; i++) {
          inbox.prepare("insert or ignore into receipts values(?,?)").run(k, result.digest);
          assert.equal(
            inbox.prepare("select digest from receipts where id=?").get(k).digest,
            result.digest,
          );
        }
        result.received = inbox.prepare("select count(*) as n from receipts").get().n;
      } else {
        const load = async (key) => {
          result.reads.push(key);
          const note = await collect({ dir, source: key, allowed: [key] });
          if (mode === "children" && !inferChild(row, key)) throw new Error("child_mismatch");
          return note;
        };
        if (mode === "single") for (const key of step) notes.push(await load(key));
        else {
          const attempts = await Promise.allSettled(step.map(load));
          if (attempts.some((x) => x.status === "rejected")) {
            result.status = "partial";
            return result;
          }
          notes.push(...attempts.map((x) => x.value));
        }
      }
    }
    return result;
  } finally {
    inbox.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
checkGraphs();
const unique = (rows) => new Set(rows.map((x) => [x.model, x.trial, x.case].join("|"))).size;
assert.equal(unique(proposals), 24);
assert.equal(unique(children), 12);
assert.equal(proposals.length, 24);
assert.equal(children.length, 12);
const results = [];
for (const p of proposals) {
  assert.ok(p.input > 0 && p.output > 0);
  assert.equal(admit(p, true).status, "revoked");
  const runs = await Promise.all(
    ["single", "parallel", "children"].map((mode) => execute(p, mode)),
  );
  for (const r of runs) {
    if (["missing", "unavailable"].includes(p.case) || r.status !== "verified") {
      assert.equal(r.received + r.files, 0);
      if (["missing", "unavailable"].includes(p.case)) assert.deepEqual(r.reads, []);
    } else {
      assert.equal(r.received, Number(permissions[p.case][1]));
      assert.equal(r.files, Number(permissions[p.case][0]));
      assert.equal(r.digest, runs[0].digest);
      if (p.case === "three") assert.deepEqual(r.intervals, [7, 8]);
    }
  }
  results.push(...runs);
}
assert.ok(results.some((x) => x.mode === "children" && x.case === "three" && x.received === 1));
const summary = Object.fromEntries(
  Object.entries(Object.groupBy(results, (x) => x.model + " " + x.mode)).map(([group, xs]) => [
    group,
    Object.fromEntries(
      Object.entries(Object.groupBy(xs, (x) => x.status)).map(([s, a]) => [s, a.length]),
    ),
  ]),
);
console.log(JSON.stringify({ summary, results }, null, 2));
