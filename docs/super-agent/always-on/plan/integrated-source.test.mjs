import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { verifyRevision } from "./evidence.mjs";
import { integratedSource, verifySourceRange } from "./integrated-source.mjs";
import { validateReview } from "./ledger.mjs";

test("only unchanged integrated files count alongside scoped follow-up work", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "review-source-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("GIT_")) delete env[k];
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  git("init", "-q", "-b", "always-on/integration");
  const commit = (changes) => {
    for (const [file, text] of Object.entries(changes)) writeFileSync(join(cwd, file), text);
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "fixture",
    );
    return git("rev-parse", "HEAD");
  };
  const input = commit({ dep: "a" });
  const head = commit({ entry: "original", test: "before", other: "external" });
  const base = commit({ dep: "b" });
  const card = {
    id: "B31",
    deps: ["dep"],
    scope: [{ file: "entry" }],
    test: "test",
    files: ["entry", "test"],
  };
  const row = { base, inputs: { dep: input } };
  const check = () => verifySourceRange(cwd, card, row, head);
  assert.equal(integratedSource(cwd, card, { ...row, cardHash: "wrong" }), undefined);
  const source = check();
  assert.deepEqual(source.excluded, ["other"]);
  const proof = {
    base,
    head: base,
    observed: "verified locally",
    context: "fresh",
    sourceHead: head,
  };
  assert.throws(() => verifyRevision(card, proof, cwd), /提交号无效/);
  assert.throws(() => validateReview(card, proof, true), /不同的基线/);
  assert.throws(
    () => validateReview(card, { ...proof, sourceHead: input }, true, source),
    /不同的基线/,
  );
  validateReview(card, proof, true, source);
  assert.match(verifyRevision(card, proof, cwd, source), /^[0-9a-f]{64}$/);
  assert.throws(() => verifySourceRange(cwd, card, row, head, head), /差异中缺少/);
  writeFileSync(join(cwd, "entry"), "unsafe");
  assert.equal(check(), undefined);
  git("restore", "entry");
  assert.throws(() => verifySourceRange(cwd, card, { base }, head));
  git("switch", "-qc", "followup");
  commit({ entry: "fixed", test: "after" });
  assert.deepEqual(check().files, ["entry", "test"]);
  commit({ other: "unrelated" });
  assert.throws(check, /补充提交/);
  git("switch", "-q", "always-on/integration");
  row.base = commit({ entry: "replaced" });
  assert.throws(check, /来源文件已变/);
});

test("a reviewed preparation from a different revision cannot skip the normal transplant", () => {
  const card = { id: "E23" };
  const row = {
    cardHash: "c66ff101a0a4eff5bfbb3762286a4eb72905d3c7f53465e89fb0426442cb79a1",
    preparedHead: "f".repeat(40),
  };
  assert.equal(integratedSource(".", card, row), undefined);
});
