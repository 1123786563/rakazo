import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { repo } from "./postgres.mjs";

const commit = "17d7b1c8b893d503d46bd6ac84395746c131b243";
const folder = mkdtempSync(join(repo, ".tmp", "always-on-compare-"));
const copy = join(folder, "fixture");
const lab = "docs/super-agent/always-on/lab";
const registry = "packages/db/src/database/row-security.ts";
const delta = [
  "packages/db/prisma/schema.prisma",
  "packages/db/prisma/migrations/20270104150000_agent_plan/migration.sql",
  "packages/contracts/src/index.ts",
  "packages/contracts/src/threads/super-agent/commands.ts",
  "packages/adapters/src/providers/integration/open-connector/descriptor.ts",
  "packages/adapters/src/runs/turn/super-agent/model.ts",
  "packages/adapters/src/tasks/super-agent/fixtures.ts",
];
const hash = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const added = ["AgentPlan", "AgentStep", "AgentInbox", "AgentDelivery"];

function prepare() {
  mkdirSync(copy);
  const archive = join(folder, "base.tar");
  execFileSync(
    "git",
    [
      "archive",
      "-o",
      archive,
      commit,
      "packages",
      "apps/api",
      "infra/sandboxes/supervisor",
      "scripts",
      "package.json",
      "vitest.config.ts",
      "vitest.processes.json",
      "lingui.config.ts",
      "tsconfig.base.json",
      "pnpm-workspace.yaml",
      "docs",
      "CHANGELOG.md",
      "README.md",
    ],
    { cwd: repo },
  );
  execFileSync("tar", ["-xf", archive, "-C", copy]);
  rmSync(archive);
  symlinkSync(join(repo, "node_modules"), join(copy, "node_modules"), "dir");
  for (const pkg of [
    "apps/api",
    "infra/sandboxes/supervisor",
    ...readdirSync(join(copy, "packages")).map((name) => join("packages", name)),
  ]) {
    const modules = join(pkg, "node_modules");
    if (!existsSync(join(repo, modules))) continue;
    mkdirSync(join(copy, modules, "@rakazo"), { recursive: true });
    for (const name of readdirSync(join(repo, modules))) {
      if (name.startsWith(".")) continue;
      if (name === "@rakazo") {
        for (const workspace of readdirSync(join(repo, modules, name))) {
          const source = realpathSync(join(repo, modules, name, workspace));
          const target = join(copy, relative(repo, source));
          assert(target.startsWith(`${copy}/`) && existsSync(target), workspace);
          symlinkSync(target, join(copy, modules, name, workspace), "dir");
        }
      } else symlinkSync(join(repo, modules, name), join(copy, modules, name), "dir");
    }
  }
  cpSync(fileURLToPath(new URL("./", import.meta.url)), join(copy, lab), { recursive: true });
}
function overlay(files) {
  const hashes = {};
  for (const file of files) {
    const source = join(repo, file);
    const target = join(copy, file);
    mkdirSync(join(target, ".."), { recursive: true });
    copyFileSync(source, target);
    hashes[file] = hash(target);
  }
  return hashes;
}
async function check(variant) {
  const load = (file) => import(pathToFileURL(join(copy, lab, file)));
  const { isolated } = await load("postgres.mjs");
  const { install } = await load("role.mjs");
  const { runRegression } = await load("regression.mjs");
  return isolated(async (h) => {
    if (variant !== "mixed") h.cli("prisma", ["generate"]);
    const { results, failures } = runRegression(await install(h));
    return {
      variant,
      environment: h.environment,
      registry: hash(join(copy, registry)),
      results,
      failures,
    };
  });
}

try {
  console.error("Output", relative(repo, folder));
  prepare();
  const variants = [];
  const execute = async (name) => {
    const result = await check(name);
    console.error(name, result.results.passed, result.results.failed);
    variants.push(result);
    writeFileSync(join(folder, `${name}.json`), `${JSON.stringify(result, null, 2)}\n`);
  };
  await execute("base");
  const migration = delta.find((file) => file.endsWith("/migration.sql"));
  overlay([migration]);
  await execute("mixed");
  const overlayHashes = overlay(delta);
  await execute("overlay");
  const path = join(copy, registry);
  const before = readFileSync(path, "utf8");
  const marker = "export const ROW_SECURITY_MODELS: ReadonlySet<string> = new Set([";
  assert.equal(before.split(marker).length, 2);
  writeFileSync(
    path,
    before.replace(marker, [marker, ...added.map((name) => `  "${name}",`)].join("\n")),
  );
  await execute("candidate");
  const result = { commit, overlayHashes, added, variants };
  writeFileSync(join(folder, "compare.json"), `${JSON.stringify(result, null, 2)}\n`);
  for (const v of variants) {
    assert.equal(v.results.pending, 0);
    const control = ["mixed", "overlay"].includes(v.variant);
    assert.equal(v.results.total, variants[0].results.total);
    if (control) {
      assert.deepEqual(v.failures, [
        {
          file: "packages/db/src/database/row-security.postgres.test.ts",
          name: "row-level security (PostgreSQL) protects exactly the tables the client treats as protected",
        },
      ]);
    } else {
      assert.equal(v.results.passed, v.results.total);
    }
  }
  console.error("Completed", relative(repo, folder));
} finally {
  rmSync(copy, { recursive: true, force: true });
}
