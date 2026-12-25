import assert from "node:assert/strict";
import { watch } from "node:fs";
import { basename, dirname } from "node:path";
import { developmentHead, next } from "./ledger.mjs";
import { activePreparation, preparation } from "./parallel.mjs";
import { hash, taskName } from "./plan.mjs";

export function handoff({ plan, state, members }, actor) {
  const queue = next(plan, state, actor, members);
  const items = [];
  for (const card of plan.order) {
    const row = state.get(card.id);
    if (!row || (row.owner !== actor && row.reviewer !== actor)) continue;
    if (
      row.status === "accepted" ||
      row.op === "release" ||
      (row.status === "ready" && row.owner !== actor)
    )
      continue;
    const action = row.prepared
      ? queue.ready.includes(card.id)
        ? "integrate"
        : "await-integration"
      : row.local
        ? "await-ci"
        : row.status === "review"
          ? row.fallback
            ? "dispatch-review"
            : row.reviewer === actor
              ? "review"
              : "await-review"
          : row.status === "blocked"
            ? "blocked"
            : row.status === "ready"
              ? "reclaim"
              : "implement";
    if (action === "implement" && row.owner !== actor) continue;
    const slice = row.preparing ? activePreparation(plan, card, row) : undefined;
    const stale = row.preparing && !slice;
    items.push({
      id: card.id,
      number: taskName(card),
      ...(action === "implement" && !stale
        ? {
            swarm: {
              skill: "$swarm",
              files: slice?.files ?? card.files,
              ...(slice ? { scope: slice.scope } : {}),
              inputs: row.inputs,
            },
          }
        : {}),
      action: stale ? "refresh-plan" : action,
      rev: row.rev,
      owner: row.owner,
      reviewer: row.reviewer,
      base: row.base,
      ...(row.checkout ? { branch: row.checkout.branch, start: row.checkout.start } : {}),
      head: row.prepared?.head ?? row.local?.head ?? row.proof?.head,
      ...(row.preparing ? { preparing: true } : {}),
      ...(row.preparedHead ? { preparedHead: row.preparedHead, preparedBy: row.preparedBy } : {}),
      note: row.note,
      passed: row.run?.passed,
      at: row.at,
    });
  }
  const prerequisite = (key) => ({ id: key, head: developmentHead(state.get(key)) });
  const parallel = {
    suggested: queue.parallel.suggested,
    ready: queue.parallel.ready.map((id) => {
      const card = plan.map.get(id);
      const slice = preparation(plan, card);
      return {
        id,
        rev: state.get(id)?.rev ?? 0,
        scope: slice.scope,
        files: slice.files,
        prerequisites: slice.needs.map(prerequisite),
        integration: card.deps,
      };
    }),
  };
  const ready = queue.ready.map((id) => ({
    id,
    rev: state.get(id)?.rev ?? 0,
    ...(state.get(id)?.prepared
      ? { preparedHead: state.get(id).prepared.head, preparedBy: state.get(id).owner }
      : {}),
    prerequisites: plan.map.get(id).deps.map(prerequisite),
  }));
  const depends = queue.requires.map((id) => {
    const row = state.get(id);
    return {
      id,
      owner: row?.owner,
      reviewer: row?.reviewer,
      status: row?.local ? "await-ci" : (row?.status ?? "unclaimed"),
    };
  });
  const result = {
    actor,
    check: queue.check.toSorted(),
    pendingCI: queue.pendingCI.toSorted(),
    items,
    suggested: queue.suggested,
    continuation: queue.continuation,
    ready,
    parallel,
    depends,
  };
  return { ...result, token: hash(JSON.stringify(result)) };
}

// Register before reading. A commit between the caller's snapshot and this watch is visible immediately.
export async function waitForChange(location, read, token, seconds) {
  assert(
    /^[a-f0-9]{64}$/.test(token) &&
      (seconds === undefined || (Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600)),
    "用法 wait 人员 handoff返回的token 秒数(1至3600)",
  );
  let watcher, timer, flush;
  try {
    return await new Promise((resolve, reject) => {
      const refresh = (timeout = false) => {
        try {
          const value = read();
          const changed = value.token !== token;
          if (changed || timeout) resolve({ changed, ...value });
        } catch (error) {
          reject(error);
        }
      };
      watcher = watch(dirname(location), (_, entry) => {
        if (entry && !entry.startsWith(basename(location))) return;
        if (!flush)
          flush = setTimeout(() => {
            flush = undefined;
            refresh();
          }, 30);
      });
      watcher.on("error", reject);
      if (seconds !== undefined) timer = setTimeout(() => refresh(true), seconds * 1000);
      refresh();
    });
  } finally {
    watcher?.close();
    clearTimeout(timer);
    clearTimeout(flush);
  }
}
