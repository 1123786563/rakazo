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
import { revisionFiles, git as runGit, verify, workspaceFiles } from "./evidence.mjs";
import { onDisk } from "./extensions.mjs";
import { gitFixture } from "./git-fixture.mjs";
import { integrate } from "./integrate.mjs";
import { driftFiles, sourceDigest, verifySourceTip } from "./integrated-source.mjs";
import {
  developmentHead,
  missingDependencies,
  openLedger,
  transition,
  validateReview,
  validateRun,
} from "./ledger.mjs";
import { workCard } from "./parallel.mjs";
import { dir, extend, hash, livePlan, loadPlan } from "./plan.mjs";
import {
  assertSourcePrerequisites,
  integrationTip,
  prepareSourceReview,
  sourceBrief,
} from "./source-revalidation.mjs";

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
  {
    id = "B31",
    owner = "B",
    shared = false,
    supplement = false,
    source,
    drift,
    before,
    afterSource,
  } = {},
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
  const base = shared || supplement ? sourceHead : put({ "review.txt": "reviewed\n" });
  // The exact reviewed B31 follow-up stands on the claim base as its own delivery head.
  const reviewed = supplement ? put({ "review.txt": "reviewed\n" }) : base;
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
  const companions = (card.companionSuites ?? []).map((entry) => ({
    command: entry.command,
    exit: 0,
    passed: 2,
    skipped: 0,
    files: revisionFiles({ files: [entry.test] }, cwd, reviewed),
    output: "d".repeat(64),
  }));
  const run = {
    command: card.command,
    exit: 0,
    passed: 2,
    skipped: 0,
    files: revisionFiles(card, cwd, reviewed),
    output: "b".repeat(64),
    ...(companions.length ? { companions } : {}),
  };
  const row = {
    id,
    actor: `review-${id}-r1`,
    op: "review-local",
    rev: 2,
    cardHash: hash(card.text),
    owner,
    reviewer: "D",
    base,
    claimBranch: `always-on/pool-${owner}-${id}-r1`,
    status: "review",
    proof: {
      head: reviewed,
      base,
      sourceHead,
      source: record,
      ...notes,
      minutes: [1, 1, 1, 1, 1],
    },
    run,
    local: { base, head: reviewed, sourceHead, context: "fresh", ...notes, source: record },
    localRun: {
      ...run,
      output: "c".repeat(64),
      ...(companions.length
        ? { companions: companions.map((entry) => ({ ...entry, output: "e".repeat(64) })) }
        : {}),
    },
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
    reviewed,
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
  assert.deepEqual(brief.original.run, {
    command: row.localRun.command,
    passed: row.localRun.passed,
    files: row.localRun.files,
    output: row.localRun.output,
  });
  // Earlier conclusions and self-assessments never reach the new reviewer.
  assert.deepEqual(Object.keys(brief.original).sort(), ["actor", "base", "head", "rev", "run"]);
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
  // CI or a rerun that names the old commit, the pending state or another build is refused.
  assert.throws(() => accept({ ...proof, head: s.base }), /复核提交与送验不符/);
  assert.throws(() => accept(proof, oldRun), /测试提交与验收提交不符/);
  assert.throws(() => accept({ ...proof, ci: "pending" }), /缺少 CI 通过记录/);
  assert.throws(() => accept(proof, { ...prepared.run, execution: undefined }), /缺少测试提交/);
  assert.throws(() => accept(proof, { ...prepared.run, files: "d".repeat(64) }), /文件已变/);
  const formal = accept(proof);
  assert.equal(formal.status, "accepted");
  // The delivery keeps its submitted identity, tests and source for successors and handoff.
  assert.equal(developmentHead(formal), s.base);
  assert.equal(formal.proof.head, row.proof.head);
  assert.equal(formal.proof.sourceHead, s.sourceHead);
  assert.deepEqual(formal.proof.source, row.proof.source);
  assert.equal(formal.run, row.run);
  assert.equal(formal.localRun, row.localRun);
  assert.equal(formal.local, undefined);
  assert.deepEqual(formal.inputs, row.inputs);
  validateRun(card, formal.run, formal.proof.head);
  validateReview(card, formal.proof, false, formal.proof.source);
  // The revalidated SHA, its CI target and record, and the acceptance rerun stay separate.
  assert.deepEqual(formal.sourceReview.acceptance, {
    rev: formal.rev,
    actor: row.reviewer,
    ci: proof,
    run: prepared.run,
  });
  assert.equal(formal.sourceReview.head, s.tip);
  assert.equal(formal.sourceReview.run, prepared.run);
  assert(!missingDependencies(live, s.state, child).includes(card.id));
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
      cpSync(join(dir, "../../../engineering/team.json"), join(cwd, "docs/engineering/team.json"));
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
  assert.equal(final.saved.proof.head, s.base);
  assert.deepEqual(final.saved.run, row.run);
  assert.equal(final.saved.proof.ci, "passed");
  assert.equal(final.saved.local, undefined);
  assert.equal(final.saved.sourceReview.head, s.tip);
  assert.equal(final.saved.sourceReview.acceptance.ci.head, s.tip);
  assert.equal(final.saved.sourceReview.acceptance.run.execution.head, s.tip);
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
  assert.equal(brief.expected, s.tip);
  assert.deepEqual(brief.changed, driftFiles(cwd, s.tip, drifted, row.proof.source.files));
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
  assert.deepEqual(saved.sourceReview.previous, {
    rev: 3,
    head: s.tip,
    review: { rev: 2, actor: "review-B31-r1", head: s.base, base: s.base },
  });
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

test("dependent briefs, records, writes and acceptances refuse stale source prerequisites", (t) => {
  useRunner(t);
  const cwd = realpathSync(gitFixture(t));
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
  const fill = (files, text) => Object.fromEntries(files.map((file) => [file, text]));
  const rootCard = { ...live.map.get("B31"), deps: [] };
  const childCard = { ...live.map.get("E24"), deps: ["B31"] };
  const plan = {
    map: new Map([
      ["B31", rootCard],
      ["E24", childCard],
    ]),
    ancestors: new Map([
      ["B31", new Set()],
      ["E24", new Set(["B31"])],
    ]),
    preparations: new Map(),
  };
  const rIn = put({ ...fill(rootCard.files, "r0\n"), "outside.txt": "r0\n" }, "root base");
  const rSrc = put({ ...fill(rootCard.files, "r1\n"), "outside.txt": "r1\n" }, "root source");
  const rBase = put({ "root-review.txt": "ok\n" }, "root review");
  const cIn = put({ ...fill(childCard.files, "c0\n") }, "child base");
  const cSrc = put({ ...fill(childCard.files, "c1\n") }, "child source");
  const cBase = put({ "child-review.txt": "ok\n" }, "child review");
  const tip = put(
    { ...fill(rootCard.files, "r2\n"), ...fill(childCard.files, "c2\n") },
    "dependency drift",
  );
  git("update-ref", ref, tip);
  git("switch", "-q", "--detach", tip);
  const record = (card, base, head) => {
    const paths = git("diff", "--name-only", "--no-renames", base, head)
      .split("\n")
      .filter(Boolean);
    return {
      base,
      head,
      files: paths.filter((file) => card.files.includes(file)),
      excluded: paths.filter((file) => !card.files.includes(file)),
    };
  };
  const receiptFor = (card, head) => {
    const companions = (card.companionSuites ?? []).map((entry) => ({
      command: entry.command,
      exit: 0,
      passed: 2,
      skipped: 0,
      files: revisionFiles({ files: [entry.test] }, cwd, head),
      output: "d".repeat(64),
    }));
    return {
      command: card.command,
      exit: 0,
      passed: 2,
      skipped: 0,
      files: revisionFiles(card, cwd, head),
      output: "b".repeat(64),
      ...(companions.length ? { companions } : {}),
    };
  };
  const sourceRow = (card, owner, base, range, inputs) => ({
    id: card.id,
    actor: `review-${card.id}-r1`,
    op: "review-local",
    rev: 2,
    cardHash: hash(card.text),
    owner,
    reviewer: "D",
    base,
    claimBranch: `always-on/pool-${owner}-${card.id}-r1`,
    status: "review",
    proof: {
      head: base,
      base,
      sourceHead: range.head,
      source: range,
      ...notes,
      minutes: [1, 1, 1, 1, 1],
    },
    run: receiptFor(card, base),
    local: { base, head: base, sourceHead: range.head, context: "fresh", ...notes, source: range },
    localRun: receiptFor(card, base),
    inputs,
  });
  const rootRange = record(rootCard, rIn, rSrc);
  const childRange = record(childCard, cIn, cSrc);
  const registry = new Map([
    ["B31", [rSrc, hash(rootCard.text), rIn]],
    ["E24", [cSrc, hash(childCard.text), cIn]],
  ]);
  const rootRow = sourceRow(rootCard, "B", rBase, rootRange, {});
  const childRow = sourceRow(childCard, "E", cBase, childRange, { B31: rBase });
  const state = new Map([
    ["B31", rootRow],
    ["E24", childRow],
  ]);
  const histories = {
    B31: [rootRow],
    E24: [childRow],
  };
  const brief = (id) =>
    sourceBrief({ plan, state, history: histories[id], cwd, id, rev: 2, registry });
  const prepare$ = (card, row, history, briefed) =>
    prepareSourceReview({
      plan,
      state,
      history,
      cwd,
      card,
      row,
      actor: briefed.reviewer,
      rev: 2,
      proof: proofFor(briefed),
      pgOwner: row.owner,
      registry,
    });
  // The root opens; the dependent is refused while its source prerequisite is unvalidated.
  const rootBrief = brief("B31");
  assert.equal(rootBrief.reviewer, "review-B31-source-r3");
  assert.throws(() => brief("E24"), /前置的来源失效或未核定 B31（集成分支的来源文件已变/);
  assert.throws(
    () =>
      prepareSourceReview({
        plan,
        state,
        history: histories.E24,
        cwd,
        card: childCard,
        row: childRow,
        actor: "review-E24-source-r3",
        rev: 2,
        proof: {},
        pgOwner: "E",
        registry,
      }),
    /前置的来源失效或未核定 B31/,
  );
  // Once the root is revalidated natively, the dependent may be briefed and recorded.
  const preparedRoot = prepare$(rootCard, rootRow, histories.B31, rootBrief);
  const rootEvent = transition(plan, state, {
    op: "review-source",
    id: "B31",
    actor: rootBrief.reviewer,
    rev: 2,
    sourceReview: preparedRoot.sourceReview,
    run: preparedRoot.run,
  });
  histories.B31.push(rootEvent);
  state.set("B31", rootEvent);
  const childBrief = brief("E24");
  assert.equal(childBrief.expected, cBase);
  assert.deepEqual(childBrief.changed, driftFiles(cwd, cBase, tip, childRange.files));
  const preparedChild = prepare$(childCard, childRow, histories.E24, childBrief);
  // The write transaction rechecks the prerequisite again before committing.
  state.set("B31", rootRow);
  assert.throws(() => preparedChild.beforeInsert(plan), /前置的来源失效或未核定 B31/);
  state.set("B31", rootEvent);
  preparedChild.beforeInsert(plan);
  const childEvent = transition(plan, state, {
    op: "review-source",
    id: "E24",
    actor: childBrief.reviewer,
    rev: 2,
    sourceReview: preparedChild.sourceReview,
    run: preparedChild.run,
  });
  histories.E24.push(childEvent);
  state.set("E24", childEvent);
  // Acceptance rechecks prerequisites against the live tip, then keeps the delivery stable.
  assert.throws(() => {
    state.set("B31", rootRow);
    try {
      assertSourcePrerequisites({ plan, state, card: childCard, cwd, registry });
    } finally {
      state.set("B31", rootEvent);
    }
  }, /前置的来源失效或未核定 B31/);
  const rootProof = {
    base: rBase,
    head: tip,
    ci: "passed",
    run: "offline CI fixture",
    ...notes,
    sourceHead: rootRange.head,
    source: rootRange,
  };
  const rootRerun = verify(workCard(plan, rootCard, rootEvent), cwd, "B", tip);
  const acceptedRoot = transition(plan, state, {
    op: "accept",
    id: "B31",
    actor: "D",
    rev: rootEvent.rev,
    proof: rootProof,
    run: rootRerun,
  });
  assert.equal(acceptedRoot.status, "accepted");
  assert.equal(acceptedRoot.proof.head, rootRow.proof.head);
  assert.equal(acceptedRoot.sourceReview.acceptance.ci.head, tip);
  state.set("B31", acceptedRoot);
  histories.B31.push(acceptedRoot);
  const rerun = verify(workCard(plan, childCard, childEvent), cwd, "E", tip);
  const proof = {
    base: cBase,
    head: tip,
    ci: "passed",
    run: "offline CI fixture",
    ...notes,
    sourceHead: childRange.head,
    source: childRange,
  };
  const accepted = transition(plan, state, {
    op: "accept",
    id: "E24",
    actor: "D",
    rev: childEvent.rev,
    proof,
    run: rerun,
  });
  assert.equal(accepted.status, "accepted");
  assert.equal(developmentHead(accepted), cBase);
  assert.equal(accepted.proof.head, childRow.proof.head);
  assert.deepEqual(accepted.run, childRow.run);
  assert.equal(accepted.sourceReview.acceptance.ci.head, tip);
  assert.equal(accepted.sourceReview.acceptance.run.execution.head, tip);
  validateRun(childCard, accepted.run, accepted.proof.head);
  validateReview(childCard, accepted.proof, false, accepted.proof.source);
  // A successor claimed against the original delivery head still binds.
  state.set("E24", accepted);
  assert.equal(developmentHead(accepted), childRow.local.head);
});

test("second drift and restored original content stay revalidatable while replays stay closed", (t) => {
  useRunner(t);
  const s = scenario(t);
  const { card, row, cwd } = s;
  const files = row.proof.source.files;
  const first = record$(s, prepare(s, briefFor(s)));
  s.state.set(card.id, first);
  const history1 = [...s.history, first];
  const s1 = { ...s, row: first, history: history1 };
  // A later commit that leaves source files alone is still the same revalidation.
  writeFileSync(join(cwd, "note.txt"), "later\n");
  s.git("add", "-A");
  s.git("commit", "-qm", "note");
  const noted = s.git("rev-parse", "HEAD");
  s.git("update-ref", ref, noted);
  s.git("switch", "-q", "--detach", noted);
  assert.throws(() => briefFor(s1), /与最近一次核定相比来源未变化/);
  // A second drift compares against the most recent revalidation, not the first review.
  writeFileSync(join(cwd, card.test), "v3\n");
  s.git("commit", "-qam", "second drift");
  const second = s.git("rev-parse", "HEAD");
  s.git("update-ref", ref, second);
  const brief1 = briefFor(s1);
  assert.equal(brief1.expected, s.tip);
  assert.equal(brief1.reviewer, "review-B31-source-r4");
  assert.deepEqual(brief1.changed, [card.test]);
  assert.equal(brief1.original.rev, row.rev);
  assert.equal(brief1.original.actor, row.actor);
  const prepared1 = prepare(s1, brief1);
  const event1 = record$(s1, prepared1);
  assert.deepEqual(event1.sourceReview.previous, {
    rev: first.rev,
    head: first.sourceReview.head,
    review: first.sourceReview.review,
  });
  assert.deepEqual(event1.sourceReview.review, first.sourceReview.review);
  s.state.set(card.id, event1);
  assert.deepEqual(collect(s).conflicts, []);
  // Restoring the original reviewed content is a new change, never a dead end.
  for (const file of files) writeFileSync(join(cwd, file), "v1\n");
  s.git("commit", "-qam", "restore original content");
  const restored = s.git("rev-parse", "HEAD");
  s.git("update-ref", ref, restored);
  const s2 = { ...s, row: event1, history: [...history1, event1] };
  const brief2 = briefFor(s2);
  assert.equal(brief2.expected, second);
  assert.deepEqual(brief2.changed, driftFiles(cwd, second, restored, files));
  const prepared2 = prepare(s2, brief2);
  // Identical content to the original review is allowed; the run still belongs to this tip.
  assert.equal(prepared2.run.files, row.localRun.files);
  assert.equal(prepared2.run.execution.head, restored);
  const event2 = record$(s2, prepared2);
  assert.equal(event2.sourceReview.previous.head, second);
  s.state.set(card.id, event2);
  assert.deepEqual(collect(s).conflicts, []);
  assert.throws(
    () => briefFor({ ...s2, row: event2, history: [...history1, event1, event2] }),
    /该提交已核定/,
  );
  // The ledger entry itself rejects a replay: the same protected digest, or no change listed.
  const replay = (record) =>
    transition(live, s.state, {
      op: "review-source",
      id: card.id,
      actor: "review-B31-source-r6",
      rev: event2.rev,
      sourceReview: { ...record, reviewer: "review-B31-source-r6", rev: 6, head: s.tip },
      run: prepared2.run,
    });
  assert.throws(() => replay(event2.sourceReview), /与最近一次核定相比来源未变化/);
  assert.throws(
    () => replay({ ...event2.sourceReview, files: "f".repeat(64), changed: [] }),
    /缺少已核定的来源变化/,
  );
});

test("original receipts and revalidation records must match events and fixed Git objects", (t) => {
  useRunner(t);
  const s = scenario(t);
  const { card, row, cwd } = s;
  const files = row.proof.source.files;
  // The brief checks original receipts against both the row and the recorded events.
  for (const mutate of [
    (r) => {
      r.localRun.passed = 0;
    },
    (r) => {
      r.localRun.files = "0".repeat(64);
    },
    (r) => {
      r.run.files = "0".repeat(64);
    },
    (r) => {
      r.proof.head = s.tip;
    },
  ]) {
    const altered = structuredClone(row);
    mutate(altered);
    const state = new Map([...s.state, [card.id, altered]]);
    assert.throws(() => briefFor(s, { state }), /原|测试|正反例|送验/);
  }
  const alteredHistory = structuredClone(s.history);
  alteredHistory.at(-1).localRun.passed = 0;
  assert.throws(() => briefFor(s, { history: alteredHistory }), /原测试回执与复核事件不符|正反例/);
  const prepared = prepare(s, briefFor(s));
  const event = record$(s, prepared);
  const check = (record) =>
    verifySourceTip(cwd, { ...event, sourceReview: record }, files, s.tip, card, s.registry);
  assert.equal(check(event.sourceReview), undefined);
  for (const [label, mutate, message] of [
    ["missing-execution", (x) => delete x.run.execution, /缺少测试提交/],
    ["missing-companion-execution", (x) => delete x.run.companions[0].execution, /缺少测试提交/],
    ["missing-companion", (x) => delete x.run.companions, /配套回归结果/],
    ["mismatched-run-files", (x) => (x.run.files = "0".repeat(64)), /测试回执与固定提交文件不符/],
    [
      "mismatched-companion-files",
      (x) => (x.run.companions[0].files = "0".repeat(64)),
      /伴随测试回执与固定提交文件不符/,
    ],
    ["wrong-historical-actor", (x) => (x.review.actor = "wrong-record"), /原独立复核身份/],
    ["future-source-revision", (x) => (x.review.rev = event.rev + 1), /原复核版本/],
    [
      "earlier-source-revision",
      (x) => {
        x.review.rev = 1;
        x.review.actor = "review-B31-r0";
      },
      /原复核版本/,
    ],
    ["negative-surface", (x) => delete x.surface, /对应端/],
  ]) {
    const record = structuredClone(event.sourceReview);
    mutate(record);
    assert.throws(() => check(record), message, label);
  }
  for (const [label, mutate, message] of [
    ["stale-original-run", (x) => (x.localRun.passed = 0), /正反例/],
    ["missing-original-receipt", (x) => (x.localRun = undefined), /原始独立复核回执/],
    [
      "mismatched-original-files",
      (x) => (x.run.files = "0".repeat(64)),
      /测试回执与固定提交文件不符/,
    ],
  ]) {
    const bad = structuredClone(event);
    mutate(bad);
    assert.throws(() => verifySourceTip(cwd, bad, files, s.tip, card, s.registry), message, label);
  }
});

test("revalidation binds the working files to the fixed Git objects", (t) => {
  useRunner(t);
  const s = scenario(t);
  const { row, cwd } = s;
  const brief = briefFor(s);
  const file = row.proof.source.files[0];
  s.git("update-index", "--assume-unchanged", file);
  writeFileSync(join(cwd, file), "hidden edit\n");
  assert.equal(s.git("status", "--porcelain"), "");
  assert.throws(
    () => prepare(s, brief),
    /工作文件与验收提交不一致|测试回执与固定提交文件不符|复验前后文件不一致/,
  );
  s.git("update-index", "--no-assume-unchanged", file);
  s.git("checkout", "-q", "--", file);
  assert.equal(prepare(s, brief).run.execution.head, s.tip);
});

test("the CLI refuses dependent briefs and acceptances while a source prerequisite is stale", (t) => {
  const run = runner(t);
  const cwd = realpathSync(gitFixture(t));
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
  const fill = (files, text) => Object.fromEntries(files.map((file) => [file, text]));
  const rootCard = live.map.get("B31");
  const childCard = live.map.get("E24");
  const publishedBase = "736b9dfbb270f84de66e9f47806695a4c09cb21b";
  const plan = join(cwd, "docs/super-agent/always-on/plan");
  cpSync(dir, plan, { recursive: true, dereference: true });
  cpSync(join(dir, "../../../engineering/team.json"), join(cwd, "docs/engineering/team.json"));
  cpSync(join(dir, "../mechanisms.md"), join(plan, "../mechanisms.md"));
  cpSync(join(dir, "../rollout.md"), join(plan, "../rollout.md"));
  cpSync(join(dir, "../08-tasks/extensions"), join(plan, "../08-tasks/extensions"), {
    recursive: true,
  });
  symlinkSync(resolve(dir, "../../../../scripts"), join(cwd, "scripts"), "dir");
  // The private copy of the registry points at this fixture's own historical commits.
  const registryFile = join(plan, "integrated-source.mjs");
  let registryText = readFileSync(registryFile, "utf8");
  for (const [from, to] of [
    ["8024d82b46bb379ab491fbce62af68e7738b2168", "ROOT_HEAD"],
    ["ad16c8fb9494846bb46e255a6375adf04cdfdaa7", "ROOT_BASE"],
    ["a447aba3241d5dbb4ad39b9aa97245e153a820fb", "CHILD_HEAD"],
    ["74707f824e73931433f81899d3765aa922874a2b", "CHILD_BASE"],
  ]) {
    assert(registryText.split(from).length > 1, from);
    registryText = registryText.split(from).join(to);
  }
  const rIn = put({ ...fill(rootCard.files, "r0\n"), "outside.txt": "r0\n" }, "root base");
  const rSrc = put({ ...fill(rootCard.files, "r1\n"), "outside.txt": "r1\n" }, "root source");
  const cIn = put({ ...fill(childCard.files, "c0\n") }, "child base");
  const cSrc = put({ ...fill(childCard.files, "c1\n") }, "child source");
  // Commit the private registry edit so every review checkout stays clean.
  writeFileSync(
    registryFile,
    registryText
      .replaceAll("ROOT_HEAD", rSrc)
      .replaceAll("ROOT_BASE", rIn)
      .replaceAll("CHILD_HEAD", cSrc)
      .replaceAll("CHILD_BASE", cIn),
  );
  const rBase = put({ "root-review.txt": "ok\n" }, "root review");
  const cBase = put({ "child-review.txt": "ok\n" }, "child review");
  const tip = put(
    { ...fill(rootCard.files, "r2\n"), ...fill(childCard.files, "c2\n") },
    "dependency drift",
  );
  git("update-ref", ref, tip);
  git("switch", "-q", "--detach", tip);
  git("branch", "always-on/keep-unrelated");
  const record = (card, base, head) => {
    const paths = git("diff", "--name-only", "--no-renames", base, head)
      .split("\n")
      .filter(Boolean);
    return {
      base,
      head,
      files: paths.filter((file) => card.files.includes(file)),
      excluded: paths.filter((file) => !card.files.includes(file)),
    };
  };
  const receiptFor = (card, head) => {
    const companions = (card.companionSuites ?? []).map((entry) => ({
      command: entry.command,
      exit: 0,
      passed: 2,
      skipped: 0,
      files: revisionFiles({ files: [entry.test] }, cwd, head),
      output: "d".repeat(64),
    }));
    return {
      command: card.command,
      exit: 0,
      passed: 2,
      skipped: 0,
      files: revisionFiles(card, cwd, head),
      output: "b".repeat(64),
      ...(companions.length ? { companions } : {}),
    };
  };
  const sourceRow = (card, owner, base, range, inputs, extra = {}) => ({
    id: card.id,
    actor: `review-${card.id}-r1`,
    op: "review-local",
    rev: 2,
    cardHash: hash(card.text),
    owner,
    reviewer: "D",
    base,
    claimBranch: `always-on/pool-${owner}-${card.id}-r1`,
    status: "review",
    proof: {
      head: base,
      base,
      sourceHead: range.head,
      source: range,
      ...notes,
      minutes: [1, 1, 1, 1, 1],
    },
    run: receiptFor(card, base),
    local: { base, head: base, sourceHead: range.head, context: "fresh", ...notes, source: range },
    localRun: receiptFor(card, base),
    inputs,
    ...extra,
  });
  const rootRange = record(rootCard, rIn, rSrc);
  const childRange = record(childCard, cIn, cSrc);
  const ancestors = [...live.ancestors.get("E24")];
  const state = new Map(
    ancestors.map((key) => [
      key,
      key === "B31"
        ? sourceRow(
            rootCard,
            "B",
            rBase,
            rootRange,
            Object.fromEntries(rootCard.deps.map((d) => [d, rBase])),
          )
        : { id: key, rev: 1, status: "accepted", owner: key[0], proof: { head: rBase } },
    ]),
  );
  const childRow = sourceRow(
    childCard,
    "E",
    cBase,
    childRange,
    Object.fromEntries(ancestors.map((key) => [key, rBase])),
    { preparedHead: publishedBase },
  );
  state.set("E24", childRow);
  const file = join(cwd, ".git/always-on-plan.sqlite");
  const writer = openLedger(published, file);
  writer.sync(onDisk(published));
  writer.close();
  const raw = new DatabaseSync(file);
  const insert = raw.prepare("INSERT INTO events(card,rev,data) VALUES(?,?,?)");
  for (const [id, event] of state) insert.run(id, event.rev, JSON.stringify(event));
  raw.close();
  const board = join(plan, "board.mjs");
  const env = {
    ...process.env,
    PATH: `${run.bin}:${process.env.PATH}`,
    RAKAZO_BOARD_WORKTREE: "1",
    SR_CONTROL: run.control,
    SR_FILE: join(cwd, childCard.test),
  };
  const board$ = (...args) =>
    spawnSync(process.execPath, [board, ...args], { cwd, encoding: "utf8", env });
  const proof = join(run.control, "proof.json");
  const writeProof = (value) => {
    writeFileSync(proof, JSON.stringify(value));
    return proof;
  };
  // While the root's source is stale, the dependent gets no brief and no recorded review.
  const blockedBrief = board$("source-brief", "E24", "2");
  assert.equal(blockedBrief.status, 1, blockedBrief.stdout);
  assert.match(blockedBrief.stderr, /前置的来源失效或未核定 B31/);
  const blockedReview = board$(
    "review-source",
    "review-E24-source-r3",
    "E24",
    "2",
    writeProof({ context: "fresh", head: tip, changed: [], ...notes }),
  );
  assert.equal(blockedReview.status, 1, blockedReview.stdout);
  assert.match(blockedReview.stderr, /前置的来源失效或未核定 B31/);
  assert.equal(run.calls().length, 0);
  // The root itself can be briefed and revalidated natively.
  const rootBriefRun = board$("source-brief", "B31", "2");
  assert.equal(rootBriefRun.status, 0, rootBriefRun.stderr);
  const rootBrief = JSON.parse(rootBriefRun.stdout);
  assert.equal(rootBrief.reviewer, "review-B31-source-r3");
  assert.equal(rootBrief.expected, rBase);
  const rootSaved = board$(
    "review-source",
    rootBrief.reviewer,
    "B31",
    "2",
    writeProof(proofFor(rootBrief)),
  );
  assert.equal(rootSaved.status, 0, rootSaved.stderr);
  assert.equal(JSON.parse(rootSaved.stdout).saved.sourceReview.head, tip);
  // With its prerequisite revalidated, the dependent opens and records its own review.
  const childBriefRun = board$("source-brief", "E24", "2");
  assert.equal(childBriefRun.status, 0, childBriefRun.stderr);
  const childBrief = JSON.parse(childBriefRun.stdout);
  assert.equal(childBrief.reviewer, "review-E24-source-r3");
  assert.equal(childBrief.expected, cBase);
  assert.deepEqual(childBrief.changed, driftFiles(cwd, cBase, tip, childRange.files));
  const childSaved = board$(
    "review-source",
    childBrief.reviewer,
    "E24",
    "2",
    writeProof(proofFor(childBrief)),
  );
  assert.equal(childSaved.status, 0, childSaved.stderr);
  const childEvent = JSON.parse(childSaved.stdout);
  assert.equal(childEvent.saved.rev, 3);
  // The root must be accepted before its dependent, and the dependent's acceptance
  // rechecks the root against the live integration tip.
  const acceptB31 = board$(
    "accept",
    "D",
    "B31",
    "3",
    writeProof({
      base: rBase,
      head: tip,
      ci: "passed",
      run: "offline CI fixture",
      ...notes,
      sourceHead: rootRange.head,
    }),
  );
  assert.equal(acceptB31.status, 0, acceptB31.stderr);
  const acceptedRoot = JSON.parse(acceptB31.stdout).saved;
  assert.equal(acceptedRoot.proof.head, rBase);
  assert.equal(acceptedRoot.run.files, receiptFor(rootCard, rBase).files);
  assert.equal(acceptedRoot.sourceReview.acceptance.ci.head, tip);
  const childAcceptance = {
    base: cBase,
    head: tip,
    ci: "passed",
    run: "offline CI fixture",
    ...notes,
    sourceHead: childRange.head,
  };
  writeFileSync(join(cwd, rootCard.files[0]), "r3\n");
  git("commit", "-qam", "late dependency drift");
  const lateTip = git("rev-parse", "HEAD");
  git("update-ref", ref, lateTip);
  git("switch", "-q", "--detach", tip);
  const staleAccept = board$("accept", "D", "E24", "3", writeProof(childAcceptance));
  assert.equal(staleAccept.status, 1, staleAccept.stdout);
  assert.match(staleAccept.stderr, /前置的来源失效或未核定 B31/);
  git("update-ref", ref, tip);
  const accepted = board$("accept", "D", "E24", "3", writeProof(childAcceptance));
  assert.equal(accepted.status, 0, accepted.stderr);
  const final = JSON.parse(accepted.stdout).saved;
  assert.equal(final.status, "accepted");
  assert.equal(final.proof.head, childRow.proof.head);
  assert.deepEqual(final.run, childRow.run);
  assert.equal(final.local, undefined);
  assert.equal(final.sourceReview.head, tip);
  assert.equal(final.sourceReview.acceptance.ci.head, tip);
  assert.equal(final.sourceReview.acceptance.run.execution.head, tip);
  // Only the reviewed card was touched: an unrelated branch remains.
  assert.equal(git("branch", "--list", "always-on/keep-unrelated").trim() !== "", true);
});

test("the B31 supplement keeps its own reviewed head as the comparison baseline", (t) => {
  useRunner(t);
  const s = scenario(t, { shared: true, supplement: true });
  const { card, row, cwd } = s;
  const files = row.proof.source.files;
  assert.notEqual(row.proof.head, row.base);
  const brief = briefFor(s);
  assert.equal(brief.base, s.sourceHead);
  assert.equal(brief.expected, row.proof.head);
  assert.equal(brief.originalHead, row.proof.head);
  assert.equal(brief.original.head, row.proof.head);
  assert.deepEqual(brief.changed, driftFiles(cwd, row.proof.head, s.tip, files));
  const event = record$(s, prepare(s, brief));
  s.state.set(card.id, event);
  assert.deepEqual(collect(s).conflicts, []);
  // Only that exact supplement can be the baseline; the claim base would hide real drift.
  for (const [patch, message] of [
    [{ expected: s.sourceHead }, /比对基线不符/],
    [{ originalHead: s.sourceHead }, /原复核头不符/],
  ]) {
    const forged = structuredClone(event);
    Object.assign(forged.sourceReview, patch);
    assert.throws(() => verifySourceTip(cwd, forged, files, s.tip, card, s.registry), message);
  }
});
