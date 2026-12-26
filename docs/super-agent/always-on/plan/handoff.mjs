import assert from "node:assert/strict";
import { readdirSync, readFileSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";
import { developmentHead, next } from "./ledger.mjs";
import { activePreparation, preparation } from "./parallel.mjs";
import { dir, hash, taskName } from "./plan.mjs";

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
    const implement = action === "implement" && !stale;
    const review = action === "dispatch-review" && row.owner === actor && !stale;
    items.push({
      id: card.id,
      number: taskName(card),
      ...(implement || review
        ? {
            delegate: {
              mode: "async",
              target: {
                providerInstanceId: "claudeAgent",
                driverKind: "claudeAgent",
                model: "claude-opus-5-5",
                options: { fastMode: false, ultracode: false, effort: "medium" },
              },
              ...(review ? { role: "review" } : {}),
            },
          }
        : {}),
      ...(implement
        ? {
            swarm: {
              parallelism: "max",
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

// Unlike the JSON scopes, imported modules remain cached for the life of the CLI.
export function trackProgram(folder = dir) {
  const stamp = () =>
    hash(
      JSON.stringify(
        readdirSync(folder)
          .filter((name) => name.endsWith(".mjs"))
          .sort()
          .map((name) => [name, hash(readFileSync(join(folder, name)))]),
      ),
    );
  const initial = stamp();
  return () => stamp() !== initial;
}

export function restartProgram() {
  assert(typeof process.execve === "function", "编排已更新，请在原工作树重跑当前命令");
  process.execve(
    process.execPath,
    [process.execPath, ...process.execArgv, ...process.argv.slice(1)],
    process.env,
  );
}

// Include changes made while the OS is still activating the directory watches.
export async function waitForChange(location, read, token, seconds, planDir = dir, outdated) {
  assert(
    /^[a-f0-9]{64}$/.test(token) &&
      (seconds === undefined || (Number.isInteger(seconds) && seconds >= 1 && seconds <= 3600)),
    "用法 wait 人员 handoff返回的token 秒数(1至3600)",
  );
  const watchers = [];
  let timer, flush;
  try {
    return await new Promise((resolve, reject) => {
      const refresh = (timeout = false) => {
        try {
          if (outdated?.()) return resolve({ reload: true });
          const value = read();
          const changed = value.token !== token;
          if (changed || timeout) resolve({ changed, ...value });
        } catch (error) {
          reject(error);
        }
      };
      const scheduleRefresh = () => {
        flush ??= setTimeout(() => {
          flush = undefined;
          refresh();
        }, 30);
      };
      const listen = (folder, relevant) => {
        const watcher = watch(folder, (_, entry) => {
          if (!entry || relevant(entry)) scheduleRefresh();
        });
        watchers.push(watcher);
        watcher.on("error", reject);
      };
      listen(dirname(location), (name) => name.startsWith(basename(location)));
      listen(
        planDir,
        (name) => name === "preparations.json" || (outdated && name.endsWith(".mjs")),
      );
      listen(join(planDir, "specs"), (name) => name.endsWith(".json"));
      if (seconds !== undefined) timer = setTimeout(() => refresh(true), seconds * 1000);
      scheduleRefresh();
    });
  } finally {
    for (const watcher of watchers) watcher.close();
    clearTimeout(timer);
    clearTimeout(flush);
  }
}
