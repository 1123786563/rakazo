import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

// 仅把旧实验的 zod 导入指向工作区。首版不读对照实验的依赖目录。
const root = resolve(import.meta.dirname, "../../../..");
assert.equal(process.cwd(), root);
const zod = createRequire(join(root, "packages/contracts/package.json")).resolve("zod");
const lab = new URL("../alternatives/", import.meta.url).href;
const { forbidSdk } = await import("./guard.mjs");
const attempts = forbidSdk();
registerHooks({
  resolve(id, context, next) {
    if (id === "zod" && context.parentURL?.startsWith(lab))
      return { url: pathToFileURL(zod).href, shortCircuit: true };
    return next(id, context);
  },
});
const { propose } = await import("../personal-agent/pi-plan.mjs");
const { piRead } = await import("../alternatives/pi-reader.mjs");
const { goal, sources, validatePlan, expected, digest } = await import("../alternatives/task.mjs");
const { local, engine, now } = await import("../alternatives/model.mjs");
const { open, inspect } = await import("../alternatives/ledger.mjs");
const { dag } = await import("../alternatives/dag.mjs");
const { collect } = await import("../assistant/branch.mjs");
const { fromSources } = await import("../handoff/partition/assign.mjs");
const { customEvent } = await import("../../05-contracts/interfaces.ts");
const records = JSON.parse(readFileSync(new URL("evidence/recording.json", lab)));
const live = process.argv.includes("--live");
const model = live ? await local(resolve(".tmp/sa-audit/open/Qwen3-4B-Instruct-2507-4bit")) : null;
const dir = mkdtempSync(join(tmpdir(), "rakazo-native-"));
const ids = sources.map((r) => r.source);
const calls = [];
const tools = [];
const progress = [];
const query = engine(model, records, calls, now());
const retryable = Error("fixture failure before committing B");
const ledger = open(dir);
let concurrent = 0,
  peak = 0,
  retries = 0;
try {
  ledger.start();
  const { epoch } = ledger.state();
  const plan = ledger.savePlan(validatePlan(await propose(query, goal), ids));
  const groups = fromSources({ files: plan.sources, output: "report" }, ids, ids);
  assert.deepEqual(groups, [["A", "C"], ["B"]]);
  const byName = new Map(groups.map((g) => [g[0], g]));
  const ready = await dag({
    keys: [...byName.keys()],
    ledger: { record: ledger.record, load: (k) => byName.get(k).every(ledger.load) },
    retryable,
    async work(name) {
      peak = Math.max(peak, ++concurrent);
      try {
        for (const key of byName.get(name)) {
          if (ledger.load(key)) continue;
          const row = sources.find((r) => r.source === key);
          const result = await piRead(
            key,
            query,
            async ({ source }) => {
              assert.equal(source, key);
              tools.push(source);
              const { date, update } = await collect({ dir, source, allowed: [key] });
              return { date, update };
            },
            AbortSignal.timeout(90000),
          );
          assert.equal(result.sdk, "Pi");
          assert.deepEqual(result.fact, { date: row.date, update: row.update });
          if (key === "B" && retries === 0) {
            retries++;
            throw retryable;
          }
          assert.equal(ledger.accept(key, row, epoch), 1);
          const completed = progress.length + 1;
          progress.push(
            customEvent.parse({
              type: "CUSTOM",
              name: "rakazo.goal",
              metadata: {
                scope: "thread",
                runId: "parent",
                eventId: "e" + completed,
                seq: String(completed),
              },
              value: { kind: "progress", label: "核对资料", completed, total: ids.length },
            }),
          );
        }
        return true;
      } finally {
        concurrent--;
      }
    },
  });
  assert(ready);
  assert.equal(peak, 2);
  assert.deepEqual(tools.toSorted(), ["A", "B", "B", "C"]);
  assert.deepEqual(
    progress.map((e) => e.value.completed),
    [1, 2, 3],
  );
  ledger.finish(ids, epoch, "ok");
  ledger.finish(ids, epoch, "ok");
  const summary = inspect(dir);
  assert.equal(summary.hash, digest(expected));
  assert.equal(summary.state, "complete");
  assert.equal(summary.requests, 1);
  assert.equal(summary.effects, 1);
  assert(!summary.snapshots);
  assert.equal(calls.length, 9);
  assert.equal(attempts(), 0);
  console.log(
    JSON.stringify(
      {
        mode: live ? "mlx" : "recorded-model",
        runtime: "Pi",
        orchestration: "Rakazo prototype",
        sdkResolutions: attempts(),
        plan: plan.sources,
        groups,
        peak,
        retries,
        toolReads: tools.toSorted(),
        modelCalls: calls.length,
        completed: progress.map((e) => e.value.completed),
        sha256: summary.hash,
        bytes: summary.bytes,
        requests: summary.requests,
        effects: summary.effects,
        state: summary.state,
        production: "NOT_VERIFIED",
      },
      null,
      2,
    ),
  );
} finally {
  ledger.close();
  await model?.close();
  rmSync(dir, { recursive: true, force: true });
}
