import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { routes } from "./controls.mjs";
import { inspect, open } from "./ledger.mjs";
import { engine, now } from "./model.mjs";
import { propose } from "./proposal.mjs";
import { goals, readCall, validatePlan } from "./task.mjs";
import { trial } from "./trial.mjs";

const here = import.meta.dirname;
const batch = process.argv[2];
assert(["1", "2"].includes(batch));
const records = JSON.parse(readFileSync(`${here}/recording.json`));
const write = (row) => appendFileSync(`${here}/faults${batch}.jsonl`, `${JSON.stringify(row)}\n`);
const destination = (suffix) => `${here}/case-${batch}-${suffix}`;
const variants = Object.keys(routes);
if (batch === "2") variants.reverse();

function facts(row) {
  const { calls, tools, outcome, branches } = row;
  const count = (field) => calls.reduce((sum, item) => sum + item[field], 0);
  return {
    queries: calls.map((x) => x.id),
    input: count("input"),
    output: count("output"),
    readers: branches.map((x) => x.sdk),
    tools: tools.map((x) => x.key),
    visible: row.seen.map((x) => x.text),
    outcome,
  };
}

for (const route of variants) {
  for (const fault of ["ok", "retry", "missing", "duplicate", "cancel", "late-cancel"]) {
    const dir = destination(`${route}-${fault}`);
    const result = facts(await trial({ dir, route, records, fault }));
    const { outcome, tools, readers, visible } = result;
    const state =
      { missing: "partial", cancel: "canceled", "late-cancel": "canceled" }[fault] ?? "complete";
    assert.equal(outcome.state, state);
    assert.equal(visible.includes("报告已送达。"), state === "complete");
    const delivered = Number(state === "complete" || fault === "late-cancel");
    assert.equal(outcome.requests, delivered);
    assert.equal(outcome.effects, delivered);
    assert.equal(Boolean(outcome.receipt), Boolean(delivered));
    assert.equal(outcome.bytes, delivered * 210);
    assert(readers.every((v) => v === (route === "A" ? "Mastra" : "Pi")));
    if (["retry", "missing"].includes(fault)) {
      assert.equal(tools.toSorted().join(""), "ABBC");
      assert(outcome.audit.includes("drop:B"));
    } else if (fault !== "cancel") {
      assert.equal(tools.toSorted().join(""), "ABC");
    }
    if (fault === "missing") assert.deepEqual(outcome.facts, ["A", "C"]);
    if (fault === "cancel") {
      assert(!outcome.facts.includes("B"));
      assert(outcome.audit.includes("skip:B") && outcome.audit.includes("blocked"));
    }
    if (fault === "duplicate") {
      assert.equal(outcome.audit.filter((x) => x.startsWith("skip:")).length, 3);
      assert(outcome.audit.includes("blocked"));
      const again = await trial({ dir, records, route });
      assert.equal(again.calls.length + again.tools.length, 0);
      assert.deepEqual(again.outcome, outcome);
    }
    write({ route, fault, ...result });
  }
  console.log("checked", batch, route);
}

// A clean process owns each half of every simulated crash. The reader did not own the killed run.
for (const route of ["A", "B", "C", "durable"]) {
  for (const fault of route === "durable"
    ? ["kill-paused"]
    : ["kill-step", "kill-join", "kill-send"]) {
    const dir = destination(`${route}-${fault}`);
    const killed = spawnSync(
      process.execPath,
      [...process.execArgv, `${here}/crash.mjs`, dir, route, fault],
      {
        timeout: 120000,
        encoding: "utf8",
      },
    );
    assert.equal(killed.error, undefined);
    assert.equal(killed.signal, "SIGKILL", killed.stderr);
    const before = inspect(dir);
    assert.equal(before.state, fault === "kill-send" ? "sending" : "reading");
    assert.equal(before.effects, Number(fault === "kill-send"));
    if (fault === "kill-paused") assert.equal(before.snapshots.status, "suspended");
    if (fault === "kill-join") {
      assert.equal(before.facts.length, 3);
      assert.equal(before.bytes, 0);
      if (route !== "C") assert.equal(before.snapshots.status, "success");
    }
    if (fault === "kill-step") {
      assert.equal(before.facts.length, 1);
      if (route !== "C") assert.equal(before.snapshots.status, "running");
    }
    const unknown =
      fault === "kill-send"
        ? facts(await trial({ dir, route, records, fault: "no-lookup" }))
        : null;
    if (unknown) {
      assert.equal(unknown.outcome.state, "uncertain");
      assert.equal(unknown.outcome.requests, 1);
      assert.equal(unknown.queries.length + unknown.tools.length, 0);
      assert(!unknown.outcome.receipt);
    }
    const after = facts(await trial({ dir, route, records }));
    assert.equal(after.outcome.state, "complete");
    assert.equal(after.outcome.requests, 1);
    assert.equal(after.outcome.effects, 1);
    assert(!after.queries.includes("three"));
    assert(!after.tools.some((key) => before.facts.includes(key)));
    assert.equal(after.tools.length, fault === "kill-step" ? 2 : 0);
    if (fault === "kill-step" && route !== "C") assert(after.outcome.audit.includes("restart"));
    const repeated = await trial({ dir, route, records });
    assert.deepEqual(repeated.outcome, after.outcome);
    assert.equal(repeated.calls.length + repeated.tools.length, 0);
    write({
      route,
      fault,
      signal: killed.signal,
      before,
      unknown,
      after,
      replayState: repeated.outcome.state,
    });
    console.log("recovered", batch, route, fault);
  }
}

const dir = destination("content-conflict");
const { outcome } = await trial({ dir, route: "C", records });
const ledger = open(dir);
assert.equal(ledger.receive(outcome.hash).receipt, outcome.receipt);
assert.throws(() => ledger.receive("different"), /content conflict/);
ledger.close();
const observed = inspect(dir);
assert.deepEqual([observed.requests, observed.effects], [3, 1]);
write({ fault: "content-conflict", observed });

const query = engine(null, records, [], now());
const rejected = [];
for (const [id, scope] of [
  ["missing", []],
  ["unavailable", ["A", "D"]],
  ["revised", ["A", "B", "C"]],
]) {
  const candidate = await propose(
    query,
    goals.find((g) => g.id === id),
  );
  assert.throws(() => validatePlan(candidate, scope));
  rejected.push({ id, candidate, scope });
}
assert.throws(() => readCall(records["read-A"].text, "B"), /wrong branch/);
write({ fault: "scope", rejected, crossBranchBlocked: true });

const { negatives } = await import("./negatives.mjs");
write({ fault: "bridge", ...(await negatives()) });

const revised = validatePlan(records.revised.text, ["B", "C"]);
const { collect } = await import(
  `${process.cwd()}/docs/super-agent/07-experiments/assistant/branch.mjs`
);
const { piRead } = await import("./pi-reader.mjs");
for (const route of ["B", "C"]) {
  const dir = destination(`revised-${route}`);
  const ledger = open(dir);
  ledger.start();
  const reads = [];
  const work = async (key, signal = AbortSignal.timeout(30000)) => {
    const result = await piRead(
      key,
      query,
      async ({ source }) => {
        const { date, update } = await collect({ dir, source, allowed: revised.sources });
        reads.push(source);
        return { date, update };
      },
      signal,
    );
    return Boolean(ledger.accept(key, result.fact, ledger.state().epoch));
  };
  assert(await routes[route]({ keys: revised.sources, ledger, work }));
  assert.deepEqual(reads.toSorted(), ["B", "C"]);
  ledger.close();
  const observed = inspect(dir);
  assert.equal(observed.effects, 0);
  write({ route, fault: "revised", reads, observed });
}
