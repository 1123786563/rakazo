import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  findUnreferenced,
  readBaseline,
} from "../../../scripts/checks/no-unreferenced-exports.mjs";

const original = "16b0fdafb452cc99d1d1a88a6212f21c837873c0";
const frozen = "884741e882d84edc8deecb49c66a3de045816034";
const archive = (rev, run) => {
  const dir = mkdtempSync(join(tmpdir(), "sa-source-"));
  try {
    execFileSync("bash", [
      "-c",
      'set -eo pipefail; git archive "$1" | tar -x -C "$2"',
      "baseline",
      rev,
      dir,
    ]);
    return run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const git = (...args) => execFileSync("git", args, { maxBuffer: 1 << 28, encoding: "utf8" });
const paths = (...args) =>
  git(...args)
    .split("\0")
    .filter(
      (name) =>
        /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|astro|md|mdx|json|jsonc|yml|yaml|html|css|sh|rs|py|toml)$/.test(
          name,
        ) && !name.endsWith("no-unreferenced-exports.baseline.json"),
    );
const directory = "docs/super-agent/";
const present = paths("ls-files", "-z", "--cached", "--others", "--exclude-standard");
const withoutDesign = present.filter(
  (name) =>
    !name.startsWith(directory) ||
    ["architecture/", "always-on/", "09-tasks/specs/"].some((part) =>
      name.startsWith(directory + part),
    ),
);
const residual = (root, names) => {
  const seen = new Set(findUnreferenced(root, names));
  return readBaseline().filter((key) => !seen.has(key));
};
const oldFiles = Array.from("ABCDEFGHIJ", (name) => `${directory}09-tasks/specs/${name}.json`);
const start = archive(original, (dir) => {
  for (const name of [...oldFiles, "scripts/checks/no-unreferenced-exports.baseline.json"]) {
    const archived = oldFiles.includes(name)
      ? execFileSync("git", ["show", frozen + ":" + name])
      : readFileSync(name);
    assert(archived.equals(readFileSync(join(dir, name))), "base file changed: " + name);
  }
  const names = paths("ls-tree", "-rz", "--name-only", original);
  const historic = createRequire(import.meta.url)(
    join(dir, "scripts/checks/no-unreferenced-exports.mjs"),
  );
  const then = new Set(historic.findUnreferenced(dir, names));
  const previous = historic.readBaseline().filter((key) => !then.has(key));
  const withCurrentScanner = residual(dir, names);
  assert.deepEqual(withCurrentScanner, previous, "original and current scanner disagree");
  return withCurrentScanner;
});
const excluded = residual(process.cwd(), withoutDesign);
const whole = residual(process.cwd(), present);
const same = [excluded, whole].every((items) => JSON.stringify(start) === JSON.stringify(items));
const check = (root) => {
  const env = { ...process.env, NO_COLOR: "1" };
  delete env.RAKAZO_BOARD_WORKTREE;
  const result = spawnSync(
    "node",
    ["--test", "--test-reporter=spec", "scripts/checks/always-on-plan.test.mjs"],
    {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 1 << 24,
    },
  );
  if (result.error) throw result.error;
  const out = result.stdout + result.stderr;
  const count = (key) => Number(out.match(new RegExp(`(?:ℹ|#) ${key} ([0-9]+)`))?.[1]);
  const stats = {
    exit: result.status,
    tests: count("tests"),
    passed: count("pass"),
    failed: count("fail"),
    missingNotification: out
      .split("\n")
      .filter(
        (line) =>
          line.includes("ENOENT") && line.includes("packages/core/src/goals/notification.ts"),
      ).length,
  };
  assert(stats.tests > 0 && stats.tests === stats.passed + stats.failed, "unparsed test report");
  return stats;
};
const board = archive(frozen, (dir) => {
  const copy = (relative) => {
    const file = `${directory}always-on/${relative}`;
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(file, join(dir, file));
  };
  const atFreeze = check(dir);
  copy("08-tasks/integration/TASK-0174.md");
  copy("plan/specs/B25-B35.json");
  const relocated = check(dir);
  copy("08-tasks/extensions/X0179/spec.json");
  copy("08-tasks/extensions/X0179/TASK-0179.md");
  const withExtension = check(dir);
  return { atFreeze, relocated, withExtension };
});
console.log(
  JSON.stringify(
    {
      original,
      frozen,
      unchangedSpecs: oldFiles.length,
      controls: {
        unused: { original: start.length, withoutDesign: excluded.length, all: whole.length, same },
        board,
      },
    },
    null,
    2,
  ),
);
if (
  !same ||
  board.atFreeze.failed ||
  board.relocated.failed ||
  board.withExtension.failed !== board.withExtension.missingNotification
)
  process.exitCode = 1;
