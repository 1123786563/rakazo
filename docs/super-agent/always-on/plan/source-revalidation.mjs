import assert from "node:assert/strict";
import { git, verify, verifyRevision, workspaceFiles } from "./evidence.mjs";
import { integrationHead } from "./integrate.mjs";
import {
  driftFiles,
  expectedSourceBaseline,
  sourceDigest,
  sourceNeedsSurface,
  sourceReviewer,
  sources,
  unresolvedSources,
  validReceipt,
  verifiedSourceReview,
  verifyOriginalSource,
} from "./integrated-source.mjs";
import {
  current,
  detail,
  developmentHead,
  missingDependencies,
  validateReview,
} from "./ledger.mjs";
import { verifyPlanUnchanged, workCard } from "./parallel.mjs";
import { hash } from "./plan.mjs";

const commit = (value) => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const proofFields = new Set([
  "context",
  "head",
  "changed",
  "observed",
  "normal",
  "fault",
  "control",
  "surface",
]);
// The integration branch must be a free, real branch, judged exactly as integration does.
export function integrationTip(cwd) {
  return integrationHead((...args) => git(cwd, ...args));
}

function inputsInHistory(cwd, row) {
  for (const [key, head] of Object.entries(row.inputs ?? {})) {
    assert(commit(head), `输入提交号无效 ${key}`);
    assert.equal(git(cwd, "merge-base", head, row.base), head, `输入提交缺少历史 ${key}`);
  }
}

function reachable(cwd, head, tip, label) {
  assert.equal(git(cwd, "merge-base", head, tip), head, `${label}不在集成历史内`);
  return head;
}

function originalReview(history, row, card, work, cwd, source) {
  const event = [...history]
    .reverse()
    .find(
      (entry) =>
        entry.op === "review-local" &&
        entry.local?.context === "fresh" &&
        entry.local?.head === row.local?.head &&
        entry.local?.base === row.base,
    );
  assert(event, "缺少原始独立复核事件");
  assert.equal(
    event.rev,
    row.sourceReview ? row.sourceReview.review?.rev : row.rev,
    "原独立复核版本不符",
  );
  // The original reviewer is the native identity of the submission, never the lane letter.
  assert.equal(event.actor, `review-${row.id}-r${event.rev - 1}`, "原独立复核身份不符");
  assert.equal(event.id, row.id, "原独立复核身份不符");
  assert.deepEqual(event.local, row.local, "原独立复核凭据与记录不符");
  assert.deepEqual(event.localRun, row.localRun, "原测试回执与复核事件不符");
  validateReview(card, row.local, true, source);
  validReceipt(work, row.localRun, cwd, row.local.head, true);
  validReceipt(work, row.run, cwd, row.proof.head, true);
  return {
    rev: event.rev,
    actor: event.actor,
    head: event.local.head,
    base: event.local.base,
    run: event.localRun,
  };
}

// Nothing a successor depends on moves during a revalidation.
function checkState({ plan, state, card, row, rev, cwd, registry }) {
  assert(registry.get(card.id), `${card.id} 没有登记的历史来源，不能重新核定`);
  assert.equal(row.rev, rev, "版本已变化，请先核对 history");
  assert.equal(row.cardHash, hash(card.text), "任务规格与记录不同");
  assert.equal(row.status, "review", "仅已独立本地通过且尚待 CI 的来源开放");
  assert(row.local?.context === "fresh", "缺少新的独立本地复核");
  assert(!row.preparing && !row.prepared, "仅完整非切片的当前版本开放");
  assert.equal(missingDependencies(plan, state, card).length, 0, "前置尚未就绪或已变化");
  for (const [key, head] of Object.entries(row.inputs ?? {}))
    assert.equal(developmentHead(state.get(key)), head, `前置提交变化，请重新核对 ${key}`);
  assert(row.proof?.source, "缺少原始来源记录");
  if (row.sourceReview) verifiedSourceReview(cwd, row, workCard(plan, card, row), registry);
}

// The next review compares against the most recent revalidation, or the original review
// when there is none. A tip that changes nothing since then is a replay.
function nextBaseline(cwd, row, tip) {
  if (row.sourceReview) return reachable(cwd, row.sourceReview.head, tip, "最近一次核定");
  const expected = expectedSourceBaseline(cwd, row, tip);
  assert.equal(expected, row.local.head, "原审核头与来源基线不符");
  return expected;
}

function changedSince(cwd, row, expected, tip, files) {
  assert.notEqual(tip, expected, "该提交已核定，不能重复登记");
  const changed = driftFiles(cwd, expected, tip, files);
  assert(
    changed.length > 0,
    row.sourceReview
      ? "与最近一次核定相比来源未变化，不能重复登记"
      : "来源文件未发生变化，无需重新核定",
  );
  return changed;
}

// Every prerequisite with a historical source must still hold its registered scope, inputs,
// real commits and current tip before a dependent opens or records a new review.
export function assertPrerequisites(cwd, plan, state, card, tip, registry = sources) {
  const unresolved = unresolvedSources(cwd, plan, state, card, tip, registry);
  assert(
    !unresolved.length,
    `前置的来源失效或未核定 ${unresolved.map(([key, why]) => `${key}（${why}）`).join("；")}`,
  );
}

// Formal acceptance rechecks every source-bearing prerequisite against the live tip.
export function assertSourcePrerequisites({ plan, state, card, cwd, registry }) {
  assertPrerequisites(cwd, plan, state, card, integrationTip(cwd), registry);
}

// Shared by the read-only brief and the recorded review.
function opening({ plan, state, history, cwd, card, row, rev, registry }) {
  checkState({ plan, state, card, row, rev, cwd, registry });
  const work = workCard(plan, card, row);
  const source = verifyOriginalSource(cwd, work, row, registry);
  inputsInHistory(cwd, row);
  const tip = integrationTip(cwd);
  reachable(cwd, row.base, tip, "原审核提交");
  assertPrerequisites(cwd, plan, state, card, tip, registry);
  const original = originalReview(history, row, card, work, cwd, source);
  const expected = nextBaseline(cwd, row, tip);
  return { work, source, tip, original, expected };
}

export function sourceBrief({ plan, state, history, cwd, id, rev, registry = sources }) {
  const card = plan.map.get(id);
  assert(card, `没有这张卡 ${id}`);
  const row = current(state, id);
  const { work, source, tip, original, expected } = opening({
    plan,
    state,
    history,
    cwd,
    card,
    row,
    rev,
    registry,
  });
  const changed = changedSince(cwd, row, expected, tip, source.files);
  const commits = git(cwd, "log", "--format=%H", `${expected}..${tip}`, "--", ...source.files)
    .split("\n")
    .filter(Boolean);
  const command = card.command;
  const companions = work.companionSuites ?? [];
  return {
    id: card.id,
    task: String(card.number),
    rev: row.rev,
    nextRev: row.rev + 1,
    reviewer: sourceReviewer(card.id, row.rev + 1),
    context: "fresh",
    head: tip,
    base: row.base,
    originalHead: developmentHead(row),
    expected,
    source,
    changed,
    range: { from: expected, to: tip, commits },
    original: {
      rev: original.rev,
      actor: original.actor,
      base: original.base,
      head: original.head,
      run: {
        command: original.run.command,
        passed: original.run.passed,
        files: original.run.files,
        output: original.run.output,
      },
    },
    inputs: row.inputs,
    pgOwner: state.get(card.id)?.owner ?? card.lane,
    pg: Boolean(card.pg),
    test: card.test,
    command,
    ...(work.regression
      ? { regression: work.regression, regressionCommand: work.regressionSuite?.command }
      : {}),
    companionSuites: companions,
    files: work.files,
    instruction:
      "仅在所列精确 head 的干净独立检出中只读复核：核对原来源差量、已变化的来源路径与前置来源，" +
      "读 from..head 的提交与差异；在全新的独立上下文复跑本卡测试" +
      (companions.length ? "及全部配套套件" : "") +
      "，检查正反例、真实故障对照与适用端证据。完成后只以 reviewer 身份运行 review-source，" +
      "凭据只含 context、head、changed、observed、normal、fault、control 与必要 surface。" +
      "禁止改代码、伪造 run 或 CI，不得登记旧提交。",
  };
}

export function prepareSourceReview({
  plan,
  state,
  history,
  cwd,
  card,
  row,
  actor,
  rev,
  proof,
  pgOwner,
  registry = sources,
}) {
  const { work, source, tip, original, expected } = opening({
    plan,
    state,
    history,
    cwd,
    card,
    row,
    rev,
    registry,
  });
  assert.equal(actor, sourceReviewer(card.id, rev + 1), "须使用简报给出的新复核身份");
  assert(
    actor !== row.owner &&
      actor !== row.reviewer &&
      actor !== row.actor &&
      !history.some((entry) => entry.actor === actor),
    "复核身份须独立且全新",
  );
  assert(
    proof &&
      typeof proof === "object" &&
      !Array.isArray(proof) &&
      Object.keys(proof).length > 0 &&
      Object.keys(proof).every((key) => proofFields.has(key)) &&
      ["context", "head", "changed", "observed", "normal", "fault", "control"].every((key) =>
        Object.hasOwn(proof, key),
      ),
    "凭据只能包含 context、head、changed、observed、normal、fault、control 及必要 surface",
  );
  assert(commit(proof.head), "缺少完整核定提交号");
  assert.equal(proof.context, "fresh", "须声明全新独立上下文");
  for (const key of ["observed", "normal", "fault", "control"])
    assert(detail(proof[key]), `核定结论与正反例须完整 ${key}`);
  if (Object.hasOwn(proof, "surface")) assert(detail(proof.surface), "surface 证据无效");
  assert.notEqual(proof.normal, proof.fault, "正反例不可相同");
  if (sourceNeedsSurface(card)) assert(detail(proof.surface), "本卡需要对应端或联合演练的证据");
  assert.equal(proof.head, tip, "须在未检出的集成分支精确 SHA 上复核");
  assert.equal(git(cwd, "rev-parse", "HEAD"), tip, "复核检出必须停在简报 head");
  assert.equal(
    git(cwd, "status", "--porcelain", "--untracked-files=normal"),
    "",
    "复核检出必须干净",
  );
  const changed = changedSince(cwd, row, expected, tip, source.files);
  assert(Array.isArray(proof.changed), "缺少已覆盖的变更来源路径");
  assert.equal(new Set(proof.changed).size, proof.changed.length, "变更来源路径重复");
  assert.deepEqual([...proof.changed].sort(), changed, "凭据须完整且仅列出已变化的来源路径");
  const files = sourceDigest(cwd, tip, source.files);
  const committed = verifyRevision(work, { base: row.base, head: tip }, cwd, source);
  const run = verify(work, cwd, pgOwner, tip);
  validReceipt(work, run, cwd, tip);
  assert.equal(run.files, committed, "核定复跑与固定提交文件不符");
  assert.equal(run.files, workspaceFiles(work, cwd), "复验前后文件不一致");
  assert.equal(git(cwd, "rev-parse", "HEAD"), tip, "测试期间提交已变化");
  const sourceReview = {
    reviewer: actor,
    rev: rev + 1,
    context: "fresh",
    head: tip,
    base: row.base,
    originalHead: developmentHead(row),
    expected,
    source: row.proof.source,
    review: { rev: original.rev, actor: original.actor, head: original.head, base: original.base },
    ...(row.sourceReview
      ? {
          previous: {
            rev: row.sourceReview.rev,
            head: row.sourceReview.head,
            review: row.sourceReview.review,
          },
        }
      : {}),
    changed,
    files,
    observed: proof.observed,
    normal: proof.normal,
    fault: proof.fault,
    control: proof.control,
    ...(Object.hasOwn(proof, "surface") ? { surface: proof.surface } : {}),
    run,
  };
  const beforeInsert = (live) => {
    verifyPlanUnchanged(plan, live, card, false);
    assert.equal(integrationTip(cwd), tip, "集成分支已变化");
    assert.equal(git(cwd, "rev-parse", "HEAD"), tip, "测试期间提交已变化");
    assert.equal(
      git(cwd, "status", "--porcelain", "--untracked-files=normal"),
      "",
      "复核检出已不干净",
    );
    assert.equal(workspaceFiles(work, cwd), run.files, "测试期间卡内文件发生变化");
    assert.equal(
      verifyRevision(work, { base: row.base, head: tip }, cwd, source),
      run.files,
      "测试期间提交文件发生变化",
    );
    verifyOriginalSource(cwd, work, row, registry);
    assertPrerequisites(cwd, plan, state, card, tip, registry);
    assert.equal(sourceDigest(cwd, tip, source.files), files, "核定文件摘要已变");
    assert.deepEqual(driftFiles(cwd, expected, tip, source.files), changed, "来源范围已变化");
  };
  return { sourceReview, run, beforeInsert };
}
