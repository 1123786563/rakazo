import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  call,
  child,
  draft,
  frame,
  localReceiver,
  order,
  snapshot,
} from "../06-contracts/fixtures.ts";
import { layers, revision } from "../06-contracts/types.ts";

const base = fileURLToPath(new URL("../", import.meta.url));
const lab = "07-experiments/";
const json = (path) => JSON.parse(readFileSync(resolve(base, path), "utf8"));
const program = (path, args = []) => {
  const p = spawnSync(process.execPath, [resolve(base, path), ...args], {
    encoding: "utf8",
    timeout: 180000,
  });
  if (p.error) throw p.error;
  assert.equal(p.status, 0, p.stderr);
  return JSON.parse(p.stdout);
};
let report, dynamic;
function normalize(sample) {
  return {
    ...sample,
    report: sample.report.map((row) => {
      if (row.mode === "serial") return row;
      const started = new Set();
      const ended = new Set();
      for (const event of row.trace) {
        if (event.event === "start") started.add(event.detail);
        if (["finish", "blocked"].includes(event.event)) {
          assert(started.has(event.detail) && !ended.has(event.detail));
          ended.add(event.detail);
        }
        if (["saved", "send"].includes(event.event)) assert.equal(ended.size, 3);
      }
      const finishes = row.trace
        .filter((e) => ["finish", "blocked"].includes(e.event))
        .sort((a, b) => a.detail.localeCompare(b.detail));
      return {
        ...row,
        trace: row.trace.filter((e) => !["finish", "blocked"].includes(e.event)),
        finishes,
      };
    }),
  };
}
function exercise() {
  report ??= program(lab + "assistant/run.mjs");
  assert.deepEqual(normalize(report), normalize(json(lab + "study/replay.json")));
  return report.report;
}
const gates = {
  contracts() {
    const direct = json(lab + "baseline/serial.json");
    const integrated = json(lab + "baseline/db.json");
    assert.deepEqual([direct.total,direct.passed,direct.failed,direct.pending],[150,150,0,0]);
    assert.deepEqual([integrated.files,integrated.total,integrated.passed],[13,150,150]);
    assert.deepEqual(direct.files.map(f=>f.path).sort(),[...integrated.paths].sort());
    assert.equal(new Set(integrated.paths).size,13);
    assert.equal(direct.files.reduce((n,f)=>n+f.passed,0),150);
    const plan = layers(draft);
    assert.deepEqual(plan, [["A", "B", "C"], ["compare"], ["verify"], ["deliver"]]);
    const bad = structuredClone(draft);
    bad.steps[0].requires = ["deliver"];
    assert.throws(() => layers(bad), /plan_cycle/);
    const copy = snapshot("11");
    copy.plan.steps[0].label = "edited";
    assert.notEqual(copy.plan.steps[0].label, snapshot("10").plan.steps[0].label);
    assert.equal(revision("9007199254740993"), 9007199254740993n);
    assert.throws(() => revision("9223372036854775808"));
    assert.equal(order.childRunId, child.childRunId);
    const old = { messages: [{ id: "m1" }] };
    assert.equal(old.plan ?? null, null);
    assert.deepEqual(
      old.messages.map((m) => m.id),
      ["m1"],
    );
    return "执行冻结类型、拓扑和版本对照，复核两种入口的数据库归档";
  },
  chat() {
    const bridge = json(lab + "bridge/exp-02.json");
    const pi = bridge.trials.filter((x) => x.route === "pi");
    assert.equal(pi.length, 2);
    for (const row of pi) assert.equal(row.effects.length, 1);
    const devices = json(lab + "bridge/exp-03-07.json").ui["0.16.0"].devices;
    assert.equal(devices.reconnected.cards.length, 1);
    assert.equal(devices.duplicate, "discard");
    const request = frame();
    const seen = new Set();
    const items = [request, structuredClone(request), frame("e2")].filter((x) => {
      if (seen.has(x.eventId)) return false;
      seen.add(x.eventId);
      return true;
    });
    assert.deepEqual(
      items.map((x) => x.eventId),
      ["e1", "e2"],
    );
    return "执行同版去重并核验 Pi 和渲染归档。真实服务聊天另验";
  },
  planning() {
    const check = program("01-research/mira/verify.mjs");
    assert.deepEqual(check.violations, ["B-C"]);
    assert.deepEqual(check.days, [7, 8]);
    dynamic ??= program(lab + "dynamic/replay.mjs");
    assert.deepEqual(dynamic, json(lab + "dynamic/result.json"));
    assert.equal(dynamic.results.length, 72);
    assert(dynamic.results.some((x) => x.status === "verified" && x.intervals.join(",") === "7,8"));
    return "回放 72 次动态分支，重算 Mira 样本";
  },
  parallel() {
    const trials = exercise().filter((x) => x.cut === "none");
    assert.deepEqual(
      trials.map((x) => x.peak),
      [1, 3, 3],
    );
    assert.equal(new Set(trials.map((x) => x.proof)).size, 1);
    assert(trials.every((x) => x.inbox === 1));
    const branch = (record) =>
      record.childRunId === order.childRunId &&
      record.fence === order.fence &&
      record.grantEpoch === order.grantEpoch &&
      record.planRevision === order.planRevision &&
      record.generation === order.generation;
    assert(branch(child));
    for (const key of ["childRunId", "grantEpoch", "generation", "fence", "planRevision"])
      assert(!branch({ ...child, [key]: 0 }));
    return "执行三种分支和迟到回传对照";
  },
  tools() {
    const proof = json(lab + "connector/evidence/replicas.json");
    assert.equal(proof.uncoordinated.refreshes, 2);
    assert.equal(proof.withResourceLock.refreshes, 1);
    assert.deepEqual(proof.withResourceLock.outcomes, ["success", "success"]);
    assert.equal(proof.claims.afterExpiry, "acquired");
    const cluster = json(lab+"connector/evidence/gateways.json");
    assert.deepEqual([cluster.gateways,cluster.overlap,cluster.first,cluster.replaySame,cluster.changed,cluster.changedBindingAndReusedKey,cluster.wrongBinding,cluster.separateScope,cluster.afterRevoke],[2,409,200,true,409,409,403,200,401]);
    assert.deepEqual(cluster.effects.map(([,owner])=>owner).sort(),["a","b"]);
    const delivery = json(lab + "computer/evidence/delivery.json");
    const guest = json(lab + "computer/evidence/envd.json");
    const service = json(lab + "connector/observed.json");
    assert.equal(delivery.reopenedAfterGuestExit, true);
    assert.equal(delivery.outsideRejected, true);
    assert.equal(guest.close.detachedInputAccepted, true);
    assert.equal(guest.newPath.status, 403);
    assert.equal(guest.close.staleInputRejected, true);
    assert.equal(service.sdkDefaultRetry.providerEffects, 2);
    assert.equal(service.denials.crossScope, 404);
    assert.equal(service.advanced.mastra.writesAfterReplay, 1);
    return "核对双网关、双解析器和客体归档。保留旧终端、新文件与重复写反例。未启动 KVM 或外部 OAuth";
  },
  recovery() {
    const trials = exercise();
    for (const cut of ["save", "receipt", "unqueryable"]) {
      const row = trials.find((x) => x.cut === cut);
      assert.equal(row.inbox, 1);
      assert.equal(row.outcome, cut === "unqueryable" ? "uncertain" : "delivered");
    }
    const receiver = localReceiver();
    assert.throws(() => receiver.send(call, true), /EFFECT_UNKNOWN/);
    assert(receiver.lookup(call));
    assert.equal(receiver.requests.length, 1);
    assert.throws(() => receiver.send({ ...call, requestHash: "changed" }), /INTENT_CONFLICT/);
    assert.equal(receiver.receipts.size, 1);
    const race = json(lab + "postgres/result.json");
    assert.deepEqual(race.claimWins, ["1", "0"]);
    assert.equal(race.revokedDispatch, "0");
    assert.deepEqual(race.lateReceiptAppliedOnce, ["1", "0"]);
    return "真实终止与恢复子进程，核对独立收件和数据库并发归档";
  },
  devices() {
    const { results } = json(lab + "fusion/result.json");
    assert(
      results.first.stylexLayout && results.last.stylexLayout && !results.disabled.stylexLayout,
    );
    assert.equal(results.first.observations, results.last.observations);
    assert.equal(results.first.cases.length, 7);
    const runs = json(lab + "surfaces/evidence/native.json");
    assert.deepEqual(
      runs.map((x) => x.writes),
      [1, 0],
    );
    for (const x of runs)
      assert.deepEqual(
        [x.observers.web, x.observers.electron],
        [x.interaction.final, x.interaction.final],
      );
    for (const ui of Object.values(json(lab + "bridge/exp-03-07.json").ui)) {
      assert.deepEqual(ui.devices.reconnected, ui.devices.replayed);
      assert.deepEqual(ui.devices.revoked.cards, []);
      assert.equal(ui.devices.wrongScope, "discard");
    }
    return "重核已渲染的 Web、Electron 和 RN 组件记录。未认证手机真机";
  },
  release() {
    const trials = exercise();
    for (const bad of ["corrupt", "missing", "stop", "revise", "altered", "bad-plan"]) {
      const run = trials.find((t) => t.cut === bad);
      assert.equal(run.inbox, 0);
      assert.notEqual(run.outcome, "delivered");
    }
    const a = json(lab + "authority/result.json");
    assert.equal(a.snapshotRunKey.effects, 2);
    assert.equal(a.snapshotStableKey.afterRevoke, 1);
    assert.equal(a.rakazo.afterRevoke, 0);
    assert.equal(a.noLookup.final, "uncertain");
    assert.equal(trials.find((t) => t.mode === "workers" && t.cut === "none").inbox, 1);
    const live = json(lab + "live/result.json");
    const report = readFileSync(resolve(base, lab + "live/report.md"), "utf8");
    assert.equal(createHash("sha256").update(report).digest("hex"), live.digest);
    const records = json(lab + "assistant/sources.json");
    const dates = [];
    for (const source of records) {
      const subset = live.generations.filter((item) => item.id === source.source);
      assert.equal(subset.length, 1);
      const fact = JSON.parse(subset[0].text);
      assert.deepEqual(fact, { date: source.date, update: source.update });
      assert.equal(
        report.split(fact.date + " · " + fact.update + " [" + source.source + "]").length,
        2,
      );
      dates.push(Date.parse(fact.date));
    }
    dates.sort((a, b) => a - b);
    const intervals = dates.slice(1).map((day, i) => (day - dates[i]) / 86400000);
    assert.deepEqual(intervals, live.days);
    assert(report.includes(intervals.join(" 天和 ") + " 天"));
    assert(live.reopened && live.payloadEmpty && live.emptySecondPass);
    assert.deepEqual(
      [live.receiverExit, live.requests, live.effects, live.idleModelCalls, live.recoveryRuns],
      ["SIGKILL", 1, 1, 0, 1],
    );
    assert.equal(live.browser.cards.length, 1);
    assert.equal(live.browser.cards[0][1], live.result.receipt);
    assert.equal(live.piEvents.at(-1), "done");
    return "执行本地交付和六类拒交，复核五路重试、联合报告、原始来源和收据。生产发布仍需独立签收";
  },
};
const tasks = json("09-tasks/tasks.json");
const wanted = process.argv[2] ?? "all";
const runs = tasks.milestones.filter((m) => wanted === "all" || m.id === wanted);
assert.equal(runs.length, wanted === "all" ? 8 : 1, "未知里程碑");
assert.deepEqual(
  Object.keys(gates),
  tasks.milestones.map((m) => m.probe),
);
for (const m of runs) {
  const detail = gates[m.probe]();
  console.log(JSON.stringify({ id: m.id, prototype: "PASS", detail, production: "NOT_VERIFIED" }));
}
if (process.argv.includes("--production")) {
  // 指定原型复跑无权签发生产证明。
  assert(existsSync(resolve(base, "11-acceptance/release-criteria.md")));
  console.error("本地原型不能代替生产签收。请核对发布条件与外部凭据。");
  process.exitCode = 2;
}
