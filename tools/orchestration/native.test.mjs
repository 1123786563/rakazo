// Offline fixtures: an isolated repository and a synthetic ledger, read against a
// synthetic old list or the one published in this checkout.
import assert, { AssertionError } from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { effective, manifest } from "../../docs/super-agent/08-planning/agents/handoff.mjs";
import { extend, loadPlan } from "../../docs/super-agent/always-on/plan/plan.mjs";
import { read } from "./native.mjs";

const script = fileURLToPath(new URL("./native.mjs", import.meta.url));
const home = process.cwd();
const published = new URL("../../docs/super-agent/always-on/08-tasks/extensions/", import.meta.url);
const backlog = new URL("../../docs/super-agent/08-planning/backlog.json", import.meta.url);
const entry = new URL("X0181/spec.json", published);
const digest = (text) => createHash("sha256").update(text).digest("hex");
// Stands in for a delivery commit that no baseline contains.
const elsewhere = (id) => createHash("sha1").update(id).digest("hex");
const PRIVATE = "PRIVATE /Users/secret";
const recorded = Date.UTC(2026, 0, 2, 3, 4, 5) / 1000;
const model = (additions) => {
  const plan = effective(extend(loadPlan(), additions), new Map());
  return { plan, hashes: manifest(plan) };
};
// The shape of the real list: an original card maps to backlog tasks, an extension to none.
const bookOf = ({ plan, hashes }) => ({
  imports: Object.fromEntries(
    Object.entries(hashes).map(([id, row]) => [
      id,
      { ...row, cards: plan.map.get(id).extension ? [] : [`T-${id}`] },
    ]),
  ),
  tasks: Object.entries(hashes)
    .filter(([id]) => !plan.map.get(id).extension)
    .map(([id, row]) => ({
      id: `T-${id}`,
      upstream: id,
      allowed_files: [row.test, ...row.writes],
    })),
});
const runOf = (c) => ({
  command: c.command,
  exit: 0,
  skipped: 0,
  passed: 2,
  files: digest(`files ${c.test}`),
  output: digest(`output ${c.test}`),
  ...(c.regression ? { regression: runOf(c.regressionSuite) } : {}),
  ...(c.companionSuites ? { companions: c.companionSuites.map(runOf) } : {}),
});
// Events as transition() writes them. A chain ends at its latest claim.
function chain({ plan, hashes }, id) {
  const c = plan.map.get(id);
  const events = [];
  // The claim and submission fields that transition() copies into every later event.
  const held = {},
    sent = {};
  const proofOf = (head, extra = {}) => ({
    base: held.base,
    head,
    normal: "正例描述",
    fault: "反例描述",
    control: "故障对照",
    observed: "复验观察记录",
    surface: "对应端演练证据",
    minutes: [1, 2, 3, 1, 1],
    ...extra,
  });
  const step = (op, status, fields = {}) => {
    const event = {
      id,
      actor: "A",
      op,
      rev: events.length + 1,
      cardHash: hashes[id].specHash,
      owner: "A",
      reviewer: "C",
      ...held,
      status,
      ...fields,
    };
    events.push(event);
    return event;
  };
  return {
    events,
    step,
    claim(at, inputs, fields = {}) {
      Object.assign(held, { base: at, ...(inputs && { inputs }) });
      return step("claim", "claimed", fields);
    },
    submit(head, fields = {}) {
      Object.assign(sent, { proof: proofOf(head), run: runOf(c) });
      return step("submit", "review", { ...sent, ...fields });
    },
    local: (head, fields = {}) =>
      step("review-local", "review", {
        ...sent,
        local: proofOf(head, { context: "fresh" }),
        localRun: runOf(c),
        ...fields,
      }),
    accept: (head, fields = {}) =>
      step("accept", "accepted", {
        run: runOf(c),
        proof: proofOf(head, { ci: "passed", run: "CI 通过记录" }),
        ...fields,
      }),
  };
}
const accepted = (m, id, head, at, inputs) => {
  const c = chain(m, id);
  c.claim(at, inputs);
  c.submit(head);
  c.local(head);
  c.accept(head);
  return c.events;
};
const depsFirst = (plan, id) => {
  const order = [];
  const visit = (x) => {
    if (order.includes(x)) return;
    plan.map.get(x).deps.forEach(visit);
    order.push(x);
  };
  visit(id);
  return order;
};
const without = (record, ...keys) =>
  Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));
const tweak = (events, id, rev, change) =>
  events.map((e) => (e.id === id && e.rev === rev ? change(structuredClone(e)) : e));
const cli = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: "utf8" });

function fixture(t, additions, supplements = null) {
  const env = process.env;
  const repo = mkdtempSync(join(tmpdir(), "native-"));
  t.after(() => {
    process.env = env;
    process.chdir(home);
    rmSync(repo, { recursive: true, force: true });
  });
  process.env = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_")));
  process.chdir(repo);
  const git = (...args) =>
    execFileSync("git", args, {
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: devNull,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Fixture",
        GIT_AUTHOR_EMAIL: "fixture@example.invalid",
        GIT_COMMITTER_NAME: "Fixture",
        GIT_COMMITTER_EMAIL: "fixture@example.invalid",
      },
    }).trim();
  git("init", "-q", "--template=", "-b", "main");
  for (const spec of additions) {
    const path = join(repo, "docs/super-agent/always-on/08-tasks/extensions", spec.id);
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, "spec.json"), JSON.stringify(spec));
  }
  if (supplements) {
    mkdirSync(join(repo, "docs/projects/super-agent"), { recursive: true });
    writeFileSync(
      join(repo, "docs/projects/super-agent/supplements.json"),
      JSON.stringify(supplements, null, 2) + "\n",
    );
    for (const { book } of Object.values(supplements.cards)) {
      const file = join(repo, book);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, readFileSync(new URL(`../../${book}`, import.meta.url)));
    }
  }
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "base");
  const root = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "delivered");
  const delivered = git("rev-parse", "HEAD");
  git("commit", "-q", "--allow-empty", "-m", "integration");
  const base = git("rev-parse", "HEAD");
  git("switch", "-q", "-c", "side", root);
  git("commit", "-q", "--allow-empty", "-m", "elsewhere");
  const side = git("rev-parse", "HEAD");
  git("switch", "-q", "main");
  let n = 0;
  return {
    repo,
    base,
    commits: { root, delivered, side },
    // Every call writes a fresh ledger so that one case never sees another's rows.
    ledger(rows, { dates = {}, additions: registered = additions } = {}) {
      const file = join(repo, `ledger-${++n}.sqlite`);
      const db = new DatabaseSync(file);
      db.exec(`
        CREATE TABLE events(
         card TEXT NOT NULL,rev INTEGER NOT NULL,data TEXT NOT NULL,
         recorded TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,PRIMARY KEY(card,rev)
        ) STRICT;
        CREATE TABLE additions(
         number INTEGER PRIMARY KEY,spec TEXT NOT NULL,created TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        ) STRICT;`);
      const event = db.prepare("INSERT INTO events VALUES(?,?,?,?)");
      for (const e of rows)
        event.run(
          e.id,
          e.rev,
          JSON.stringify(e),
          dates[`${e.id}/${e.rev}`] ?? "2026-01-02 03:04:05",
        );
      const addition = db.prepare("INSERT INTO additions(number,spec) VALUES(?,?)");
      for (const s of registered) addition.run(s.number, JSON.stringify(s));
      db.close();
      return file;
    },
  };
}

test("reports each stage with its actors and verified evidence only", (t) => {
  const m = model([]);
  const f = fixture(t, []);
  const a01 = chain(m, "A01");
  // The first five cards were reviewed before inputs and the fresh context were recorded.
  a01.claim(f.commits.root, undefined, {
    workspace: digest(PRIVATE),
    checkout: { branch: "always-on/pool-A-A01-r1" },
  });
  a01.step("block", "blocked", { note: PRIVATE });
  a01.step("resume", "ready", { note: PRIVATE });
  a01.claim(f.commits.root, undefined);
  a01.submit(f.commits.delivered);
  a01.events.at(-1).proof.observed = PRIVATE;
  a01.step("review-local", "review", {
    proof: a01.events.at(-1).proof,
    run: a01.events.at(-1).run,
    local: { ...a01.events.at(-1).proof },
    localRun: runOf(m.plan.map.get("A01")),
  });
  a01.accept(f.commits.delivered);
  const a02 = chain(m, "A02");
  a02.claim(f.commits.delivered, { A01: f.commits.delivered });
  a02.submit(f.base);
  a02.local(f.base, { reviewer: "review-A02-r3" });
  const b01 = chain(m, "B01");
  b01.claim(f.commits.root, {});
  b01.submit(f.commits.delivered);
  b01.events.at(-1).proof.head = PRIVATE;
  const e01 = chain(m, "E01");
  e01.claim(f.commits.root, {}, { owner: "zhang-san" });
  const out = read(
    f.ledger([...a01.events, ...a02.events, ...b01.events, ...e01.events]),
    f.base,
    bookOf(m),
  );

  assert.equal(Object.keys(out).length, m.plan.cards.length);
  assert.equal(
    Object.keys(out.A01).join(),
    "number,title,stage,minutes,path,dependencyCodes,specHash,test,writes,regression,companions,status,head,source,rev,owner,reviewer,history,evidence",
  );
  assert.equal(out.A01.status, "accepted");
  assert.equal(out.A01.rev, 7);
  assert.equal(out.A01.head, f.commits.delivered);
  assert.equal(out.A01.owner, "A");
  assert.equal(out.A01.reviewer, "C");
  assert.deepEqual(out.A01.evidence, {
    accepted: true,
    localReview: true,
    ci: true,
    merged: true,
    inputs: "none",
    specChanged: false,
  });
  assert.deepEqual(
    out.A01.history.map((h) => Object.values(h)),
    [
      ["claim", 1, "claimed", recorded, null],
      ["block", 2, "blocked", recorded, null],
      ["resume", 3, "ready", recorded, null],
      ["claim", 4, "claimed", recorded, null],
      ["submit", 5, "review", recorded, f.commits.delivered],
      ["review-local", 6, "review", recorded, f.commits.delivered],
      ["accept", 7, "accepted", recorded, f.commits.delivered],
    ],
  );
  assert.equal(Object.keys(out.A01.history[0]).join(), "op,rev,status,at,head");
  assert.equal(out.A02.status, "pendingCI");
  assert.equal(out.A02.reviewer, "async");
  assert.deepEqual(out.A02.evidence, {
    accepted: false,
    localReview: true,
    ci: false,
    merged: true,
    inputs: "current",
    specChanged: false,
  });
  assert.equal(out.B01.status, "review");
  assert.equal(out.B01.head, null);
  assert.equal(out.B01.history.at(-1).head, null);
  assert.equal(out.B01.evidence.localReview, false);
  assert.equal(out.E01.status, "claimed");
  assert.equal(out.E01.owner, "other");
  // A registered card that nobody claimed is ready at revision zero.
  assert.equal(out.A03.status, "ready");
  assert.equal(out.A03.rev, 0);
  assert.equal(out.A03.head, null);
  assert.equal(out.A03.owner, null);
  assert.equal(out.A03.reviewer, null);
  assert.deepEqual(out.A03.history, []);
  assert.deepEqual(out.A03.evidence, {
    accepted: false,
    localReview: false,
    ci: false,
    merged: false,
    inputs: "none",
    specChanged: false,
  });
  for (const secret of [PRIVATE, digest(PRIVATE), "always-on/pool"])
    assert(!JSON.stringify(out).includes(secret), secret);
});

test("keeps SPEC_CHANGED on the cards it names without dropping them", (t) => {
  const m = model([]);
  const f = fixture(t, []);
  const a02 = chain(m, "A02");
  a02.claim(f.commits.root, {});
  a02.submit(f.commits.delivered);
  a02.local(f.commits.delivered);
  const a01 = chain(m, "A01");
  a01.claim(f.commits.root, undefined);
  a01.submit(f.commits.delivered);
  a01.accept(f.commits.delivered);
  const ledger = f.ledger([...a01.events, ...a02.events]);
  const complete = bookOf(m);
  const { A02, ...rest } = complete.imports;

  const out = read(ledger, f.base, { ...complete, imports: rest });
  assert.deepEqual(
    Object.keys(out).filter((id) => out[id].evidence.specChanged),
    ["A02"],
  );
  assert.equal(out.A02.status, "pendingCI");
  assert.equal(out.A01.status, "accepted");

  const all = read(ledger, f.base, { imports: {}, tasks: [] });
  assert.equal(
    Object.values(all).filter((c) => c.evidence.specChanged).length,
    m.plan.cards.length,
  );
  assert.equal(all.A01.status, "accepted");
  assert.equal(all.A02.status, "pendingCI");
  // A published scope that drifted from its mapped tasks is a change as well.
  const drift = {
    ...complete,
    tasks: complete.tasks.map((task) =>
      task.upstream === "A02" ? { ...task, allowed_files: [] } : task,
    ),
  };
  const drifted = read(ledger, f.base, drift);
  assert.deepEqual(
    Object.keys(drifted).filter((id) => drifted[id].evidence.specChanged),
    ["A02"],
  );
  assert.throws(
    () => read(ledger, f.base, { imports: { Z99: {} }, tasks: [] }),
    /旧清单差异含未登记卡 Z99/,
  );
});

test("rejects an acceptance that the native handoff rules reject", (t) => {
  const m = model([]);
  const f = fixture(t, []);
  const a01 = chain(m, "A01");
  a01.claim(f.commits.root, undefined);
  a01.submit(f.commits.delivered);
  a01.accept(f.commits.delivered);
  const a02 = chain(m, "A02");
  a02.claim(f.commits.delivered, { A01: f.commits.delivered });
  a02.submit(f.base);
  a02.local(f.base);
  a02.accept(f.base);
  const rows = [...a01.events, ...a02.events];
  const run = (events, book = bookOf(m), dates) => read(f.ledger(events, { dates }), f.base, book);
  const invalid = (id) => new RegExp(`原生签收证据无效 ${id}`);

  const out = run(rows);
  assert.equal(out.A01.status, "accepted");
  assert.equal(out.A02.status, "accepted");
  // A local review before acceptance stays visible. Its absence does not block.
  assert.equal(out.A01.evidence.localReview, false);
  assert.equal(out.A02.evidence.localReview, true);
  for (const [id, rev, change] of [
    ["A01", 3, (e) => ({ ...e, proof: { ...e.proof, ci: "failed" } })],
    ["A01", 3, (e) => ({ ...e, proof: { ...e.proof, run: "" } })],
    ["A01", 3, (e) => ({ ...e, run: { ...e.run, exit: 1 } })],
    ["A01", 3, (e) => ({ ...e, run: { ...e.run, skipped: 1 } })],
    ["A02", 4, (e) => ({ ...e, inputs: { ...e.inputs, A01: elsewhere("stale") } })],
    ["A02", 4, (e) => ({ ...e, inputs: {} })],
  ])
    assert.throws(() => run(tweak(rows, id, rev, change)), invalid(id), `${id} ${rev}`);
  for (const [id, rev, change] of [
    ["A01", 3, (e) => ({ ...e, op: "review-local" })],
    ["A01", 3, (e) => ({ ...e, local: {} })],
    ["A02", 4, (e) => ({ ...e, cardHash: "0".repeat(64) })],
  ])
    assert.throws(
      () => run(tweak(rows, id, rev, change)),
      (error) => error.code === "ERR_ASSERTION" && error.message.includes(id),
    );
  assert.throws(() => run(rows, bookOf(m), { "A01/3": "unreadable" }), invalid("A01"));
  // An acceptance cannot stand on a dependency that fell back to submitted.
  const fallen = rows.filter((e) => !(e.id === "A01" && e.op === "accept"));
  assert.throws(() => run(fallen), invalid("A02"));
  // SPEC_CHANGED hides nothing: the evidence is still read.
  const failed = tweak(rows, "A01", 3, (e) => ({ ...e, proof: { ...e.proof, ci: "failed" } }));
  assert.throws(() => run(failed, { imports: {}, tasks: [] }), invalid("A01"));
});

test("binds an integrated source to its submission and the claim base", (t) => {
  const m = model([]);
  const f = fixture(t, []);
  const { root, delivered, side } = f.commits;
  const source = ([from, head], bind = (events) => events) => {
    const a01 = chain(m, "A01");
    a01.claim(f.base);
    a01.submit(head);
    const origin = { base: from, head };
    Object.assign(a01.events.at(-1).proof, { source: origin, sourceHead: head });
    a01.local(head);
    a01.accept(head);
    Object.assign(a01.events.at(-1).proof, { source: origin, sourceHead: head });
    return bind(a01.events);
  };
  const run = (events) => read(f.ledger(events), f.base, bookOf(m));

  assert.equal(run(source([root, delivered])).A01.status, "accepted");
  // The source head is not part of the claim base.
  assert.throws(() => run(source([root, side])), /原生签收证据无效 A01/);
  for (const bind of [
    // The acceptance names another source than the submission did.
    (events) =>
      tweak(events, "A01", 4, (e) => ({
        ...e,
        proof: { ...e.proof, source: { base: delivered, head: f.base }, sourceHead: f.base },
      })),
    (events) => tweak(events, "A01", 4, (e) => ({ ...e, proof: { ...e.proof, head: root } })),
    (events) => tweak(events, "A01", 4, (e) => ({ ...e, proof: { ...e.proof, sourceHead: root } })),
    // The submission did not record the source.
    (events) =>
      tweak(events, "A01", 2, (e) => ({ ...e, proof: { ...e.proof, source: undefined } })),
  ])
    assert.throws(() => run(source([root, delivered], bind)), /原生签收证据无效 A01/);
});

test("reads an entry-point input through only from the claim base", (t) => {
  const spec = JSON.parse(readFileSync(entry, "utf8"));
  const m = model([spec]);
  const f = fixture(t, [spec]);
  assert.equal(m.plan.map.get("A18").entry, "X0181");
  const build = (x, change = () => {}) => {
    const head = (id) => (id === "X0181" ? x : elsewhere(id));
    const rows = depsFirst(m.plan, "A18").flatMap((id) =>
      accepted(
        m,
        id,
        head(id),
        f.base,
        Object.fromEntries(m.plan.map.get(id).deps.map((k) => [k, head(k)])),
      ),
    );
    // A18 was claimed before the entry edge existed, so its claim lacks that input.
    return rows.map((e) => (e.id === "A18" ? { ...e, inputs: change({ ...e.inputs }) } : e));
  };
  const legacy = (inputs) => without(inputs, "X0181");
  const run = (events) => read(f.ledger(events), f.base, bookOf(m));

  const out = run(build(f.commits.delivered, legacy));
  assert.equal(out.A18.status, "accepted");
  assert.equal(out.A18.evidence.inputs, "current");
  assert.equal(out.X0181.status, "accepted");
  // Only a delivery commit that the baseline contains counts as merged.
  assert.equal(out.X0181.evidence.merged, true);
  assert.equal(out.A18.evidence.merged, false);
  // The exact producer was not in that base, so nothing may be read through.
  assert.throws(() => run(build(f.commits.side, legacy)), /原生签收证据无效 A18/);
  // Only the entry edge is read through. Any other missing or stale input blocks.
  assert.throws(
    () => run(build(f.commits.delivered, (inputs) => without(inputs, "A15", "X0181"))),
    /原生签收证据无效 A18/,
  );
  assert.throws(
    () =>
      run(
        build(f.commits.delivered, (inputs) =>
          Object.assign(inputs, { X0181: elsewhere("stale") }),
        ),
      ),
    /原生签收证据无效 A18/,
  );
});

test("rejects a local review that the native rules reject", (t) => {
  const m = model([]);
  const f = fixture(t, []);
  const a01 = chain(m, "A01");
  a01.claim(f.commits.root, {});
  a01.submit(f.commits.delivered);
  a01.local(f.commits.delivered);
  const a02 = chain(m, "A02");
  a02.claim(f.commits.delivered, { A01: f.commits.delivered });
  a02.submit(f.base);
  a02.local(f.base);
  const run = (events) => read(f.ledger(events), f.base, bookOf(m));
  const out = run([...a01.events, ...a02.events]);
  assert.equal(out.A02.status, "pendingCI");
  assert.equal(out.A02.evidence.inputs, "current");
  const stale = tweak(a02.events, "A02", 3, (e) => ({
    ...e,
    inputs: { A01: f.commits.side },
  }));
  assert.equal(run([...a01.events, ...stale]).A02.evidence.inputs, "stale");
  for (const [rev, change] of [
    [3, (e) => ({ ...e, local: { ...e.local, head: f.commits.delivered } })],
    [3, (e) => ({ ...e, local: { ...e.local, context: "same" } })],
    [3, (e) => ({ ...e, local: { ...e.local, observed: "" } })],
    [3, (e) => ({ ...e, run: { ...e.run, passed: 1 } })],
  ])
    assert.throws(
      () => run(tweak(a02.events, "A02", rev, change)),
      /本地复核证据无效 A02/,
      `${rev}`,
    );
  // The first reviews predate the context rule. Only that exact shape is read through.
  const first = (context) =>
    a02.events.map(({ inputs, ...old }) =>
      old.op === "review-local"
        ? { ...old, local: { ...old.local, ...(context && { context }) } }
        : old,
    );
  assert.equal(run(first()).A02.status, "pendingCI");
  assert.throws(() => run(first("same")), /本地复核证据无效 A02/);
});

test("validates the ledger, the baseline and the published registrations", (t) => {
  const m = model([]);
  const f = fixture(t, []);
  const a01 = chain(m, "A01");
  a01.claim(f.commits.root, undefined);
  a01.submit(f.commits.delivered);
  const ledger = f.ledger(a01.events);
  assert.throws(() => read(ledger, f.base.slice(0, 10)), /完整 40 位/);
  assert.throws(() => read(ledger, "0".repeat(40)), /基线提交不存在/);
  assert.throws(() => read(join(f.repo, "absent.sqlite"), f.base), /读不到原生台账/);
  assert.throws(
    () => read(f.ledger([...a01.events, { ...a01.events[0], id: "Z99" }]), f.base),
    AssertionError,
  );
  assert.throws(() => read(ledger, f.base, { imports: [], tasks: [] }), /旧清单格式不符/);
  assert.throws(() => read(ledger, f.base, { tasks: [] }), /旧清单格式不符/);
  for (const args of [[], [ledger], [ledger, f.base, "extra"]]) {
    const run = cli(...args);
    assert.equal(run.status, 1, args.join(" "));
    assert.match(run.stderr, /用法/);
  }
  // A registration exists only once both the ledger and the baseline carry it.
  const spec = JSON.parse(readFileSync(entry, "utf8"));
  assert.throws(
    () => read(f.ledger([], { additions: [spec] }), f.base),
    /分支与台账的登记数量不同/,
  );
  const g = fixture(t, [spec]);
  assert.throws(() => read(g.ledger([], { additions: [] }), g.base), /分支与台账的登记数量不同/);
  // The published registration must be the one the ledger recorded.
  const drifted = { ...spec, title: "drifted" };
  assert.throws(
    () => read(g.ledger([], { additions: [drifted] }), g.base, bookOf(model([drifted]))),
    (error) => error.code === "ERR_ASSERTION" && error.message.includes("X0181"),
  );
  const out = read(g.ledger([]), g.base, bookOf(model([spec])));
  assert.equal(out.X0181.status, "ready");
  assert.equal(out.X0181.rev, 0);
});

test("reads the evidence through verified registrations and keeps the historical change", (t) => {
  const imports = Object.keys(JSON.parse(readFileSync(backlog, "utf8")).imports);
  const receipts = Object.keys(
    JSON.parse(
      readFileSync(
        new URL("../../docs/projects/super-agent/registrations.json", import.meta.url),
        "utf8",
      ),
    ),
  );
  const supplementFile = new URL(
    "../../docs/projects/super-agent/supplements.json",
    import.meta.url,
  );
  const supplements = existsSync(supplementFile)
    ? JSON.parse(readFileSync(supplementFile, "utf8"))
    : { version: 1, cards: {} };
  const specs = readdirSync(published, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => JSON.parse(readFileSync(new URL(`${d.name}/spec.json`, published), "utf8")));
  const m = model(specs);
  const f = fixture(t, specs, Object.keys(supplements.cards).length ? supplements : null);
  const a01 = chain(m, "A01");
  a01.claim(f.commits.root, undefined);
  a01.submit(f.commits.delivered);
  a01.accept(f.commits.delivered);
  const a02 = chain(m, "A02");
  a02.claim(f.commits.delivered, { A01: f.commits.delivered });
  a02.submit(f.base);
  a02.local(f.base);
  a02.accept(f.base);
  const rows = [...a01.events, ...a02.events];

  // The default old list: every registration receipt is verified before it counts.
  const out = read(f.ledger(rows), f.base);
  const extras = Object.keys(supplements.cards).sort();
  assert.equal(Object.keys(out).length, imports.length + receipts.length + extras.length);
  assert.equal(out.A02.status, "accepted");
  assert.equal(out.A01.evidence.specChanged, false);
  // The historical comparison still names every card that only a receipt bridges.
  const bridged = Object.keys(out).filter((id) => out[id].evidence.specChanged);
  assert.deepEqual(bridged.sort(), [...receipts, ...extras].sort());
  for (const id of bridged) assert.deepEqual([out[id].status, out[id].rev], ["ready", 0]);
  const failed = tweak(rows, "A02", 4, (e) => ({ ...e, inputs: {} }));
  assert.throws(() => read(f.ledger(failed), f.base), /原生签收证据无效 A02/);
  const run = cli(f.ledger(rows), f.base);
  assert.equal(run.status, 0, run.stderr);
  assert.deepEqual(JSON.parse(run.stdout), out);
});
