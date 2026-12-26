import assert from "node:assert/strict";
import { routes } from "./controls.mjs";
import { inspect, open } from "./ledger.mjs";
import { mastraRead } from "./mastra-reader.mjs";
import { elapsed, engine, now } from "./model.mjs";
import { piRead } from "./pi-reader.mjs";
import { propose } from "./proposal.mjs";
import { goal, lab, sources, validatePlan } from "./task.mjs";
import { observer } from "./visible.mjs";

const { collect } = await import(`${lab}/assistant/branch.mjs`);

export async function trial({ dir, route, mlx, records, fault = "ok" }) {
  const ledger = open(dir);
  const calls = [];
  const branches = [];
  const tools = [];
  const t0 = now();
  const client = observer(t0);
  const query = engine(mlx, records, calls, t0);
  const read = route === "A" ? mastraRead : piRead;
  const retryable = Error("lost branch B before commit");
  let dropped = false;
  async function work(key, signal = AbortSignal.timeout(90000)) {
    if (ledger.load(key)) {
      ledger.record(`reuse:${key}`);
      return true;
    }
    const { epoch, state } = ledger.state();
    if (state !== "reading") return false;
    const attempt = { key, start: elapsed(t0) };
    branches.push(attempt);
    const result = await read(
      key,
      query,
      async (args, toolSignal) => {
        toolSignal?.throwIfAborted();
        assert.equal(args.source, key);
        const tool = { key, start: elapsed(t0) };
        tools.push(tool);
        ledger.record(`read:${key}`);
        const { date, update } = await collect({ dir, source: args.source, allowed: [key] });
        tool.end = elapsed(t0);
        return { date, update };
      },
      signal,
    );
    attempt.sdk = result.sdk;
    attempt.id = result.id;
    attempt.end = elapsed(t0);
    const original = sources.find((item) => item.source === key);
    assert.deepEqual(result.fact, { date: original.date, update: original.update });
    const row = { source: key, company: original.company, ...result.fact };
    if (key === "B" && ["retry", "missing"].includes(fault)) {
      if (!dropped) {
        ledger.record("drop:B");
        dropped = true;
        throw retryable;
      }
      if (fault === "missing") {
        ledger.record("missing:B");
        return false;
      }
    }
    if (key === "B" && fault === "cancel") ledger.cancel();
    if (!ledger.accept(key, row, epoch)) return false;
    if (fault === "kill-step") process.kill(process.pid, "SIGKILL");
    if (fault === "duplicate") assert.equal(ledger.accept(key, row, epoch), 0);
    const saved = ledger.load(key);
    client.publish(`${saved.company} · ${saved.date} · ${saved.update}\n`);
    return true;
  }
  ledger.start();
  const prior = ledger.state();
  if (prior.state === "reading") {
    const plan = prior.plan
      ? validatePlan(prior.plan)
      : ledger.savePlan(validatePlan(await propose(query, goal)));
    const keys = plan.sources;
    client.publish(`正在核对 ${keys.length} 份资料。\n`);
    const complete = await routes[route]({
      keys,
      query,
      work,
      ledger,
      retryable,
      killPaused: fault === "kill-paused",
    });
    if (ledger.state().state === "reading") assert.equal(complete, keys.every(ledger.load));
    if (fault === "kill-join") process.kill(process.pid, "SIGKILL");
    const epoch = route === "handoff" ? ledger.state().epoch : prior.epoch;
    ledger.finish(keys, epoch, fault);
    if (fault === "duplicate") ledger.finish(keys, epoch, fault);
  } else if (["sending", "uncertain"].includes(prior.state)) {
    ledger.reconcile(fault !== "no-lookup");
  }
  const terminal = ledger.state().state;
  client.publish(
    {
      complete: "报告已送达。",
      partial: "缺少资料。",
      canceled: "已取消。",
      uncertain: "待核对收件。",
    }[terminal],
  );
  const seen = await client.end(terminal);
  ledger.close();
  const outcome = inspect(dir);
  const total = elapsed(t0);
  return { route, fault, total, seen, calls, branches, tools, outcome };
}
