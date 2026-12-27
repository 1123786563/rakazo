import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { checkLinks } from "../../docs/super-agent/always-on/lab/links.mjs";
import { linkDependencies } from "../../docs/super-agent/always-on/plan/agents/deps.mjs";
import {
  migrationPrefix,
  temporaryDatabase,
  validateDatabase,
} from "../../docs/super-agent/always-on/plan/agents/pg.mjs";
import { books, comparable, renderCard } from "../../docs/super-agent/always-on/plan/books.mjs";
import {
  countPassed,
  validateScope,
  workspaceFiles,
} from "../../docs/super-agent/always-on/plan/evidence.mjs";
import { onDisk } from "../../docs/super-agent/always-on/plan/extensions.mjs";
import { handoff } from "../../docs/super-agent/always-on/plan/handoff.mjs";
import {
  next,
  openLedger,
  remainingWork,
  teamPreview,
  transition,
  validateRun,
} from "../../docs/super-agent/always-on/plan/ledger.mjs";
import {
  bookPath,
  compile,
  dir,
  extend,
  graph,
  hash,
  lanes,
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

test("board submit rejects invalid proof before running the verification command", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "rakazo-submit-proof-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const fixturePlan = join(cwd, "docs/super-agent/always-on/plan");
  cpSync(dir, fixturePlan, { recursive: true, dereference: true });
  cpSync(join(dir, "../mechanisms.md"), join(fixturePlan, "../mechanisms.md"));
  cpSync(join(dir, "../rollout.md"), join(fixturePlan, "../rollout.md"));
  symlinkSync(resolve(dir, "../../../../scripts"), join(cwd, "scripts"), "dir");
  execFileSync("git", ["init", "--quiet", "--template="], { cwd });
  const bin = join(cwd, "bin");
  mkdirSync(bin);
  writeFileSync(
    join(bin, "pnpm"),
    `#!/usr/bin/env node
const { writeFileSync } = require("node:fs");
const prefix = "--outputFile.json=";
const report = process.argv.find((arg) => arg.startsWith(prefix)).slice(prefix.length);
writeFileSync("verify-called", "");
writeFileSync(report, JSON.stringify({
  success: true,
  numTotalTests: 2,
  numPassedTests: 2,
  testResults: [{
    name: process.argv[5],
    status: "passed",
    assertionResults: ["positive", "negative"].map((fullName) => ({ fullName, status: "passed" })),
  }],
}));
console.log("Test Files  1 passed (1)\\nTests  2 passed (2)");
`,
    { mode: 0o700 },
  );
  // Use a real Git baseline and scoped files, with a sentinel in place of Vitest.
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      "Fixture",
    ],
    { cwd },
  );
  const base = execFileSync("git", ["rev-parse", "HEAD"], { cwd, encoding: "utf8" }).trim();
  const ledger = openLedger(plan, join(cwd, ".git/always-on-plan.sqlite"));
  try {
    ledger.apply(request("claim", 0, { base }));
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
  const second = { ...addition("two"), test: original.test };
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
  const retry = db.apply(request("claim", 3, { base: review.head }));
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
    providerInstanceId: "codex",
    driverKind: "codex",
    model: "gpt-6.2-sol",
    options: { reasoningEffort: "low", serviceTier: "default" },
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
  assert.equal(implementation.swarm.parallelism, "max");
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
  const retry = db.apply(request("claim", 3, { base: review.head }));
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
  db.apply(request("claim", 4, { base: review.head }));
  db.apply(submit(5));
  local(6, "3".repeat(40));
  assert(remainingWork(db.snapshot()).stops.includes("A02"));
  db.apply(request("release", 1, { id: "A02", actor: reviewer.A, note }));
  const forecast = remainingWork(db.snapshot());
  assert.equal(forecast.stops.length, 0);
  assert(forecast.people.some((p) => p.ids.includes("A02")));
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
