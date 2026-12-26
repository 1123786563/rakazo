import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkDraft } from "../../docs/super-agent/always-on/plan/draft-check.mjs";

const source = "src/goal.ts";
const hook = "src/runtime.ts";
const suite = "src/goal.test.ts";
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

function fixture(t) {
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
  git(main, "add", "src");
  git(main, "-c", "commit.gpgSign=false", "commit", "-qm", "initial");
  git(main, "worktree", "add", "-qb", "author", cwd);
  const run = (...args) => git(cwd, ...args);
  const common = run("rev-parse", "--path-format=absolute", "--git-common-dir").trim();
  const patchPath = join(common, "always-on-drafts", card.id, "change.patch");
  const indexPath = run("rev-parse", "--path-format=absolute", "--git-path", "index").trim();
  mkdirSync(dirname(patchPath), { recursive: true });
  const check = (patch, selected = card) => {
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
