// Keep the historical 234-card manifest intact. Only an explicit, independently
// checked registration may bridge a candidate to its published native identity.
import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import {
  publishedBook as book,
  effective,
  inspect,
  manifest,
  registered,
  snapshot,
  sources,
} from "../../docs/super-agent/08-planning/agents/handoff.mjs";
import { extend, loadPlan, root } from "../../docs/super-agent/always-on/plan/plan.mjs";

export { registered };

import { pins } from "./registrations.mjs";

// Reproduce the 234-card planning graph only after checking *all* later
// registrations. Only this historical simulation excludes those additions.
export function replayBase(plan = sources()) {
  registered(plan, null);
  return extend(
    loadPlan(),
    plan.cards.filter((c) => c.extension && !pins[c.id]).map((c) => c.spec),
  );
}

if (import.meta.main && process.argv[2] === "--baseline") {
  console.log(JSON.stringify(manifest(effective(replayBase()))));
} else if (import.meta.main && process.argv[2] === "--manifest") {
  const plan = sources();
  replayBase(plan);
  console.log(JSON.stringify(manifest(effective(plan))));
} else if (import.meta.main) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const head = git("rev-parse", "refs/heads/always-on/integration");
  const file = join(
    git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    "always-on-plan.sqlite",
  );
  const log = snapshot(file),
    plan = sources();
  const contains = (a, b) =>
    spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: root, stdio: "ignore" })
      .status === 0;
  const base = { head, at: 1000 * Number(git("show", "-s", "--format=%ct", head)) };
  const legacy = inspect(plan, book.imports, log, base, contains, book.tasks);
  const result = inspect(plan, registered(plan, log), log, base, contains, book.tasks);
  const delta = Object.values(pins).length;
  console.log(JSON.stringify({ historical: legacy.status, registrations: delta, ...result }));
  if (!["WAITING", "READY"].includes(result.status)) process.exitCode = 2;
}
