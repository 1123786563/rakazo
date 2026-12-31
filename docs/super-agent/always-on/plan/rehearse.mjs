import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { verifyChanges } from "./evidence.mjs";
import { bookPath, dir, hash, lanes, loadPlan, root, simulate } from "./plan.mjs";

const plan = loadPlan();
const first = plan.map.get("A01");
const lab = relative(root, dir);
const cli = join(lab, "board.mjs");
const cwd = mkdtempSync(join(tmpdir(), "goal-review-"));
const options = {
  cwd,
  encoding: "utf8",
  env: {
    PATH: join(cwd, "bin") + ":" + process.env.PATH,
    HOME: cwd,
    CI: "1",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Fixture",
    GIT_AUTHOR_EMAIL: "fixture@example.invalid",
    GIT_COMMITTER_NAME: "Fixture",
    GIT_COMMITTER_EMAIL: "fixture@example.invalid",
  },
};
const copy = (file) => {
  mkdirSync(dirname(join(cwd, file)), { recursive: true });
  copyFileSync(join(root, file), join(cwd, file));
};
const put = (file, value) =>
  writeFileSync(join(cwd, file), typeof value === "string" ? value : JSON.stringify(value));
const git = (...args) => execFileSync("git", args, options).trimEnd();
const run = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args], options));
const start = async (...args) =>
  JSON.parse((await promisify(execFile)(process.execPath, [cli, ...args], options)).stdout);
const refusals = [];
function deny(reason, pattern, ...args) {
  const attempt = spawnSync(process.execPath, [cli, ...args], options);
  assert.equal(attempt.status, 1);
  assert.match(attempt.stderr, pattern);
  refusals.push({ reason, exit: attempt.status });
}
function commit() {
  git("add", "--", ...first.files);
  git("-c", "commit.gpgSign=false", "commit", "-qm", "Fixture");
  return git("rev-parse", "HEAD");
}

try {
  // Only copy the plan and referenced public sources. The disposable repository has its own Git database.
  for (const name of [
    ...readdirSync(join(dir, "specs")).map((f) => "specs/" + f),
    "../08-tasks/extensions/README.md",
    "../mechanisms.md",
    "../rollout.md",
    "books.mjs",
    "extensions.mjs",
    "board.mjs",
    "handoff.mjs",
    "plan.mjs",
    "parallel.mjs",
    "team.mjs",
    "ten.md",
    "ledger.mjs",
    "evidence.mjs",
    "agents/pg.mjs",
    "schedule.md",
  ])
    copy(join(lab, name));
  for (const c of plan.cards) copy(join(lab, "../08-tasks", bookPath(c)));
  copy("docs/engineering/team.json");
  copy("scripts/checks/no-unreferenced-exports.mjs");
  copy("scripts/checks/ratchets.mjs");
  copy("scripts/checks/file-kinds.mjs");
  copy("scripts/checks/ratchets/max-file-lines.mjs");
  copy("scripts/checks/ratchets/max-file-lines.baseline.json");
  copy("biome.jsonc");
  for (const file of readdirSync(join(root, "scripts/biome")))
    if (file.endsWith(".grit")) copy("scripts/biome/" + file);
  copy(join(lab, "../08-tasks/index.md"));
  const inputs = new Set(
    plan.cards.flatMap((c) => [
      c.path,
      ...(c.regression ? [c.regression] : []),
      ...c.scope.filter((s) => !s.add).map((s) => s.file),
      join(lab, "../results/" + c.evidence + ".json"),
    ]),
  );
  for (const file of inputs) if (existsSync(join(root, file))) copy(file);
  mkdirSync(join(cwd, "node_modules/.bin"), { recursive: true });
  symlinkSync(
    join(root, "node_modules/@biomejs/biome/bin/biome"),
    join(cwd, "node_modules/.bin/biome"),
  );
  symlinkSync(join(root, "node_modules/vitest"), join(cwd, "node_modules/vitest"), "dir");
  put("pnpm-workspace.yaml", "verifyDepsBeforeRun: false\n");
  mkdirSync(join(cwd, "bin"));
  symlinkSync(join(root, "node_modules/vitest/vitest.mjs"), join(cwd, "bin/vitest"));
  put("package.json", { private: true, type: "module" });
  put(".gitignore", "bin\nnode_modules\nproof.json\nreview.json\n");
  git("init", "--quiet", "--template=");
  git("add", "--", ".");
  git("-c", "commit.gpgSign=false", "commit", "-qm", "Minimal source baseline");
  const base = git("rev-parse", "HEAD");
  const watch = plan.map.get("B16");
  const watchSource = readFileSync(join(cwd, watch.path), "utf8");
  const module = watch.scope.find((entry) => entry.add).file;
  put(watch.test, "export {};\n");
  put(module, "// split\n".repeat(77));
  put(watch.path, "// existing\n".repeat(1072));
  assert.throws(() => verifyChanges(watch, { base }, cwd), /max-file-lines/);
  put(watch.path, "// existing\n".repeat(998));
  verifyChanges(watch, { base }, cwd);
  put(watch.path, watchSource);
  rmSync(join(cwd, module));
  rmSync(join(cwd, watch.test));
  // A test-only card used to pass scope checks even with a formatting error.
  const testOnly = plan.map.get("D27");
  mkdirSync(dirname(join(cwd, testOnly.test)), { recursive: true });
  put(testOnly.test, "export   {};\n");
  verifyChanges(testOnly, { base }, cwd);
  const lintModes = [{ preparing: true }, { preparedHead: base }];
  for (const mode of lintModes)
    assert.throws(
      () => verifyChanges(testOnly, { base, ...mode }, cwd),
      /Formatter would have printed/,
    );
  put(testOnly.test, "export {};\n");
  for (const mode of lintModes) verifyChanges(testOnly, { base, ...mode }, cwd);
  rmSync(join(cwd, testOnly.test));
  const initial = run("status");
  assert.equal(run("check", "TASK-0008").id, "A02");
  assert.equal(run("check").cards, plan.cards.length);
  const baseline = () =>
    hash(
      JSON.stringify(
        plan.cards.map((c) => readFileSync(join(cwd, lab, "../08-tasks", bookPath(c)), "utf8")),
      ),
    );
  const beforeBooks = baseline();
  const teamToken = run("team").token;
  const changed = start("team", "wait", teamToken, "30");
  const races = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      promisify(execFile)(process.execPath, [cli, "claim", "A", "A01", "0"], options),
    ),
  );
  const winners = races.filter((r) => r.status === "fulfilled").length;
  assert.equal(winners, 1);
  for (const r of races) if (r.status === "rejected") assert.match(r.reason.stderr, /过期版本/);
  for (const lane of lanes.slice(1)) run("claim", lane, lane + "01", "0");
  const observed = await changed;
  assert(observed.changed && observed.claimed.A === "A01");
  const projected = run("team", "remaining");
  assert.equal(projected.people.length, 10);
  assert.equal(projected.pinned, 5);
  assert.equal(projected.people.flatMap((p) => p.ids).length, plan.cards.length - 5);
  const all = run("status");
  assert(all.lanes.every((l) => l.card.status === "claimed"));
  const five = () => lanes.map((l) => run("history", l + "01"));
  const active = five();
  const expansion = [];
  const card = run("template", "A01");
  const overlap = [];
  async function duringTest(args, member, role, name) {
    const before = five();
    const previous = before[0].at(-1);
    put("hold", args[0]);
    const running = start(...args);
    const waitForTest = async () => {
      const end = Date.now() + 20000;
      while (!existsSync(join(cwd, "entered"))) {
        assert(Date.now() < end, "Vitest did not reach the barrier");
        await delay(20);
      }
    };
    try {
      await Promise.race([waitForTest(), running.then(() => assert.fail("missed barrier"))]);
      assert.equal(readFileSync(join(cwd, "entered"), "utf8"), args[0]);
      run("join", member, role);
      const addition = add(name, ["A01"]);
      assert.deepEqual(five(), before);
      assert.equal(baseline(), beforeBooks);
      overlap.push({
        op: args[0],
        rev: previous.rev,
        status: previous.status,
        member,
        addition: addition.id,
        unchanged: true,
      });
    } finally {
      rmSync(join(cwd, "hold"), { force: true });
      await running;
      rmSync(join(cwd, "entered"), { force: true });
    }
    const result = await running;
    assert.equal(result.saved.rev, previous.rev + 1);
    assert.equal(result.saved.cardHash, previous.cardHash);
    assert.equal(result.saved.owner, previous.owner);
    assert.equal(result.saved.reviewer, previous.reviewer);
    assert.deepEqual(five().slice(1), before.slice(1));
    return result;
  }
  const extra = (name, deps = []) => ({
    ...card,
    title: "验证补充来源 " + name,
    writes: [],
    test: "packages/core/src/node/fixture-" + name + ".test.ts",
    deps,
  });
  const add = (name, deps = []) => {
    put(name + ".json", extra(name, deps));
    return run("add", name + ".json");
  };
  run("join", "F", "A,B");
  run("join", "G", "C");
  deny("duplicate member with different role", /覆盖已登记/, "join", "F", "B");
  put("bad.json", card);
  deny("conflicting writer", /未交接/, "add", "bad.json");
  const extra1 = add("first");
  assert.equal(extra1.id, "X0176");
  assert.equal(run("add", "first.json").added, false);
  assert.equal(run("check", "TASK-0176").id, extra1.id);
  run("claim", "F", extra1.id, "0", "G");
  deny("second active card", /非当前就绪卡/, "claim", "F", "B01", "1");
  const added = run("status");
  assert.deepEqual(five(), active);
  assert.equal(baseline(), beforeBooks);
  expansion.push({
    phase: "claimed",
    people: added.people,
    cards: added.total,
    owner: run("next", "F").card.owner,
    reviewer: run("next", "F").card.reviewer,
    priorHistoriesUnchanged: true,
  });
  const proof = {
    minutes: [10, 30, 20, 10, 10],
    normal: "来源与对象换序保持相等",
    fault: "更换预算不能复用",
    control: "删除预算后差异断言失败",
  };
  put("proof.json", proof);
  const submit = ["submit", "A", "A01", "1", "proof.json"];
  deny("missing test", /差异中缺少本卡测试/, ...submit);
  const implementation = `import {stableJsonValue} from "./approval-effect-key";
export function canonicalGoalIntent(value: {sourceSelections: string[], budgetSelection: {capMicros:string}}) {
  return stableJsonValue({...value, sourceSelections:[...new Set(value.sourceSelections)].sort()});
}`;
  const spec = `import {beforeAll,expect,it} from "vitest";
import {existsSync,readFileSync,writeFileSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {canonicalGoalIntent as intent} from "./goal-intent";
beforeAll(async () => {
  if (!existsSync("hold")) return;
  writeFileSync("entered",readFileSync("hold"));
  while(existsSync("hold")) await delay(20);
},30000);
const first = ${JSON.stringify(first.input)};
it("replays a reordered selection",()=>{
  const copy=structuredClone(first);
  expect(intent(first)).toEqual(intent({...first,sourceSelections:["a","b"]}));
  expect(first).toEqual(copy);
});
it("rejects a different cap or thread",()=>{
  expect(intent(first)).not.toEqual(intent({...first,budgetSelection:{capMicros:"11"}}));
  expect(intent(first)).not.toEqual(intent({...first,threadId:"t2"}));
});`;
  put(first.test, spec);
  put(first.files[0], implementation + "\nexport type UnusedFixtureType = 1;");
  deny("extra unreferenced export", /新增未引用导出/, ...submit);
  put(first.files[0], implementation.replace("...value, ", "...value, budgetSelection:null, "));
  deny("wrong behavior", /AssertionError|expected .*not to/, ...submit);
  put(first.files[0], implementation);
  put(first.test, spec.replace('it("rejects', 'it.skip("rejects'));
  deny("skipped control", /跳过|正反例/, ...submit);
  put(first.test, spec);
  assert.equal(run("check-changes", "A01").base, base);
  const submitted = await duringTest(submit, "H", "A", "dependent");
  assert.equal(submitted.saved.run.passed, 2);
  const atReview = five();
  const follow = add("dependent", ["A01"]);
  assert(!follow.added);
  add("in-review", ["B01"]);
  deny("dependent extension waits", /非当前就绪卡/, "claim", "H", follow.id, "0");
  assert.deepEqual(five(), atReview);
  expansion.push({
    phase: "review",
    people: run("status").people,
    cards: run("status").total,
    dependent: follow.id,
    priorHistoriesUnchanged: true,
  });
  deny("premature successor", /非当前就绪卡/, "claim", "A", "A02", "0");
  deny("self review", /非本卡指定人员/, "accept", "A", "A01", "2", "review.json");
  const rejectedHead = commit();
  run("reject", "C", "A01", "2", "补查来源重复时的判断");
  const retry = run("claim", "A", "A01", "3");
  assert.notEqual(rejectedHead, base);
  assert.equal(retry.saved.base, base);
  put(first.test, spec.replace('sourceSelections:["a","b"]', 'sourceSelections:["a","a","b"]'));
  const original = readFileSync(join(cwd, first.path));
  put(first.path, original.toString() + "\n");
  deny("out of scope tracked change", /超出卡片写入范围/, "submit", "A", "A01", "4", "proof.json");
  writeFileSync(join(cwd, first.path), original);
  const head = commit();
  const previous = run("handoff", "A");
  put("proof.json", { ...proof, base, head: rejectedHead, suite: first.test });
  deny("wrong submission revision", /被验收提交/, "submit", "A", "A01", "4", "proof.json");
  put("proof.json", { ...proof, base, head, suite: first.test });
  const notification = start("wait", "A", previous.token, "60");
  const resubmitted = run("submit", "A", "A01", "4", "proof.json");
  const notified = await notification;
  assert(notified.changed);
  assert.deepEqual(notified.check, []);
  assert.equal(notified.items.find((i) => i.id === "A01").action, "dispatch-review");
  assert.equal(notified.items.find((item) => item.id === "A01").head, head);
  const missed = run("wait", "A", previous.token, "1");
  assert(missed.changed && missed.token === notified.token);
  const quiet = run("wait", "A", notified.token, "1");
  assert(!quiet.changed);
  const review = {
    base,
    head,
    ci: "passed",
    run: "fixture-only",
    observed: "加入重复来源后仍复用，预算不同不复用",
  };
  const local = ["review-local", "review-A01-r5", "A01", "5", "review.json"];
  put("review.json", { ...review, context: "fresh" });
  deny("CI passed off as local review", /不能登记 CI/, ...local);
  const brief = run("review-brief", "A", "A01");
  assert.equal(brief.head, head);
  assert.equal(brief.rev, 5);
  assert.equal(brief.reviewer, "review-A01-r5");
  put("review.json", { base, head, observed: review.observed });
  deny("missing fresh review context", /独立新上下文/, ...local);
  put("review.json", { base, head, observed: review.observed, context: "fresh" });
  const checked = run(...local);
  assert.equal(checked.saved.status, "review");
  assert.equal(checked.saved.localRun.passed, 2);
  assert.deepEqual(run("handoff", "C").check, []);
  assert.deepEqual(run("handoff", "A").pendingCI, ["A01"]);
  assert(run("next", "H").ready.includes(follow.id));
  assert.equal(run("claim", "H", follow.id, "0").saved.inputs.A01, head);
  const accept = ["accept", "C", "A01", "6", "review.json"];
  put("review.json", { ...review, ci: "pending" });
  deny("missing CI attestation", /CI/, ...accept);
  put("review.json", review);
  put(first.test, spec);
  deny("changed after submit", /干净的提交|不一致/, ...accept);
  put(first.test, spec.replace('sourceSelections:["a","b"]', 'sourceSelections:["a","a","b"]'));
  const accepted = await duringTest(accept, "I", "B", "accepting");
  assert.equal(accepted.saved.status, "accepted");
  assert.equal(accepted.saved.run.files, resubmitted.saved.run.files);
  deny("stale review", /版本或状态/, ...accept);
  assert.equal(run("next", "A").card.id, "A02");
  assert.equal(run("next", "H").card.id, follow.id);
  const done = run("history", "A01");
  const after = add("after", ["A01"]);
  assert.deepEqual(run("history", "A01"), done);
  assert.equal(run("next", "A").card.id, "A02");
  assert.equal(baseline(), beforeBooks);
  expansion.push({
    phase: "accepted",
    people: run("status").people,
    cards: run("status").total,
    added: after.id,
    unlocked: run("next", "H").card.id,
    priorHistoriesUnchanged: true,
    booksUnchanged: true,
  });
  const existing = five();
  const batch = ["same", "new-a", "same", "new-b", "same"];
  for (const name of new Set(batch)) put(name + ".json", extra(name));
  const issued = await Promise.all(batch.map((name) => start("add", name + ".json")));
  const unique = new Set(issued.map((r) => r.id));
  assert.equal(unique.size, 3);
  assert.equal(issued.filter((r) => r.added).length, 3);
  assert.equal(new Set(issued.filter((_, i) => batch[i] === "same").map((r) => r.id)).size, 1);
  const sample = issued[0];
  const doc = join(cwd, sample.file);
  const expected = readFileSync(doc, "utf8");
  rmSync(doc);
  run("export", sample.id);
  assert.equal(readFileSync(doc, "utf8"), expected);
  put(sample.file, "conflict");
  deny("export refuses to overwrite", /拒绝覆盖/, "export", sample.id);
  assert.equal(readFileSync(doc, "utf8"), "conflict");
  put(sample.file, expected);
  const final = run("status");
  assert.equal(run("check").extensions, final.total - plan.cards.length);
  assert.deepEqual(run("sync").imported, []);
  assert.deepEqual(five(), existing);
  assert.equal(baseline(), beforeBooks);
  const history = run("history", "A01").map((r) => [r.rev, r.op, r.status]);
  assert.equal(history.length, 7);
  console.log(
    JSON.stringify(
      {
        environment: {
          node: process.version,
          platform: process.platform,
          arch: process.arch,
          git: git("--version"),
          vitest: JSON.parse(
            execFileSync(
              process.execPath,
              ["-p", "JSON.stringify(require('vitest/package.json').version)"],
              options,
            ),
          ),
        },
        plan: plan.stamp,
        synthetic: true,
        fileLines: { refused: 1072, allowed: [998, 77] },
        scopedLint: {
          scopeOnlyAccepted: true,
          preparationRejected: true,
          integrationRejected: true,
          correctedPassed: true,
        },
        ci: "manual assertion fixture, no remote run",
        initial: initial.lanes.map((l) => l.card.id),
        claims: { issued: 5, winners, held: all.lanes.map((l) => l.card.id) },
        refusals,
        history,
        handoff: {
          teamNotified: observed.changed,
          projected: projected.people.length,
          pinned: projected.pinned,
          notified: notified.changed,
          reviewerQueue: notified.check,
          missedEventRecovered: missed.changed,
          quietTimeout: !quiet.changed,
          localPassed: checked.saved.localRun.passed,
          localStatus: checked.saved.status,
          unlockedBeforeCI: true,
          acceptedAfterCI: accepted.saved.status,
        },
        passed: [submitted, resubmitted, accepted].map((r) => r.saved.run.passed),
        accepted: run("status").accepted,
        next: run("next", "A").card.id,
        expansion,
        overlap,
        retryKeptInitialBase: retry.saved.base === base,
        concurrentAdd: {
          requests: issued.map((r, i) => ({ name: batch[i], id: r.id, added: r.added })),
          unique: unique.size,
          repairedMissingBook: true,
          replayImported: 0,
          originalBooksAndHistoriesUnchanged: true,
        },
        final: { people: final.people, cards: final.total, accepted: final.accepted },
        schedule: { id: simulate(plan, "id"), priority: plan.waves },
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
