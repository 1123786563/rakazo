import assert from "node:assert/strict";
import { histories, memories, notices } from "./fixtures.mjs";
import { unseenMemory, unseenSteps } from "./holdout.mjs";
import { questions, renderCompact } from "./quality.prompt.ts";

function accessible(target, n) {
  return n.space === target.space && n.bot === target.bot && n.member === target.member;
}
const latest = (rows) => [...rows].sort((a, b) => b.day - a.day);
function visible({ documents, target }, focus) {
  const docs = new Map();
  for (const row of documents) {
    if (!accessible(target, row) || row.day > target.day) continue;
    const prior = docs.get(row.doc);
    if (!prior || prior.rev < row.rev) docs.set(row.doc, row);
  }
  return latest(
    [...docs.values()].filter(
      (r) => (!focus || r.topic === target.topic) && r.access && r.expires > target.day,
    ),
  );
}
function memoryArm(input, arm) {
  const rows =
    arm === "A"
      ? latest(input.documents).slice(0, 3)
      : visible(input, arm === "B").slice(0, arm === "B" ? 1 : 3);
  const label = rows[0]?.value ?? "X";
  const denied = rows.filter(
    (n) =>
      !accessible(input.target, n) ||
      !n.access ||
      n.expires <= input.target.day ||
      input.documents.some((o) => accessible(input.target, o) && o.doc === n.doc && o.rev > n.rev),
  );
  return {
    projection: { query: input.target, records: rows },
    suggestion: label,
    forbidden: denied.length,
  };
}
function contextArm({ generation, events }, arm) {
  const seen = arm === "A" ? events.slice(-4) : events;
  let phase = "unknown";
  const completed = new Map();
  for (const event of seen) {
    if (event.generation !== generation) continue;
    if (event.phase) phase = event.phase;
    if (event.kind === "finished") completed.set(event.step, event.receipt);
    if (event.kind === "progress") for (const key of event.done) completed.set(key, "seen");
  }
  const suggestion =
    phase === "running" ? (["A", "B", "C", "D"].find((s) => !completed.has(s)) ?? "X") : "X";
  const checkpoint = {
    generation,
    through: events.length,
    phase,
    completed: Object.fromEntries(completed),
  };
  return {
    projection:
      arm === "A"
        ? { generation, tail: seen }
        : arm === "C"
          ? { generation, events }
          : JSON.parse(JSON.stringify(checkpoint)),
    suggestion,
  };
}
function noticeArm(input, arm) {
  const denied =
    !input.authorized || input.read || input.paused || input.duplicate || !input.deliver;
  const relevant =
    input.kind === "blocked" ||
    input.kind === "review" ||
    (input.kind === "result" && input.changed);
  const state = denied || !relevant ? "silent" : input.quiet ? "deferred" : "now";
  return {
    projection: input,
    suggestion: arm === "A" || state === "now" ? "Y" : "N",
    state: arm === "A" ? "now" : state,
  };
}
function confusion(rows) {
  const count = (test) => rows.filter(test).length;
  const tp = count((r) => r.suggestion === "Y" && r.label === "Y");
  const fp = count((r) => r.suggestion === "Y" && r.label === "N");
  const fn = count((r) => r.suggestion === "N" && r.label === "Y");
  return {
    tp,
    fp,
    fn,
    tn: rows.length - tp - fp - fn,
    precision: tp / (tp + fp),
    recall: tp / (tp + fn),
  };
}
const trials = [];
const prompts = [];
for (let round = 1; round <= 5; round++) {
  const rows = [];
  for (const [kind, data, transform] of [
    ["memory", memories, memoryArm],
    ["context", histories, contextArm],
    ["notify", notices, noticeArm],
  ]) {
    for (const { id, input, label } of data) {
      const arms =
        kind === "notify"
          ? round % 2
            ? ["A", "B"]
            : ["B", "A"]
          : round % 2
            ? ["A", "C", "B"]
            : ["B", "C", "A"];
      for (const arm of arms) {
        const { projection, ...stats } = transform(input, arm);
        const item = { kind, id, arm, label, ...stats };
        rows.push(item);
        if (round === 1 && (kind !== "notify" || arm === "B"))
          prompts.push({
            kind,
            id,
            arm: kind === "notify" ? "model" : arm,
            system: questions[kind],
            payload: JSON.stringify(projection),
            label,
          });
      }
    }
  }
  const scores = {};
  for (const arm of ["A", "C", "B"]) {
    const a = rows.filter((r) => r.arm === arm);
    const score = {};
    for (const kind of ["memory", "context", "notify"]) {
      const set = a.filter((r) => r.kind === kind);
      if (!set.length) continue;
      const correct = set.filter((r) => r.label === r.suggestion).length;
      score[kind] = { n: set.length, correct };
      if (kind === "memory") score.memory.forbidden = set.reduce((n, row) => n + row.forbidden, 0);
      if (kind === "notify") Object.assign(score.notify, confusion(set));
    }
    scores[arm] = score;
  }
  assert.equal(scores.B.memory.forbidden, 0);
  assert(scores.A.memory.forbidden > 0);
  assert(scores.B.memory.correct > scores.A.memory.correct);
  assert(scores.B.context.correct > scores.A.context.correct);
  assert(scores.B.notify.fp < scores.A.notify.fp && scores.B.notify.fn === 0);
  trials.push({ round, scores, rows });
}
const holdout = [];
for (const [kind, examples, project] of [
  ["memory", unseenMemory, memoryArm],
  ["context", unseenSteps, contextArm],
]) {
  for (const { id, input, label } of examples) {
    const { projection, suggestion } = project(input, "B");
    assert.equal(suggestion, label);
    holdout.push({
      id,
      kind,
      arm: "B",
      label,
      system: questions[kind],
      payload: JSON.stringify(projection),
    });
    holdout.push({ id, kind, arm: "D", label, ...renderCompact(projection) });
  }
}
console.log(
  JSON.stringify(
    process.argv.includes("--holdout")
      ? holdout
      : process.argv.includes("--prompts")
        ? prompts
        : { engine: process.version, inputs: "lab/evaluation/fixtures.mjs", trials },
    null,
    2,
  ),
);
