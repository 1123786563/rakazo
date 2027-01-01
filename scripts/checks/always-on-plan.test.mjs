import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { checkLinks } from "../../docs/super-agent/always-on/lab/links.mjs";
import { linkDependencies } from "../../docs/super-agent/always-on/plan/agents/deps.mjs";
import {
  migrationPrefix,
  temporaryDatabase,
  validateDatabase,
} from "../../docs/super-agent/always-on/plan/agents/pg.mjs";
import { books, comparable, renderCard } from "../../docs/super-agent/always-on/plan/books.mjs";
import { prepareClaim, workspace } from "../../docs/super-agent/always-on/plan/checkout.mjs";
import {
  countPassed,
  git,
  validateScope,
  verify,
  workspaceFiles,
} from "../../docs/super-agent/always-on/plan/evidence.mjs";
import { onDisk } from "../../docs/super-agent/always-on/plan/extensions.mjs";
import { gitFixture } from "../../docs/super-agent/always-on/plan/git-fixture.mjs";
import { handoff } from "../../docs/super-agent/always-on/plan/handoff.mjs";
import {
  next,
  openLedger,
  remainingWork,
  teamPreview,
  transition,
  validateRun,
} from "../../docs/super-agent/always-on/plan/ledger.mjs";
import { preparationAncestors, workCard } from "../../docs/super-agent/always-on/plan/parallel.mjs";
import {
  bookPath,
  compile,
  dir,
  extend,
  graph,
  hash,
  lanes,
  livePlan,
  loadPlan,
  preflight,
  read,
  reviewer,
  schedule,
} from "../../docs/super-agent/always-on/plan/plan.mjs";

import {
  expansion,
  initialMembers,
  matchCards,
  simulateTeam,
  tenPersonSchedule,
} from "../../docs/super-agent/always-on/plan/team.mjs";

const plan = loadPlan();
const first = plan.map.get("A01");
const submission = {
  minutes: [10, 35, 20, 10, 10],
  normal: "同意图复用同一收据",
  fault: "不同预算无法复用",
  control: "移除预算比较后拒绝测试失败",
};
const review = {
  base: "1".repeat(40),
  head: "2".repeat(40),
  ci: "passed",
  run: "offline-fixture",
  observed: "独立验证正反输入",
  surface: "离线模拟样本",
};
const result = (card) => ({
  files: hash(card.id ?? card.test),
  command: card.command,
  exit: 0,
  passed: 2,
  skipped: 0,
  output: hash("test output"),
  ...(card.companionSuites && { companions: card.companionSuites.map(result) }),
  ...(card.regression
    ? {
        regression: result({
          id: card.regression,
          command: card.regressionSuite.command,
        }),
      }
    : {}),
});
const note = "隔离检查的回退依据";
const request = (op, rev, more = {}) => ({ op, id: first.id, actor: "A", rev, ...more });
const submit = (rev) => request("submit", rev, { proof: submission, run: result(first) });
const accept = (rev) =>
  request("accept", rev, { actor: reviewer.A, proof: review, run: result(first) });

test("five lanes start independently and every card reaches the final acceptance", () => {
  preflight(plan);
  assert.equal(
    hash(schedule(plan)),
    hash(read("schedule.md")),
    "Run node docs/super-agent/always-on/plan/board.mjs schedule",
  );
  assert.equal(new Set(Object.values(reviewer)).size, lanes.length);
  for (const lane of lanes) assert(lanes.includes(reviewer[lane]) && reviewer[lane] !== lane);
});

test("unusable or unsafe specifications cannot enter the board", () => {
  const source = first.spec;
  for (const patch of [
    { bad: "TBD" },
    { costs: [25, 35, 35, 25, 5] },
    { costs: [-1, 30, 30, 20, 15] },
    { input: {} },
    { test: "../wrong.test.ts" },
    { test: "packages/core/src/../escape.test.ts" },
    { test: "packages/core/src/a.test.ts --passWithNoTests" },
    { test: "packages/db/bad.postgres.test.ts" },
    { command: "true" },
    { bad: source.good },
    { symbol: "" },
    { mutation: "" },
    { writes: ["=packages/db/src/x.test.ts"] },
  ])
    assert.throws(() => compile({ ...source, ...patch }), assert.AssertionError);
});

test("only extension cards may write the three exact handoff paths", () => {
  const paths = [
    "pnpm-lock.yaml",
    "infra/sandboxes/cubesandbox/template.Dockerfile",
    "apps/mobile/app/(settings)/integrations.tsx",
  ];
  const extension = { ...first.spec, id: "X9999", number: 9999 };
  for (const file of paths) {
    for (const prefix of ["=", "+"]) {
      const card = compile({ ...extension, writes: [prefix + file] }, true);
      assert.deepEqual(card.scope, [{ file, add: prefix === "+" }]);
      assert(card.files.includes(file));
    }
    assert.throws(() => compile({ ...first.spec, writes: ["=" + file] }), /限定实现文件路径/);
    assert.throws(() => compile({ ...extension, writes: [file] }, true), /限定实现文件路径/);
  }
  for (const file of [
    "../pnpm-lock.yaml",
    "pnpm-lock.yaml.bak",
    "../infra/sandboxes/cubesandbox/template.Dockerfile",
    "infra/external.Dockerfile",
    "infra/sandboxes/cubesandbox/other.Dockerfile",
    "infra/sandboxes/cubesandbox/template.Dockerfile.bak",
    "infra/sandboxes/cubesandbox/template.dockerfile",
    "apps/mobile/app/(other)/admin.tsx",
    "apps/mobile/app/(settings)/other.tsx",
    "apps/mobile/app/(Settings)/integrations.tsx",
    "apps/mobile/app/(settings)/integrations.ts",
    "apps/mobile/app/(settings)/integrations.tsx.bak",
  ])
    assert.throws(
      () => compile({ ...extension, writes: ["=" + file] }, true),
      /限定实现文件路径/,
      file,
    );
  for (const write of ["xpnpm-lock.yaml", " pnpm-lock.yaml"])
    assert.throws(
      () => compile({ ...extension, writes: [write] }, true),
      /限定实现文件路径/,
      write,
    );
  assert.throws(
    () => compile({ ...extension, test: "apps/mobile/lib/(settings)/integrations.test.tsx" }, true),
    /指定安全的测试文件/,
  );
  assert.throws(
    () =>
      compile(
        {
          ...extension,
          writes: [
            "+packages/db/src/a.ts",
            "+packages/db/src/b.ts",
            "=pnpm-lock.yaml",
            "+packages/db/src/c.ts",
          ],
        },
        true,
      ),
    /实现文件上限/,
  );
  assert.throws(() => compile({ ...extension, command: "true" }, true), /禁止添加/);
});

test("any two writers of a file need a dependency even in different waves", () => {
  const second = { ...first, id: "B01", lane: "B" };
  assert.throws(() => graph([first, second]), /未交接/);
  assert.doesNotThrow(() => graph([first, { ...second, deps: ["A01"] }]));
  assert.throws(() => graph([first, { ...second, deps: ["X99"] }]), /前置不存在/);
  assert.throws(
    () =>
      graph([
        { ...first, deps: ["B01"] },
        { ...second, deps: ["A01"] },
      ]),
    /循环/,
  );
  assert.throws(() => graph([first, first]), /卡号重复/);
});

function installBoard(cwd) {
  const fixturePlan = join(cwd, "docs/super-agent/always-on/plan");
  cpSync(dir, fixturePlan, { recursive: true, dereference: true });
  cpSync(join(dir, "../../../engineering/team.json"), join(cwd, "docs/engineering/team.json"));
  cpSync(join(dir, "../mechanisms.md"), join(fixturePlan, "../mechanisms.md"));
  cpSync(join(dir, "../rollout.md"), join(fixturePlan, "../rollout.md"));
  symlinkSync(resolve(dir, "../../../../scripts"), join(cwd, "scripts"), "dir");
  return fixturePlan;
}

function manualClaimFixture(t) {
  const cwd = gitFixture(t);
  const board = join(installBoard(cwd), "board.mjs");
  const db = openLedger(plan, join(cwd, ".git/always-on-plan.sqlite"));
  t.after(() => db.close());
  const run = (...args) => git(cwd, ...args);
  function commit(...files) {
    for (const file of files) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), "fixture\n", { flag: "a" });
    }
    if (files.length) run("add", "--", ...files);
    run("commit", "-qm", "Fixture", "--allow-empty");
    return run("rev-parse", "HEAD");
  }
  function claim(id, rev, actor = "A") {
    const attempt = spawnSync(process.execPath, [board, "claim", actor, id, String(rev)], {
      cwd,
      encoding: "utf8",
    });
    if (attempt.status !== 0) throw Error(attempt.stderr, { cause: attempt.error });
    return JSON.parse(attempt.stdout).saved;
  }
  const automatic = (rev) =>
    prepareClaim(
      cwd,
      db,
      db.snapshot(),
      "A",
      { id: first.id, rev, prerequisites: [] },
      "claim",
      {},
    );
  return { db, run, commit, claim, automatic };
}

test("manual claim keeps scoped progress after a block or rejection on the original baseline", (t) => {
  const { db, run, commit, claim, automatic } = manualClaimFixture(t);
  const earlier = commit();
  const base = commit();
  assert.equal(claim(first.id, 0).base, base);
  commit(first.files[0]);
  db.apply(request("block", 1, { note }));
  db.apply(request("resume", 2, { note }));
  run("switch", "-q", "--detach", earlier);
  assert.throws(() => claim(first.id, 3), /原基线/);
  run("switch", "-q", "main");
  assert.throws(() => automatic(3), /手工领取的阻塞卡/);
  assert.throws(() => claim(first.id, 3, "B"), /原作者保留/);
  assert.equal(claim(first.id, 3).base, base);

  db.apply(submit(4));
  const head = commit(first.test);
  db.apply(request("reject", 5, { actor: reviewer.A, note }));
  assert.equal(claim(first.id, 6).base, base);
  const sent = db.apply({ ...submit(7), asyncReview: true, proof: { ...submission, head } });
  db.apply(request("reject", 8, { actor: sent.reviewer, note }));
  assert.equal(automatic(9).checkout.start, head);
  assert.equal(claim(first.id, 9).base, base);
  assert.equal(run("rev-parse", "HEAD"), head);

  db.apply(request("block", 10, { note }));
  db.apply(request("resume", 11, { note }));
  commit("unrelated");
  commit(first.test);
  assert.throws(() => claim(first.id, 12), /卡外文件/);
  assert.equal(db.history(first.id).length, 12);
});

test("manual claim requires updated inputs in the original baseline until release", (t) => {
  const { db, commit, claim } = manualClaimFixture(t);
  const base = commit();
  const reviewInput = (rev, head) => {
    db.apply(request("claim", rev, { base }));
    db.apply(submit(rev + 1));
    db.apply(
      request("review-local", rev + 2, {
        actor: reviewer.A,
        proof: { base, head, context: "fresh", observed: review.observed },
        run: result(first),
      }),
    );
  };
  const original = commit(...first.files);
  reviewInput(0, original);
  const id = "A02";
  db.apply(request("claim", 0, { id, base: original }));
  db.apply(request("block", 1, { id, note }));
  db.apply(request("resume", 2, { id, note }));
  db.apply(request("reject", 3, { actor: reviewer.A, note }));
  // Same tree, different reviewed commit. Only the original baseline lacks this input.
  const updated = commit();
  reviewInput(4, updated);
  assert.throws(() => claim(id, 3), /请先集成前置验收提交 A01/);
  assert.equal(db.history(id).length, 3);
  db.apply(request("release", 3, { id, actor: reviewer.A, note }));
  const fresh = claim(id, 4);
  assert.equal(fresh.base, updated);
  assert.deepEqual(fresh.inputs, { A01: updated });
});

function installTestRunner(cwd) {
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/usr/bin/env node
const assert = require("node:assert/strict");
const { existsSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { resolve } = require("node:path");
const [command, runner, entry, arg, spec] = process.argv.slice(2);
console.log("Test Files  1 passed (1)\\nTests  2 passed (2)");
// The checkout's old package script succeeds but never forwards the report path.
if (command === "test:integration" || existsSync("console-only")) process.exit(0);
const prefix = "--outputFile.json=";
let report, name;
if (runner === "tsx") {
  assert.deepEqual([command, entry, arg], ["exec", ${JSON.stringify(resolve(import.meta.dirname, "../../packages/testkit/src/cli/harness.ts"))}, "--integration"]);
  assert.equal(process.env.CI_POSTGRES_URL, process.env.RAKAZO_BOARD_POSTGRES_URL);
  assert.match(spec, /^--spec=/);
  writeFileSync("pg-launch.json", JSON.stringify(["pnpm", ...process.argv.slice(2)]));
  report = process.env.RAKAZO_BOARD_VITEST_REPORT;
  name = resolve(spec.slice("--spec=".length));
} else {
  assert.deepEqual([command, runner, entry], ["exec", "vitest", "run"]);
  report = process.argv.find((arg) => arg.startsWith(prefix)).slice(prefix.length);
  name = arg;
}
writeFileSync("verify-called", "");
if (existsSync("switch-branch")) execFileSync("git", ["switch", "-q", "other"]);
writeFileSync(report, JSON.stringify({
  success: true,
  numTotalTests: 2,
  numPassedTests: 2,
  testResults: [{
    name,
    status: "passed",
    assertionResults: ["positive", "negative"].map((fullName) => ({ fullName, status: "passed" })),
  }],
}));
`,
    { mode: 0o700 },
  );
  return bin;
}

test("the shared board verifies a legacy PostgreSQL checkout and its offline companions", (t) => {
  const cwd = realpathSync(gitFixture(t));
  const bin = installTestRunner(cwd);
  process.env.PATH = bin + ":" + process.env.PATH;
  process.env.RAKAZO_BOARD_POSTGRES_URL = "postgres://127.0.0.1:5541/" + temporaryDatabase("A");
  const card = livePlan(extend(plan, onDisk(plan))).map.get("A34");
  for (const file of card.files) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), "export {};\n");
  }
  git(cwd, "add", "--", ...card.files);
  git(cwd, "commit", "-q", "--no-gpg-sign", "-m", "Legacy checkout");
  const head = git(cwd, "rev-parse", "HEAD");
  const run = verify(card, cwd, "A");
  assert.equal(run.execution.head, head);
  validateRun(card, run, head);
  const { launch } = run.execution;
  const board = resolve(dir, "../../../..");
  assert.equal(launch.boardHead, git(board, "rev-parse", "HEAD"));
  assert.equal(
    launch.harnessHash,
    hash(readFileSync(join(board, "packages/testkit/src/cli/harness.ts"))),
  );
  assert.deepEqual(
    launch.argv.map((arg) => arg.replace("$BOARD_ROOT", board)),
    JSON.parse(readFileSync(join(cwd, "pg-launch.json"), "utf8")),
  );
  assert.equal(run.command, card.command);
  assert(run.companions.every((entry) => !entry.execution.launch));
  const stale = { ...launch, argv: run.command.split(" ") };
  assert.throws(
    () => validateRun(card, { ...run, execution: { ...run.execution, launch: stale } }, head),
    /启动参数/,
  );
  writeFileSync(join(cwd, "console-only"), "");
  assert.throws(() => verify(card, cwd, "A"), /缺少 Vitest JSON 报告/);
});

function submissionFixture(t, branch) {
  const cwd = gitFixture(t, branch);
  const fixturePlan = installBoard(cwd);
  const bin = installTestRunner(cwd);
  // Use a real Git baseline and scoped files, with a sentinel in place of Vitest.
  git(cwd, "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "Fixture");
  const base = git(cwd, "rev-parse", "HEAD");
  const ledger = openLedger(plan, join(cwd, ".git/always-on-plan.sqlite"));
  try {
    const checkout = branch
      ? { branch, start: base, workspace: workspace(cwd).key, prior: hash("fixture") }
      : undefined;
    ledger.apply(request("claim", 0, { base, checkout }));
  } finally {
    ledger.close();
  }
  for (const file of first.files) {
    const path = join(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "export {};\n");
  }
  const submitProof = (proof) => {
    writeFileSync(join(cwd, "proof.json"), JSON.stringify(proof));
    return spawnSync(
      process.execPath,
      [join(fixturePlan, "board.mjs"), "submit", "A", first.id, "1", "proof.json"],
      {
        cwd,
        encoding: "utf8",
        env: { ...process.env, PATH: bin + ":" + process.env.PATH, RAKAZO_BOARD_WORKTREE: "0" },
      },
    );
  };
  return { cwd, submitProof };
}

test("board submit rejects invalid proof before running the verification command", (t) => {
  const { cwd, submitProof } = submissionFixture(t);
  for (const [proof, message] of [
    [{ ...submission, normal: "正".repeat(501) }, /填写正例.*500/],
    [{ ...submission, fault: submission.normal }, /填写正例/],
    [{ ...submission, control: "短" }, /填写正例/],
    [{ ...submission, minutes: [1, 1, 0, 1, 1] }, /五段分钟数/],
  ]) {
    const attempt = submitProof(proof);
    assert.equal(attempt.status, 1, attempt.stderr);
    assert.match(attempt.stderr, message);
    assert(!existsSync(join(cwd, "verify-called")));
  }
  const valid = submitProof({ ...submission, normal: "正".repeat(500) });
  assert.equal(valid.status, 0, valid.stderr);
  assert(existsSync(join(cwd, "verify-called")));
  assert.equal(JSON.parse(valid.stdout).current.status, "review");
});

test("automatic submission stays claimed if verification switches to a different branch at the same head", (t) => {
  const branch = "always-on/pool-A-A01-r1";
  const { cwd, submitProof } = submissionFixture(t, branch);
  git(cwd, "add", "--", ...first.files);
  git(cwd, "commit", "-qm", "Scoped change");
  const head = git(cwd, "rev-parse", "HEAD");
  git(cwd, "branch", "other");
  writeFileSync(join(cwd, "switch-branch"), "");
  const attempt = submitProof({ ...submission, head });
  assert.equal(attempt.status, 1, attempt.stderr);
  assert.match(attempt.stderr, /领取分支/);
  assert.equal(git(cwd, "rev-parse", "HEAD"), head);
  assert.equal(git(cwd, "branch", "--show-current"), "other");
  git(cwd, "switch", "-q", branch);
  rmSync(join(cwd, "switch-branch"));
  const retry = submitProof({ ...submission, head });
  assert.equal(retry.status, 0, retry.stderr);
  const { saved } = JSON.parse(retry.stdout);
  assert.equal(saved.rev, 2);
  assert.equal(saved.claimBranch, branch);
});

async function integrationFixture(t) {
  // Keep the main checkout and its sibling rakazo-worktrees inside one private fixture.
  const parent = gitFixture(t);
  const cwd = join(parent, "main checkout");
  mkdirSync(cwd);
  renameSync(join(parent, ".git"), join(cwd, ".git"));
  const fixture = installBoard(cwd);
  const { integrate } = await import(pathToFileURL(join(fixture, "integrate.mjs")));
  return {
    cwd,
    integrate,
    ref: "refs/heads/always-on/integration",
    run: (...args) => git(cwd, ...args),
  };
}

test("integration checks each source at the selected tip and cleans only its recorded branch", async (t) => {
  const { cwd, integrate, ref } = await integrationFixture(t);
  const order = ["A01", "B01"].map((id) => ({ id, files: [id], deps: [] }));
  const state = new Map();
  for (const { id } of order) writeFileSync(join(cwd, id), "original");
  git(cwd, "add", "A01", "B01");
  git(cwd, "commit", "-qm", "Shared review head");
  const base = git(cwd, "rev-parse", "HEAD");
  git(cwd, "update-ref", ref, base);
  const branch = "always-on/pool-A-A01-r1";
  for (const name of [branch, "always-on/pool-A-A01-r999", "always-on/pool-J-B01-r999"])
    git(cwd, "branch", name, base);
  for (const { id } of order)
    state.set(id, {
      id,
      rev: 3,
      owner: id[0],
      status: "review",
      base,
      local: { context: "fresh", head: base },
      proof: { head: base, source: { files: [id] } },
      ...(id === "A01" ? { claimBranch: branch } : {}),
    });
  const snapshot = { plan: { ...graph(order), order }, state };
  const preview = () => integrate(snapshot, false, false);
  const initial = preview();
  assert.equal(initial.count, 2);
  assert.deepEqual(initial.cleanup.branches, ["refs/heads/" + branch]);
  writeFileSync(join(cwd, "A01"), "replaced");
  git(cwd, "commit", "-qam", "Change one credited file");
  git(cwd, "update-ref", ref, "HEAD", base);
  const current = preview();
  assert.equal(current.count, 1);
  assert.deepEqual(
    current.conflicts.map(([id]) => id),
    ["A01"],
  );
  assert.match(current.conflicts[0][1], /来源文件已变/);
  assert.deepEqual(current.cleanup.branches, []);
  assert.equal(git(cwd, "rev-parse", branch), base);
});

test("integration checks late B30 and B32 sources before D29 and still merges independent work", async (t) => {
  const { cwd, integrate, ref, run } = await integrationFixture(t);
  const live = livePlan(extend(plan, onDisk(plan)));
  const change = (id, text) => {
    const file = live.map.get(id).test;
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
    run("add", "--", file);
  };
  const commit = (id) => {
    run("commit", "-qm", id);
    return run("rev-parse", "HEAD");
  };
  const late = ["B30", "B32"];
  for (const id of late) change(id, "reviewed");
  const base = commit("Shared baseline");
  const reviewed = (id, head) => ({
    id,
    base,
    status: "review",
    local: { context: "fresh", head },
    proof: { head, ...(late.includes(id) && { source: { files: [live.map.get(id).test] } }) },
  });
  const state = new Map([...live.ancestors.get("D29")].map((id) => [id, reviewed(id, base)]));
  for (const id of ["D29", "B29"]) {
    run("switch", "-q", "--detach", base);
    change(id, "new");
    state.set(id, reviewed(id, commit(id)));
  }
  run("update-ref", ref, base);
  const snapshot = { plan: live, state };
  const fresh = integrate(snapshot, false, false);
  assert.deepEqual(fresh.conflicts, []);
  assert.deepEqual(fresh.merged.toSorted(), ["B29", "D29"]);
  for (const id of late) {
    run("switch", "-q", "--detach", base);
    change(id, "replaced");
    const tip = commit(id);
    run("update-ref", ref, tip);
    for (const apply of [false, true]) {
      const result = integrate(snapshot, apply, false);
      assert.deepEqual(result.merged, ["B29"]);
      assert.deepEqual(
        result.conflicts.map(([key]) => key),
        [id, "D29"],
      );
      assert.match(result.conflicts[0][1], /来源文件已变/);
      assert.match(result.conflicts[1][1], /等待前置归集/);
      assert.equal(run("rev-parse", ref), apply ? result.tip : tip);
      assert.equal(run("diff", "--name-only", tip, result.tip), live.map.get("B29").test);
    }
  }
});

function sharedClaims(base, ...ids) {
  const order = ids.map((id) => ({ id, files: [], deps: [] }));
  const state = new Map();
  for (const { id } of order) {
    const claimBranch = `always-on/pool-${id[0]}-${id}-r19`;
    state.set(id, {
      id,
      rev: 21,
      owner: id[0],
      claimBranch,
      status: "review",
      base,
      local: { context: "fresh", head: base },
      proof: { head: base },
    });
  }
  return { plan: { ...graph(order), order }, state };
}

test("cleanup skips symbolic and occupied branches and integration refuses an alias", async (t) => {
  const { integrate, ref, run } = await integrationFixture(t);
  run("commit", "-qm", "Shared head", "--allow-empty");
  const base = run("rev-parse", "HEAD");
  const main = "refs/heads/main";
  run("update-ref", ref, base);
  const snapshot = sharedClaims(base, "B31", "E24", "C01", "D01");
  const { state } = snapshot;
  const branch = (id) => `refs/heads/${state.get(id).claimBranch}`;
  run("symbolic-ref", branch("B31"), main);
  run("symbolic-ref", branch("E24"), ref);
  run("update-ref", branch("C01"), base);
  run("update-ref", branch("D01"), base);
  const check = (apply) => integrate(snapshot, apply, false);
  run("switch", "-q", state.get("C01").claimBranch);
  for (const apply of [false, true]) {
    const result = check(apply);
    assert.deepEqual(result.cleanup.branches, [branch("D01")]);
    assert.deepEqual(result.cleanup.errors, []);
    assert.equal(run("symbolic-ref", branch("B31")), main);
    assert.equal(run("symbolic-ref", branch("E24")), ref);
    for (const name of [main, ref, branch("C01")]) assert.equal(run("rev-parse", name), base);
  }
  assert.equal(run("for-each-ref", "--format=%(refname)", branch("D01")), "");
  run("switch", "-q", "always-on/integration");
  for (const apply of [false, true]) assert.throws(() => check(apply), /集成分支正在使用/);
  run("switch", "-q", "--detach", base);
  run("symbolic-ref", main, branch("C01"));
  for (const apply of [false, true]) assert.deepEqual(check(apply).cleanup.branches, []);
  assert.equal(run("rev-parse", main), base);
  run("symbolic-ref", main, ref);
  for (const apply of [false, true]) assert.throws(() => check(apply), /符号引用/);
  run("update-ref", "--no-deref", main, base);
  run("switch", "-q", "main");
  run("symbolic-ref", ref, main);
  for (const apply of [false, true]) assert.throws(() => check(apply), /符号引用/);
  assert.equal(run("symbolic-ref", ref), main);
  assert.equal(run("rev-parse", main), base);
});

test("cleanup preserves the rebasing branch and pending update-refs in a linked checkout", async (t) => {
  const { cwd, integrate, ref, run } = await integrationFixture(t);
  const commit = (text) => {
    writeFileSync(join(cwd, "file"), `${text}\n`);
    run("add", "file");
    run("commit", "-qm", text);
  };
  commit("base");
  run("branch", "upstream");
  commit("reviewed");
  const head = run("rev-parse", "HEAD");
  const snapshot = sharedClaims(head, "B31", "E24");
  const branch = snapshot.state.get("B31").claimBranch;
  const sibling = snapshot.state.get("E24").claimBranch;
  run("commit", "-qm", "Integrated", "--allow-empty");
  run("update-ref", ref, "HEAD");
  run("switch", "-q", "upstream");
  commit("conflict");
  const other = join(cwd, "linked checkout");
  run("worktree", "add", "-q", "-b", branch, other, head);
  for (const backend of ["--apply", "--update-refs"]) {
    run("branch", sibling, head);
    const result = spawnSync("git", ["rebase", backend, "upstream"], { cwd: other });
    assert.equal(result.status, 1);
    assert.equal(run("-C", other, "branch", "--show-current"), "");
    const expected = backend === "--apply" ? [`refs/heads/${sibling}`] : [];
    for (const apply of [false, true]) {
      const { cleanup } = integrate(snapshot, apply, false);
      assert.deepEqual(cleanup.branches, expected);
      assert.deepEqual(cleanup.errors, []);
      assert.equal(run("rev-parse", branch), head);
    }
    if (backend === "--apply") {
      run("-C", other, "rebase", "--abort");
    } else {
      assert.equal(run("rev-parse", sibling), head);
      writeFileSync(join(other, "file"), "resolved\n");
      run("-C", other, "add", "file");
      run("-C", other, "-c", "core.editor=true", "rebase", "--continue");
      assert.notEqual(run("rev-parse", branch), head);
      assert.equal(run("rev-parse", sibling), run("rev-parse", branch));
    }
  }
});

test("bisect keeps the original branch in the main checkout and a clean detached review tree", async (t) => {
  const { cwd, integrate, ref, run } = await integrationFixture(t);
  for (let i = 0; i < 5; i++) run("commit", "--allow-empty", "-qm", String(i));
  const head = run("rev-parse", "HEAD");
  run("update-ref", ref, head);
  const snapshot = sharedClaims(head, "B31", "E24");
  const claim = snapshot.state.get("B31").claimBranch;
  run("switch", "-qc", claim);
  const other = resolve(cwd, "../rakazo-worktrees/review-E24");
  run("worktree", "add", "-q", "--detach", other, head);
  run("bisect", "start", "HEAD", "HEAD~4");
  run("-C", other, "bisect", "start", "HEAD", "HEAD~4");
  const middle = run("-C", other, "rev-parse", "HEAD");
  const row = snapshot.state.get("E24");
  row.at = "2000-01-01 00:00:00";
  row.base = run("rev-parse", `${middle}^`);
  row.local.head = middle;
  row.proof.head = middle;
  for (const apply of [false, true]) {
    assert.deepEqual(integrate(snapshot, apply).cleanup, {
      branches: [],
      worktrees: [],
      errors: [],
    });
    assert.equal(run("rev-parse", claim), head);
    assert.equal(run("-C", other, "rev-parse", "HEAD"), middle);
  }
  run("-C", other, "bisect", "reset", middle);
  assert.equal(spawnSync("git", ["cherry-pick", "HEAD"], { cwd: other }).status, 1);
  assert.equal(run("-C", other, "status", "--porcelain"), "");
  for (const apply of [false, true])
    assert.deepEqual(integrate(snapshot, apply).cleanup.worktrees, []);
  run("-C", other, "cherry-pick", "--abort");
  run("bisect", "reset");
  run("switch", "-q", "always-on/integration");
  run("bisect", "start", "HEAD", "HEAD~4");
  for (const apply of [false, true])
    assert.throws(() => integrate(snapshot, apply), /集成分支正在使用/);
  run("bisect", "reset", head);
  const path = realpathSync(other);
  for (const apply of [false, true])
    assert.deepEqual(integrate(snapshot, apply).cleanup, {
      branches: [`refs/heads/${claim}`],
      worktrees: [path],
      errors: [],
    });
  assert(!existsSync(other));
  assert.equal(run("for-each-ref", "--format=%(refname)", `refs/heads/${claim}`), "");
});

async function pendingIntegration(t) {
  const { cwd, integrate, ref, run } = await integrationFixture(t);
  run("commit", "--allow-empty", "-qm", "Base");
  const base = run("rev-parse", "HEAD");
  run("update-ref", ref, base);
  writeFileSync(join(cwd, "file"), "reviewed\n");
  run("add", "file");
  run("commit", "-qm", "Reviewed");
  const head = run("rev-parse", "HEAD");
  const snapshot = sharedClaims(head, "B31");
  snapshot.plan.ordered[0].files.push("file");
  const row = snapshot.state.get("B31");
  row.base = base;
  run("branch", row.claimBranch, head);
  return { cwd, integrate, ref, run, base, head, snapshot, row };
}

for (const finish of ["--continue", "--skip", "--abort"]) {
  test(`a completed rebase (${finish}) does not block unrelated integration or cleanup`, async (t) => {
    const { cwd, integrate, ref, run, base, head, snapshot, row } = await pendingIntegration(t);
    const other = join(cwd, "other checkout");
    run("worktree", "add", "-q", "-b", "other", other, head);
    run("switch", "-q", "-c", "upstream", base);
    writeFileSync(join(cwd, "file"), "conflict\n");
    run("add", "file");
    run("commit", "-qm", "Upstream");
    assert.equal(spawnSync("git", ["rebase", "upstream"], { cwd: other }).status, 1);
    if (finish === "--continue") {
      writeFileSync(join(other, "file"), "resolved\n");
      run("-C", other, "add", "file");
    }
    run("-C", other, "-c", "core.editor=true", "rebase", finish);
    assert.equal(run("-C", other, "branch", "--show-current"), "other");
    assert.equal(run("-C", other, "status", "--porcelain"), "");
    // Some Git versions leave the last conflicting commit here even after success.
    const marker = join(run("-C", other, "rev-parse", "--absolute-git-dir"), "REBASE_HEAD");
    if (finish !== "--abort" && !existsSync(marker)) writeFileSync(marker, head + "\n");
    for (const apply of [false, true]) {
      const result = integrate(snapshot, apply, false);
      assert.deepEqual(result.merged, ["B31"]);
      assert.deepEqual(result.cleanup.branches, [`refs/heads/${row.claimBranch}`]);
      assert.deepEqual(result.cleanup.errors, []);
      assert.equal(run("rev-parse", ref), apply ? result.tip : base);
    }
  });
}

test("incomplete rebase metadata cannot authorize cleanup or an integration update", async (t) => {
  const { cwd, integrate, ref, run, base, head, snapshot, row } = await pendingIntegration(t);
  const other = join(cwd, "interrupted checkout");
  run("worktree", "add", "-q", "--detach", other, head);
  const rebase = join(run("-C", other, "rev-parse", "--absolute-git-dir"), "rebase-merge");
  mkdirSync(rebase);
  for (const apply of [false, true])
    assert.throws(() => integrate(snapshot, apply, false), /无法确认工作树占用状态/);
  assert.equal(run("rev-parse", ref), base);
  assert.equal(run("rev-parse", row.claimBranch), head);
  rmSync(rebase, { recursive: true });
  const result = integrate(snapshot, true, false);
  assert.deepEqual(result.merged, ["B31"]);
  assert.equal(run("rev-parse", ref), result.tip);
  assert.deepEqual(result.cleanup.branches, [`refs/heads/${row.claimBranch}`]);
});

test("a claim survives reading from SQLite, a rejected change does not unlock dependants", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const take = () => next(plan, db.state(), "A").card;
  assert.throws(() => db.apply(request("claim", 0, { id: "A02" })));
  db.apply(request("claim", 0));
  assert.throws(() => db.apply(request("claim", 0)));
  assert.throws(() => db.apply(request("claim", 0, { id: "A02" })));
  for (const bad of [
    { exit: 1 },
    { skipped: 1 },
    { passed: 0 },
    { command: "true" },
    { files: "" },
  ])
    assert.throws(() => db.apply({ ...submit(1), run: { ...result(first), ...bad } }));
  assert.throws(() => db.apply({ ...submit(1), proof: {} }));
  db.apply(submit(1));
  assert.deepEqual(next(plan, db.state(), reviewer.A).check, ["A01"]);
  assert.throws(() => db.apply({ ...accept(2), actor: "A" }));
  assert.throws(() => db.apply({ ...accept(2), proof: { ...review, ci: "pending" } }));
  assert.throws(() =>
    db.apply({ ...accept(2), run: { ...result(first), files: hash("changed") } }),
  );
  db.apply(request("reject", 2, { actor: reviewer.A, note }));
  assert.equal(take().id, "A01");
  assert.equal(take().status, "ready");
  assert.throws(() => db.apply(accept(2)));
  db.apply(request("claim", 3));
  db.apply(submit(4));
  db.apply(accept(5));
  assert.equal(take().id, "A02");
  assert.deepEqual(
    db.history("A01").map((r) => r.op),
    ["claim", "submit", "reject", "claim", "submit", "accept"],
  );
});

test("a blocked card frees its lane, then takes priority after the current work finishes", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const pick = () => next(plan, db.state(), "C").card;
  const change = (op, card, actor = "C", proof) =>
    db.apply({
      id: card.id,
      rev: card.rev,
      actor,
      op,
      note,
      proof,
      run: result(plan.map.get(card.id)),
    });
  change("claim", pick());
  const submitted = change("submit", pick(), "C", submission);
  change("accept", submitted, reviewer.C, review);
  const waiting = change("block", change("claim", pick()));
  const other = change("claim", pick());
  assert.notEqual(other.id, waiting.id);
  change("resume", waiting);
  assert.equal(pick().id, other.id);
  change("release", other, reviewer.C);
  assert.equal(pick().id, waiting.id);
  assert.throws(() => change("submit", other, "C", submission), /过期版本/);
});

test("the reviewer must see one complete test suite and a bounded change", () => {
  const header = "Test Files  1 passed (1)\nTests  ";
  assert.equal(countPassed(header + "2 passed (2)"), 2);
  for (const tail of [
    "0 passed (0)",
    "1 passed (1)",
    "2 passed (3)",
    "2 passed | 1 skipped (3)",
    "2 passed (2)\nTests 3 passed (3)",
  ]) {
    assert.throws(() => countPassed(header + tail));
  }
  validateScope(first, first.files);
  for (const files of [
    [first.test],
    [first.files[0]],
    [...first.files, "packages/db/src/index.ts"],
  ]) {
    assert.throws(() => validateScope(first, files));
  }
});

test("independent simulated reviews can unlock the whole graph without early completion", () => {
  const state = new Map();
  const apply = (r) => state.set(r.id, transition(plan, state, r));
  for (const wave of plan.waves) {
    for (const lane of lanes) {
      const id = wave[lanes.indexOf(lane)];
      const offer = next(plan, state, lane);
      if (offer.continuation) assert(plan.map.get(offer.card.id).deps.includes(offer.continuation));
      if (offer.suggested) {
        assert.equal(offer.ready[0], offer.suggested);
        assert(
          plan.map.get(offer.suggested).deps.every((d) => state.get(d)?.status === "accepted"),
        );
      }
      if (!id) continue;
      assert(offer.ready.includes(id));
      const card = plan.map.get(id);
      for (const d of card.deps) assert.equal(state.get(d)?.status, "accepted");
      apply({ op: "claim", actor: lane, id, rev: 0 });
      apply({ op: "submit", actor: lane, id, rev: 1, proof: submission, run: result(card) });
    }
    for (const id of wave.filter(Boolean)) {
      const card = plan.map.get(id);
      const r = {
        op: "accept",
        actor: reviewer[card.lane],
        id,
        rev: 2,
        proof: review,
        run: result(card),
      };
      if (card.stage === "G7")
        assert.throws(() => apply({ ...r, proof: { ...review, surface: "" } }));
      apply(r);
    }
  }
  assert.equal(
    [...state.values()].filter((x) => x.status === "accepted").length,
    plan.cards.length,
  );
  for (const lane of lanes) assert.equal(next(plan, state, lane).card, null);
});

function addition(name, deps = []) {
  const spec = {
    ...first.spec,
    deps,
    title: "补充审批边界 " + name,
    writes: [],
    test: "packages/core/src/node/extra-" + name + ".test.ts",
  };
  delete spec.id;
  delete spec.number;
  return spec;
}

test("one reproducible task book per stable identifier with real evidence, scope and handoffs", () => {
  books(plan, true);
  const withExtra = extend(plan, onDisk(plan));
  for (const c of withExtra.cards) {
    const doc = renderCard(withExtra, c);
    assert.deepEqual(
      Array.from(doc.matchAll(/^## (\d+)\. /gm), (m) => Number(m[1])),
      Array.from({ length: 13 }, (_, i) => i + 1),
    );
    assert.deepEqual(JSON.parse(doc.split("```json\n")[1].split("\n```")[0]), c.input);
    for (const file of c.files) assert(doc.includes("`" + file + "`"), c.id + " 文件缺失");
    assert(doc.includes(c.command) && doc.includes("check " + c.id) && doc.includes(c.mutation));
    assert(!doc.includes("undefined"));
    assert((doc.match(/^- \[ \]/gm) ?? []).length >= 5);
  }
});

test("new developers and tasks never displace claimed or submitted work, or reopen accepted work", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const pick = (actor) => next(db.plan(), db.state(), actor, db.members());
  const claim = db.apply(request("claim", 0));
  const before = db.history("A01");
  assert.throws(() => db.joinMember("A", ["D"]));
  assert.throws(() => db.joinMember("new", ["Z"]));
  assert.equal(db.joinMember("F", ["A", "B"]).added, true);
  assert.equal(db.joinMember("F", ["B", "A"]).added, false);
  assert.equal(db.joinMember("G", ["C"]).added, true);
  assert(!pick("F").ready.includes("A01"));
  const { id } = db.add(addition("one"));
  assert.equal(db.add(addition("one")).added, false);
  assert.throws(() => db.add({ ...addition("bad"), test: first.test }), /未交接/);
  assert.throws(() => db.add(addition("missing", ["X9999"])), /前置不存在/);
  assert.throws(() => db.add({ ...addition("bad"), id: "A01" }), /覆盖/);
  assert.throws(() => db.apply(request("claim", 0, { id, actor: "F", reviewer: "F" })));
  db.apply(request("claim", 0, { id, actor: "F", reviewer: "G" }));
  assert.equal(pick("F").card.reviewer, "G");
  assert.throws(() => db.apply(request("claim", 0, { id: "B01", actor: "F" })), /在办/);
  assert.deepEqual(db.history("A01"), before);
  assert.equal(pick("A").card.cardHash, claim.cardHash);
  db.apply(submit(1));
  const pending = db.history("A01");
  const child = db.add(addition("two", ["A01"]));
  db.joinMember("H", ["A"]);
  assert(!pick("H").ready.includes(child.id));
  assert.deepEqual(db.history("A01"), pending);
  db.apply(accept(2));
  const done = db.history("A01");
  assert(pick("H").ready.includes(child.id));
  assert.equal(pick("A").card.id, "A02");
  const spec = db.plan().map.get(id).spec;
  assert.deepEqual(db.sync([spec]), []);
  assert.throws(() => db.sync([{ ...spec, title: "不可重新定义已登记任务" }]), /同号/);
  db.add(addition("three", ["A01", child.id]));
  assert.deepEqual(db.history("A01"), done);
  assert.equal(db.plan().cards.length, plan.cards.length + 3);
  assert.deepEqual(db.plan().waves, plan.waves);
  assert.equal(renderCard(plan, first), renderCard(db.plan(), first));
});

test("an extension sharing a file must follow every earlier writer, including other extensions", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const original = addition("one");
  const { id } = db.add(original);
  const second = { ...addition("two"), test: original.test, existingTest: true };
  assert.throws(() => db.add(second), /未交接/);
  const after = db.add({ ...second, deps: [id] });
  assert(!next(db.plan(), db.state(), "A").ready.includes(after.id));
  const rows = db
    .plan()
    .cards.filter((c) => c.extension)
    .map((c) => c.spec);
  const fresh = openLedger(plan, ":memory:");
  t.after(() => fresh.close());
  assert.throws(() => fresh.sync([rows[1]]), /前置/);
  assert.deepEqual(fresh.sync(rows), [id, after.id]);
  assert.deepEqual(fresh.sync(rows), []);
  assert.deepEqual(fresh.plan().map.get(after.id).deps, [id]);
});

test("a change submitted before rejection stays in scope on the next attempt", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  db.apply(request("claim", 0, { base: review.base }));
  db.apply(submit(1));
  db.apply(request("reject", 2, { actor: reviewer.A, note }));
  const retry = db.apply(request("claim", 3, { base: review.base }));
  assert.equal(retry.base, review.base);
  db.apply(submit(4));
  assert.throws(
    () => db.apply({ ...accept(5), proof: { ...review, base: "a".repeat(40) } }),
    /基线/,
  );
  db.apply(accept(5));
});

test("the published proposal can be enrolled and replayed in an empty ledger", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const proposal = JSON.parse(read("addition-example.json"));
  const { id, added } = db.add(proposal);
  assert(added);
  assert.equal(db.add(proposal).added, false);
  assert.equal(db.plan().map.get(id).test, proposal.test);
  assert(next(db.plan(), db.state(), proposal.lane).ready.includes(id));
});

test("test paths that an offline single-suite run cannot discover are rejected", () => {
  for (const file of [
    "packages/core/out/src/missing.postgres.test.ts",
    "packages/core/tests/missing.test.ts",
    "apps/mobile/src/missing.test.ts",
    "apps/api/src/missing.test.tsx",
    "apps/desktop/src/missing.e2e.test.ts",
    "packages/adapters/src/missing.canary.test.ts",
    "packages/db/src/missing.backup.test.ts",
    "packages/testkit/src/product/journeys.test.ts",
  ])
    assert.throws(() => compile({ ...first.spec, test: file }), assert.AssertionError, file);
});

test("every task book, schedule, guide and local source link resolves", () => {
  const enrolled = extend(plan, onDisk(plan)).cards;
  const markdown = globSync("08-tasks/**/TASK-*.md", { cwd: join(dir, "..") });
  assert.deepEqual(markdown.sort(), enrolled.map((c) => "08-tasks/" + bookPath(c)).sort());
  const scan = checkLinks(["08-tasks/**/*.md", "plan/**/*.md"]);
  assert(scan.documents > enrolled.length && scan.anchors >= enrolled.length);
});

test("independent local review records evidence and unlocks development while CI remains outstanding", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const independent = db.add(addition("independent")).id;
  db.apply(request("claim", 0, { base: review.base }));
  db.apply({ ...submit(1), proof: { ...submission, head: review.head } });
  const local = request("review-local", 2, {
    actor: reviewer.A,
    proof: { context: "fresh", base: review.base, head: review.head, observed: review.observed },
    run: result(first),
  });
  for (const bad of [
    { actor: "A" },
    { proof: { ...local.proof, head: "b".repeat(40) } },
    { proof: { ...local.proof, observed: "" } },
    { proof: { ...local.proof, ci: "passed" } },
    { run: { ...local.run, files: hash("changed") } },
  ])
    assert.throws(() => db.apply({ ...local, ...bad }));
  const saved = db.apply(local);
  assert.equal(saved.status, "review");
  assert.equal(saved.proof.normal, submission.normal);
  assert.equal(saved.local.observed, review.observed);
  assert.throws(() => db.apply({ ...local, rev: 3 }));
  for (const actor of ["A", reviewer.A]) {
    const queue = next(db.plan(), db.state(), actor);
    assert.deepEqual(queue.pendingCI, ["A01"]);
    assert.deepEqual(queue.check, []);
  }
  assert(next(db.plan(), db.state(), "A").ready.includes(independent));
  assert(next(db.plan(), db.state(), "A").ready.includes("A02"));
  assert.throws(
    () => db.apply(request("claim", 0, { id: "A02", inputs: { A01: "wrong" } })),
    /前置提交变化/,
  );
  assert.throws(() => db.apply({ ...accept(3), proof: { ...review, head: "3".repeat(40) } }));
  assert.throws(() => db.apply({ ...accept(3), proof: { ...review, ci: "pending" } }));
  db.apply(accept(3));
  assert.deepEqual(next(db.plan(), db.state(), "A").pendingCI, []);
  assert(next(db.plan(), db.state(), "A").ready.includes("A02"));
});

test("the trigger change must update and pass the exhaustive tool history policy", () => {
  const card = plan.map.get("C01");
  assert.throws(
    () =>
      validateScope(
        card,
        card.files.filter((f) => f !== card.regression),
      ),
    /配套回归/,
  );
  const state = new Map();
  const claim = transition(plan, state, { op: "claim", actor: "C", id: "C01", rev: 0 });
  state.set(claim.id, claim);
  const submit = {
    op: "submit",
    actor: "C",
    id: "C01",
    rev: 1,
    proof: submission,
    run: result(card),
  };
  assert.throws(
    () => transition(plan, state, { ...submit, run: { ...submit.run, regression: undefined } }),
    /正反例/,
  );
  assert.throws(
    () =>
      transition(plan, state, {
        ...submit,
        run: { ...submit.run, regression: { ...submit.run.regression, skipped: 1 } },
      }),
    /正反例/,
  );
  assert.equal(transition(plan, state, submit).status, "review");
});

test("owner read policy must update and rerun the preceding schema suite on PostgreSQL", () => {
  const card = plan.map.get("A03");
  const schema = plan.map.get("A02").test;
  assert.equal(card.regression, schema);
  assert.equal(card.regressionSuite.pg, true);
  assert.equal(card.regressionSuite.command, "pnpm test:integration --spec=" + schema);
  assert.throws(
    () =>
      validateScope(
        card,
        card.files.filter((file) => file !== schema),
      ),
    /配套回归/,
  );
  validateScope(card, card.files);
  const run = result(card);
  for (const patch of [{ command: "pnpm exec vitest run " + schema }, { skipped: 1 }, { exit: 1 }])
    assert.throws(() => validateRun(card, { ...run, regression: { ...run.regression, ...patch } }));
  validateRun(card, run);
  assert.throws(
    () => preflight(plan, { ...card, regression: "packages/db/src/missing.postgres.test.ts" }),
    /配套回归/,
  );
});

test("goal routes share the mandatory PostgreSQL authorization companion in order", (t) => {
  const authorization = "packages/testkit/src/product/authorization.test.ts";
  const ids = ["E13", "E20", "E17", "E18"];
  assert.deepEqual(new Set(plan.writes.get(authorization)), new Set(ids));
  const cwd = mkdtempSync(join(tmpdir(), "rakazo-goal-authorization-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const [index, id] of ids.entries()) {
    const card = plan.map.get(id);
    if (index) assert(plan.ancestors.get(id).has(ids[index - 1]));
    assert.deepEqual(card.regressionSuite, {
      test: authorization,
      pg: true,
      command: "pnpm test:integration --spec=" + authorization,
    });
    assert.throws(() => compile({ ...card.spec, test: authorization }), /离线单测/);
    assert.throws(
      () =>
        validateScope(
          card,
          card.files.filter((file) => file !== authorization),
        ),
      /配套回归/,
    );
    validateScope(card, card.files);

    const run = result(card);
    validateRun(card, run);
    assert.throws(() => validateRun(card, { ...run, regression: undefined }));
    for (const patch of [{ command: "pnpm exec vitest run " + authorization }, { skipped: 1 }])
      assert.throws(() =>
        validateRun(card, { ...run, regression: { ...run.regression, ...patch } }),
      );

    for (const file of card.files) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), "before");
    }
    const before = workspaceFiles(card, cwd);
    writeFileSync(join(cwd, authorization), "after");
    assert.notEqual(workspaceFiles(card, cwd), before);
  }
  assert.throws(() => compile({ ...first.spec, test: authorization }), /离线单测/);
  assert.throws(
    () => graph(ids.map((id) => ({ ...plan.map.get(id), deps: [], files: [authorization] }))),
    /未交接/,
  );
});

function assertSubagentTarget(target) {
  assert.deepEqual(target, {
    providerInstanceId: "claudeAgent",
    model: "claude-sonnet-5-5",
  });
}

test("handoff reflects shared claims and preserves rejection details after local review", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const mine = () => handoff(db.snapshot(), "A");
  const before = mine();
  db.apply(request("claim", 0, { id: "B01", actor: "B", base: review.base }));
  assert(before.ready.some((c) => c.id === "B01"));
  assert(!mine().ready.some((c) => c.id === "B01"));
  assert.notEqual(mine().token, before.token);
  assert.equal(mine().suggested, before.suggested);
  db.apply(request("claim", 0, { base: review.base }));
  const implementation = mine().items[0];
  assert.deepEqual(implementation.swarm.files, first.files);
  assert.equal(implementation.swarm.parallelism, 1);
  assertSubagentTarget(implementation.delegate.target);
  db.apply(submit(1));
  assert.equal(mine().items[0].swarm, undefined);
  assert.equal(mine().items[0].delegate, undefined);
  assert.equal(handoff(db.snapshot(), reviewer.A).items[0].swarm, undefined);
  db.apply(
    request("review-local", 2, {
      actor: reviewer.A,
      proof: { context: "fresh", base: review.base, head: review.head, observed: review.observed },
      run: result(first),
    }),
  );
  const waiting = mine();
  assert.equal(waiting.items[0].action, "await-ci");
  db.apply(request("reject", 3, { actor: reviewer.A, note }));
  const returned = mine();
  assert.notEqual(returned.token, waiting.token);
  assert.deepEqual(returned.pendingCI, []);
  assert.equal(returned.items[0].note, note);
  assert.equal(returned.items[0].action, "reclaim");
});

test("a rejected parent stops downstream submission and local evidence cannot grant formal acceptance", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  db.apply(request("claim", 0, { base: review.base }));
  db.apply(submit(1));
  db.apply(
    request("review-local", 2, {
      actor: reviewer.A,
      proof: { context: "fresh", base: review.base, head: review.head, observed: review.observed },
      run: result(first),
    }),
  );
  const child = db.apply(request("claim", 0, { id: "A02", base: review.head }));
  assert.equal(child.inputs.A01, review.head);
  assert.throws(
    () => db.apply(request("accept", 1, { id: "A02", actor: reviewer.A })),
    /前置尚未正式验收/,
  );
  db.apply(request("reject", 3, { actor: reviewer.A, note }));
  assert.throws(() => db.apply(request("submit", 1, { id: "A02" })), /前置已退回/);
});

test("a submitted revision uses its own reviewer without occupying a developer", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const independent = db.add(addition("parallel")).id;
  db.apply(request("claim", 0, { base: review.base }));
  const record = db.apply({
    ...submit(1),
    asyncReview: true,
    proof: { ...submission, head: review.head },
  });
  assert.equal(record.reviewer, "review-A01-r2");
  assert.deepEqual(handoff(db.snapshot(), reviewer.A).check, []);
  const dispatch = handoff(db.snapshot(), "A").items[0];
  assert.equal(dispatch.action, "dispatch-review");
  assert.equal(dispatch.delegate.role, "review");
  assert.equal(dispatch.delegate.mode, "async");
  assertSubagentTarget(dispatch.delegate.target);
  assert.equal(dispatch.swarm, undefined);
  const idle = next(db.plan(), db.state(), "A");
  assert.equal(idle.ready[0], independent);
  assert(!idle.ready.includes(first.id));
  db.apply(request("claim", 0, { id: independent, base: review.base }));
  for (const actor of ["A", reviewer.A, "review-A01-r1"])
    assert.throws(() => db.apply(request("reject", 2, { actor, note })), /非本卡指定人员/);
  assert.throws(
    () => db.apply(request("reject", 2, { actor: record.reviewer, note: ".tmp/review.json" })),
    /不能仅传凭据文件路径/,
  );
  db.apply(request("reject", 2, { actor: record.reviewer, note }));
  assert.equal(next(db.plan(), db.state(), "A").card.id, independent);
});

test("ten seats finish the dependency graph without an early claim, double assignment or fake CI", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const members = new Map([...initialMembers(), ...expansion]);
  const published = simulateTeam(plan, members);
  assert.equal(published.actors.length, 10);
  assert.deepEqual(simulateTeam(plan, initialMembers()).waves, plan.waves);
  assert.equal(
    comparable(tenPersonSchedule(plan)),
    comparable(read("ten.md")),
    "Run board.mjs schedule",
  );
  assert.equal(published.waves.length, plan.critical.length);
  assert.equal(published.peak, 10);
  assert.equal(new Set(published.waves.flat().filter(Boolean)).size, plan.cards.length);
  const livePlan = db.plan();
  const schedule = simulateTeam(livePlan, members);
  const done = new Set();
  for (const [i, wave] of schedule.waves.entries()) {
    const snapshot = db.snapshot();
    const preview = teamPreview(snapshot);
    const live = Object.values(preview.suggested).map((item) => item.id);
    assert.equal(live.length, new Set(live).size);
    assert(wave.filter(Boolean).every((id) => live.includes(id)));
    assert(live.every((id) => preview.ready.includes(id)));
    for (const [actor, { id }] of Object.entries(preview.suggested)) {
      assert.equal(handoff(snapshot, actor).suggested, id);
      assert(handoff(snapshot, actor).ready.some((item) => item.id === id));
      assert(!(actor in preview.parallel.suggested));
    }
    const files = new Set();
    for (const [j, id] of wave.entries()) {
      if (!id) continue;
      const actor = schedule.actors[j],
        card = livePlan.map.get(id);
      assert(members.get(actor).includes(card.lane));
      assert(handoff(snapshot, actor).ready.some((entry) => entry.id === id));
      assert(!done.has(id));
      assert(card.deps.every((dep) => done.has(dep)));
      for (const file of card.files) {
        assert(!files.has(file), file);
        files.add(file);
      }
      db.apply({ op: "claim", id, actor, rev: 0, base: review.base });
    }
    if (i === 0) {
      const before = db.state();
      for (const [actor, roles] of expansion) db.joinMember(actor, roles);
      assert.deepEqual(db.state(), before);
      assert.equal(db.members().size, 10);
      assert.deepEqual(teamPreview(db.snapshot()).ready, []);
    }
    for (const [j, id] of wave.entries()) {
      if (!id) continue;
      const actor = schedule.actors[j],
        card = livePlan.map.get(id),
        run = result(card);
      const sent = db.apply({
        op: "submit",
        id,
        actor,
        rev: 1,
        run,
        asyncReview: true,
        proof: { ...submission, head: review.head },
      });
      assert.equal(sent.reviewer, "review-" + id + "-r2");
      assert.deepEqual(handoff(db.snapshot(), reviewer[card.lane]).check, []);
      db.apply({
        op: "review-local",
        id,
        actor: sent.reviewer,
        rev: 2,
        run,
        proof: {
          base: review.base,
          head: review.head,
          context: "fresh",
          observed: review.observed,
          surface: review.surface,
        },
      });
      done.add(id);
    }
  }
  const final = teamPreview(db.snapshot());
  assert.equal(final.pendingCI, plan.cards.length);
  assert.equal(final.accepted, 0);
  assert.deepEqual(final.ready, []);
});

test("team view separates review, rework and actual blockers without leaking evidence or taking a claim", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const alerts = () => teamPreview(db.snapshot()).attention;
  db.apply(request("claim", 0));
  db.apply(submit(1));
  const [reviewing] = alerts();
  assert.equal(reviewing.status, "review");
  assert(reviewing.waitingOnlyOnThis.includes("A02"));
  assert(!reviewing.waitingOnlyOnThis.includes("A18"));
  assert(!("proof" in reviewing) && !("note" in reviewing));
  db.apply(request("reject", 2, { actor: reviewer.A, note }));
  const independent = db.add(addition("available")).id;
  db.apply(request("claim", 0, { id: independent }));
  assert.equal(alerts()[0].op, "reject");
  assert.equal(alerts()[0].occupiedBy, independent);
  db.apply(request("block", 1, { id: independent, note }));
  assert.equal(alerts().find((r) => r.id === independent).status, "blocked");
  db.apply(request("claim", 3));
  db.apply(submit(4));
  db.apply(accept(5));
  assert.deepEqual(
    alerts().map((r) => r.id),
    [independent],
  );
  assert.equal(db.history("A01").length, 6);
});

test("a projected seat never takes a claim and only joins when it adds parallel work", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const first = teamPreview(db.snapshot());
  assert.equal(first.extra, 0);
  assert.deepEqual(first.invite, []);
  db.apply(request("claim", 0));
  const existing = db.history("A01");
  const id = db.add(addition("handover")).id;
  const preview = teamPreview(db.snapshot());
  assert.equal(preview.extra, 1);
  assert.equal(preview.invite.length, 1);
  const actor = preview.invite[0];
  assert.equal(preview.projected[actor].id, id);
  assert.equal(db.members().size, 5);
  db.joinMember(actor, expansion.get(actor));
  db.joinMember("relief", ["A"]);
  assert.deepEqual(db.history("A01"), existing);
  assert.equal(teamPreview(db.snapshot()).extra, 0);
  db.apply(request("claim", 0, { actor: "relief", id }));
  assert.throws(() => db.apply(request("claim", 0, { actor, id })), /过期版本/);
  for (const name of ["review-A01-r2", "PLAN"]) assert.throws(() => db.joinMember(name, ["A"]));
});

test("return and resume keep the implementation with its author until an explicit release", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  db.joinMember("G", expansion.get("G"));
  db.apply(request("claim", 0, { base: review.base }));
  const sent = db.apply({
    ...submit(1),
    asyncReview: true,
    proof: { ...submission, head: review.head },
  });
  db.apply(request("reject", 2, { actor: sent.reviewer, note }));
  assert.equal(handoff(db.snapshot(), "A").suggested, "A01");
  assert.throws(() => db.apply(request("claim", 3, { actor: "G" })), /非当前就绪卡/);
  assert.throws(
    () => db.apply(request("claim", 3, { base: review.head })),
    /请先交还再刷新领取基线/,
  );
  const retry = db.apply(request("claim", 3, { base: review.base }));
  assert.equal(retry.base, review.base);
  db.apply(request("block", 4, { note }));
  db.apply(request("resume", 5, { note }));
  assert.throws(() => db.apply(request("claim", 6, { actor: "G" })), /非当前就绪卡/);
  db.apply(request("release", 6, { actor: reviewer.A, note }));
  assert(!handoff(db.snapshot(), "A").items.some((item) => item.id === "A01"));
  const next = db.apply(request("claim", 7, { actor: "G", base: review.head }));
  assert.equal(next.base, review.head);
  assert.equal(next.owner, "G");
});

test("the previous writer gets priority while every free developer can pick up unreserved work", () => {
  const members = initialMembers();
  const state = new Map(
    plan.cards.map((card) => [
      card.id,
      {
        id: card.id,
        owner: card.lane,
        rev: 3,
        status: "accepted",
        proof: review,
      },
    ]),
  );
  state.delete("E32");
  const pick = (actor) => next(plan, state, actor, members);
  assert.equal(pick("E").suggested, "E32");
  assert.deepEqual(pick("C").ready, ["E32"]);
  state.set("E06", { id: "E06", owner: "E", status: "claimed", rev: 1 });
  assert.equal(pick("C").suggested, "E32");
  assert.equal(pick("C").continuation, "C07");
  assert.deepEqual(pick("D").ready, ["E32"]);
  const prior = state.get("C07");
  state.set("C07", { ...prior, status: "review" });
  assert.deepEqual(pick("C").ready, []);
  state.set("C07", prior);
  const save = (op, rev, actor) => {
    const row = transition(
      plan,
      state,
      { id: "E32", op, rev, actor, note, base: review.base },
      members,
    );
    state.set(row.id, row);
    return row;
  };
  assert.throws(() => save("claim", 0, "B"), /就绪卡/);
  assert.equal(save("claim", 0, "C").continuation, "C07");
  save("block", 1, "C");
  save("resume", 2, "C");
  state.delete("E06");
  assert(!pick("E").ready.includes("E32"));
  assert.equal(pick("C").suggested, "E32");
  save("release", 3, "B");
  assert(pick("C").ready.includes("E32"));
  assert(pick("E").ready.includes("E32"));
});

test("a multi-role member leaves the only eligible task for a specialist", () => {
  const members = new Map([
    ["F", ["C", "E"]],
    ["C", ["C"]],
  ]);
  const cards = ["C01", "E01"].map((id) => plan.map.get(id));
  const picks = matchCards(
    cards,
    members,
    new Map([
      ["F", 0],
      ["C", 85],
    ]),
  );
  assert.equal(picks.get("C").id, "C01");
  assert.equal(picks.get("F").id, "E01");
});

test("a new checkout shares external packages but resolves workspace code and caches locally", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "rakazo-deps-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const source = join(dir, "from");
  const target = join(dir, "to");
  for (const root of [source, target]) {
    mkdirSync(join(root, "packages/db"), { recursive: true });
    for (const file of ["pnpm-lock.yaml", "pnpm-workspace.yaml", ".pnpmfile.cjs"])
      writeFileSync(join(root, file), "pinned");
    for (const file of ["package.json", "packages/db/package.json"])
      writeFileSync(join(root, file), "{}");
  }
  const path = "node_modules/.pnpm";
  const modules = join(source, path);
  mkdirSync(join(modules, "external@1"), { recursive: true });
  mkdirSync(join(modules, "node_modules/@rakazo"), { recursive: true });
  mkdirSync(join(source, "node_modules/.vite"));
  symlinkSync("../../../../packages/db", join(modules, "node_modules/@rakazo/db"), "dir");
  writeFileSync(join(modules, "lock.yaml"), "stale");
  assert.throws(() => linkDependencies(target, source), /锁文件不符/);
  assert.equal(existsSync(join(target, "node_modules")), false);
  writeFileSync(join(modules, "lock.yaml"), "pinned");
  linkDependencies(target, source);
  const local = join(target, path);
  assert.equal(
    realpathSync(join(local, "node_modules/@rakazo/db")),
    realpathSync(join(target, "packages/db")),
  );
  assert.equal(realpathSync(join(local, "external@1")), realpathSync(join(modules, "external@1")));
  assert.equal(existsSync(join(target, "node_modules/.vite")), false);
  assert.throws(() => linkDependencies(target, source), /已存在/);
});

test("a shared Postgres template only covers an unchanged migration prefix", (t) => {
  const migrations = mkdtempSync(join(tmpdir(), "rakazo-prefix-"));
  t.after(() => rmSync(migrations, { recursive: true, force: true }));
  const add = (name, sql) => {
    mkdirSync(join(migrations, name), { recursive: true });
    writeFileSync(join(migrations, name, "migration.sql"), sql);
  };
  writeFileSync(join(migrations, "migration_lock.toml"), 'provider = "postgresql"');
  add("01", "SELECT 1");
  add("03", "SELECT 3");
  const original = migrationPrefix(migrations);
  add("04", "SELECT 4");
  const current = () => migrationPrefix(migrations, original.last);
  assert.deepEqual(current(), original);
  add("04", "-- deferred\nSELECT 4");
  assert.equal(current(), undefined);
  add("04", "SELECT 4");
  add("01", "SELECT 0");
  assert.notEqual(current().fingerprint, original.fingerprint);
  add("01", "SELECT 1");
  add("02", "SELECT 2");
  assert.notDeepEqual(current(), original);
  rmSync(join(migrations, "03"), { recursive: true });
  assert.equal(current(), undefined);
});

test("shared Postgres accepts the developer's temporary database and rejects fallback or cross-use", () => {
  const temp = "postgres://127.0.0.1:5541/rakazo_a_" + "a".repeat(32);
  for (const actor of [...initialMembers().keys(), ...expansion.keys()]) {
    const value = temp.replace("_a_", "_" + actor.toLowerCase() + "_");
    assert.equal(validateDatabase(value, actor), value);
  }
  for (const invalid of [
    undefined,
    "",
    temp.replace("5541", "5542"),
    temp.replace("127.0.0.1", "example.invalid"),
    temp.replace("_a_", "_f_"),
    temp.slice(0, -1),
    temp + "?host=example.invalid",
    temp + "#x",
    temp.slice(0, -33),
  ])
    assert.throws(() => validateDatabase(invalid, "A"), assert.AssertionError);
});

test("custom developers share the container without colliding with existing owners or copy names", () => {
  for (const actor of ["K", "a", "dev-next", "Z".repeat(40)]) {
    const name = temporaryDatabase(actor);
    const url = "postgres://127.0.0.1:5541/" + name;
    assert.equal(Buffer.byteLength(name), 41);
    assert.equal(validateDatabase(url, actor), url);
    for (const other of ["A", "Dev-next", "review-A01-r2", "PLAN"]) {
      assert.throws(() => validateDatabase(url, other));
    }
  }
  for (const invalid of ["", "PLAN", "review-A01-r2", "A' --", "A".repeat(41)])
    assert.throws(() => temporaryDatabase(invalid));
});

test("the remaining split excludes work in progress and withholds a blocked dependency chain", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const preview = () => teamPreview(db.snapshot());
  const original = preview();
  db.apply(request("claim", 0));
  assert.notEqual(original.token, preview().token);
  const active = remainingWork(db.snapshot());
  assert.equal(active.pinned, 1);
  assert.deepEqual(active.assumePass, ["A01"]);
  assert(!active.people.some((p) => p.ids.includes("A01")));
  assert.equal(active.people.filter((p) => p.registered).length, 5);
  const held = preview().token;
  db.apply(request("block", 1, { note }));
  const stopped = remainingWork(db.snapshot());
  assert.notEqual(held, preview().token);
  assert.deepEqual(stopped.stops, ["A01"]);
  assert(stopped.withheld.includes("E35") && stopped.withheld.includes("A02"));
  const all = [...stopped.withheld, ...stopped.people.flatMap((p) => p.ids)];
  assert.equal(new Set(all).size, plan.cards.length);
  assert.equal(all.length, plan.cards.length);
  const before = preview().token;
  db.joinMember("G", expansion.get("G"));
  assert.notEqual(before, preview().token);
  db.apply(request("resume", 2, { note }));
  const extension = db.add(addition("forecast", ["A01"]));
  const resumed = remainingWork(db.snapshot());
  assert.equal(resumed.people.find((p) => p.actor === "A").ids[0], "A01");
  assert(resumed.people.some((p) => p.ids.includes(extension.id)));
  assert.equal(resumed.withheld.length, 0);
  assert.equal(preview().token, preview().token);
  assert.equal(db.history("A01").length, 3);
});

test("a stale in-flight branch is never forecast as successful after its input changes", (t) => {
  const db = openLedger(plan, ":memory:");
  t.after(() => db.close());
  const local = (rev, head) =>
    db.apply(
      request("review-local", rev, {
        actor: reviewer.A,
        run: result(first),
        proof: { base: review.base, head, context: "fresh", observed: review.observed },
      }),
    );
  db.apply(request("claim", 0, { base: review.base }));
  db.apply(submit(1));
  local(2, review.head);
  db.joinMember("G", expansion.get("G"));
  db.apply(request("claim", 0, { id: "A02", actor: "G", base: review.head }));
  db.apply(request("reject", 3, { actor: reviewer.A, note }));
  assert(remainingWork(db.snapshot()).stops.includes("A02"));
  db.apply(request("claim", 4, { base: review.base }));
  db.apply(submit(5));
  local(6, "3".repeat(40));
  assert(remainingWork(db.snapshot()).stops.includes("A02"));
  db.apply(request("release", 1, { id: "A02", actor: reviewer.A, note }));
  const forecast = remainingWork(db.snapshot());
  assert.equal(forecast.stops.length, 0);
  assert(forecast.people.some((p) => p.ids.includes("A02")));
});

test("B31 reviews the two-file preparation separately from the mandatory native integration", () => {
  const live = livePlan(extend(plan, onDisk(plan)));
  const id = "B31";
  const card = live.map.get(id);
  const state = new Map();
  const satisfy = (ids) => {
    for (const key of ids)
      state.set(key, { id: key, status: "review", local: { context: "fresh", head: review.base } });
  };
  const apply = (op, actor, extra) => {
    const rev = state.get(id)?.rev ?? 0;
    const row = transition(live, state, { id, op, actor, rev, ...extra });
    state.set(id, row);
    return row;
  };
  satisfy(preparationAncestors(live, card));
  const slice = workCard(live, card, apply("prepare", "B", { base: review.base }));
  assert.deepEqual(slice.files, [
    "apps/mobile/lib/goals/CreateGoal.tsx",
    "apps/mobile/lib/goals/CreateGoal.test.tsx",
  ]);
  const [native] = card.companionSuites;
  validateScope(slice, slice.files);
  assert.throws(() => validateScope(slice, [...slice.files, native.test]), /超出/);
  assert.equal(slice.companionSuites, undefined);
  assert(!renderCard(live, slice).includes(native.test));
  const submit = (run, head) =>
    apply("submit", "B", { proof: { ...submission, head }, asyncReview: true, run });
  const inspect = (row, run) =>
    apply("review-local", row.reviewer, {
      run,
      proof: {
        context: "fresh",
        observed: review.observed,
        surface: review.surface,
        base: row.base,
        head: row.proof.head,
      },
    });
  const prepared = inspect(submit(result(slice), review.head), result(slice));
  assert.equal(prepared.status, "ready");
  assert.equal(prepared.prepared.head, review.head);
  satisfy(live.ancestors.get(id));
  const full = workCard(live, card, apply("claim", "B", { base: "3".repeat(40) }));
  validateScope(full, full.files);
  for (const missing of full.files)
    assert.throws(() =>
      validateScope(
        full,
        full.files.filter((file) => file !== missing),
      ),
    );
  const head = "4".repeat(40);
  assert.throws(() => submit(result(slice), head), /缺少配套/);
  const sent = submit(result(full), head);
  assert.throws(() => inspect(sent, result(slice)), /缺少配套/);
  const changed = result(full);
  changed.companions[0].passed++;
  assert.throws(() => inspect(sent, changed), /配套回归用例数/);
  assert.equal(inspect(sent, result(full)).local.head, head);
});

test("live briefs request only their own companion regressions", () => {
  const live = livePlan(extend(plan, onDisk(plan)));
  for (const card of live.cards.filter((c) => c.companionSuites)) {
    const brief = renderCard(live, card);
    for (const { test, command } of card.companionSuites) {
      assert(brief.includes(test), card.id);
      assert(brief.includes(command), card.id);
    }
    assert.equal(brief.includes("displayTitle: null"), card.id === "X0194", card.id);
    assert.equal(brief.includes("三套配套旧测试"), card.id === "X0194", card.id);
    assert(brief.includes(card.good) && brief.includes(card.bad), card.id);
  }
});

test("X0194 requires exactly its three companion suites", () => {
  const files = [
    "packages/db/src/goals/read.postgres.test.ts",
    "packages/db/src/goals/list.postgres.test.ts",
    "apps/api/src/goals/read.postgres.test.ts",
  ];
  const spec = JSON.parse(read("../08-tasks/extensions/X0194/spec.json"));
  const card = compile(spec, true);
  assert.deepEqual(card.files, [...spec.writes.map((file) => file.slice(1)), spec.test, ...files]);
  validateScope(card, card.files);
  for (const missing of files) {
    assert.throws(
      () =>
        validateScope(
          card,
          card.files.filter((file) => file !== missing),
        ),
      /缺少配套/,
    );
  }
  assert.throws(() => validateScope(card, [...card.files, "apps/api/src/goals/other.ts"]), /超出/);
  assert.throws(
    () => compile({ ...spec, writes: [...spec.writes, "=apps/api/src/goals/other.ts"] }, true),
    /实现文件上限/,
  );
  const other = compile({ ...spec, id: "X9999", number: 9999 }, true);
  assert.equal(other.companionSuites, undefined);
  assert.throws(() => validateScope(other, card.files), /超出/);

  const result = (suite) => ({
    command: suite.command,
    exit: 0,
    skipped: 0,
    passed: 2,
    files: hash("files"),
    output: hash("output"),
  });
  const companions = card.companionSuites.map(result);
  const primary = result(card);
  validateRun(card, { ...primary, companions });
  assert.throws(() => validateRun(card, primary), /缺少配套/);
  assert.throws(
    () => validateRun(card, { ...primary, companions: companions.slice(1) }),
    /数量不符/,
  );
  assert.throws(
    () => validateRun(card, { ...primary, companions: companions.toReversed() }),
    /必须通过/,
  );
  for (const entry of companions) {
    const skipped = companions.map((run) => (run === entry ? { ...run, skipped: 1 } : run));
    assert.throws(() => validateRun(card, { ...primary, companions: skipped }), /必须通过/);
  }
});
