import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { openLedger, teamPreview } from "../../always-on/plan/ledger.mjs";
import { compile, dir, hash, loadPlan } from "../../always-on/plan/plan.mjs";
import { effective, manifest, sources } from "../agents/handoff.mjs";
import { checkSource } from "./catalog.mjs";
import { book, convert, early, pilot, rows, seeds, tasks } from "./convert.mjs";
import { probe } from "./probe.mjs";
import { simulate } from "./replay.mjs";
import { fingerprint, gated, nativeSupport, staging, withSnapshot } from "./sandbox.mjs";

const gateCheck = /联合验收遗漏独立分支/;
function refused(fn, re) {
  let message;
  assert.throws(fn, (e) => {
    message = e.message.split("\n")[0];
    return re.test(e.message);
  });
  return message;
}
function validateMapping(upstream, plan, conversion) {
  const { mapped, audit, specs, draft } = conversion;
  const ids = new Set(specs.map((s) => s.id));
  assert.equal(mapped.size, tasks.length);
  assert.equal(new Set([...mapped.values()].flat()).size, ids.size);
  assert.equal(plan.cards.length, upstream.cards.length + ids.size);
  const gate = mapped.get(pilot).at(-1);
  const all = [...upstream.cards].map((c) => c.id);
  for (const c of upstream.cards) {
    assert.deepEqual(plan.map.get(c.id), c);
    assert.deepEqual(plan.ancestors.get(c.id), upstream.ancestors.get(c.id));
  }
  const roots = [];
  for (const { source, targets, bypass } of audit) {
    const t = rows.get(source),
      last = targets.at(-1),
      anc = plan.ancestors.get(last);
    if (!anc.size) roots.push(source);
    if (!bypass && t.milestone !== "M0") assert(anc.has(gate), source + " 试点门槛丢失");
    for (const dep of t.depends_on) {
      if (bypass && dep === pilot) continue;
      assert(anc.has(rows.get(dep).upstream || mapped.get(dep).at(-1)), source + " 遗漏 " + dep);
    }
    const files = new Set(targets.flatMap((id) => plan.map.get(id).files));
    assert(
      t.allowed_files.every((f) => files.has(f)),
      source + " 写范围不完整",
    );
    for (const id of targets) {
      assert.deepEqual(plan.ancestors.get(id), draft.ancestors.get(id));
      assert(plan.map.get(id).minutes <= 60);
      assert(!all.includes(id));
    }
  }
  assert.deepEqual(new Set(roots), seeds);
  assert.equal(tasks.filter((t) => t.scenarios.includes("E16")).length, 40);
  const sink = mapped.get("TASK-1534").at(-1);
  assert.equal(plan.ancestors.get(sink).size, plan.cards.length - 1, "最终验收遗漏任务");
  const counts = specs
    .map((c) => [
      c.deliver.slice(0, 9),
      specs.filter((k) => plan.ancestors.get(k.id).has(c.id)).length,
    ])
    .sort((a, b) => b[1] - a[1]);
  const max = new Map(),
    path = new Map();
  for (const c of specs) {
    const dep = c.deps.filter((k) => ids.has(k)).sort((a, b) => max.get(b) - max.get(a))[0];
    max.set(c.id, (max.get(dep) ?? 0) + plan.map.get(c.id).minutes + 15);
    path.set(c.id, [...(path.get(dep) ?? []), c.id]);
  }
  return {
    roots,
    codeAndReviewPathMinutes: max.get(sink),
    critical: path.get(sink),
    downstream: counts.slice(0, 10),
    sourceCards: tasks.length,
    childCards: specs.length,
    isolatedContracts: early.size,
    graph: plan.cards.length,
    upstream: all.length,
    rawEdges: conversion.rawCount,
    reducedEdges: specs.reduce((n, c) => n + c.deps.length, 0),
    maxMinutes: Math.max(...specs.map((c) => plan.map.get(c.id).minutes)),
    boundToPilot: specs.filter((c) => plan.ancestors.get(c.id).has(gate)).length,
    upstreamLinked: specs.filter((c) => [...plan.ancestors.get(c.id)].some((k) => !ids.has(k)))
      .length,
  };
}
function nativeFlow(api, file, base, specs, id) {
  const db = api.openLedger(base, file);
  db.sync(specs);
  const s = db.snapshot();
  const actor = [...s.members.keys()].find((k) =>
    api.next(s.plan, s.state, k, s.members).ready.includes(id),
  );
  assert(actor);
  const claim = { op: "claim", actor, id, rev: 0, base: "1".repeat(40) };
  const c = s.plan.map.get(id);
  const run = {
    command: c.command,
    passed: 2,
    skipped: 0,
    exit: 0,
    files: hash("fixture-files"),
    output: hash("fixture-run"),
  };
  const proof = {
    normal: "accepted fixture",
    fault: "denied fixture",
    control: "mutant rejected",
    head: "2".repeat(40),
    minutes: [5, 10, 10, 5, 5],
  };
  db.close();
  // Crash only this short-lived child after a committed transaction on a synthetic database.
  const directory = pathToFileURL(api.dir + "/").href;
  const child = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `
    const {openLedger}=await import(${JSON.stringify(directory + "ledger.mjs")});
    const {loadPlan}=await import(${JSON.stringify(directory + "plan.mjs")});
    const db=openLedger(loadPlan(),process.argv[1]);
    db.apply(JSON.parse(process.argv[2]));
    process.kill(process.pid,"SIGKILL");
 `,
      file,
      JSON.stringify(claim),
    ],
    { cwd: api.root, encoding: "utf8", timeout: 10000 },
  );
  assert.equal(child.signal, "SIGKILL", child.stderr);
  const reopened = api.openLedger(base, file);
  try {
    assert.equal(reopened.history(id).length, 1);
    const errors = [];
    errors.push(refused(() => reopened.apply({ ...claim, actor: "other" }), /过期版本/));
    const submission = { op: "submit", id, actor, asyncReview: true, proof, run, rev: 1 };
    const one = reopened.apply(submission);
    assert.equal(one.reviewer, "review-" + id + "-r2");
    const review = {
      op: "review-local",
      id,
      actor: one.reviewer,
      run,
      rev: 2,
      proof: {
        context: "fresh",
        base: claim.base,
        head: proof.head,
        observed: "isolated synthetic verification",
        surface: "isolated example",
      },
    };
    errors.push(refused(() => reopened.apply({ ...review, actor }), /非本卡指定人员/));
    errors.push(
      refused(
        () => reopened.apply({ ...review, proof: { ...review.proof, context: "old" } }),
        /新上下文/,
      ),
    );
    reopened.apply({
      op: "reject",
      actor: one.reviewer,
      id,
      rev: 2,
      note: "reject first revision",
    });
    reopened.apply({ ...claim, rev: 3 });
    const two = reopened.apply({
      ...submission,
      rev: 4,
      proof: { ...proof, head: "3".repeat(40) },
    });
    assert.notEqual(one.reviewer, two.reviewer);
    errors.push(refused(() => reopened.apply({ ...review, rev: 5 }), /非本卡指定人员/));
    const correct = {
      ...review,
      rev: 5,
      actor: two.reviewer,
      proof: { ...review.proof, head: two.proof.head },
    };
    errors.push(refused(() => reopened.apply({ ...correct, run: { ...run, skipped: 1 } }), /跳过/));
    reopened.apply(correct);
    assert.equal(reopened.state().get(id).status, "review");
    assert.equal(api.developmentHead(reopened.state().get(id)), two.proof.head);
    errors.push(
      refused(
        () => reopened.apply({ ...correct, op: "accept", actor: two.fallback, rev: 6 }),
        /CI/,
      ),
    );
    return {
      synthetic: true,
      crash: child.signal,
      restart: true,
      rejected: errors,
      ops: reopened.history(id).map((e) => e.op),
    };
  } finally {
    reopened.close();
  }
}

export async function rehearse({ work, copy, capturedAt }, quick = false) {
  const base = loadPlan(),
    baseline = fingerprint(copy),
    original = openLedger(base, copy, { readOnly: true });
  const s = original.snapshot();
  original.close();
  const upstream = s.plan;
  const disk = sources();
  checkSource(upstream);
  assert.deepEqual(upstream.cards, effective(disk, s.state).cards, "台账与磁盘规格不符");
  const manifestNow = manifest(upstream);
  const changes = Object.keys(manifestNow).filter(
    (k) => manifestNow[k].specHash !== book.imports[k]?.specHash,
  );
  const before = teamPreview(s);
  const prep = convert(upstream),
    { specs } = prep;
  const nativePaths = specs.some(gated) ? nativeSupport(specs[0]) : [];
  const rejected = [];
  for (const spec of specs)
    try {
      compile(spec, true);
    } catch (e) {
      assert(nativePaths.length === 0 && gated(spec) && /限定实现文件路径/.test(e.message));
      rejected.push(spec.deliver.slice(0, 9));
    }
  const trial = join(work, "native.sqlite");
  copyFileSync(copy, trial);
  const db0 = openLedger(base, trial);
  let nativeFailure = null;
  try {
    db0.sync(specs.slice(0, seeds.size));
  } catch (e) {
    assert.match(e.message, gateCheck);
    nativeFailure = e.message;
  } finally {
    db0.close();
  }
  if (nativeFailure) assert.deepEqual(fingerprint(trial), baseline);
  const api = await staging(work, upstream, specs, nativePaths);
  const native = api.loadPlan();
  assert.equal(native.stamp, base.stamp);
  const altered = api.livePlan(
    api.extend(
      native,
      disk.cards.filter((c) => c.extension).map((c) => c.spec),
    ),
    null,
  );
  assert.deepEqual(altered.cards, upstream.cards);
  api.preflight(altered, altered.map.get("A01"));
  const end = altered.waves.at(-1).filter(Boolean)[0];
  const ancestors = new Map(altered.ancestors);
  const bad = new Set(ancestors.get(end));
  assert(bad.delete("A01"));
  ancestors.set(end, bad);
  const omitted = refused(
    () => api.preflight({ ...altered, ancestors }, altered.map.get("A01")),
    gateCheck,
  );
  const controls = [];
  const first = specs[0];
  for (const file of [
    "../pnpm-lock.yaml",
    "infra/external.Dockerfile",
    "apps/mobile/app/(other)/admin.tsx",
    "package.json",
  ])
    controls.push(
      refused(() => api.compile({ ...first, writes: ["=" + file] }, true), /限定实现文件路径/),
    );
  controls.push(refused(() => api.compile({ ...first, command: "fake" }, true), /禁止添加/));
  controls.push(refused(() => api.extend(altered, [{ ...first, deps: ["X99999"] }]), /未来任务/));
  controls.push(
    refused(
      () =>
        api.graph([
          { id: "X1", deps: ["X2"] },
          { id: "X2", deps: ["X1"] },
        ]),
      /循环依赖/,
    ),
  );
  controls.push(
    refused(
      () => api.extend(altered, [first, { ...specs[1], test: first.test }]),
      /未交接的写入者/,
    ),
  );
  const test = join(work, "candidate.sqlite");
  copyFileSync(copy, test);
  const db = api.openLedger(native, test);
  let combined, report;
  try {
    assert.deepEqual(api.teamPreview(db.snapshot()), before);
    const broken = { ...specs[1], symbol: "NoSuchSymbolForRollbackTest" };
    const rollback = refused(() => db.sync([first, broken]), /源码入口已失效/);
    assert.deepEqual(fingerprint(test), baseline);
    const added = db.sync(specs);
    assert.deepEqual(
      added,
      specs.map((c) => c.id),
    );
    assert.deepEqual(db.sync(specs), []);
    const mismatch = refused(
      () => db.sync([{ ...first, title: "冲突规格不会覆盖" }]),
      /同号规格冲突/,
    );
    const snap = db.snapshot();
    combined = snap.plan;
    assert.deepEqual(snap.state, s.state);
    assert.deepEqual(snap.members, s.members);
    const after = fingerprint(test);
    for (const key of ["events", "members", "standby"]) assert.deepEqual(after[key], baseline[key]);
    const graph = validateMapping(upstream, combined, prep);
    const dynamic = api.teamPreview(snap);
    const poses = Object.fromEntries(
      [...s.members].map(([actor, roles]) => {
        const mine = api.next(combined, s.state, actor, s.members);
        const list = mine.ready
          .filter((key) => !upstream.map.has(key))
          .map((k) => combined.map.get(k).deliver.slice(0, 9));
        return [actor, { roles, candidates: list }];
      }),
    );
    const batch = api.teamPreview({ ...s, plan: api.extend(upstream, specs.slice(0, seeds.size)) });
    const previous = new Set(upstream.cards.map((c) => c.id));
    const fixed = Object.entries({ ...before.suggested, ...before.parallel.suggested });
    const displaced = (t) =>
      fixed
        .filter(([actor, c]) => (t.suggested[actor] ?? t.parallel.suggested[actor])?.id !== c.id)
        .map(([actor, c]) => [actor, c.id]);
    const choices = (t) =>
      Object.entries(t.suggested)
        .filter(([, c]) => !previous.has(c.id))
        .map(([actor, c]) => [actor, combined.map.get(c.id).deliver.slice(0, 9)]);
    report = {
      version: 1,
      isolated: true,
      production: "NOT_IMPORTED",
      node: process.version,
      compilerHash: hash(readFileSync(join(dir, "plan.mjs"))),
      ledgerHash: hash(readFileSync(join(dir, "ledger.mjs"))),
      snapshot: {
        capturedAt,
        fingerprints: baseline,
        accepted: before.accepted,
        pendingCI: before.pendingCI,
        blocked: before.blocked,
        claimed: before.claimed,
        inReview: before.inReview,
        free: before.flow.free,
        standby: before.flow.standby,
        sourceChanges: changes,
      },
      original: {
        nativeFailure,
        nativePaths,
        rejected,
        originalAncestors: base.ancestors.get(end).size,
        liveAncestors: upstream.ancestors.get(end).size,
      },
      experiment: {
        omitted,
        controls,
        rollback,
        mismatch,
        unchanged: ["events", "members", "standby"],
        reimport: 0,
        added: added.length,
      },
      graph,
      probe: probe(),
      preview: {
        actors: poses,
        existing: fixed.map(([actor, c]) => [actor, c.id]),
        first: choices(batch),
        firstDisplaced: displaced(batch),
        full: choices(dynamic),
        fullDisplaced: displaced(dynamic),
      },
    };
  } finally {
    db.close();
  }
  if (!quick) {
    const published = api.extend(disk, specs);
    for (const c of published.cards.slice(disk.cards.length)) api.publish(published, c);
    assert.deepEqual(
      api.onDisk(native).sort((a, b) => a.number - b.number),
      published.cards.filter((c) => c.extension).map((c) => c.spec),
    );
    report.experiment.books = specs.length;
    report.experiment.flow = nativeFlow(
      api,
      join(work, "synthetic.sqlite"),
      native,
      [...disk.cards.filter((c) => c.extension).map((c) => c.spec), ...specs.slice(0, seeds.size)],
      first.id,
    );
    const wave = join(work, "waves.sqlite");
    copyFileSync(copy, wave);
    const importTest = api.openLedger(native, wave);
    try {
      const increments = [];
      for (const [start, end] of [
        [0, 10],
        [10, 28],
        [28, 32],
        [32, specs.length],
      ]) {
        const group = specs.slice(start, end);
        if (start < 28) assert(group.every((c) => !rows.get(c.deliver.slice(0, 9)).preconditions));
        if (start === 28)
          assert(group.every((c) => rows.get(c.deliver.slice(0, 9)).acceptance_role === "TL"));
        increments.push(importTest.sync(group).length);
        assert.deepEqual(importTest.sync(group), []);
      }
      assert.deepEqual(importTest.snapshot().plan.cards, combined.cards);
      report.experiment.waves = increments;
    } finally {
      importTest.close();
    }
    const standard = convert(upstream, false);
    report.unresolved = simulate(s, api, prep, "bounded");
    report.sensitivity = [];
    for (const variation of [1, 2, 3]) {
      for (const name of ["serial", "afterG4", "afterG6"]) {
        const { aoEnd, minutes, utilization, stalled } = simulate(
          s,
          api,
          name === "serial" ? standard : prep,
          name,
          true,
          variation,
        );
        assert(!stalled);
        report.sensitivity.push({ variation, name, aoEnd, minutes, utilization });
      }
    }
    report.scenarios = [
      "serial",
      "pilot",
      "firstTen",
      "bounded",
      "overlap",
      "afterG1",
      "afterG2",
      "afterG3",
      "afterG4",
      "afterG5",
      "afterG6",
      "eager",
    ].map((name) =>
      simulate(s, api, ["serial", "pilot"].includes(name) ? standard : prep, name, true),
    );
  }
  assert.deepEqual(fingerprint(copy), baseline);
  return { report, prep, combined, upstream };
}
if (import.meta.main) {
  assert(process.argv.slice(2).every((x) => x === "--quick"));
  const { report } = await withSnapshot((ctx) => rehearse(ctx, process.argv.includes("--quick")));
  console.log(JSON.stringify(report, null, 2));
}
