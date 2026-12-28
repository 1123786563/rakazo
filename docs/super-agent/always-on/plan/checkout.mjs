import assert from "node:assert/strict";
import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { checkBaseline } from "./claim.mjs";
import { git, validateScope } from "./evidence.mjs";
import { hasIntegratedPreparation } from "./integrated-source.mjs";
import { current, poolBranch } from "./ledger.mjs";
import { workCard } from "./parallel.mjs";
import { hash } from "./plan.mjs";

function sha(value) {
  assert(typeof value === "string" && /^[a-f0-9]{40}$/.test(value), "缺少完整 Git 提交号");
  return value;
}

export function workspace(cwd) {
  const dir = realpathSync(git(cwd, "rev-parse", "--absolute-git-dir"));
  return { dir, key: hash(dir) };
}

export function idleTree(cwd) {
  const { dir, key } = workspace(cwd);
  const common = git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  assert.notEqual(dir, realpathSync(common), "自动领取只用于本人独立的 Git 工作树");
  const branch = git(cwd, "branch", "--show-current");
  assert(branch, "请先在本人的具名分支上保留进度");
  for (const marker of [
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "rebase-apply",
    "rebase-merge",
    "sequencer",
    "index.lock",
  ])
    assert(!existsSync(join(dir, marker)), "工作树正在执行 Git 操作 " + marker);
  assert(
    !git(cwd, "status", "--porcelain", "-z", "--ignore-submodules=none"),
    "工作树有改动，保留现场，不自动切换",
  );
  assert(
    !git(cwd, "ls-files", "-v", "-z")
      .split("\0")
      .some((line) => /^[a-zS] /.test(line)),
    "工作树有隐藏改动标记或稀疏检出，请先核对",
  );
  return { workspace: key, prior: hash(branch + "\0" + git(cwd, "rev-parse", "HEAD")) };
}

function branchHead(cwd, branch) {
  return git(cwd, "for-each-ref", "--format=%(objectname)", "refs/heads/" + branch);
}

function combine(cwd, left, right, message, patchBase) {
  let tree;
  try {
    // A conflicted merge can print a valid tree ID and still exit non-zero.
    tree = git(
      cwd,
      "merge-tree",
      "--write-tree",
      ...(patchBase ? ["--merge-base=" + sha(patchBase)] : []),
      sha(left),
      sha(right),
    );
  } catch {
    throw Error("合成基线冲突或缺对象，请检查 " + left + " 和 " + right);
  }
  return sha(
    git(
      cwd,
      "commit-tree",
      sha(tree),
      "-p",
      left,
      ...(patchBase ? [] : ["-p", right]),
      "-m",
      message,
    ),
  );
}

export function assemble(cwd, heads) {
  const main = sha(git(cwd, "rev-parse", "--verify", "refs/heads/main^{commit}"));
  const inputs = [...new Set([main, ...heads.map(sha)])];
  let independent;
  try {
    independent = new Set(git(cwd, "merge-base", "--independent", ...inputs).split("\n"));
  } catch {
    throw Error("本仓库缺少已审核的输入提交，请核对 " + inputs.join(" "));
  }
  return inputs
    .filter((head) => independent.has(head))
    .reduce((left, right) => combine(cwd, left, right, "Prepare reviewed task inputs"));
}

function isRetry(row, op) {
  const integrating = op === "claim" && (row.prepared || row.preparing);
  return row.base && row.op !== "release" && !integrating;
}

function verifyRetry(cwd, row, work, start) {
  assert.equal(git(cwd, "merge-base", sha(row.base), sha(start)), row.base, "返工缺少原基线");
  const changed = diffFiles(cwd, row.base, start);
  assert(
    changed.every((file) => work.files.includes(file)),
    "返工提交含卡外文件",
  );
}

export function manualClaimBase(cwd, plan, card, row, op) {
  const start = git(cwd, "rev-parse", "HEAD");
  if (!isRetry(row, op) || start === row.base) return start;
  // In-place progress belongs to the patch. Its prerequisites must already be in the old base.
  verifyRetry(cwd, row, workCard(plan, card, row), start);
  return row.base;
}

function retryStart(cwd, history, row, work) {
  const attempt = history.findLast((r) => r.op === "claim" || r.op === "prepare");
  let start;
  if (row.op === "reject") {
    start = history.findLast((r) => r.op === "submit" && r.base === row.base)?.proof?.head;
  } else if (attempt?.checkout) {
    start = branchHead(cwd, attempt.checkout.branch);
  } else {
    // An older manual block did not record its branch. Never guess another tree's HEAD.
    assert.equal(
      git(cwd, "rev-parse", "HEAD"),
      row.base,
      "手工领取的阻塞卡，请先核对原分支并手动恢复",
    );
    start = row.base;
  }
  verifyRetry(cwd, row, work, start);
  return start;
}

function diffFiles(cwd, base, head) {
  return git(cwd, "diff", "--name-only", "--no-renames", "-z", sha(base), sha(head), "--")
    .split("\0")
    .filter(Boolean);
}

// Prepare Git objects outside SQLite. No ref or checkout moves before the CAS wins.
export function prepareClaim(cwd, db, snapshot, actor, offer, op, tree) {
  const { id, rev, prerequisites } = offer;
  const { plan, state } = snapshot;
  const card = plan.map.get(id);
  const row = current(state, id);
  const branch = poolBranch(actor, id, rev + 1);
  assert(!branchHead(cwd, branch), "目标分支已存在，请核实 " + branch);
  const retry = isRetry(row, op);
  // The deployed routes and delivery host also have writers outside the card graph.
  // Use their integrated tree for full claims, then verify each required head below.
  const needsHost =
    op === "claim" &&
    ([
      "A31",
      "C33",
      "D33",
      "E34",
      "E17",
      "E18",
      "X0218",
      "B30",
      "B32",
      "D32",
      "E23",
      "E24",
      "D31",
      "E31",
      "E33",
      "X0227",
      "D34",
      "B35",
      "A35",
      "D35",
      "E35",
      "X0198",
    ].includes(id) ||
      (row.op === "release" &&
        ["X0230", "X0232", "B26", "A33", "A34", "B31", "C28", "D29", "C34", "C35"].includes(id)));
  const base = retry
    ? sha(row.base)
    : needsHost
      ? sha(git(cwd, "rev-parse", "--verify", "refs/heads/always-on/integration^{commit}"))
      : assemble(
          cwd,
          prerequisites.map((p) => p.head),
        );
  const inputs = checkBaseline(snapshot, card, op, base, cwd);
  let start = base;
  if (retry) {
    start = retryStart(cwd, db.history(id), row, workCard(plan, card, row));
  } else if (row.prepared) {
    const slice = workCard(plan, card, { preparing: true });
    const head = sha(row.prepared.head);
    validateScope(slice, diffFiles(cwd, row.base, head));
    // Transfer only the reviewed patch, never the old slice's entire parent history.
    if (!hasIntegratedPreparation(cwd, slice, base, head)) {
      start = combine(cwd, base, head, "Carry reviewed work for " + id, row.base);
      validateScope(slice, diffFiles(cwd, base, start));
      assert(
        !git(cwd, "diff", "--name-only", head, start, "--", ...slice.files),
        "预做移植结果不符",
      );
    }
  }
  return { op, actor, id, rev, base, inputs, checkout: { ...tree, branch, start } };
}

export function verifyCheckout(cwd, row) {
  if (row.workspace) assert.equal(workspace(cwd).key, row.workspace, "请回领取工作树继续");
  if (row.checkout) {
    const { branch, start } = row.checkout;
    assert.equal(git(cwd, "branch", "--show-current"), branch, "请在本卡领取分支继续");
    assert.equal(git(cwd, "merge-base", sha(start), "HEAD"), start, "任务分支已偏离领取提交");
  } else if (row.base) {
    assert.equal(
      git(cwd, "merge-base", sha(row.base), "HEAD"),
      row.base,
      "请回手工领取的原分支继续",
    );
  }
}

export function activate(cwd, row) {
  const checkout = row.checkout;
  if (!checkout) return;
  const { workspace: key, prior, branch, start } = checkout;
  assert.equal(workspace(cwd).key, key, "已在另一个工作树领取，请回原工作树续做");
  const actual = git(cwd, "branch", "--show-current");
  if (actual !== branch) {
    assert.equal(idleTree(cwd).prior, prior, "领取后工作树已切换，保留现场，请核对原分支");
    const existing = branchHead(cwd, branch);
    if (existing) assert.equal(existing, sha(start), "同名分支已有其他提交，保留现场");
    git(
      cwd,
      "switch",
      "--quiet",
      "--no-overwrite-ignore",
      ...(existing ? [branch] : ["-c", branch, sha(start)]),
    );
  }
  verifyCheckout(cwd, row);
}
