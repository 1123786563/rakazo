import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { hash } from "./plan.mjs";

// Existing transaction entry points can move early only on these reviewed source revisions.
const existingTransactions = {
  C25: ["packages/db/src/threads/thread-ask.ts", "goal-answer-legacy", ["C23", "A10", "A16"]],
  B15: ["packages/adapters/src/runs/assembly/run-routines.ts", "goal-routine", ["B10", "B08"]],
  D24: ["apps/api/src/routes/devices.ts", "goal-device", ["D23", "A10", "A15"]],
};

// Original dependencies and card hashes still govern integration and acceptance.

export function preparation(plan, c) {
  const entry = plan.preparations.get(c.id);
  if (!entry || c.regression || c.extension) return;
  const { needs, scope, kind } = entry;
  const postgresModule = kind === "postgres-module";
  const receipt = kind === "receipt";
  const attempt = kind === "attempt";
  if (Boolean(c.existingTest) !== receipt) return;
  if (Boolean(c.pg) !== (kind === "migration" || postgresModule || attempt)) return;
  if (!needs.every((key) => plan.ancestors.get(c.id).has(key))) return;
  const transaction = postgresModule && existingTransactions[c.id];
  const selected = receipt || attempt || transaction ? c.scope : c.scope.filter((s) => s.add);
  if (transaction) {
    const [file, suite, inputs] = transaction;
    if (
      selected.length !== 1 ||
      selected[0].add ||
      selected[0].file !== file ||
      c.test !== file.replace(/[^/]+[.]ts$/, suite + ".postgres.test.ts") ||
      !inputs.every((key) => needs.includes(key))
    )
      return;
  } else if (attempt) {
    if (
      c.id !== "C14" ||
      selected.length !== 1 ||
      selected[0].add ||
      selected[0].file !== "packages/adapters/src/runs/lifecycle/run-attempt.ts" ||
      c.test !== "packages/adapters/src/runs/lifecycle/goal-attempt.postgres.test.ts"
    )
      return;
  } else if (receipt) {
    if (c.id !== "D18" && c.id !== "B24") return;
    const file =
      c.id === "D18"
        ? "packages/adapters/src/approvals/approval-effect.ts"
        : "packages/adapters/src/messaging/messaging-delivery-status.ts";
    if (
      c.path !== file ||
      selected.length !== 1 ||
      selected[0].add ||
      selected[0].file !== file ||
      c.test !== file.replace(/\.ts$/, ".test.ts")
    )
      return;
  } else if (kind === "migration") {
    if (
      selected.length !== 1 ||
      !/^packages\/db\/prisma\/migrations\/[0-9]+_goal_[a-z_]+\/migration\.sql$/.test(
        selected[0].file,
      ) ||
      !c.test.endsWith(".postgres.test.ts")
    )
      return;
  } else if (kind === "module" || postgresModule) {
    const module = postgresModule
      ? c.test.replace(/\.postgres\.test\.ts$/, ".ts")
      : c.test.replace(/\.test\.(tsx?)$/, ".$1");
    if (selected.length !== 1 || selected[0].file !== module) return;
  } else if (
    selected.length !== c.scope.length ||
    !c.files.every((file) => file.startsWith("packages/"))
  )
    return;
  const files = [...selected.map((s) => s.file), c.test];
  if (attempt) {
    const [implementation, test] = files;
    const successor = plan.map.get("C32");
    if (
      !isDeepStrictEqual(c.files, files) ||
      successor?.id !== "C32" ||
      successor.regression !== test ||
      !successor.files.includes(test) ||
      !successor.scope.some((entry) => entry.file === implementation && !entry.add) ||
      !successor.files.includes(implementation) ||
      !plan.ancestors.get(successor.id)?.has(c.id) ||
      !files.every((file) => {
        const writers = plan.writes.get(file);
        return writers?.length === 2 && writers.includes(c.id) && writers.includes(successor.id);
      })
    )
      return;
  } else if (
    !files.every((file) => {
      const writers = plan.writes.get(file);
      if (transaction && file !== c.test) {
        return (
          writers?.includes(c.id) &&
          writers.every(
            (key) => key === c.id || needs.includes(key) || plan.ancestors.get(key)?.has(c.id),
          )
        );
      }
      if (postgresModule || receipt) return writers?.length === 1 && writers[0] === c.id;
      return writers?.every((key) => key === c.id || plan.ancestors.get(key).has(c.id));
    })
  )
    return;
  return { needs: c.entry ? [...needs, c.entry] : needs, scope, files };
}

export const preparationHash = (slice) => slice && hash(JSON.stringify(slice));

// Older claims pin only the input commits. New ones also pin the files and scope.
export function activePreparation(plan, card, row) {
  const slice = preparation(plan, card);
  if (!slice) return;
  if (row.preparationHash && row.preparationHash !== preparationHash(slice)) {
    // Before the export was declared, the two active slices started on that
    // exact export commit. No other old scope or file set is transferable.
    if (
      !card.entry ||
      row.inputs?.[card.entry] !== row.base ||
      row.preparationHash !== preparationHash({ ...slice, needs: slice.needs.slice(0, -1) })
    )
      return;
  }
  if (row.inputs && !isDeepStrictEqual(Object.keys(row.inputs), slice.needs)) return;
  return slice;
}

// Every command that reads or validates a patch must agree on the exact same file set.
export function workCard(plan, card, row) {
  if (!row.preparing) {
    // A retry after rejection may be a full claim even without a reviewed slice.
    const subset = preparation(plan, card);
    if (!row.preparedHead && (!subset || subset.files.length === card.files.length)) return card;
    return { ...card, required: card.scope.map((s) => s.file) };
  }
  const slice = activePreparation(plan, card, row);
  if (!slice) throw Error(card.id + " 预做范围已失效");
  const { companionSuites, ...primary } = card;
  const companions = companionSuites?.filter(({ test }) => slice.files.includes(test));
  return {
    ...primary,
    files: slice.files,
    scope: card.scope.filter((s) => slice.files.includes(s.file)),
    ...(companions?.length ? { companionSuites: companions } : {}),
  };
}

export function preparationInputs(plan, card) {
  const slice = preparation(plan, card);
  if (!slice) throw Error(card.id + " 未开放独立预做");
  return slice.needs;
}

export function preparationAncestors(plan, card) {
  return new Set(preparationInputs(plan, card).flatMap((key) => [key, ...plan.ancestors.get(key)]));
}

export function verifyPlanUnchanged(plan, refreshed, card, preparing) {
  const message = "测试期间本卡或前置已变 ";
  const refreshedCard = refreshed.map.get(card.id);
  assert(refreshedCard, message + card.id);
  const dependencies = (view, entry) =>
    preparing ? preparationAncestors(view, entry) : view.ancestors.get(entry.id);
  const frozen = dependencies(plan, card);
  assert.deepEqual(dependencies(refreshed, refreshedCard), frozen, message + card.id);
  for (const key of [card.id, ...frozen]) {
    const current = refreshed.map.get(key);
    assert(current && hash(current.text) === hash(plan.map.get(key).text), message + key);
  }
}
