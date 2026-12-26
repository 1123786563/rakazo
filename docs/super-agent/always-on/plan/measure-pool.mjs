import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { assemble, idleTree, prepareClaim } from "./checkout.mjs";
import { git } from "./evidence.mjs";
import { handoff } from "./handoff.mjs";
import { openLedger } from "./ledger.mjs";
import { graph, hash, loadPlan } from "./plan.mjs";
import { take } from "./take.mjs";

const base = loadPlan();
function focus(...ids) {
  const cards = ids.map((id) => {
    const c = base.map.get(id);
    return { ...c, deps: c.deps.filter((key) => ids.includes(key)) };
  });
  return { ...graph(cards), order: cards, stamp: base.stamp };
}
function write(dir, file, contents) {
  const target = join(dir, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, contents);
}
function save(cwd) {
  git(cwd, "add", "--all");
  git(cwd, "commit", "-qm", "fixture");
  return git(cwd, "rev-parse", "HEAD");
}

function evidence(card, head) {
  return {
    proof: {
      normal: "fixture accepted",
      fault: "fixture refused",
      control: "comparison failed",
      head,
      minutes: [1, 1, 1, 1, 1],
    },
    run: {
      files: hash(card.id),
      output: hash("fixture"),
      command: card.command,
      exit: 0,
      passed: 2,
      skipped: 0,
    },
    asyncReview: true,
  };
}
function submit(db, key, head) {
  const row = db.state().get(key);
  return db.apply({
    op: "submit",
    id: key,
    actor: row.owner,
    rev: row.rev,
    ...evidence(db.plan().map.get(key), head),
  });
}
function approve(db, row) {
  db.apply({
    op: "review-local",
    id: row.id,
    actor: row.reviewer,
    rev: row.rev,
    proof: {
      context: "fresh",
      head: row.proof.head,
      base: row.base,
      observed: "synthetic isolated review",
    },
    run: row.run,
  });
}

async function race(folder, trees, ids) {
  const file = join(folder, "race-" + ids.length + ".sqlite");
  const db = openLedger(focus(...ids), file);
  const actors = [..."ABCDEFGHIJ"].map((letter) => "race" + ids.length + "-" + letter);
  for (const [i, actor] of actors.entries()) db.joinMember(actor, ["ABCDE"[i] ?? "B"]);
  const children = actors.map((actor, i) =>
    fork(fileURLToPath(import.meta.url), [file, trees[i], actor, ...ids], {
      execArgv: [],
      timeout: 30000,
    }),
  );
  try {
    const closed = children.map((child) => once(child, "exit"));
    const signal = AbortSignal.timeout(25000);
    await Promise.all(children.map((child) => once(child, "message", { signal })));
    const responses = children.map((child) => once(child, "message", { signal }));
    for (const child of children) child.send("go");
    const votes = (await Promise.all(responses)).map(([message]) => message);
    for (const result of await Promise.all(closed)) assert.deepEqual(result, [0, null]);
    const chosen = votes.filter((r) => r.claimed);
    assert.equal(chosen.length, ids.length);
    assert.deepEqual(chosen.map((r) => r.id).sort(), ids.toSorted());
    assert.equal(votes.filter((r) => r.action === "idle").length, actors.length - ids.length);
    for (const id of ids) assert.equal(db.history(id).length, 1);
    for (const [i, r] of votes.entries()) {
      const branch = git(trees[i], "branch", "--show-current");
      if (r.claimed) assert.equal(branch, r.branch);
      else assert.equal(branch, (ids.length === 1 ? "probe-" : "second-") + i);
    }
    return votes.map(({ action, id }) => id ?? action);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    db.close();
  }
}

async function run() {
  const folder = mkdtempSync(join(tmpdir(), "rakazo-pool-"));
  const main = join(folder, "main");
  const out = {
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    inputs: "synthetic",
    checks: [],
  };
  const dbs = [];
  const ledger = (ids, label) => {
    const file = join(folder, label + ".sqlite");
    const db = openLedger(focus(...ids), file);
    dbs.push(db);
    return { db, file };
  };
  try {
    mkdirSync(main);
    git(main, "init", "--quiet", "--initial-branch=main");
    git(main, "config", "user.name", "Test");
    git(main, "config", "user.email", "test@example.invalid");
    out.git = git(main, "--version");
    write(main, ".gitignore", "ignored\n");
    write(main, "source", "main");
    const original = save(main);
    const trees = Array.from({ length: 12 }, (_, i) => {
      const path = join(folder, "tree-" + i);
      git(main, "worktree", "add", "-q", "-b", "probe-" + i, path, original);
      return path;
    });
    await assert.rejects(take(ledger(["A01"], "root").db, "", "A", main), /独立/);
    out.oneCard = await race(folder, trees.slice(0, 10), ["A01"]);
    // Use different local branches and actors per run, even after a successful first race.
    const second = trees.slice(0, 10).map((_, i) => {
      const path = join(folder, "second-" + i);
      git(main, "worktree", "add", "-q", "-b", "second-" + i, path, original);
      return path;
    });
    out.moreCards = await race(folder, second, ["B01", "C01", "D01", "E01"]);
    const [a, b] = trees.slice(-2);
    const { db, file } = ledger(["A01", "A02"], "sequence");
    const read = (id) => db.state().get(id);
    const first = base.map.get("A01");
    write(a, "untracked", "must survive");
    await assert.rejects(take(db, file, "B", a), /有改动/);
    assert.equal(read("A01"), undefined);
    const prior = save(a);
    const before = db.snapshot();
    const offer = handoff(before, "B").ready[0];
    const request = prepareClaim(a, db, before, "B", offer, "claim", idleTree(a));
    // A separate process exits immediately after COMMIT and never switches.
    const exited = fork(
      fileURLToPath(import.meta.url),
      ["after-claim", file, JSON.stringify(request)],
      { execArgv: [], timeout: 15000 },
    );
    assert.deepEqual(await once(exited, "exit"), [17, null]);
    assert.equal(db.history("A01").length, 1);
    assert.equal(git(a, "rev-parse", "HEAD"), prior);
    await assert.rejects(take(db, file, "B", b), /工作树/);
    git(a, "branch", request.checkout.branch, request.checkout.start);
    const again = await take(db, file, "B", a);
    assert(!again.claimed);
    assert.equal(again.id, "A01");
    assert.equal(git(a, "rev-parse", "HEAD"), original);
    assert(!existsSync(join(a, "untracked")));
    assert.equal(git(a, "show", prior + ":untracked"), "must survive");
    write(a, first.files[0], "not submitted yet");
    await take(db, file, "B", a);
    assert.equal(readFileSync(join(a, first.files[0]), "utf8"), "not submitted yet");
    assert.equal(db.history("A01").length, 1);
    out.checks.push(
      "dirty refused",
      "restart before switch",
      "wrong workspace refused",
      "prior branch preserved",
      "resume keeps edits",
    );
    write(a, first.test, "test");
    const rejected = save(a);
    const sent = submit(db, "A01", rejected);
    db.apply({
      op: "reject",
      actor: sent.reviewer,
      rev: sent.rev,
      id: "A01",
      note: "fixture rejection",
    });
    assert.equal((await take(db, file, "D", b)).action, "idle");
    const rework = await take(db, file, "B", a);
    assert.equal(rework.start, rejected);
    assert.equal(rework.base, original);
    write(a, first.files[0], "reviewed code");
    const final = save(a);
    const secondReview = submit(db, "A01", final);
    const waiting = take(db, file, "D", b, true);
    assert.deepEqual(db.snapshot().standby, ["D"]);
    await assert.rejects(take(db, file, "D", b, true), /已有自动领取/);
    const other = openLedger(focus("A01", "A02"), file);
    try {
      approve(other, secondReview);
    } finally {
      other.close();
    }
    const next = await waiting;
    assert.equal(next.id, "A02");
    assert.deepEqual(db.snapshot().standby, []);
    out.checks.push("duplicate listener refused", "standby cleared after claim");
    assert.equal(next.swarm.inputs.A01, final);
    assert.equal(git(b, "merge-base", final, "HEAD"), final);
    assert.equal(git(b, "show", "HEAD:" + first.files[0]), "reviewed code");
    out.checks.push("return to author", "review event wake", "reviewed SHA present");
    const left = git(a, "rev-parse", "HEAD");
    write(b, "other", "independent");
    const right = save(b);
    write(a, "left", "first");
    const input = save(a);
    const combined = assemble(a, [input, right]);
    for (const head of [input, right, left, original])
      assert.equal(git(a, "merge-base", combined, head), head);
    write(b, "source", "branch B");
    const editB = save(b);
    write(a, "source", "branch A");
    const editA = save(a);
    assert.throws(() => assemble(a, [editA, editB]), /冲突/);
    assert.throws(() => assemble(a, ["9".repeat(40)]));
    assert.equal(git(main, "rev-parse", "HEAD"), original);
    assert.equal(git(a, "rev-parse", "HEAD"), editA);
    out.checks.push(
      "divergent inputs",
      "conflict refused",
      "missing object refused",
      "main untouched",
    );
    const slice = ledger(["D03", "D04", "D27"], "slice");
    slice.db.joinMember("G", ["A"]);
    const approveFixture = (id, head) => {
      slice.db.apply({ id, op: "claim", actor: "D", rev: 0, base: original });
      approve(slice.db, submit(slice.db, id, head));
    };
    approveFixture("D03", left);
    slice.db.apply({ id: "D04", op: "claim", actor: "D", rev: 0, base: left });
    const prep = await take(slice.db, slice.file, "B", a);
    assert.equal(prep.id, "D27");
    assert(prep.preparing);
    write(a, base.map.get("D27").test, "isolated");
    const prepared = save(a);
    approve(slice.db, submit(slice.db, "D27", prepared));
    assert.equal((await take(slice.db, slice.file, "B", a)).action, "idle");
    approve(slice.db, submit(slice.db, "D04", right));
    const integrated = await take(slice.db, slice.file, "A", b);
    assert.equal(integrated.preparedBy, "B");
    assert.equal(integrated.owner, "A");
    assert.equal(git(a, "rev-parse", "HEAD"), prepared);
    assert.equal(integrated.preparedHead, prepared);
    assert.equal(integrated.base, right);
    assert.notEqual(integrated.start, prepared);
    assert.equal(git(b, "show", "HEAD:" + base.map.get("D27").test), "isolated");
    assert.equal(git(b, "diff", "--name-only", right, "HEAD"), base.map.get("D27").test);
    out.checks.push("prepare does not release", "only approved slice carried");
    // An occupied branch and a workspace edit must not create ghost claims.
    const fallback = ledger(["C01", "D01"], "fallback");
    git(a, "branch", "always-on/pool-C-C01-r1", original);
    const otherCard = await take(fallback.db, fallback.file, "C", a);
    assert.equal(otherCard.id, "D01");
    assert.equal(otherCard.skipped[0].id, "C01");
    assert.equal(fallback.db.history("C01").length, 0);
    const safe = ledger(["A01", "A02"], "edited");
    safe.db.apply({ id: "A01", op: "claim", actor: "B", rev: 0, base: original });
    const done = submit(safe.db, "A01", left);
    const pending = take(safe.db, safe.file, "E", b, true);
    write(b, "source", "edited during event wait");
    approve(safe.db, done);
    await assert.rejects(pending, /有改动/);
    assert.equal(readFileSync(join(b, "source"), "utf8"), "edited during event wait");
    assert.equal(safe.db.history("A02").length, 0);
    assert.deepEqual(safe.db.snapshot().standby, []);
    out.checks.push(
      "cross-author integration",
      "occupied branch skipped",
      "edit while waiting preserved",
    );
    return out;
  } finally {
    for (const db of dbs) db.close();
    rmSync(folder, { recursive: true, force: true });
  }
}
if (process.send && process.argv[2] === "after-claim") {
  const db = openLedger(focus("A01", "A02"), process.argv[3]);
  db.apply(JSON.parse(process.argv[4]));
  process.exit(17);
} else if (process.send) {
  const [file, cwd, actor, ...ids] = process.argv.slice(2);
  const db = openLedger(focus(...ids), file);
  const go = once(process, "message");
  process.send("ready");
  await go;
  process.send(await take(db, file, actor, cwd));
  db.close();
} else {
  const timeout = setTimeout(() => {
    throw Error("event wake timeout");
  }, 60000);
  try {
    console.log(JSON.stringify(await run(), null, 2));
  } finally {
    clearTimeout(timeout);
  }
}
