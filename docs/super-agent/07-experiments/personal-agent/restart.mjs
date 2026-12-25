import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { inspect } from "./ledger.mjs";

const root = import.meta.dirname;
const records = JSON.parse(readFileSync(`${root}/recording.json`));
const faults = ["kill-step", "kill-join", "kill-send"];
if (process.argv[2] === "child") {
  const fault = process.argv[3];
  assert(faults.includes(fault) && root.includes("/.tmp/sa-audit/personal-agent/run."));
  registerHooks({
    resolve(id, context, next) {
      if (id.startsWith("@mastra/") || id.includes("/@mastra/")) throw Error("Mastra disallowed");
      return next(id, context);
    },
  });
  const { trial } = await import("./pi-only.mjs");
  await trial({ dir: `${root}/restart-${fault}`, route: "D", fault, records });
  throw Error("missed kill");
}
export async function restart(pi) {
  const cases = [];
  for (const fault of faults) {
    const killed = spawnSync(
      process.execPath,
      [...process.execArgv, `${root}/restart.mjs`, "child", fault],
      { timeout: 150000, encoding: "utf8" },
    );
    assert.equal(killed.error, undefined);
    assert.equal(killed.signal, "SIGKILL", killed.stderr);
    const dir = `${root}/restart-${fault}`;
    const before = inspect(dir);
    assert.equal(before.state, fault === "kill-send" ? "sending" : "reading");
    assert.equal(before.effects, Number(fault === "kill-send"));
    assert.equal(before.facts.length, fault === "kill-step" ? 1 : 3);
    const repeat = (why = "ok") => pi({ dir, route: "D", records, fault: why });
    let intermediate = null;
    if (fault === "kill-send") {
      const uncertain = await repeat("no-lookup");
      assert.equal(uncertain.outcome.state, "uncertain");
      assert.equal(uncertain.outcome.requests, 1);
      assert.equal(uncertain.calls.length + uncertain.tools.length, 0);
      intermediate = uncertain.outcome.state;
    }
    const recovered = await repeat();
    const { outcome, tools, calls } = recovered;
    assert(!calls.some((c) => c.id === "three"));
    assert.equal(tools.length, fault === "kill-step" ? 2 : 0);
    assert(!tools.some((t) => before.facts.includes(t.key)));
    assert.equal(outcome.state, "complete");
    assert.equal(outcome.effects, 1);
    assert.equal(outcome.requests, 1);
    assert.equal(outcome.bytes, 210);
    const once = await repeat();
    assert.deepEqual(once.outcome, outcome);
    assert.equal(once.calls.length + once.tools.length, 0);
    cases.push({
      fault,
      signal: killed.signal,
      before,
      intermediate,
      modelCalls: calls.map((c) => c.id),
      newReads: tools.map((t) => t.key),
      outcome,
    });
  }
  return cases;
}
