import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkDraft } from "../../docs/super-agent/always-on/plan/draft-check.mjs";
import { compile, extensionWritePaths, read } from "../../docs/super-agent/always-on/plan/plan.mjs";

const source = "src/goal.ts";
const hook = "src/runtime.ts";
const suite = "src/goal.test.ts";
const lock = "pnpm-lock.yaml";
const template = "infra/sandboxes/cubesandbox/template.Dockerfile";
const screen = "apps/mobile/app/(settings)/integrations.tsx";
const card = {
  id: "C18",
  files: [source, hook, suite],
  scope: [
    { file: source, add: false },
    { file: hook, add: false },
  ],
  test: suite,
  required: [source, hook],
};

function fixture(t, active = card) {
  const temp = mkdtempSync(join(tmpdir(), "rakazo-draft-test-"));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const main = join(temp, "main");
  const cwd = join(temp, "author");
  mkdirSync(main);
  const git = (at, ...args) =>
    execFileSync("git", args, {
      cwd: at,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git(main, "init", "-q");
  git(main, "config", "user.name", "Draft Fixture");
  git(main, "config", "user.email", "draft@example.test");
  mkdirSync(join(main, "src"));
  writeFileSync(join(main, source), "original goal\n");
  writeFileSync(join(main, hook), "original runtime\n");
  writeFileSync(join(main, "src/outside.ts"), "outside\n");
  writeFileSync(join(main, lock), "lockfileVersion: 9\n");
  git(main, "add", "src", lock);
  git(main, "-c", "commit.gpgSign=false", "commit", "-qm", "initial");
  git(main, "worktree", "add", "-qb", "author", cwd);
  const run = (...args) => git(cwd, ...args);
  const common = run("rev-parse", "--path-format=absolute", "--git-common-dir").trim();
  const patchPath = join(common, "always-on-drafts", active.id, "change.patch");
  const indexPath = run("rev-parse", "--path-format=absolute", "--git-path", "index").trim();
  mkdirSync(dirname(patchPath), { recursive: true });
  const check = (patch, selected = active) => {
    writeFileSync(patchPath, patch);
    return checkDraft(cwd, selected, patchPath);
  };
  return { cwd, run, check, patchPath, indexPath };
}

test("a linked worktree preflights against HEAD and retains useful partial draft information", (t) => {
  const { cwd, run, check, patchPath, indexPath } = fixture(t);
  assert.equal(checkDraft(cwd, card, patchPath).status, "missing");
  writeFileSync(join(cwd, source), "draft only contents\n");
  const partialPatch = run("diff", "--binary", "HEAD");
  const partial = check(partialPatch);
  assert.equal(partial.status, "partial");
  assert.deepEqual(partial.files, [{ path: source, change: "modify" }]);
  assert.deepEqual(partial.missing, [suite, hook]);
  assert.match(partial.patchSha256, /^[0-9a-f]{64}$/);

  writeFileSync(join(cwd, hook), "integrated caller\n");
  writeFileSync(join(cwd, suite), "new suite\n");
  run("add", "-N", suite);
  const patch = run("diff", "--binary", "HEAD");
  run("reset", "-q", "HEAD", "--", suite);
  writeFileSync(join(cwd, source), "staged by author\n");
  run("add", source);
  writeFileSync(join(cwd, source), "different working copy\n");
  const indexBefore = readFileSync(indexPath);
  const objectsBefore = run("count-objects", "-v");
  const workingBefore = run("diff", "--binary", "HEAD");

  const full = check(patch);
  assert.equal(full.status, "complete");
  assert.equal(full.head, run("rev-parse", "HEAD").trim());
  assert.deepEqual(full.missing, []);
  assert.deepEqual(
    full.files.find(({ path }) => path === suite),
    { path: suite, change: "add" },
  );
  assert(!JSON.stringify(full).includes("draft only contents"));
  assert(!JSON.stringify(full).includes(cwd));
  assert.deepEqual(readFileSync(indexPath), indexBefore);
  assert.equal(run("count-objects", "-v"), objectsBefore);
  assert.equal(run("diff", "--binary", "HEAD"), workingBefore);

  const conflicting = check(partialPatch.replace("-original goal", "-missing context"));
  assert.equal(conflicting.status, "conflict");
  assert.deepEqual(conflicting.files, [{ path: source, change: "unknown" }]);
  assert(!JSON.stringify(conflicting).includes("missing context"));
});

test("preflight rejects out-of-scope paths, deletions, renames and nonregular files", (t) => {
  const { cwd, run, check, patchPath } = fixture(t);
  writeFileSync(join(cwd, "src/outside.ts"), "outside edit\n");
  assert.equal(check(run("diff", "--binary", "HEAD")).reason, "scope");
  run("restore", "src/outside.ts");

  rmSync(join(cwd, source));
  assert.equal(check(run("diff", "--binary", "HEAD")).reason, "delete");
  run("restore", source);
  run("mv", source, suite);
  assert.equal(check(run("diff", "--binary", "HEAD")).reason, "rename");
  run("reset", "--hard", "HEAD");

  symlinkSync("outside.ts", join(cwd, suite));
  run("add", suite);
  assert.equal(check(run("diff", "--binary", "HEAD")).reason, "file-type");
  const unsafe = run("diff", "--binary", "HEAD").replaceAll(suite, "../outside.ts");
  assert.equal(check(unsafe).status, "invalid");
  assert.equal(checkDraft(cwd, card, join(cwd, "change.patch")).reason, "path");
  rmSync(patchPath);
  symlinkSync(join(cwd, "src/outside.ts"), patchPath);
  assert.equal(checkDraft(cwd, card, patchPath).reason, "file-type");
});

const offlineSuite = "packages/core/src/assistant/connections.test.tsx";

function handoffDraft(at, run, card) {
  writeFileSync(join(at, lock), "lockfileVersion: 9\n# one more package\n");
  const added = [template, screen, card.test];
  for (const file of added) {
    mkdirSync(join(at, dirname(file)), { recursive: true });
    writeFileSync(join(at, file), "export {};\n");
  }
  run("add", "-N", ...added);
  return run("diff", "--binary", "HEAD");
}

test("only extension cards preflight the three exact handoff paths", (t) => {
  const spec = JSON.parse(read("../08-tasks/extensions/X0262/spec.json"));
  const writes = ["=" + lock, "+" + template, "+" + screen];
  const compiled = compile(
    { ...spec, id: "X9999", number: 9999, deps: [], test: offlineSuite, writes },
    true,
  );
  assert.deepEqual(extensionWritePaths, [lock, template, screen]);
  assert.deepEqual(compiled.files, [...writes.map((w) => w.slice(1)), offlineSuite]);
  assert.deepEqual(compiled.scope, [
    { file: lock, add: false },
    { file: template, add: true },
    { file: screen, add: true },
  ]);
  const extension = { ...compiled, required: [], regression: undefined };
  const { cwd, run, check } = fixture(t, extension);
  const patch = handoffDraft(cwd, run, extension);
  const full = check(patch);
  assert.equal(full.status, "complete", JSON.stringify(full));
  assert.deepEqual(full.missing, []);
  assert.deepEqual(
    full.files.map(({ path, change }) => path + ":" + change).sort(),
    [lock + ":modify", template + ":add", screen + ":add", offlineSuite + ":add"].sort(),
  );
  // The same patch under a card without the extension flag stays rejected.
  assert.equal(check(patch, { ...extension, extension: undefined }).reason, "path");
  // The parenthesised path reaches the applied-file loop and its scope check.
  const declaredModify = {
    ...extension,
    scope: extension.scope.map((entry) =>
      entry.file === screen ? { file: screen, add: false } : entry,
    ),
  };
  assert.equal(check(patch, declaredModify).reason, "change-kind");
  // A path outside the card's own list is still a scope refusal.
  assert.equal(
    check(patch, { ...extension, files: extension.files.filter((f) => f !== lock) }).reason,
    "scope",
  );
  for (const disguised of [
    "apps/mobile/app/(other)/admin.tsx",
    "apps/mobile/app/(Settings)/integrations.tsx",
    "apps/mobile/app/(settings)/integrations.tsx.bak",
    "apps/mobile/app/(settings)/other.tsx",
    "apps/mobile/app/(settings)/integrations.ts",
    "apps/mobile/app/(settings)/integrations.tsx.bak/integrations.tsx",
  ]) {
    const offered = {
      ...extension,
      files: [...extension.files, disguised],
      scope: [...extension.scope, { file: disguised, add: true }],
    };
    const result = check(patch.replaceAll(screen, disguised), offered);
    assert.equal(result.status, "invalid", disguised);
    assert.equal(result.reason, "path", disguised);
  }
  for (const traversal of [
    "../integrations.tsx",
    "apps/mobile/app/(settings)/../integrations.tsx",
    "apps/mobile/app/(settings)/./integrations.tsx",
  ]) {
    const offered = {
      ...extension,
      files: [...extension.files, traversal],
      scope: [...extension.scope, { file: traversal, add: true }],
    };
    assert.notEqual(
      check(patch.replaceAll(screen, traversal), offered).status,
      "complete",
      traversal,
    );
  }
});
