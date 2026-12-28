import assert from "node:assert/strict";
import { git, validateScope } from "./evidence.mjs";
import { developmentHead } from "./ledger.mjs";

// Only these historical changesets are eligible. Adjacent changes remain visible
// to the reviewer but are never credited as work on this card.
const sources = new Map([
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
  verifySourceTip(cwd, row, files);
  return { base, head, files, excluded: paths.filter((f) => !files.includes(f)) };
}

export function verifySourceTip(cwd, row, files, tip) {
  const { base } = row;
  const target =
    tip ?? git(cwd, "rev-parse", "--verify", "refs/heads/always-on/integration^{commit}");
  assert.match(base ?? "", /^[0-9a-f]{40}$/);
  assert(Array.isArray(files) && files.length, "缺少来源文件清单");
  assert.equal(git(cwd, "merge-base", base, target), base, "复验提交缺少来源或前置");
  // Only the exact, already reviewed B31 follow-up can account for its own integrated patch.
  const reviewed = row.id === "B31" && developmentHead(row);
  const expected =
    reviewed &&
    reviewed !== base &&
    reviewed === row.proof.head &&
    git(cwd, "merge-base", reviewed, target) === reviewed
      ? reviewed
      : base;
  assert.equal(
    git(cwd, "diff", "--name-only", "--no-renames", expected, target, "--", ...files),
    "",
    "集成分支的来源文件已变，须重新核定",
  );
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
