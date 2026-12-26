import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const [
  integrationRef = "a4462c03541340ba75b306f8bb59faa1cce585c0",
  outboxRef = "a6753a1167f72d9fa88765414428c418268a26f3",
  ...extra
] = process.argv.slice(2);
assert.equal(extra.length, 0, "用法 node run.mjs [integration-ref [outbox-ref]]");

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const require = createRequire(join(root, "package.json"));
const tsx = require.resolve("tsx/cli");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const commit = (ref) => git("rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`).trim();
const integration = commit(integrationRef);
const outbox = commit(outboxRef);
const running = execFileSync(
  "docker",
  ["container", "ls", "--filter", "name=^/rakazo-always-on-pg$", "--format", "{{.Names}}"],
  { encoding: "utf8" },
).trim();
assert.equal(running, "rakazo-always-on-pg", "需要已经运行的共享 PostgreSQL");
const source = (ref, path) => git("show", `${ref}:${path}`);
const migration = (ref, name) => source(ref, `packages/db/prisma/migrations/${name}/migration.sql`);
const helper = join(root, "docs/super-agent/always-on/plan/agents/pg.mjs");
const staging = mkdtempSync(join(tmpdir(), "rakazo-outbox-handoff-"));

try {
  symlinkSync(join(root, "packages/db/node_modules"), join(staging, "node_modules"), "dir");
  const probe = join(staging, "probe.mts");
  copyFileSync(new URL("./probe.mts", import.meta.url), probe);
  const files = {
    "leases.ts": source(integration, "packages/db/src/database/leases.ts"),
    "goal-job-key.ts": source(integration, "packages/adapter-kit/src/jobs/goal-job-key.ts"),
    "delivery-key.ts": source(integration, "packages/core/src/goals/delivery-key.ts"),
    "leases.sql":
      migration(integration, "20261224120000_leases") +
      migration(integration, "20261224130000_lease_fence_sequence"),
    "journal.sql": migration(integration, "20270313000000_goal_journal"),
    "outbox.sql": migration(outbox, "20270322000000_goal_outbox"),
  };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(staging, name), content);

  const result = spawnSync(
    process.execPath,
    [
      helper,
      "outbox-handoff-lab",
      "run",
      process.execPath,
      tsx,
      probe,
      helper,
      integration,
      outbox,
    ],
    { cwd: root, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} finally {
  rmSync(staging, { recursive: true, force: true });
}
