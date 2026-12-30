import assert from "node:assert/strict";
import { git, revisionFiles, validateScope } from "./evidence.mjs";
import { detail, developmentHead, validateReview, validateRun } from "./ledger.mjs";
import { hash } from "./plan.mjs";

const commitId = (value) => /^[a-f0-9]{40}$/.test(value ?? "");

// Only these historical changesets are eligible. Adjacent changes remain visible
// to the reviewer but are never credited as work on this card.
export const sources = new Map([
  [
    "B35",
    [
      "5c4f24cf8ea6f92d4601225f95445dc826f986b4",
      "783f721dc4b1e6241a861ae2340ea45a21d9937554842a2c66096578932015b8",
      "e9ec8df5b7dde8efcc86d0dcff54fd978524bb49",
      "01cce6328b81cdc0094f30e5eb2f6bcc9a8b2306",
    ],
  ],
  [
    "D29",
    [
      "22c160dfcd6e02aecf35db1585eea1d4ee5ec69b",
      "3c3a2f4905f623a929f878f8df67e21e6840edf3a063d36c6d2d43f1b21b195d",
      "68b8bd9a7edfe27e24844a9538f23193fa0b1151",
    ],
  ],
  [
    "D33",
    [
      "1a7ad81278179a5b72355319bc27abde78f4574b",
      "82f907a9ce67dcfa72aa0695e6cd159e619f4767c6ce2c9213f347fd270ef8c0",
      "513df8365a7a17e9167651712ff23310cc9eb914",
    ],
  ],
  [
    "E31",
    [
      "1665d1bbba56d319a6053a65270d6145b26f94d2",
      "2cdac6fc2108ed22d6ef95c6df5a5bb6663793cf0b4655e3167e9f91501dd0df",
      "74707f824e73931433f81899d3765aa922874a2b",
      "0f4cff9de92f084f90ed9879f4b7122ee1aa99aa",
    ],
  ],
  [
    "E23",
    [
      "aa2f51e63045586cc0607b92617229d4fb5f8da5",
      "c66ff101a0a4eff5bfbb3762286a4eb72905d3c7f53465e89fb0426442cb79a1",
      "5c4f24cf8ea6f92d4601225f95445dc826f986b4",
      "561f583c9f944fee7e00e7dd21b143ab7f0cbf86",
    ],
  ],
  [
    "E24",
    [
      "a447aba3241d5dbb4ad39b9aa97245e153a820fb",
      "d8402ca0e891ef5b2b53e3ab726321d37d5c182b4724e388b970f2325230893d",
      "74707f824e73931433f81899d3765aa922874a2b",
      "736b9dfbb270f84de66e9f47806695a4c09cb21b",
    ],
  ],
  [
    "D31",
    [
      "aa2f51e63045586cc0607b92617229d4fb5f8da5",
      "f72f3a801b60fe62898b512367637fa0b97b6b0a3e286007bd3afd88665efd84",
      "5c4f24cf8ea6f92d4601225f95445dc826f986b4",
      "f10e078e3c64894a9ff6cdd0496af6f607e5fbc4",
    ],
  ],
  [
    "D32",
    [
      "c3a976435898e8b7986060faf7aca1500e39a549",
      "5c19ec990911cf64979ed0f977aed2c87e5afbfb87daef36bd41c7cc1cb2e549",
      "2a30685fdd4f79abc4696b31ed75fcb5795a20d3",
    ],
  ],
  [
    "A31",
    [
      "b47e3aa5139109bdd3141eebfe5a2a7a1d1319bf",
      "d449e294c3ee512fd7566d753c23e309bd54ae0ed9954587b89dca3036338b7c",
      "5c4f24cf8ea6f92d4601225f95445dc826f986b4",
      "c2509e919346727982bd9ef77a0ec9a78e135759",
    ],
  ],
  [
    "B30",
    [
      "2a30685fdd4f79abc4696b31ed75fcb5795a20d3",
      "60c57f95f9b4098c5e1cae6e3ef4c6f81b9e165e92cde9d002b23cc70fbc5724",
    ],
  ],
  [
    "B31",
    [
      "8024d82b46bb379ab491fbce62af68e7738b2168",
      "1ea31a05ea6e17f1276caecbc412e6ea1af963b875f0fe6630c8917a80e81a15",
      "ad16c8fb9494846bb46e255a6375adf04cdfdaa7",
    ],
  ],
  [
    "B32",
    [
      "7334dd5212b85f78e2b6c0e6a13c7a814080dfe8",
      "55390259e2df9a54c49226f892e4e1bb1fb404a60ea14ae70ddbe39e749c6e60",
    ],
  ],
]);

function changedFiles(cwd, base, head) {
  return git(cwd, "diff", "--name-only", "--no-renames", "-z", base, head, "--")
    .split("\0")
    .filter(Boolean);
}

export function integratedSource(cwd, card, row, proof) {
  const entry = sources.get(card.id);
  if (!entry || row.preparing || row.prepared || row.cardHash !== entry[1]) return;
  if (row.preparedHead && row.preparedHead !== entry[3]) return;
  if (!row.proof?.source && proof?.sourceHead === undefined) {
    // check-changes also runs before committing new work on the card.
    if (!proof && git(cwd, "status", "--porcelain", "--", ...card.files)) return;
    // A fresh full B31 delivery stands on its own. A supplement still needs the original files.
    if (card.id === "B31") {
      const changes = changedFiles(cwd, row.base, "HEAD");
      if (card.files.every((file) => changes.includes(file))) return;
    }
  }
  const [head, , start] = entry;
  return verifySourceRange(cwd, card, row, head, start);
}

export function verifySourceRange(cwd, card, row, head, start) {
  const run = (...args) => git(cwd, ...args);
  const revision = run("rev-parse", "HEAD");
  if (revision !== row.base && card.id !== "B31") return;
  assert.equal(
    run("status", "--porcelain", "--untracked-files=normal"),
    "",
    "复验来源须使用干净的工作树",
  );
  const ancestor = (sha, tip) => {
    assert.match(sha ?? "", /^[0-9a-f]{40}$/);
    assert.equal(run("merge-base", sha, tip), sha, "复验提交缺少来源或前置");
  };
  ancestor(head, row.base);
  for (const id of card.deps) ancestor(row.inputs?.[id], row.base);
  const base = start ?? run("rev-parse", head + "^");
  ancestor(base, head);
  const paths = changedFiles(cwd, base, head);
  const files = paths.filter((f) => card.files.includes(f));
  if (revision !== row.base) {
    ancestor(row.base, revision);
    const updates = changedFiles(cwd, row.base, revision);
    assert(
      updates.length && updates.every((f) => files.includes(f)),
      "补充提交必须限于登记的实现与测试",
    );
    validateScope({ ...card, required: [] }, updates);
  }
  validateScope(card, files);
  assert.equal(
    run("diff", "--name-only", head, row.base, "--", ...files),
    "",
    "来源文件已变，须重新核定",
  );
  verifySourceTip(cwd, row, files, undefined, card);
  return { base, head, files, excluded: paths.filter((f) => !files.includes(f)) };
}

export function verifySourceTip(cwd, row, files, tip, card, registry = sources) {
  const { base } = row;
  const target =
    tip ?? git(cwd, "rev-parse", "--verify", "refs/heads/always-on/integration^{commit}");
  assert.match(base ?? "", /^[0-9a-f]{40}$/);
  assert(Array.isArray(files) && files.length, "缺少来源文件清单");
  assert.equal(git(cwd, "merge-base", base, target), base, "复验提交缺少来源或前置");
  // Only the exact, already reviewed B31 follow-up can account for its own integrated patch.
  let expected = expectedSourceBaseline(cwd, row, target);
  if (row.sourceReview) {
    assert(card, "重新核定须核对本卡规格");
    const rv = verifiedSourceReview(cwd, row, card, registry);
    assert.deepEqual(files, rv.source.files, "来源文件清单不符");
    assert.equal(git(cwd, "merge-base", rv.head, target), rv.head, "重新核定的提交不在目标历史内");
    assert.equal(sourceDigest(cwd, target, files), rv.files, "重新核定后来源文件已变，须重新核定");
    expected = rv.head;
  }
  assert.equal(
    git(cwd, "diff", "--name-only", "--no-renames", expected, target, "--", ...files),
    "",
    row.sourceReview ? "重新核定后来源文件已变，须重新核定" : "集成分支的来源文件已变，须重新核定",
  );
}

// The same single-card source check integration runs before counting or collecting a card.
export function sourceConflict(cwd, card, row, tip, registry = sources) {
  if (!row.proof?.source) return;
  try {
    verifySourceTip(cwd, row, row.proof.source.files, tip, card, registry);
  } catch (error) {
    return error.message;
  }
}

// Every prerequisite with a historical source must still hold its registered scope, inputs,
// real commits and current tip before a dependent may open or record a new review.
export function unresolvedSources(cwd, plan, state, card, tip, registry = sources) {
  const unresolved = [];
  for (const key of plan.ancestors.get(card.id)) {
    const prior = plan.map.get(key),
      row = state.get(key);
    if (!row?.proof?.source) continue;
    const head = developmentHead(row);
    let conflict;
    if (!commitId(head)) conflict = "前置提交不在集成历史内";
    else
      try {
        assert.equal(git(cwd, "merge-base", head, tip), head, "前置提交不在集成历史内");
        assert.equal(row.cardHash, hash(prior.text), "前置规格与记录不符");
        for (const [id, recorded] of Object.entries(row.inputs ?? {}))
          assert.equal(developmentHead(state.get(id)), recorded, `前置输入变化 ${id}`);
      } catch (error) {
        conflict = error.message;
      }
    conflict ??= sourceConflict(cwd, prior, row, tip, registry);
    if (conflict) unresolved.push([key, conflict]);
  }
  return unresolved.sort(([a], [b]) => a.localeCompare(b));
}

export const sourceReviewer = (id, rev) => `review-${id}-source-r${rev}`;

const sourceReviewFields = new Set([
  "reviewer",
  "rev",
  "context",
  "head",
  "base",
  "originalHead",
  "expected",
  "source",
  "review",
  "previous",
  "changed",
  "files",
  "observed",
  "normal",
  "fault",
  "control",
  "surface",
  "run",
  "acceptance",
]);

export function sourceNeedsSurface(card) {
  return (
    card.stage === "G7" ||
    card.files.some((file) => file.endsWith(".tsx") || /^apps\/(?:desktop|mobile|web)\//.test(file))
  );
}

export function sourceDigest(cwd, rev, files) {
  return hash(JSON.stringify(files.map((file) => [file, git(cwd, "rev-parse", `${rev}:${file}`)])));
}

export function driftFiles(cwd, expected, head, files) {
  return git(cwd, "diff", "--name-only", "--no-renames", expected, head, "--", ...files)
    .split("\n")
    .filter(Boolean);
}

export function expectedSourceBaseline(cwd, row, target) {
  const { base } = row;
  const reviewed = row.id === "B31" && developmentHead(row);
  return reviewed &&
    reviewed !== base &&
    reviewed === row.proof.head &&
    git(cwd, "merge-base", reviewed, target) === reviewed
    ? reviewed
    : base;
}

function storedBaseline(cwd, row, rv) {
  const reviewed = row.id === "B31" && rv.originalHead;
  return reviewed && reviewed !== rv.base && git(cwd, "merge-base", reviewed, rv.head) === reviewed
    ? reviewed
    : rv.base;
}

// Checks the registered historical source against Git without a checkout at the reviewed head.
export function verifyOriginalSource(cwd, card, row, registry = sources) {
  const entry = registry.get(card.id);
  assert(entry, `${card.id} 没有登记的历史来源，不能重新核定`);
  assert.equal(row.cardHash, entry[1], "历史来源的规格或版本不符");
  if (card.text !== undefined) assert.equal(row.cardHash, hash(card.text), "当前规格与记录不符");
  const source = row.proof?.source;
  assert(
    source && Array.isArray(source.files) && Array.isArray(source.excluded),
    "缺少原始来源记录",
  );
  const [head, , start, preparedHead] = entry;
  assert.equal(source.head, head, "原始来源提交不符");
  assert.equal(row.preparedHead, preparedHead, "原始预做版本不符");
  const ancestor = (sha, tip) => {
    assert.match(sha ?? "", /^[0-9a-f]{40}$/, "缺少完整提交号");
    assert.equal(git(cwd, "merge-base", sha, tip), sha, "原始来源缺少历史或前置");
  };
  const base = start ?? git(cwd, "rev-parse", `${head}^`);
  assert.equal(source.base, base, "原始来源基线不符");
  ancestor(base, head);
  ancestor(head, row.base);
  for (const id of card.deps ?? []) ancestor(row.inputs?.[id], row.base);
  const paths = changedFiles(cwd, base, head);
  const files = paths.filter((file) => card.files.includes(file));
  validateScope(card, files);
  assert.deepEqual(source.files, files, "原始来源文件清单不符");
  assert.deepEqual(
    source.excluded,
    paths.filter((file) => !files.includes(file)),
    "原始来源排除清单不符",
  );
  return { base, head, files, excluded: paths.filter((file) => !files.includes(file)) };
}

const shape = (value, keys) =>
  value &&
  typeof value === "object" &&
  !Array.isArray(value) &&
  Object.keys(value).length === keys.length &&
  Object.keys(value).every((key) => keys.includes(key));
const REVIEW_KEYS = ["rev", "actor", "head", "base"];
const PREVIOUS_KEYS = ["rev", "head", "review"];
const ACCEPTANCE_KEYS = ["rev", "actor", "ci", "run"];

// New runs must carry their own execution, while legacy historical receipts may predate it.
export function validReceipt(card, run, cwd, head, legacy = false) {
  validateRun(
    card,
    run,
    head,
    legacy ? undefined : { head, suites: new Set(), reports: new Set() },
  );
  assert.equal(run.files, revisionFiles(card, cwd, head), "测试回执与固定提交文件不符");
  for (const [index, entry] of (card.companionSuites ?? []).entries())
    assert.equal(
      run.companions[index].files,
      revisionFiles({ files: [entry.test] }, cwd, head),
      "伴随测试回执与固定提交文件不符",
    );
  if (card.regression)
    assert.equal(
      run.regression.files,
      revisionFiles({ files: [card.regression] }, cwd, head),
      "回归测试回执与固定提交文件不符",
    );
}

export function verifiedSourceReview(cwd, row, card, registry = sources) {
  const rv = row.sourceReview;
  assert(rv && typeof rv === "object" && !Array.isArray(rv), "缺少原生重新核定记录");
  assert(
    Object.keys(rv).every((key) => sourceReviewFields.has(key)),
    "核定记录含未知字段",
  );
  assert.equal(rv.reviewer, sourceReviewer(row.id, rv.rev), "核定身份与版本不符");
  assert.equal(rv.context, "fresh", "核定须使用全新独立上下文");
  assert.match(rv.head ?? "", /^[a-f0-9]{40}$/, "核定提交号无效");
  assert.match(rv.base ?? "", /^[a-f0-9]{40}$/, "核定基线无效");
  assert.equal(rv.originalHead, rv.review?.head, "核定的原复核头不符");
  const review = rv.review;
  assert(shape(review, REVIEW_KEYS), "原独立复核记录无效");
  assert.match(review.head ?? "", /^[a-f0-9]{40}$/, "原复核头无效");
  assert.match(review.base ?? "", /^[a-f0-9]{40}$/, "原复核基线无效");
  assert(Number.isInteger(review.rev) && review.rev >= 1 && review.rev < rv.rev, "原复核版本无效");
  assert.equal(review.actor, `review-${row.id}-r${review.rev - 1}`, "原独立复核身份无效");
  assert.equal(rv.base, row.base, "核定的原审核头不符");
  assert.equal(review.base, rv.base, "原复核基线不符");
  const before = rv.previous;
  if (before === undefined) assert.equal(review.rev, rv.rev - 1, "原复核版本无效");
  else {
    assert(shape(before, PREVIOUS_KEYS), "上次核定记录无效");
    assert.equal(before.rev, rv.rev - 1, "上次核定版本不符");
    assert.match(before.head ?? "", /^[a-f0-9]{40}$/, "上次核定提交无效");
    assert.deepEqual(before.review, review, "上次核定复核身份不符");
  }
  if (row.status === "accepted") {
    assert.equal(row.op, "accept", "核定记录须来自原生验收");
    assert.equal(rv.rev, row.rev - 1, "核定版本不符");
  } else {
    assert.equal(row.status, "review", "核定状态不符");
    assert.equal(row.op, "review-source", "核定记录须来自原生复核事件");
    assert.equal(row.actor, rv.reviewer, "核定身份不符");
    assert.equal(row.rev, rv.rev, "核定版本不符");
    assert.equal(row.local?.context, "fresh", "缺少原始独立复核");
    assert.equal(developmentHead(row), rv.originalHead, "核定的开发头不符");
    assert(rv.acceptance === undefined, "未验收不得登记验收记录");
  }
  assert.deepEqual(rv.source, row.proof?.source, "核定的原始来源不符");
  const source = verifyOriginalSource(cwd, card, row, registry);
  assert.deepEqual(rv.source, source, "核定的原始来源不符");
  const expected = before ? before.head : storedBaseline(cwd, row, rv);
  assert.equal(rv.expected, expected, "核定的比对基线不符");
  assert.equal(git(cwd, "merge-base", rv.base, rv.head), rv.base, "核定提交缺少原审核历史");
  assert.equal(git(cwd, "merge-base", expected, rv.head), expected, "核定的比对基线不符");
  assert(Array.isArray(rv.changed) && rv.changed.length, "缺少已核定的来源变化");
  assert.equal(new Set(rv.changed).size, rv.changed.length, "已核定的来源变化重复");
  assert.deepEqual(
    [...rv.changed].sort(),
    driftFiles(cwd, expected, rv.head, source.files),
    "核定的变更路径与差异不符",
  );
  assert(/^[a-f0-9]{64}$/.test(rv.files ?? ""), "缺少核定文件摘要");
  assert.equal(sourceDigest(cwd, rv.head, source.files), rv.files, "核定的文件摘要不符");
  for (const key of ["observed", "normal", "fault", "control"])
    assert(detail(rv[key]), "核定缺少结论或正反例");
  assert.notEqual(rv.normal, rv.fault, "核定正反例不可相同");
  if (sourceNeedsSurface(card)) assert(detail(rv.surface), "本卡需要对应端或联合演练的证据");
  validReceipt(card, rv.run, cwd, rv.head);
  // The original delivery keeps its submitted head, source and independent receipt.
  assert.equal(row.proof?.head, rv.originalHead, "原送验提交不符");
  assert.equal(row.proof?.sourceHead, source.head, "原送验来源头不符");
  validReceipt(card, row.run, cwd, row.proof.head, true);
  assert(row.localRun, "缺少原始独立复核回执");
  validReceipt(card, row.localRun, cwd, rv.originalHead, true);
  if (row.status === "accepted") {
    assert.equal(row.proof?.base, rv.base, "原送验基线不符");
    assert.deepEqual(row.proof?.source, rv.source, "正式验收来源与核定不符");
    validateReview(card, row.proof, false, source);
    assert(!row.local, "正式验收不得保留本地复核");
    const acceptance = rv.acceptance;
    assert(shape(acceptance, ACCEPTANCE_KEYS), "缺少正式验收记录");
    assert.equal(acceptance.rev, row.rev, "验收记录版本不符");
    assert.equal(acceptance.actor, row.actor, "验收记录身份不符");
    validateReview(card, acceptance.ci, false, source);
    assert.equal(acceptance.ci.head, rv.head, "验收 CI 目标不符");
    assert.equal(acceptance.ci.sourceHead, source.head, "验收来源头不符");
    assert.deepEqual(acceptance.ci.source, rv.source, "验收来源与核定不符");
    validReceipt(card, acceptance.run, cwd, rv.head);
    assert.equal(acceptance.run.files, rv.run.files, "验收重跑与核定测试文件不符");
    assert.equal(acceptance.run.passed, rv.run.passed, "验收重跑用例数不符");
    for (const [index] of (card.companionSuites ?? []).entries()) {
      assert.equal(
        acceptance.run.companions[index].passed,
        rv.run.companions[index].passed,
        "验收重跑配套用例数不符",
      );
      assert.equal(
        acceptance.run.companions[index].files,
        rv.run.companions[index].files,
        "验收重跑配套文件不符",
      );
    }
  } else {
    assert.equal(row.local.head, rv.originalHead, "核定的原复核头不符");
    assert.equal(row.local.base, rv.base, "核定的原复核基线不符");
    assert.deepEqual(row.local.source, rv.source, "核定的原复核来源不符");
    validateReview(card, row.local, true, source);
  }
  return rv;
}

export function revalidatedSource(cwd, card, row, registry = sources) {
  if (!row.sourceReview) return;
  const rv = verifiedSourceReview(cwd, row, card, registry);
  assert.equal(git(cwd, "rev-parse", "HEAD"), rv.head, "正式验收须在重新核定的提交上复验");
  assert.equal(
    git(cwd, "status", "--porcelain", "--untracked-files=normal"),
    "",
    "正式验收须使用干净检出",
  );
  return rv.source;
}

export function hasIntegratedPreparation(cwd, slice, base, preparedHead) {
  const entry = sources.get(slice.id);
  if (!preparedHead || entry?.[3] !== preparedHead) return false;
  const [head] = entry;
  return (
    git(cwd, "merge-base", head, base) === head &&
    !git(cwd, "diff", "--name-only", head, base, "--", ...slice.files)
  );
}
