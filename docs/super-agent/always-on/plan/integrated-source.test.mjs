import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { git as runGit, verifyRevision } from "./evidence.mjs";
import { onDisk } from "./extensions.mjs";
import { gitFixture } from "./git-fixture.mjs";
import { integratedSource, verifySourceRange } from "./integrated-source.mjs";
import { validateReview } from "./ledger.mjs";
import { workCard } from "./parallel.mjs";
import { extend, hash, livePlan, loadPlan } from "./plan.mjs";

test("a complete new B31 revision needs no historical objects with or without an unrelated note", (t) => {
  const cwd = gitFixture(t);
  const git = (...args) => runGit(cwd, ...args);
  const published = loadPlan();
  const plan = livePlan(extend(published, onDisk(published)));
  const card = workCard(plan, plan.map.get("B31"), {});
  const write = (text) => {
    for (const file of card.files) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    }
  };
  write("fresh baseline");
  git("add", "--", ...card.files);
  git("commit", "-qm", "New native host");
  const base = git("rev-parse", "HEAD");
  const row = { id: card.id, base, cardHash: hash(card.text) };
  write("new implementation");
  assert.equal(integratedSource(cwd, card, row), undefined);
  git("commit", "-qam", "Deliver all five files");
  const proof = { base, head: git("rev-parse", "HEAD") };
  const verify = (before) => {
    const source = integratedSource(cwd, card, before, proof);
    assert.equal(source, undefined);
    return verifyRevision(card, proof, cwd, source);
  };
  const clean = verify(row);
  const note = join(cwd, "unrelated.txt");
  writeFileSync(note, "note");
  assert.equal(verify(row), clean);
  assert.throws(() => integratedSource(cwd, card, row, { ...proof, sourceHead: base }), /干净/);
  assert.throws(() => verify({ ...row, proof: { ...proof, source: { head: base } } }), /干净/);
  rmSync(note);
  git("switch", "-q", "--detach", proof.head);
  assert.equal(verify({ ...row, proof }), clean);
  git("switch", "-q", "--detach", base);
  writeFileSync(note, "note");
  const requireSource = () =>
    integratedSource(cwd, card, row, { base, head: git("rev-parse", "HEAD") });
  assert.throws(requireSource, /干净/);
  git(
    "restore",
    "--source",
    proof.head,
    "--",
    card.scope[0].file,
    card.test,
    card.companionSuites[0].test,
  );
  git("commit", "-qam", "Deliver only a supplement");
  assert.throws(requireSource, /干净/);
});

test("only unchanged integrated files count alongside scoped follow-up work", (t) => {
  const cwd = gitFixture(t, "always-on/integration");
  const git = (...args) => runGit(cwd, ...args);
  const commit = (changes) => {
    for (const [file, text] of Object.entries(changes)) writeFileSync(join(cwd, file), text);
    git("add", ".");
    git("commit", "--no-gpg-sign", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  const input = commit({ dep: "a" });
  const head = commit({
    entry: "original",
    test: "before",
    host: "native",
    companion: "before",
    other: "external",
  });
  const base = commit({ dep: "b" });
  const card = {
    id: "B31",
    deps: ["dep"],
    scope: [{ file: "entry" }, { file: "host" }],
    test: "test",
    files: ["entry", "host", "test", "companion"],
    companionSuites: [{ test: "companion" }],
    required: ["entry", "host"],
  };
  const row = { id: card.id, base, inputs: { dep: input } };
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
  assert.throws(check, /干净/);
  git("restore", "entry");
  writeFileSync(join(cwd, "note"), "unrelated");
  assert.throws(check, /干净/);
  rmSync(join(cwd, "note"));
  assert.throws(() => verifySourceRange(cwd, card, { base }, head));
  git("branch", "original-claim", base);
  commit({ other: "unrelated advance" });
  git("switch", "-q", "original-claim");
  assert.deepEqual(check(), source);
  git("switch", "-qc", "followup");
  commit({ entry: "fixed", test: "after" });
  assert.throws(check, /缺少配套回归变更/);
  const supplement = commit({ companion: "after" });
  assert.deepEqual(check(), source);
  assert.throws(() => verifyRevision(card, { base, head: supplement }, cwd), /完整集成缺少/);
  writeFileSync(join(cwd, "note"), "unrelated");
  assert.throws(check, /干净/);
  rmSync(join(cwd, "note"));
  commit({ other: "unrelated" });
  assert.throws(check, /补充提交/);
  git("switch", "-q", "always-on/integration");
  git("merge", "-q", "--no-edit", supplement);
  git("switch", "-q", "--detach", supplement);
  assert.throws(check, /来源文件已变/);
  const reviewed = {
    ...row,
    status: "review",
    proof: { head: supplement, source },
    local: { head: supplement, context: "fresh" },
  };
  assert.deepEqual(verifySourceRange(cwd, card, reviewed, head), source);
  git("switch", "-q", "original-claim");
  assert.throws(check, /来源文件已变/);
  git("switch", "-q", "always-on/integration");
  row.base = commit({ entry: "replaced" });
  assert.throws(check, /来源文件已变/);
  git("switch", "-q", "--detach", supplement);
  row.base = base;
  assert.throws(check, /来源文件已变/);
  assert.throws(() => verifySourceRange(cwd, card, reviewed, head), /来源文件已变/);
});

test("a reviewed preparation from a different revision cannot skip the normal transplant", () => {
  const card = { id: "E23" };
  const row = {
    cardHash: "c66ff101a0a4eff5bfbb3762286a4eb72905d3c7f53465e89fb0426442cb79a1",
    preparedHead: "f".repeat(40),
  };
  assert.equal(integratedSource(".", card, row), undefined);
});
