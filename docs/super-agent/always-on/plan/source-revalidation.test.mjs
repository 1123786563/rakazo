import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { temporaryDatabase } from "./agents/pg.mjs";
import { git as runGit, workspaceFiles } from "./evidence.mjs";
import { onDisk } from "./extensions.mjs";
import { gitFixture } from "./git-fixture.mjs";
import { integrate } from "./integrate.mjs";
import { driftFiles, sourceDigest, verifySourceTip } from "./integrated-source.mjs";
import { developmentHead, missingDependencies, openLedger, transition } from "./ledger.mjs";
import { workCard } from "./parallel.mjs";
import { dir, extend, hash, livePlan, loadPlan } from "./plan.mjs";
import { integrationTip, prepareSourceReview, sourceBrief } from "./source-revalidation.mjs";

const published = loadPlan();
const live = livePlan(extend(published, onDisk(published)));
const ref = "refs/heads/always-on/integration";
const notes = {
  observed: "独立干净检出复跑通过，逐项核对来源差异",
  normal: "原批准的正例在当前来源上仍然通过",
  fault: "撤掉来源中的授权复核后反例失败",
  control: "恢复后全部用例通过且摘要与当前提交一致",
  surface: "手机原生控制器在离线组件测试中的证据",
};
const proofFor = (brief) => ({
  context: "fresh",
  head: brief.head,
  changed: brief.changed,
  ...notes,
});

// A stand-in for pnpm: it records every launch and writes one passing Vitest report.
function runner(t) {
  const root = mkdtempSync(join(tmpdir(), "sr-runner-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "bin");
  const control = join(root, "control");
  mkdirSync(bin);
  mkdirSync(control);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/usr/bin/env node
const assert = require("node:assert/strict");
const { appendFileSync, existsSync, writeFileSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { join, resolve } = require("node:path");
const args = process.argv.slice(2);
const control = process.env.SR_CONTROL;
const has = (name) => existsSync(join(control, name));
appendFileSync(join(control, "calls"), JSON.stringify(args.slice(0, 5)) + "\\n");
if (has("fail")) {
  console.error("fixture suite failed");
  process.exit(1);
}
if (has("dirty")) appendFileSync(resolve(process.env.SR_FILE), "// touched\\n");
if (has("move-head")) execFileSync("git", ["commit", "-qm", "race", "--allow-empty"]);
console.log(" Test Files  1 passed (1)\\n      Tests  2 passed (2)");
let suite, report;
if (args[1] === "tsx") {
  assert.deepEqual([args[0], args[3]], ["exec", "--integration"]);
  assert.match(args[4], /^--spec=/);
  assert.equal(process.env.CI_POSTGRES_URL, process.env.RAKAZO_BOARD_POSTGRES_URL);
  suite = args[4].slice(7);
  report = process.env.RAKAZO_BOARD_VITEST_REPORT;
} else {
  assert.deepEqual(args.slice(0, 3), ["exec", "vitest", "run"]);
  suite = args[3];
  report = args.find((arg) => arg.startsWith("--outputFile.json=")).slice("--outputFile.json=".length);
}
const status = has("skip") ? "skipped" : "passed";
writeFileSync(report, JSON.stringify({
  success: true,
  numTotalTests: 2,
  numPassedTests: 2,
  testResults: [{
    name: has("other") ? "other.test.ts" : suite,
    status: "passed",
    assertionResults: ["positive", "negative"].map((fullName) => ({ fullName, status })),
  }],
}));
`,
    { mode: 0o700 },
  );
  return {
    bin,
    control,
    calls: () =>
      existsSync(join(control, "calls"))
        ? readFileSync(join(control, "calls"), "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line).slice(0, 4))
        : [],
  };
}

// Puts the stand-in first on PATH for this process and every board it starts.
function useRunner(t) {
  const run = runner(t);
  process.env.PATH = `${run.bin}:${process.env.PATH}`;
  process.env.SR_CONTROL = run.control;
  return run;
}

// A private repository, a registered historical source and one reviewed local receipt.
function scenario(
  t,
  { id = "B31", owner = "B", shared = false, source, drift, before, afterSource } = {},
) {
  const cwd = realpathSync(gitFixture(t));
  const card = live.map.get(id);
  const git = (...args) => runGit(cwd, ...args);
  const put = (changes, message = "fixture") => {
    for (const [file, text] of Object.entries(changes)) {
      mkdirSync(dirname(join(cwd, file)), { recursive: true });
      writeFileSync(join(cwd, file), text);
    }
    git("add", "-A");
    git("commit", "-qm", message);
    return git("rev-parse", "HEAD");
  };
  const sourceFiles = source ?? card.files;
  const outside = card.files.filter((file) => !sourceFiles.includes(file));
  const content = (text, files) => Object.fromEntries(files.map((file) => [file, text]));
  before?.(cwd);
  const input = put({ ...content("v0\n", card.files), "outside.txt": "v0\n" });
  const sourceHead = put({ ...content("v1\n", sourceFiles), "outside.txt": "v1\n" });
  afterSource?.(cwd, { input, sourceHead });
  const base = shared ? sourceHead : put({ "review.txt": "reviewed\n" });
  const drifting = drift ?? [card.test, ...card.scope.map((entry) => entry.file)];
  const tip = put({
    ...content("v2\n", [...new Set(drifting), ...outside]),
    "later.txt": "later\n",
  });
  git("update-ref", ref, tip);
  git("switch", "-q", "--detach", tip);
  const paths = git("diff", "--name-only", "--no-renames", input, sourceHead)
    .split("\n")
    .filter(Boolean);
  const record = {
    base: input,
    head: sourceHead,
    files: paths.filter((file) => card.files.includes(file)),
    excluded: paths.filter((file) => !card.files.includes(file)),
  };
  const registry = new Map([[id, [sourceHead, hash(card.text), input]]]);
  const run = {
    command: card.command,
    exit: 0,
    passed: 2,
    skipped: 0,
    files: "a".repeat(64),
    output: "b".repeat(64),
  };
  const row = {
    id,
    actor: `review-${id}-r2`,
    op: "review-local",
    rev: 2,
    cardHash: hash(card.text),
    owner,
    reviewer: "D",
    base,
    claimBranch: `always-on/pool-${owner}-${id}-r1`,
    status: "review",
    proof: { head: base, base, sourceHead, source: record, ...notes, minutes: [1, 1, 1, 1, 1] },
    run,
    local: { base, head: base, sourceHead, context: "fresh", ...notes, source: record },
    localRun: { ...run, output: "c".repeat(64) },
    inputs: Object.fromEntries([...live.ancestors.get(id)].map((key) => [key, input])),
  };
  const state = new Map([
    ...[...live.ancestors.get(id)].map((key) => [
      key,
      { id: key, rev: 1, status: "accepted", owner: key[0], proof: { head: input } },
    ]),
    [id, row],
  ]);
  return {
    cwd,
    card,
    row,
    state,
    registry,
    base,
    tip,
    input,
    sourceHead,
    git,
    history: [{ id, actor: owner, op: "claim", rev: 1, base, status: "claimed" }, row],
  };
}

const briefFor = (s, patch = {}) =>
  sourceBrief({
    plan: live,
    state: s.state,
    history: s.history,
    cwd: s.cwd,
    id: s.card.id,
    rev: s.row.rev,
    registry: s.registry,
    ...patch,
  });
const prepare = (s, brief, patch = {}) =>
  prepareSourceReview({
    plan: live,
    state: s.state,
    history: s.history,
    cwd: s.cwd,
    card: s.card,
    row: s.row,
    actor: brief.reviewer,
    rev: s.row.rev,
    proof: proofFor(brief),
    pgOwner: s.row.owner,
    registry: s.registry,
    ...patch,
  });
const record$ = (s, prepared, extra = {}) =>
  transition(live, s.state, {
    op: "review-source",
    id: s.card.id,
    actor: prepared.sourceReview.reviewer,
    rev: s.row.rev,
    sourceReview: prepared.sourceReview,
    run: prepared.run,
    ...extra,
  });
const collect = (s, state = s.state, apply = false) =>
  integrate({ plan: live, state }, apply, { only: s.card.id, cwd: s.cwd, registry: s.registry });
// Only the disposable ledger of a private fixture is seeded; no shared ledger is opened.
function seedLedger(t, s, extensions = false, target) {
  const file = target ?? join(tmpdir(), `sr-ledger-${process.pid}-${Math.random()}.sqlite`);
  if (!target) t.after(() => rmSync(file, { force: true }));
  const writer = openLedger(published, file);
  if (extensions) writer.sync(onDisk(published));
  writer.close();
  const raw = new DatabaseSync(file);
  const insert = raw.prepare("INSERT INTO events(card,rev,data) VALUES(?,?,?)");
  for (const [id, event] of s.state) insert.run(id, event.rev, JSON.stringify(event));
  raw.close();
  return file;
}

test("a drifted registered source is revalidated by a fresh reviewer while the original review stays", (t) => {
  const run = useRunner(t);
  const s = scenario(t);
  const { card, row, cwd } = s;
  const changed = driftFiles(cwd, s.base, s.tip, row.proof.source.files);
  const files = row.proof.source.files;
  // Control: the old receipt alone still fails closed on the drifted files.
  assert.throws(() => verifySourceTip(cwd, row, files, s.tip, card, s.registry), /来源文件已变/);
  assert.deepEqual(
    collect(s).conflicts.map(([id]) => id),
    [card.id],
  );
  const brief = briefFor(s);
  assert.equal(brief.reviewer, "review-B31-source-r3");
  assert.equal(brief.rev, row.rev);
  assert.equal(brief.head, s.tip);
  assert.equal(brief.base, s.base);
  assert.equal(brief.originalHead, s.base);
  assert.equal(brief.original.actor, row.actor);
  assert.equal(brief.original.head, s.base);
  assert.equal(brief.original.run.files, row.localRun.files);
  assert.equal(brief.pgOwner, row.owner);
  assert.equal(brief.command, card.command);
  assert.deepEqual(brief.files, card.files);
  assert.deepEqual(brief.companionSuites, card.companionSuites);
  assert.deepEqual(brief.source, row.proof.source);
  assert.deepEqual(brief.changed, changed);
  assert.deepEqual(brief.range.commits, [s.tip]);
  assert.deepEqual(brief.inputs, row.inputs);
  assert.match(brief.instruction, /review-source/);
  // The covered paths may arrive in any order; the native record keeps Git's order.
  const prepared = prepare(s, brief, {
    proof: { ...proofFor(brief), changed: [...brief.changed].reverse() },
  });
  // Native verification runs the suite and every companion at the exact tip.
  assert.deepEqual(run.calls(), [
    ["exec", "vitest", "run", card.test],
    ...card.companionSuites.map((c) => ["exec", "vitest", "run", c.test]),
  ]);
  assert.equal(prepared.run.execution.head, s.tip);
  assert.equal(prepared.run.files, workspaceFiles(workCard(live, card, row), cwd));
  assert.equal(prepared.sourceReview.files, sourceDigest(cwd, s.tip, files));
  assert.deepEqual(prepared.sourceReview.changed, changed);
  const event = record$(s, prepared);
  assert.equal(event.op, "review-source");
  assert.equal(event.rev, row.rev + 1);
  assert.equal(event.status, "review");
  // Nothing a successor depends on moves: the development head, inputs, proof and runs stay.
  assert.equal(developmentHead(event), s.base);
  assert.equal(event.proof, row.proof);
  assert.equal(event.local, row.local);
  assert.equal(event.run, row.run);
  assert.equal(event.localRun, row.localRun);
  assert.deepEqual(event.inputs, row.inputs);
  assert.equal(event.owner, row.owner);
  assert.equal(event.reviewer, row.reviewer);
  assert.equal(event.claimBranch, row.claimBranch);
  const child = live.order.find((c) => c.deps.includes(card.id));
  s.state.set(card.id, event);
  assert(!missingDependencies(live, s.state, child).includes(card.id));
  const clean = collect(s);
  assert.deepEqual(clean.conflicts, []);
  assert.deepEqual(clean.merged, []);
  assert.equal(clean.count, 1);
  assert.equal(clean.tip, s.tip);
  // A later commit that leaves the protected source files alone keeps the revalidation valid.
  s.git("commit", "-qm", "unrelated", "--allow-empty");
  const later = s.git("rev-parse", "HEAD");
  s.git("update-ref", ref, later);
  s.git("switch", "-q", "--detach", later);
  assert.deepEqual(collect(s, s.state, true).conflicts, []);
  assert.equal(s.git("rev-parse", ref), later);
  // Formal acceptance needs CI for the revalidated commit, never the old build's CI.
  const accept = (proof, run = prepared.run) =>
    transition(live, s.state, {
      op: "accept",
      id: card.id,
      actor: row.reviewer,
      rev: event.rev,
      proof,
      run,
    });
  const proof = {
    base: s.base,
    head: s.tip,
    ci: "passed",
    run: "offline CI fixture",
    ...notes,
    sourceHead: s.sourceHead,
    source: row.proof.source,
  };
  const oldRun = {
    ...prepared.run,
    execution: { ...prepared.run.execution, head: s.base },
    companions: prepared.run.companions.map((c) => ({
      ...c,
      execution: { ...c.execution, head: s.base },
    })),
  };
  assert.throws(() => accept({ ...proof, head: s.base }, oldRun), /复核提交与送验不符/);
  assert.throws(() => accept({ ...proof, ci: "pending" }), /缺少 CI 通过记录/);
  assert.throws(() => accept(proof, { ...prepared.run, files: "d".repeat(64) }), /文件已变/);
  const formal = accept(proof);
  assert.equal(formal.status, "accepted");
  assert.equal(developmentHead(formal), s.tip);
  assert.equal(formal.sourceReview, event.sourceReview);
  s.state.set(card.id, formal);
  assert.deepEqual(collect(s, s.state, true).conflicts, []);
  // Drift after the revalidation blocks again until a newer revalidation covers it.
  writeFileSync(join(cwd, card.test), "drifted again\n");
  s.git("commit", "-qam", "drift");
  const drifted = s.git("rev-parse", "HEAD");
  s.git("update-ref", ref, drifted);
  assert.throws(
    () => verifySourceTip(cwd, formal, files, drifted, card, s.registry),
    /重新核定后来源文件已变/,
  );
  assert.deepEqual(
    collect(s).conflicts.map(([id, message]) => [id, message.includes("来源文件已变")]),
    [[card.id, true]],
  );
});

test("the CLI issues a read-only brief and records only a clean review at the integration tip", (t) => {
  const run = runner(t);
  const s = scenario(t, {
    before(cwd) {
      const plan = join(cwd, "docs/super-agent/always-on/plan");
      cpSync(dir, plan, { recursive: true, dereference: true });
      cpSync(join(dir, "../mechanisms.md"), join(plan, "../mechanisms.md"));
      cpSync(join(dir, "../rollout.md"), join(plan, "../rollout.md"));
      cpSync(join(dir, "../08-tasks/extensions"), join(plan, "../08-tasks/extensions"), {
        recursive: true,
      });
      symlinkSync(resolve(dir, "../../../../scripts"), join(cwd, "scripts"), "dir");
    },
    afterSource(cwd, { input, sourceHead }) {
      // The private copy of the registry points at this fixture's own historical commits.
      const path = join(cwd, "docs/super-agent/always-on/plan/integrated-source.mjs");
      const text = readFileSync(path, "utf8");
      const start = text.indexOf('"B31",');
      assert(start > 0);
      const rest = text
        .slice(start)
        .replace("8024d82b46bb379ab491fbce62af68e7738b2168", sourceHead)
        .replace("ad16c8fb9494846bb46e255a6375adf04cdfdaa7", input);
      assert(!rest.includes("8024d82b46") && !rest.includes("ad16c8fb94"));
      writeFileSync(path, text.slice(0, start) + rest);
    },
  });
  const { cwd, card, row } = s;
  const file = seedLedger(t, s, true, join(cwd, ".git/always-on-plan.sqlite"));
  const board = join(cwd, "docs/super-agent/always-on/plan/board.mjs");
  const env = {
    ...process.env,
    PATH: `${run.bin}:${process.env.PATH}`,
    RAKAZO_BOARD_WORKTREE: "1",
    SR_CONTROL: run.control,
    SR_FILE: join(cwd, card.test),
  };
  const board$ = (...args) =>
    spawnSync(process.execPath, [board, ...args], { cwd, encoding: "utf8", env });
  const events = () => {
    const reader = new DatabaseSync(file, { readOnly: true });
    try {
      return reader
        .prepare("SELECT rev,data FROM events WHERE card=? ORDER BY rev")
        .all(card.id)
        .map(({ rev, data }) => [rev, JSON.parse(data)]);
    } finally {
      reader.close();
    }
  };
  const proof = join(run.control, "proof.json");
  const record = (actor, rev, value) => {
    writeFileSync(proof, JSON.stringify(value));
    return board$("review-source", actor, card.id, String(rev), proof);
  };
  const untouched = hash(readFileSync(file));
  const first = board$("source-brief", card.id, "2");
  assert.equal(first.status, 0, first.stderr);
  const brief = JSON.parse(first.stdout);
  assert.equal(brief.reviewer, "review-B31-source-r3");
  assert.equal(brief.head, s.tip);
  assert.equal(hash(readFileSync(file)), untouched);
  assert.equal(events().length, 1);
  for (const [args, message] of [
    [["source-brief", card.id], /用法/],
    [["source-brief", card.id, "1"], /版本已变化/],
  ]) {
    const attempt = board$(...args);
    assert.equal(attempt.status, 1, args.join(" "));
    assert.match(attempt.stderr, message);
  }
  const good = proofFor(brief);
  const rejected = [
    [board$("review-source", brief.reviewer, card.id, "2"), /用法/],
    [record("D", 2, good), /新复核身份/],
    [record(brief.reviewer, 1, good), /过期版本/],
    [record(brief.reviewer, 2, { ...good, run: { passed: 99 } }), /凭据只能包含/],
    [record(brief.reviewer, 2, { ...good, ci: "passed" }), /凭据只能包含/],
    [record(brief.reviewer, 2, { ...good, changed: [] }), /已变化的来源路径/],
  ];
  for (const [attempt, message] of rejected) {
    assert.equal(attempt.status, 1, `status ${attempt.status} ${attempt.stderr || attempt.stdout}`);
    assert.match(attempt.stderr, message);
  }
  assert.equal(hash(readFileSync(file)), untouched);
  assert.equal(run.calls().length, 0);
  // The reviewer must stand in a clean checkout of the exact tip.
  writeFileSync(join(cwd, "untracked.txt"), "scratch\n");
  assert.match(record(brief.reviewer, 2, good).stderr, /必须干净/);
  rmSync(join(cwd, "untracked.txt"));
  s.git("switch", "-q", "--detach", s.base);
  assert.match(record(brief.reviewer, 2, good).stderr, /必须停在简报 head/);
  s.git("switch", "-q", "--detach", s.tip);
  // The real suite decides: a failing, skipped, misreported or racing run is never recorded.
  for (const [marker, message] of [
    ["fail", /自测未通过/],
    ["skip", /未运行/],
    ["other", /指定测试套件/],
    ["dirty", /卡内文件发生变化/],
    ["move-head", /提交已变化/],
  ]) {
    writeFileSync(join(run.control, marker), "");
    const attempt = record(brief.reviewer, 2, good);
    rmSync(join(run.control, marker));
    s.git("reset", "-q", "--hard", s.tip);
    assert.equal(attempt.status, 1, marker + attempt.stderr);
    assert.match(attempt.stderr, message);
    assert.equal(hash(readFileSync(file)), untouched);
  }
  const saved = record(brief.reviewer, 2, good);
  assert.equal(saved.status, 0, saved.stderr);
  const result = JSON.parse(saved.stdout);
  assert.equal(result.saved.rev, 3);
  assert.equal(result.saved.op, "review-source");
  assert.equal(result.saved.sourceReview.head, s.tip);
  assert.equal(result.saved.local.head, s.base);
  assert.equal(result.current.status, "review");
  // The board immediately rechecks this card alone and collects nothing else.
  assert.deepEqual(result.integration.conflicts, []);
  assert.deepEqual(result.integration.merged, []);
  assert.equal(result.integration.count, 1);
  assert.equal(s.git("rev-parse", ref), s.tip);
  const history = events();
  assert.equal(history.length, 2);
  assert.deepEqual(history[0][1], row);
  assert.match(record(brief.reviewer, 2, good).stderr, /过期版本/);
  assert.match(record("review-B31-source-r4", 3, good).stderr, /该提交已核定/);
  assert.match(board$("source-brief", card.id, "3").stderr, /该提交已核定/);
  // Accepting the old commit would reuse the old build's CI.
  const acceptance = (value, rev = 3) => {
    writeFileSync(proof, JSON.stringify(value));
    return board$("accept", "D", card.id, String(rev), proof);
  };
  const formal = {
    base: s.base,
    head: s.tip,
    ci: "passed",
    run: "offline CI fixture",
    ...notes,
    sourceHead: s.sourceHead,
  };
  s.git("switch", "-q", "--detach", s.base);
  assert.match(acceptance(formal).stderr, /重新核定的提交上复验/);
  s.git("switch", "-q", "--detach", s.tip);
  assert.match(acceptance({ ...formal, ci: "pending" }).stderr, /缺少 CI 通过记录/);
  assert.match(acceptance({ ...formal, head: s.base }).stderr, /当前提交/);
  const accepted = acceptance(formal);
  assert.equal(accepted.status, 0, accepted.stderr);
  const final = JSON.parse(accepted.stdout);
  assert.equal(final.saved.status, "accepted");
  assert.equal(final.saved.proof.head, s.tip);
  assert.equal(final.saved.sourceReview.head, s.tip);
  assert.deepEqual(final.integration.conflicts, []);
  assert.deepEqual(
    events().map(([rev]) => rev),
    [2, 3, 4],
  );
  assert.match(board$("source-brief", card.id, "4").stderr, /尚待 CI/);
  writeFileSync(join(cwd, card.test), "drifted again\n");
  s.git("commit", "-qam", "drift");
  s.git("update-ref", ref, s.git("rev-parse", "HEAD"));
  const preview = board$("integrate", card.id);
  assert.equal(preview.status, 0, preview.stderr);
  assert.deepEqual(preview.stdout && JSON.parse(preview.stdout).conflicts.map(([id]) => id), [
    card.id,
  ]);
  assert.match(JSON.parse(preview.stdout).conflicts[0][1], /来源文件已变/);
});

test("briefs and records refuse stale, sliced, quiet or forged requests", (t) => {
  const run = useRunner(t);
  const s = scenario(t);
  const { card, row, cwd } = s;
  const brief = briefFor(s);
  const good = proofFor(brief);
  const withRow = (changes) =>
    new Map([...s.state].map(([k, v]) => [k, k === card.id ? { ...v, ...changes } : v]));
  // Arbitrary cards, other versions and receipts without an original review stay closed.
  assert.throws(() => briefFor(s, { id: "A01", rev: 0 }), /没有登记的历史来源/);
  assert.throws(() => briefFor(s, { rev: 1 }), /版本已变化/);
  assert.throws(() => briefFor(s, { history: [] }), /原始独立复核事件/);
  for (const [patch, message] of [
    [{ status: "accepted" }, /尚待 CI/],
    [{ preparing: true }, /非切片/],
    [{ prepared: {} }, /非切片/],
    [{ local: { ...row.local, context: "resumed" } }, /独立本地复核/],
    [{ cardHash: hash("other specification") }, /规格与记录不同/],
    [{ proof: { ...row.proof, source: undefined } }, /原始来源记录/],
    [{ inputs: { ...row.inputs, [card.deps[0]]: "0".repeat(40) } }, /前置提交变化/],
  ])
    assert.throws(
      () => briefFor(s, { state: withRow(patch) }),
      message,
      JSON.stringify(patch).slice(0, 40),
    );
  const ancestor = card.deps[0];
  assert.throws(
    () =>
      briefFor(s, {
        state: new Map(
          [...s.state].map(([k, v]) => [k, k === ancestor ? { ...v, status: "ready" } : v]),
        ),
      }),
    /前置尚未就绪/,
  );
  // The registered historical source must still match Git exactly.
  for (const [entry, message] of [
    [[s.sourceHead, hash(card.text), s.tip], /原始来源基线不符/],
    [[s.base, hash(card.text), s.input], /原始来源提交不符/],
    [[s.sourceHead, hash("other"), s.input], /规格或版本不符/],
    [[s.sourceHead, hash(card.text), s.input, s.base], /原始预做版本不符/],
  ])
    assert.throws(() => briefFor(s, { registry: new Map([[card.id, entry]]) }), message);
  for (const [patch, message] of [
    [{ files: [...row.proof.source.files, "outside.txt"] }, /文件清单不符/],
    [{ excluded: [] }, /排除清单不符/],
    [{ head: s.base }, /原始来源提交不符/],
  ])
    assert.throws(
      () =>
        briefFor(s, {
          state: withRow({ proof: { ...row.proof, source: { ...row.proof.source, ...patch } } }),
        }),
      message,
    );
  // The integration branch must be a real branch that no checkout uses.
  s.git("switch", "-q", "always-on/integration");
  assert.throws(() => integrationTip(cwd), /正在使用/);
  s.git("switch", "-q", "--detach", s.tip);
  s.git("symbolic-ref", ref, "refs/heads/main");
  assert.throws(() => integrationTip(cwd), /符号引用/);
  s.git("symbolic-ref", "--delete", ref);
  assert.throws(() => integrationTip(cwd));
  s.git("update-ref", ref, s.tip);
  // Without a real change there is nothing to revalidate.
  assert.throws(() => briefFor(scenario(t, { drift: [] })), /来源文件未发生变化/);
  // Identity, coverage and context come from the brief, never from the caller.
  assert.throws(() => prepare(s, brief, { actor: "D" }), /新复核身份/);
  assert.throws(() => prepare(s, brief, { actor: "review-B31-source-r4" }), /新复核身份/);
  assert.throws(
    () => prepare(s, brief, { history: [...s.history, { actor: brief.reviewer }] }),
    /独立且全新/,
  );
  for (const [patch, message] of [
    [{ run: row.run }, /凭据只能包含/],
    [{ source: row.proof.source }, /凭据只能包含/],
    [{ changed: undefined }, /已覆盖的变更来源路径/],
    [{ changed: card.scope[0].file }, /已覆盖的变更来源路径/],
    [{ changed: [...good.changed, good.changed[0]] }, /来源路径重复/],
    [{ head: "short" }, /完整核定提交号/],
    [{ control: "x" }, /须完整 control/],
  ])
    assert.throws(() => prepare(s, brief, { proof: { ...good, ...patch } }), message);
  assert.equal(run.calls().length, 0);
});

test("a shared source, base and review commit binds the whole card while only source files count", (t) => {
  useRunner(t);
  process.env.RAKAZO_BOARD_POSTGRES_URL = `postgres://127.0.0.1:5541/${temporaryDatabase("I")}`;
  const card = live.map.get("B30");
  // Only five files belong to the historical change; the other two came from later cards.
  const later = card.files.filter((file) =>
    /run-assembly\.ts$|background-job-handlers\.ts$/.test(file),
  );
  const historical = card.files.filter((file) => !later.includes(file));
  assert.equal(historical.length, 5);
  assert.equal(card.files.length, 7);
  const s = scenario(t, {
    id: "B30",
    owner: "I",
    source: historical,
    drift: ["packages/adapters/src/goals/send.ts"],
  });
  const { cwd } = s;
  const brief = briefFor(s);
  assert.deepEqual(brief.source.files.toSorted(), historical.toSorted());
  assert.deepEqual(brief.source.excluded, ["outside.txt"]);
  assert.deepEqual(brief.changed, ["packages/adapters/src/goals/send.ts"]);
  assert.equal(brief.pg, true);
  assert.equal(brief.pgOwner, "I");
  assert.throws(() => prepare(s, brief, { pgOwner: "J" }), /pgOwner/);
  assert.throws(
    () => prepare(s, brief, { proof: { ...proofFor(brief), changed: later } }),
    /已变化的来源路径/,
  );
  const prepared = prepare(s, brief);
  assert.equal(prepared.run.execution.launch.boardHead, runGit(dir, "rev-parse", "HEAD"));
  // The rerun digest still binds every card file, including the two later ones.
  assert.equal(prepared.run.files, workspaceFiles(card, cwd));
  s.state.set(card.id, record$(s, prepared));
  assert.deepEqual(collect(s).conflicts, []);
  // A change to a card file outside the historical source is not source drift.
  writeFileSync(join(cwd, later[0]), "v3\n");
  s.git("commit", "-qam", "later card file");
  const moved = s.git("rev-parse", "HEAD");
  s.git("update-ref", ref, moved);
  assert.deepEqual(collect(s).conflicts, []);
  // D29-shaped receipts share one commit for the source, the base and the local review.
  const same = scenario(t, { id: "D29", owner: "I", shared: true });
  assert.equal(same.sourceHead, same.base);
  const shared = briefFor(same);
  assert.equal(shared.base, same.sourceHead);
  assert.equal(shared.originalHead, same.sourceHead);
  same.state.set("D29", record$(same, prepare(same, shared)));
  assert.deepEqual(collect(same).conflicts, []);
});

test("unrevalidated or forged revalidation records never lift a drifted source", (t) => {
  useRunner(t);
  const s = scenario(t);
  const { card, row, cwd } = s;
  const event = record$(s, prepare(s, briefFor(s)));
  const files = row.proof.source.files;
  const check = (record) =>
    verifySourceTip(cwd, { ...event, sourceReview: record }, files, s.tip, card, s.registry);
  const conflict = (record) =>
    integrate(
      {
        plan: live,
        state: new Map([...s.state, [card.id, { ...event, sourceReview: record }]]),
      },
      false,
      { only: card.id, cwd, registry: s.registry },
    ).conflicts;
  assert.equal(check(event.sourceReview), undefined);
  // Old receipts without a revalidation keep their original behaviour.
  assert.throws(() => check(undefined), /集成分支的来源文件已变/);
  assert.deepEqual(
    conflict(undefined).map(([id]) => id),
    [card.id],
  );
  for (const [patch, message] of [
    [{ reviewer: "review-B31-source-r4" }, /身份/],
    [{ reviewer: "D" }, /身份/],
    [{ context: "resumed" }, /全新独立上下文/],
    [{ head: s.base }, /变更路径与差异不符/],
    [{ base: s.input }, /原审核头不符/],
    [{ originalHead: s.tip }, /原复核头不符/],
    [{ review: { ...event.sourceReview.review, actor: "x" } }, /原独立复核身份/],
    [{ review: { ...event.sourceReview.review, base: s.input } }, /原复核基线不符/],
    [{ source: { ...row.proof.source, excluded: [] } }, /原始来源不符/],
    [{ expected: s.input }, /比对基线不符/],
    [{ changed: [] }, /已核定的来源变化/],
    [{ changed: [...event.sourceReview.changed, event.sourceReview.changed[0]] }, /来源变化重复/],
    [{ changed: ["later.txt"] }, /变更路径与差异不符/],
    [{ files: "0".repeat(64) }, /文件摘要不符/],
    [{ observed: "短" }, /结论或正反例/],
    [{ normal: event.sourceReview.fault }, /正反例不可相同/],
    [{ surface: undefined }, /对应端/],
    [{ ci: "passed" }, /未知字段/],
    [
      {
        run: {
          ...event.sourceReview.run,
          execution: { ...event.sourceReview.run.execution, head: s.base },
        },
      },
      /测试提交/,
    ],
    [{ run: { ...event.sourceReview.run, companions: [] } }, /配套回归结果/],
    [{ run: { ...event.sourceReview.run, passed: 1 } }, /正反例/],
  ]) {
    const record = { ...event.sourceReview, ...patch };
    assert.throws(() => check(record), message, JSON.stringify(patch).slice(0, 50));
  }
  // Integration reports the same refusal for the identity, the digest and the native run.
  for (const [record, pattern] of [
    [{ reviewer: "D" }, /核定身份/],
    [{ files: "0".repeat(64) }, /文件摘要/],
    [{ run: { ...event.sourceReview.run, companions: [] } }, /配套回归结果/],
  ]) {
    const conflicts = conflict({ ...event.sourceReview, ...record });
    assert.deepEqual(
      conflicts.map(([id]) => id),
      [card.id],
    );
    assert.match(conflicts[0][1], pattern);
  }
  // The record must belong to this very event and review.
  for (const [patch, message] of [
    [{ op: "review-local" }, /原生复核事件/],
    [{ rev: 4 }, /核定版本不符/],
    [{ actor: "D" }, /核定身份/],
    [{ status: "ready" }, /核定状态/],
    [{ base: s.input }, /原审核头不符/],
    [{ local: undefined }, /原始独立复核/],
  ])
    assert.throws(
      () => verifySourceTip(cwd, { ...event, ...patch }, files, s.tip, card, s.registry),
      message,
    );
});

test("the ledger write rechecks the tip, the checkout and the version inside its transaction", (t) => {
  useRunner(t);
  const s = scenario(t);
  const { card, row, cwd } = s;
  const file = seedLedger(t, s, true);
  const db = openLedger(published, file);
  t.after(() => db.close());
  const prepared = prepare(s, briefFor(s));
  const request = {
    op: "review-source",
    id: card.id,
    actor: "review-B31-source-r3",
    rev: row.rev,
    sourceReview: prepared.sourceReview,
    run: prepared.run,
  };
  const write = () => db.apply(request, undefined, prepared.beforeInsert);
  // A competing writer moves the integration tip between the tests and the write.
  s.git("update-ref", ref, s.base);
  assert.throws(write, /集成分支已变化/);
  s.git("update-ref", ref, s.tip);
  s.git("switch", "-q", "--detach", s.base);
  assert.throws(write, /测试期间提交已变化/);
  s.git("switch", "-q", "--detach", s.tip);
  writeFileSync(join(cwd, "untracked.txt"), "scratch\n");
  assert.throws(write, /已不干净/);
  rmSync(join(cwd, "untracked.txt"));
  writeFileSync(join(cwd, row.proof.source.files[0]), "touched\n");
  assert.throws(write, /已不干净/);
  s.git("checkout", "-q", "--", row.proof.source.files[0]);
  assert.equal(db.history(card.id).length, 1);
  assert.equal(write().rev, 3);
  assert.throws(write, /过期版本/);
  // Only a newer drift opens the next revalidation, under the next unique identity.
  writeFileSync(join(cwd, card.test), "drifted again\n");
  s.git("commit", "-qam", "drift");
  const drifted = s.git("rev-parse", "HEAD");
  s.git("update-ref", ref, drifted);
  assert.match(collect(s, db.state()).conflicts[0][1], /重新核定后来源文件已变/);
  const state = db.state();
  const next = { ...s, state, row: state.get(card.id), history: db.history(card.id) };
  const brief = briefFor(next);
  assert.equal(brief.reviewer, "review-B31-source-r4");
  assert.deepEqual(brief.changed, driftFiles(cwd, s.base, drifted, row.proof.source.files));
  const again = prepare(next, brief);
  const saved = db.apply(
    {
      op: "review-source",
      id: card.id,
      actor: brief.reviewer,
      rev: state.get(card.id).rev,
      sourceReview: again.sourceReview,
      run: again.run,
    },
    undefined,
    again.beforeInsert,
  );
  assert.equal(saved.rev, 4);
  assert.equal(saved.sourceReview.head, drifted);
  assert.equal(developmentHead(saved), s.base);
  assert.deepEqual(collect(s, db.state()).conflicts, []);
  assert.deepEqual(
    db.history(card.id).map(({ rev, op }) => [rev, op]),
    [
      [2, "review-local"],
      [3, "review-source"],
      [4, "review-source"],
    ],
  );
});
