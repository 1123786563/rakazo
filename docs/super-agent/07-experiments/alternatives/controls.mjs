import assert from "node:assert/strict";
import { dag } from "./dag.mjs";
import { propose } from "./proposal.mjs";
import { choice } from "./task.mjs";
import { workflow } from "./workflow.mjs";

async function supervisor({ keys, query, work, ledger, retryable }) {
  const pending = [...keys];
  let retry = null;
  for (let i = 0; i <= keys.length * 2; i++) {
    const next = (await propose(query, choice(pending, retry))).trim();
    ledger.record(`choose:${next}`);
    if (next === "DONE") {
      assert.equal(pending.length, 0);
      return keys.every(ledger.load);
    }
    assert(pending.includes(next));
    try {
      await work(next);
      pending.splice(pending.indexOf(next), 1);
      retry = null;
    } catch (err) {
      if (err !== retryable || retry === next) throw err;
      retry = next;
    }
    if (ledger.state().state === "canceled") return false;
  }
  throw Error("supervisor limit");
}

async function sequence({ keys, work, ledger, retryable }, handoff) {
  let owner = "parent";
  for (const key of keys) {
    if (handoff) {
      const { epoch } = ledger.state();
      assert.equal(ledger.move(owner, key, epoch), 1);
      assert.equal(ledger.move(owner, key, epoch), 0);
      owner = key;
    }
    try {
      await work(key);
    } catch (err) {
      if (err !== retryable) throw err;
      await work(key);
    }
    if (ledger.state().state === "canceled") return false;
  }
  if (handoff) assert.equal(ledger.move(owner, "parent", ledger.state().epoch), 1);
  return keys.every(ledger.load);
}

export const routes = {
  A: workflow,
  B: workflow,
  C: dag,
  supervisor,
  planner: (env) => sequence(env, false),
  handoff: (env) => sequence(env, true),
  dag,
  durable: (env) => workflow({ ...env, durable: true }),
  hybrid: workflow,
};
