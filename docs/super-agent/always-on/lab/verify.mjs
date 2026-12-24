import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL("./", import.meta.url));
const root = resolve(here, "..");
const saved = (name) => JSON.parse(readFileSync(join(root, "results", `${name}.json`), "utf8"));
const read = (file) => readFileSync(join(root, file), "utf8");
const run = (args, zone = "UTC") =>
  JSON.parse(
    execFileSync(process.execPath, args, {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, TZ: zone },
    }),
  );
const pg = [
  "events",
  "races",
  "recovery",
  "isolation",
  "continuity",
  "approval",
  "delivery",
  "budget",
  "commands",
  "product",
  "handoff",
  "databaseRestart",
];
function folds(values, each) {
  assert.equal(values.length, 5);
  values.forEach((sample, index) => {
    assert.equal(sample.round, index + 1);
    each(sample, index % 2 ? "BA" : "AB");
  });
}
function pair(rows, order, prop = "arm") {
  assert.equal(rows.map((x) => x[prop]).join(""), order);
  return rows.find((x) => x[prop] === "B");
}
for (const name of pg) {
  if (["approval", "delivery", "product", "recovery"].includes(name)) continue;
  const data = saved(name);
  folds(data.trials ?? data, (sample, order) => {
    const b = pair(sample.rows, order);
    const a = sample.rows.find((x) => x.arm === "A");
    if (name === "events") {
      assert.equal(a.burst.consumed, 16);
      assert.deepEqual(b.burst, { submitted: 16, duplicates: 15, consumed: 1, batches: 1 });
      assert.equal(b.merge.observations.filter((v) => v.state === "conflict").length, 3);
      assert.equal(b.merge.conflicts, 2);
      assert.deepEqual(b.merge.observations.at(-1), {
        state: "disabled",
        stock: 3,
        ledger: 4,
        gaps: 0,
        ready: 7,
      });
      assert.deepEqual(b.merge.ordered, [
        "a/same",
        "b/same",
        "ledger/d1",
        "ledger/d2",
        "ledger/d3",
        "ledger/d4",
        "stock/s3",
      ]);
    } else if (name === "races") {
      assert.deepEqual(
        a.claims.map((x) => x.leases),
        [2, 4, 8],
      );
      assert.deepEqual(
        b.claims.map((x) => x.sessions),
        [2, 4, 8],
      );
      assert(b.claims.every((x) => x.leases === 1 && x.stale === 0 && x.revisionConflict === 0));
      assert(b.arrivals.every((x) => x.applied === 2 && x.stranded === 0));
      assert.deepEqual(
        b.arrivals.map((x) => x.blocked),
        [false, true, false],
      );
      assert.deepEqual(
        b.timers.map((x) => x.count),
        [0, 1, 0, 1],
      );
    } else if (name === "databaseRestart") {
      assert(sample.restarted && !sample.standby);
      for (const x of sample.rows) assert.deepEqual(x.persisted, x.before);
      assert.deepEqual([a.result.accepted, b.result.accepted], [0, 1]);
    } else if (name === "budget") {
      assert.equal(a.idle.requests.tick, 168);
      assert.deepEqual(b.idle.requests, {
        tick: 0,
        metadata: 0,
        recovery: 0,
        active: 1,
        duplicate: 0,
      });
      assert.deepEqual([a.concurrent.peakHeld, b.concurrent.peakHeld], [120, 60]);
      assert(b.overCap.paused && !b.overCap.next && b.overCap.spent === 120);
    } else if (name === "isolation") {
      assert.deepEqual([a.signals.display, b.signals.display, b.signals.current], [2, 3, 3]);
      assert.deepEqual(b.signals.frames, [""]);
      for (const [who, counts] of Object.entries(b.access.visible))
        assert(Object.values(counts).every((n) => (who === "owner" ? n > 0 : n === 0)));
    } else if (name === "handoff") {
      assert.deepEqual([a.open.count, b.open.count], [2, 1]);
      assert.equal(b.transitions.filter((x) => x.receipt).length, 1);
    } else if (name === "continuity") {
      assert.equal(b.reads.length, 6);
      assert(b.reads.every((x) => x.expected === x.value));
    } else if (name === "commands") {
      assert.equal(b.offline.code, "stale");
    }
  });
}
const product = saved("product");
folds(product, (r, order) => {
  pair(r.late, order);
  assert(
    r.lifecycle.every(
      (x) =>
        x.winners === 1 && x.stale === false && x.replay === false && x.completed.completed === 1,
    ),
  );
});
let kills = 0;
folds(saved("recovery"), (sample, order) => {
  assert.equal(sample.rows.length, 10);
  for (const point of ["receiving", "accepted", "progress", "closing", "closed"]) {
    const rows = sample.rows.filter((r) => r.point === point);
    const b = pair(rows, order);
    assert(rows.every((x) => x.signal === "SIGKILL"));
    assert.equal(b.after.observations, 1);
    assert.equal(b.after.accepted, 1);
    assert.deepEqual([b.after.applied, b.after.terminal, b.after.backups], [1, 1, 0]);
    const a = rows.find((r) => r.arm === "A");
    assert.equal(a.after.accepted, Number(["receiving", "progress"].includes(point)));
    if (point === "progress") assert.equal(a.after.observations, 2);
    kills += rows.length;
  }
});
const approvals = saved("approval");
assert.equal(new Set(approvals.cases.map((t) => t.name)).size, 36);
folds(approvals.rounds, ({ runs }, order) => {
  pair(runs, order, "variant");
  for (const { variant, observed, unsafe } of runs) {
    assert.equal(observed.length, approvals.cases.length);
    assert.equal(
      observed.reduce((n, i) => n + approvals.outcomes[i].unsafe, 0),
      unsafe,
    );
    assert.equal(unsafe, variant === "A" ? 23 : 0);
  }
});
const { trials } = saved("delivery");
assert.equal(trials.length, 10);
for (let n = 1; n <= 5; n++) {
  const rows = trials.filter((x) => x.round === n);
  const b = pair(rows, n % 2 ? "AB" : "BA", "variant");
  for (const row of rows) {
    assert.equal(Object.keys(row.observations).length, 8);
    for (const [key, value] of Object.entries(row.observations)) {
      assert.equal(value.failure, "ECONNRESET");
      if (key.endsWith(".after")) assert.equal(value.effects, row === b ? 1 : 2);
      if (row === b) {
        const [kind, capability, loss] = key.split(".");
        const uncertain = capability === "none" || (loss === "before" && capability === "lookup");
        assert.equal(value.keys, 1);
        assert.equal(value.lookups, Number(capability === "lookup"));
        assert.equal(value.posts, capability === "idempotent" ? 2 : 1);
        assert.equal(value.effects, Number(loss === "after" || capability === "idempotent"));
        assert.equal(
          value.state,
          uncertain ? "uncertain" : kind === "tool" ? "confirmed" : "accepted",
        );
        assert.equal(value.receipt, uncertain ? null : "r1");
      }
    }
  }
}
const regression = saved("regression");
assert.equal(regression.files.length, 13);
assert.equal(
  regression.files.reduce((total, f) => total + f.passed, 0),
  regression.total,
);
assert.equal(regression.failed + regression.pending, 0);
const quality = run(["lab/quality.mjs"]);
assert.deepEqual(quality.trials, saved("quality").trials);
const retrieval = run(["--import", "tsx", "lab/retrieval.mjs"]);
assert.deepEqual(retrieval, saved("retrieval"));
assert.equal(retrieval.notes.length, 17);
assert.equal(retrieval.outbound, 0);
folds(retrieval.trials, ({ rows }, order) => {
  const b = pair(rows, order);
  const a = rows.find((x) => x.arm === "A");
  for (const r of [a, b]) assert.equal(r.answers.length, 20);
  assert.deepEqual([a.summary.direct.top1, b.summary.direct.top1], [5, 7]);
  assert.deepEqual(
    [b.summary.paraphrase.top1, b.summary.cross.top5, b.summary.absent.top1],
    [2, 0, 4],
  );
  assert.equal(a.answers.flatMap((x) => x.stale).length, 12);
  assert.equal(b.answers.flatMap((x) => x.stale).length, 0);
});
for (const zone of ["UTC", "Asia/Tokyo"]) {
  const now = run(["--import", "tsx", "lab/timers.mts"], zone);
  const before = saved("timers");
  for (const key of ["daily", "oneShotParsing", "delivery"])
    assert.deepEqual(now[key], before[key]);
}
const inference = run(["lab/score.mjs"]);
assert.deepEqual(inference, saved("inference"));
const calls = inference.primary.calls + inference.followup.calls;
assert.equal(calls, 1560);
const [pgDir, wallDir, bridgePath, compareDir, journeyDir] = process.argv.slice(2);
const fromDisk = (file) => JSON.parse(readFileSync(resolve(file), "utf8"));
const wall = wallDir ? fromDisk(join(wallDir, "wall-clock.json")) : saved("wall-clock");
assert.deepEqual(wall.environment, saved("environment"));
assert.equal(wall.trials.length, 30);
for (const point of ["accepted", "progress", "closed"]) {
  for (let round = 1; round <= 5; round++) {
    const rows = wall.trials.filter((x) => x.round === round && x.point === point);
    const b = pair(rows, round % 2 ? "AB" : "BA");
    for (const r of rows) {
      const protectedJob = r === b || point === "progress";
      assert.equal(r.signal, "SIGKILL");
      assert.equal(r.invocations.length, Number(protectedJob));
      assert.equal(r.after.accepted, Number(protectedJob));
      assert.equal(r.after.backups, 0);
      if (protectedJob) {
        assert(r.backup.due - r.startMs >= 330000);
        assert(r.invocations[0].fired >= r.backup.due);
        if (point === "progress")
          assert(r.invocations[0].fired >= r.backup.expiry && r.after.fence === 2);
      }
      if (r === b) assert.equal(r.after.observations, 1);
      if (r !== b && point === "progress") assert.equal(r.after.observations, 2);
    }
  }
}
const bridge = saved("bridge");
if (bridgePath) assert.deepEqual(fromDisk(bridgePath), bridge);
for (const set of [bridge.trials, bridge.fanout])
  folds(set, ({ rows }, order) => {
    const b = pair(rows, order),
      a = rows.find((x) => x.arm === "A");
    if (set === bridge.trials) {
      assert.deepEqual(a.accepted, [1, 0, 0, 0]);
      assert.deepEqual(b.accepted, [1, 0, 1, 1]);
      assert.deepEqual(b.messages, [1, 0, 1, 0]);
      assert.deepEqual([a.stale, b.stale, b.current], [1, 0, 1]);
    } else {
      assert.deepEqual([a.resumed.copies, b.resumed.copies, b.replayed.protections], [0, 2, 2]);
      assert.equal(b.conflict, "rejected");
    }
  });
const p = bridge.policies;
const none = [0, 0, 0, 0],
  all = [1, 1, 1, 1];
for (const row of [p.direct, p.permissive, p.legacyAccess]) assert.deepEqual(row.peer.visible, all);
assert.deepEqual(p.internal.owner, { visible: all, writes: none });
for (const actor of [p.internal.peer, p.internal.other, p.internal.empty, p.left, p.rejoined])
  assert.deepEqual(actor, { visible: none, writes: none });
assert.deepEqual([p.original, p.crossed], ["23502", "23503"]);
const compare = saved("compare");
if (compareDir) assert.deepEqual(fromDisk(join(compareDir, "compare.json")), compare);
for (const [file, hash] of Object.entries(compare.overlayHashes)) {
  assert.equal(
    createHash("sha256")
      .update(read(`lab/${file}`))
      .digest("hex"),
    hash,
    file,
  );
}
assert.deepEqual(
  compare.variants.map((x) => x.variant),
  ["base", "mixed", "overlay", "candidate"],
);
assert.deepEqual(
  compare.variants.map((x) => x.results.failed),
  [0, 1, 1, 0],
);
for (const v of compare.variants) {
  assert.equal(v.results.pending, 0);
  assert.equal(v.results.total, regression.total);
  assert.equal(v.results.failed, v.failures.length);
  if (v.failures.length)
    assert.deepEqual(v.failures, [
      {
        file: "packages/db/src/database/row-security.postgres.test.ts",
        name: "row-level security (PostgreSQL) protects exactly the tables the client treats as protected",
      },
    ]);
}
assert.deepEqual(compare.variants[0].results, regression);
assert.deepEqual(compare.variants[3].results, regression);
const journey = saved("journey");
if (journeyDir) assert.deepEqual(fromDisk(join(journeyDir, "journey.json")), journey);
assert.equal(
  journey.sourceSha256,
  createHash("sha256").update(read("../../../packages/db/src/threads/thread-ask.ts")).digest("hex"),
);
assert.deepEqual(journey.environment, saved("environment"));
assert.equal(journey.trials.length, 15);
for (const cut of ["commit", "quote", "regrant"]) {
  folds(
    journey.trials.filter((item) => item.cut === cut),
    ({ rows }, order) => {
      const b = pair(rows, order);
      for (const row of rows) {
        const { waiting, committed, after, network } = row;
        const atomic = cut !== "commit" || row === b;
        const sent = cut === "commit" ? row === b : row !== b;
        assert.deepEqual(
          [row.signal, row.duplicate, row.atomic, row.handled],
          ["SIGKILL", false, atomic, Number(atomic)],
        );
        assert.deepEqual(
          [waiting.run, waiting.card, waiting.expiry, waiting.resume],
          ["waiting_input", "pending", 1, 0],
        );
        assert.deepEqual(
          [committed.run, committed.card, committed.effect, committed.resume, committed.expiry],
          ["queued", "answered", "approved", Number(atomic), Number(!atomic)],
        );
        assert.deepEqual(network, {
          posts: Number(sent),
          lookups: Number(sent),
          effects: Number(sent),
          values: sent ? [100] : [],
        });
        assert.equal(after.action, sent ? "confirmed" : atomic ? "invalidated" : "pending");
        assert.equal(after.phase, sent ? "idle" : atomic ? "review" : "waiting_input");
        assert.deepEqual(
          after.attempts,
          atomic ? ["waiting_input", sent ? "completed" : "interrupted"] : ["waiting_input"],
        );
        assert.deepEqual(
          [after.resume, after.fence, after.version, after.grant],
          [0, 1 + Number(atomic), cut === "quote" ? 2 : 1, cut === "regrant" ? 3 : 1],
        );
        if (row === b) {
          assert.deepEqual([after.reads, after.private], [1, Number(sent)]);
          assert.equal(after.events["quote:1"], sent ? "applied" : "held");
          if (cut === "quote") assert.equal(after.events["quote:2"], "ready");
        }
      }
    },
  );
}
const units = saved("unit");
assert.equal(units.failed + units.pending, 0);
assert.equal(Object.keys(units.files).length, 53);
assert.equal(
  Object.values(units.files).reduce((a, b) => a + b, 0),
  units.passed,
);
const path = pgDir;
if (path) {
  for (const name of [...pg, "regression", "environment"]) {
    const fresh = JSON.parse(readFileSync(resolve(path, `${name}.json`), "utf8"));
    assert.deepEqual(fresh, saved(name), name);
  }
}
const labels = [
  "责任边界",
  "数据结构",
  "状态转换",
  "接口契约",
  "事务边界",
  "并发控制",
  "正常流程",
  "异常恢复",
  "权限校验",
  "验收标准",
];
const sections = read("mechanisms.md").split(/^## /m).slice(1);
assert.equal(sections.length, 12);
for (const section of sections) {
  const actual = [...section.matchAll(/^\|\s*([^|]+?)\s*\|/gm)]
    .map((m) => m[1].trim())
    .filter((x) => labels.includes(x));
  assert.deepEqual(actual, labels);
}
const schema = read("../../../packages/db/prisma/schema.prisma").split("\n");
const modelAt = new Map();
for (const match of read("database.md").matchAll(
  /\[([A-Za-z]+)\]\([^)]*schema\.prisma#L(\d+)\)/g,
)) {
  const [, label, line] = match;
  modelAt.set(Number(line), label);
}
for (const [line, label] of modelAt)
  assert.equal(schema[line - 1], `model ${label} {`, `Schema line ${line} moved`);
assert(modelAt.size >= 12);
let anchors = 0,
  documents = 0;
for (const file of [
  ...readdirSync(root).filter((f) => f.endsWith(".md")),
  "lab/README.md",
  "../architecture/always-on-protocol.md",
  "../architecture/diagrams.md",
]) {
  const doc = read(file);
  assert.equal((doc.match(/^`{3}/gm) ?? []).length % 2, 0, file);
  for (const [, href] of doc.matchAll(/\]\(([^)\s]+)\)/g)) {
    if (href.startsWith("https://")) continue;
    const [name, fragment] = href.split("#");
    if (name.endsWith("/")) {
      assert(readdirSync(join(root, dirname(file), name)).length > 0, href);
      continue;
    }
    const target = read(name ? join(dirname(file), decodeURIComponent(name)) : file);
    if (fragment?.startsWith("L")) {
      const n = Number(fragment.slice(1));
      assert(n > 0 && target.split("\n")[n - 1]?.trim(), href);
      anchors++;
    } else if (fragment) {
      const slugs = [...target.matchAll(/^#+\s+(.+)$/gm)].map((m) =>
        m[1].trim().toLowerCase().replaceAll(" ", "-"),
      );
      assert(slugs.includes(decodeURIComponent(fragment)), href);
    }
  }
  documents++;
}
console.log({
  documents,
  anchors,
  mechanisms: sections.length,
  dimensions: labels.length,
  kills,
  calls,
  retrievalQuestions: retrieval.trials[0].rows[0].answers.length,
  passed: regression.passed,
  unit: units.passed,
  naturalKills: wall.trials.length,
  answerKills: journey.trials.reduce((n, t) => n + t.rows.length, 0),
  compared: path ? pg.length + 2 : 0,
  wallRechecked: Boolean(wallDir),
  bridgeRechecked: Boolean(bridgePath),
  matrixRechecked: Boolean(compareDir),
  journeyRechecked: Boolean(journeyDir),
});
