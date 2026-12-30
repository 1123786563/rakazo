import assert from "node:assert/strict";
import { git, verify, workspaceFiles } from "./evidence.mjs";
import {
  driftFiles,
  expectedSourceBaseline,
  sourceDigest,
  sourceNeedsSurface,
  sourceReviewer,
  sources,
  verifiedSourceReview,
  verifyOriginalSource,
} from "./integrated-source.mjs";
import { current, detail, developmentHead, missingDependencies, validateRun } from "./ledger.mjs";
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

export function integrationTip(cwd, ref = "refs/heads/always-on/integration") {
  const tip = git(cwd, "rev-parse", "--verify", `${ref}^{commit}`);
  assert.match(tip, /^[a-f0-9]{40}$/, "集成分支不存在");
  let symbolic = true;
  try {
    git(cwd, "symbolic-ref", "-q", ref);
  } catch {
    symbolic = false;
  }
  assert(!symbolic, "集成分支不能是符号引用");
  assert(
    !git(cwd, "worktree", "list", "--porcelain").split("\n").includes(`branch ${ref}`),
    "集成分支正在使用",
  );
  return tip;
}

function inputsInHistory(cwd, row) {
  for (const [key, head] of Object.entries(row.inputs ?? {})) {
    assert(commit(head), `输入提交号无效 ${key}`);
    assert.equal(git(cwd, "merge-base", head, row.base), head, `输入提交缺少历史 ${key}`);
  }
}

function originalReview(history, row) {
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
  return {
    rev: event.rev,
    actor: event.actor,
    head: event.local.head,
    base: event.local.base,
    local: event.local,
    run: event.localRun,
  };
}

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

export function sourceBrief({ plan, state, history, cwd, id, rev, registry = sources }) {
  const card = plan.map.get(id);
  assert(card, `没有这张卡 ${id}`);
  const row = current(state, id);
  checkState({ plan, state, card, row, rev, cwd, registry });
  const work = workCard(plan, card, row);
  const source = verifyOriginalSource(cwd, work, row, registry);
  inputsInHistory(cwd, row);
  const tip = integrationTip(cwd);
  assert.equal(git(cwd, "merge-base", row.base, tip), row.base, "原审核提交不在集成历史内");
  const original = originalReview(history, row);
  const expected = expectedSourceBaseline(cwd, row, tip);
  assert.equal(expected, row.local.head, "原审核头与来源基线不符");
  const changed = driftFiles(cwd, expected, tip, source.files);
  assert(changed.length > 0, "来源文件未发生变化，无需重新核定");
  assert.notEqual(row.sourceReview?.head, tip, "该提交已核定，不能重复登记");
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
      observed: original.local.observed,
      ...(original.local.surface !== undefined ? { surface: original.local.surface } : {}),
      ...(original.run
        ? {
            run: {
              command: original.run.command,
              passed: original.run.passed,
              files: original.run.files,
              output: original.run.output,
            },
          }
        : {}),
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
      "仅在所列精确 head 的干净独立检出中只读复核：核对原始来源差量、已变化的来源路径，读 from..head 的提交与差异；" +
      "在全新的独立上下文复跑本卡测试" +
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
  checkState({ plan, state, card, row, rev, cwd, registry });
  const work = workCard(plan, card, row);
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
  const source = verifyOriginalSource(cwd, work, row, registry);
  inputsInHistory(cwd, row);
  const original = originalReview(history, row);
  const tip = integrationTip(cwd);
  assert.equal(proof.head, tip, "须在未检出的集成分支精确 SHA 上复核");
  assert.equal(git(cwd, "rev-parse", "HEAD"), tip, "复核检出必须停在简报 head");
  assert.equal(
    git(cwd, "status", "--porcelain", "--untracked-files=normal"),
    "",
    "复核检出必须干净",
  );
  const expected = expectedSourceBaseline(cwd, row, tip);
  assert.equal(expected, row.local.head, "原审核头与来源基线不符");
  const changed = driftFiles(cwd, expected, tip, source.files);
  assert(changed.length > 0, "来源文件未发生变化，无需重新核定");
  assert(Array.isArray(proof.changed), "缺少已覆盖的变更来源路径");
  assert.equal(new Set(proof.changed).size, proof.changed.length, "变更来源路径重复");
  assert.deepEqual([...proof.changed].sort(), changed, "凭据须完整且仅列出已变化的来源路径");
  assert.notEqual(row.sourceReview?.head, tip, "该提交已核定，不能重复登记");
  const files = sourceDigest(cwd, tip, source.files);
  const run = verify(work, cwd, pgOwner, tip);
  validateRun(work, run, tip);
  assert.equal(run.files, workspaceFiles(work, cwd), "复验前后文件不一致");
  assert.notEqual(run.files, row.run?.files, "核定摘要不得复用旧运行");
  assert.notEqual(run.files, row.localRun?.files, "核定摘要不得复用原复核");
  assert.notEqual(run.files, row.sourceReview?.run?.files, "核定摘要不得复用上次核定");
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
    verifyOriginalSource(cwd, work, row, registry);
    assert.equal(sourceDigest(cwd, tip, source.files), files, "核定文件摘要已变");
    assert.deepEqual(driftFiles(cwd, expected, tip, source.files), changed, "来源范围已变化");
  };
  return { sourceReview, run, beforeInsert };
}
