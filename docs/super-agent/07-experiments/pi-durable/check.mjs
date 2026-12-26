import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { variants, verifyEffect } from "./sink.mjs";

const folder = process.argv[2] ?? join(import.meta.dirname, "evidence");
const part = process.argv[3] ?? "all";
assert(["pi", "pg", "all", "units"].includes(part));
const read = (name) => JSON.parse(readFileSync(join(folder, `${name}.json`), "utf8"));
const summary = {};
if (process.argv[2] === undefined || part === "units") {
  const units = read("units");
  const tests = units.files.flatMap((file) => file.tests);
  assert(units.runtime.startsWith("deno 2.9.9 ") && units.files.length === 3);
  assert(tests.length === 40 && tests.every((t) => t.status === "passed"));
  summary.rakazoUnits = tests.length;
}
function fullSet(rows, labels, label) {
  assert.equal(rows.length, labels.length * 3);
  for (const round of [1, 2, 3])
    assert.deepEqual(
      rows
        .filter((t) => t.round === round)
        .map(label)
        .sort(),
      labels.toSorted(),
    );
}
const pairSet = variants.flatMap((mode) => ["before", "after"].map((point) => `${mode}.${point}`));
const label = (t) => `${t.mode}.${t.point}`;
if (part === "pi" || part === "all") {
  const upstream = read("upstream");
  assert.equal(upstream.tag, "v1.11.0");
  assert.equal(new Set(upstream.files.map((f) => f.file)).size, 15);
  assert.equal(
    upstream.archive,
    "07f66fd63c6beeb0a47fcec056b04a7bc925784fd7dbb1e816703f24795246fb",
  );
  const tests = upstream.files.flatMap((f) => f.tests);
  assert.equal(tests.length, 294);
  assert(tests.every((t) => t.status === "passed"));
  const pi = read("pi");
  assert.equal(pi.durable, "1.11.0");
  assert.equal(pi.cases.length, 11);
  assert.equal(pi.failures.length, 5);
  assert.deepEqual(
    pi.cases.map((r) => r.result),
    [
      "lookup",
      "done",
      "retrySameKey",
      "review",
      "review",
      "retrySameKey",
      "retrySameKey",
      "review",
      "review",
      "review",
      "lookup",
    ],
  );
  assert.deepEqual(
    pi.failures.map((r) => r.choice.kind),
    ["retry_now", "review", "retry_at", "wait", "wait"],
  );
  fullSet(
    pi.trials,
    [
      ...pairSet,
      "downgrade.after",
      "default.admit",
      "default.model",
      "default.result",
      "default.loop",
    ],
    label,
  );
  for (const row of pi.trials) {
    assert(row.sameId && row.changedPayloadSameId && row.inputs === 1 && row.signal === "SIGKILL");
    if (row.point === "loop") {
      assert(
        row.status === "unanswered" &&
          row.models === 3 &&
          row.deaths === 3 &&
          row.posts === 0 &&
          row.reason === "interrupted",
      );
    } else {
      assert(row.status === "done" && row.deaths === 1 && row.tools === 1);
      if (["after", "before"].includes(row.point)) {
        verifyEffect(row);
        assert.equal(row.interrupted, ["default", "downgrade"].includes(row.mode));
        assert.equal(row.errors, Number(row.outcome === "review"));
      } else assert(row.effects === 1 && row.posts === 1 && row.errors === 0);
    }
  }
  const writers = read("writers").trials;
  fullSet(writers, ["writer", "viewer"], (r) => r.secondary);
  for (const t of writers) {
    assert.equal(t.effects, 0);
    assert.deepEqual(
      t.trace,
      t.secondary === "viewer"
        ? ["body.primary", "readonly.blocked", "done.primary"]
        : ["body.primary", "body.writer", "done.writer"],
    );
  }
  const hooks = read("hook").trials;
  fullSet(hooks, ["control", "interrupt"], (r) => r.mode);
  for (const t of hooks) {
    assert.equal(t.effects, Number(t.mode === "control"));
    assert(t.models === 1 && t.hooks === 1 && t.trace.at(-1) === "status.done");
  }
  const handoff = read("handoff");
  assert.deepEqual(pi.manifest, handoff.manifest);
  fullSet(handoff.trials, ["fresh", "same", "business"], (r) => r.mode);
  for (const t of handoff.trials)
    assert(
      t.signal === "SIGKILL" &&
        t.posts === 2 &&
        t.keys === t.effects &&
        t.effects === (t.mode === "fresh" ? 2 : 1),
    );
  Object.assign(summary, {
    upstream: tests.length,
    pi: pi.trials.length,
    writers: writers.length,
    handoff: handoff.trials.length,
    hooks: hooks.length,
  });
}
if (part === "pg" || part === "all") {
  const quick = read("quick"),
    wall = read("wall"),
    paired = read("paired");
  const twice = read("twice");
  assert.deepEqual(twice.manifest, paired.manifest);
  fullSet(twice.trials, ["precommit", "postcommit", "finalizing"], (t) => t.mode);
  for (const t of twice.trials) {
    assert(t.first === "SIGKILL" && t.second === "SIGKILL" && t.posts === 1 && t.effects === 1);
    assert.equal(t.receipt, t.mode === "precommit" ? "sending" : "confirmed");
    assert.equal(t.lookups, t.mode === "precommit" ? 2 : 1);
    assert(t.before.fence === 2 && t.before.terminal === 0 && t.before.backups === 1);
    assert(
      t.after.fence === 3 &&
        t.after.observations === 1 &&
        t.after.terminal === 1 &&
        t.after.accepted === 1 &&
        t.after.backups === 0,
    );
  }
  summary.twice = twice.trials.length;
  for (const x of [quick, wall, paired, twice])
    assert(
      x.environment.fsync === "on" && x.environment.sync === "on" && x.environment.migrations > 0,
    );
  const stops = ["accepted", "progress", "closing", "closed"];
  fullSet(
    quick.trials,
    ["receiving", ...stops].flatMap((s) => [`guard.${s}`, `split.${s}`]),
    (r) => `${r.arm}.${r.point}`,
  );
  fullSet(wall.trials, stops, (r) => r.point);
  for (const t of [...quick.trials, ...wall.trials]) {
    assert.equal(t.signal, "SIGKILL");
    const a = t.after;
    assert.equal(a.backups, 0);
    if (t.arm === "guard" || t.point === "receiving") {
      for (const key of ["received", "applied", "observations", "accepted", "messages", "terminal"])
        assert.equal(a[key], 1);
      assert.equal(a.checkpoint, 2);
      if (t.point !== "receiving") assert.equal(t.before.backups, 1);
    } else if (t.point === "progress") assert.equal(a.observations, 2);
    else assert.equal(a.accepted, 0);
  }
  const elapsed = wall.trials.map((t) => {
    assert(
      t.arm === "guard" && t.due - t.startMs >= 330000 && t.fired >= t.due && t.finished >= t.fired,
    );
    if (["closing", "progress"].includes(t.point))
      assert(t.expiry - t.startMs >= 300000 && t.expiry < t.due && t.after.fence === 2);
    return t.finished - t.startMs;
  });
  const lifecycle = quick.product.flatMap((t) => t.lifecycle);
  assert.equal(lifecycle.length, 10);
  for (const trigger of ["user", "routine"])
    assert.equal(lifecycle.filter((t) => t.trigger === trigger).length, 5);
  for (const t of lifecycle)
    assert(
      t.winners === 1 &&
        t.stale === false &&
        t.replay === false &&
        t.rolledBack.completed === 0 &&
        t.rolledBack.checkpoints === 1 &&
        t.completed.completed === 1 &&
        t.completed.checkpoints === 0,
    );
  const groups = quick.delivery.trials;
  assert.equal(groups.length, 10);
  for (const arm of ["A", "B"]) {
    const runs = groups.filter((g) => g.variant === arm);
    assert.equal(runs.length, 5);
    for (const point of ["before", "after"]) {
      const rows = runs.flatMap((g) =>
        Object.entries(g.observations)
          .filter(([key]) => key.endsWith(`.${point}`))
          .map(([, r]) => r),
      );
      assert.equal(rows.length, 20);
      assert.equal(
        rows.filter((t) => t.effects > 1).length,
        arm === "A" && point === "after" ? 20 : 0,
      );
      if (arm === "B")
        assert.equal(
          rows.filter((t) => t.state === "uncertain").length,
          point === "after" ? 5 : 15,
        );
    }
  }
  const duplicate = { A: 0, B: 0 };
  for (const group of groups) {
    const actions = Object.values(group.observations);
    assert.equal(actions.length, 8);
    duplicate[group.variant] += actions.filter((t) => t.effects > 1).length;
    if (group.variant === "B")
      assert.equal(group.observations["outbox.none.after"].state, "uncertain");
  }
  assert.deepEqual(duplicate, { A: 20, B: 0 });
  assert.equal(quick.approval.rounds.length, 5);
  for (const r of quick.approval.rounds) {
    assert(r.runs.length === 2 && r.runs.every((t) => t.observed.length === 36));
    assert.equal(r.runs.find((t) => t.variant === "B").unsafe, 0);
    assert.equal(r.runs.find((t) => t.variant === "A").unsafe, 23);
  }
  fullSet(paired.trials, pairSet, label);
  for (const t of paired.trials) {
    verifyEffect(t);
    assert(t.fence === 2 && t.winners === 1 && t.terminal === Number(t.outcome === "confirmed"));
    assert.equal(t.phase, t.outcome === "review" ? "review" : "idle");
  }
  Object.assign(summary, {
    quick: quick.trials.length,
    wall: elapsed.length,
    elapsedMs: [Math.min(...elapsed), Math.max(...elapsed)],
    lifecycle: lifecycle.length,
    duplicate,
    paired: paired.trials.length,
    review: paired.trials.filter((t) => t.outcome === "review").length,
    dispatchLagMs: [
      Math.min(...wall.trials.map((t) => t.fired - t.due)),
      Math.max(...wall.trials.map((t) => t.fired - t.due)),
    ],
  });
  if (part === "all") {
    const pi = read("pi");
    assert.deepEqual(pi.manifest, paired.manifest);
    for (const a of paired.trials) {
      const b = pi.trials.find((t) => t.round === a.round && label(t) === label(a));
      for (const k of ["posts", "keys", "lookups", "effects", "outcome"]) assert.equal(a[k], b[k]);
    }
    summary.aligned = paired.trials.length;
  }
}
console.log(JSON.stringify(summary, null, 2));
