import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { readMeasurements } from "./observation.ts";

const fetchLocal = (name) => readFileSync(new URL("../" + name, import.meta.url));
const json = (name) => JSON.parse(fetchLocal("07-experiments/" + name + ".json"));
const plan = JSON.parse(fetchLocal("08-planning/backlog.json"));
const handoff = (name) => json("handoff/evidence/" + name);
const charge = (r, name) => r.tools.filter((v) => v === name).length;
function check(id) {
  const iphone = handoff("ios");
  const interrupted = handoff("kill-first");
  const refused = handoff("kill-deny");
  const pg = json("postgres/result");
  const delivery = json("product/delivery").output;
  const cancellation = handoff("cancel-first");
  assert.deepEqual(cancellation, handoff("cancel-second"));
  const evidence = {};
  let status = "OBSERVED";
  let facts;
  switch (id) {
    case "E01": {
      const direct = json("product/result").results.find((v) => v.kind === "direct");
      assert.deepEqual(cancellation.simple, {
        taskDelta: 1,
        runDelta: 1,
        tools: 0,
        assistantReplies: 1,
        helperRuns: 0,
      });
      evidence.simpleTurn = cancellation.simple;
      assert.equal(direct.readBack, "B");
      assert.equal(direct.visibleReplies, 1);
      assert.deepEqual(direct.toolCalls, []);
      assert.equal(direct.trace.length, 1);
      facts = { replies: direct.visibleReplies, toolCalls: direct.toolCalls.length };
      status = "PARTIAL";
      break;
    }
    case "E02": {
      const sources = json("assistant/sources");
      const file = fetchLocal("07-experiments/handoff/evidence/report.md.txt").toString();
      const table = file
        .split("\n")
        .filter((s) => s.includes(".json"))
        .map((v) =>
          v
            .split("|")
            .slice(1, 5)
            .map((w) => w.trim()),
        );
      assert.deepEqual(
        table,
        sources.map((r) => [r.company, r.date, r.update, r.source + ".json"]),
      );
      const times = table.map((l) => Date.parse(l[1]));
      const gaps = [times[1] - times[0], times[2] - times[1]].map((n) => n / 86400000);
      assert.deepEqual(gaps, [7, 8]);
      assert(file.includes(gaps.join(" 天和 ") + " 天"));
      assert.equal(interrupted.report, file);
      facts = { sources: table.length, gap1: gaps[0], gap2: gaps[1] };
      break;
    }
    case "E03": {
      const runs = iphone.runs.filter((x) => x.trigger === "helper");
      assert.equal(runs.length, 2);
      assert(runs.every((x) => x.tools.includes("read_file")));
      const last = Math.max(...runs.map((x) => x.finished));
      const overlap =
        Math.min(...runs.map((x) => x.finished)) - Math.max(...runs.map((x) => x.started));
      assert(overlap > 0 && overlap === iphone.overlapMs);
      const callbacks = iphone.runs.filter(
        (x) => x.trigger === "helper_result" && x.tools.includes("attach_file"),
      );
      assert.equal(callbacks.length, 1);
      assert(callbacks[0].started >= last);
      assert.equal(charge(iphone, "run_subagent"), 2);
      assert.equal(charge(iphone, "write_file"), 1);
      facts = { branches: runs.length, overlap: true, joins: callbacks.length };
      break;
    }
    case "E04": {
      const s = json("computer/evidence/screens");
      const e = json("computer/evidence/envd");
      const r = json("contention/first");
      assert.deepEqual(r, json("contention/repeat"));
      assert.deepEqual(
        [s.firstTitle, s.afterRegrant, s.viewerInputIgnored, s.oldSocketClosed, s.oldTokenRejected],
        ["readya", "readyab", true, true, true],
      );
      assert.deepEqual(r.contenders, [1, 0, 1]);
      assert.deepEqual(r.inputs, [0, 0, 1, 0, 0, 1]);
      assert.equal(r.exit, "SIGKILL");
      assert.deepEqual(r.cleanupClaims, [0, 1]);
      assert.equal(r.remaining, 0);
      const f = json("computer/evidence/delivery");
      assert.equal(f.bytes, 19);
      assert(f.reopenedAfterGuestExit && f.oversizeRejected && f.outsideRejected);
      facts = {
        viewerBlocked: s.viewerInputIgnored,
        newFile: e.newPath.status,
        staleInput: e.close.detachedInputAccepted,
      };
      if (e.newPath.status !== 200 || e.close.detachedInputAccepted) status = "ISSUES";
      evidence.resourceRelease = r.remaining;
      break;
    }
    case "E05": {
      const oidc = json("connector/evidence/issuer");
      const gate = json("connector/evidence/gateways");
      const test = json("connector/evidence/tag");
      const locks = json("connector/evidence/replicas");
      assert.equal(test.tag, "v1.13.0");
      assert(test.sessions.length === 2 && test.sessions.every((s) => s.tests === 98));
      assert(
        oidc.rotated.refreshChanged &&
          oidc.rotated.accessChanged &&
          oidc.reconnected &&
          oidc.revocation.requiresReconnect,
      );
      assert.equal(oidc.revocation.repeatRequests, 0);
      assert.equal(locks.withResourceLock.refreshes, 1);
      assert(locks.withResourceLock.identityPreserved);
      assert.equal(gate.wrongBinding, 403);
      assert.equal(gate.afterRevoke, 401);
      assert(gate.replaySame);
      facts = {
        otherAccount: 403,
        refresh: locks.withResourceLock.refreshes,
        reconnect: oidc.revocation.requiresReconnect,
      };
      evidence.noLockRefreshes = locks.uncoordinated.refreshes;
      if (locks.uncoordinated.refreshes > 1) status = "ISSUES";
      break;
    }
    case "E06": {
      const rounds = json("product/approval");
      assert.equal(rounds.length, 2);
      for (const group of rounds) {
        assert.equal(group.length, 3);
        assert(group.some((t) => t.mode === "allow"));
        assert(group.some((t) => t.mode === "deny"));
        for (const row of group) {
          assert.deepEqual([...row.requests].sort(), [200, 409]);
          assert.equal(row.outsider, 404);
          assert.equal(row.stale, 409);
          assert.equal(row.before, 0);
          assert.equal(row.notes, row.decision === "allow" ? 1 : 0);
          assert.equal(row.writes, row.notes);
        }
      }
      facts = { winners: 1, preEffects: 0, doubleWrites: 0 };
      break;
    }
    case "E07": {
      for (const row of [interrupted, refused]) {
        assert.deepEqual(
          row.reads.filter((v) => v.fault).map((v) => v.name),
          ["C.json"],
        );
        assert.deepEqual(
          row.reads
            .filter((v) => !v.fault)
            .map((v) => v.name)
            .sort(),
          ["A.json", "B.json", "C.json"],
        );
        assert.equal(row.retry.scope, "single-read");
        assert.equal(charge(row, "attach_file"), 1);
      }
      status = "PARTIAL";
      facts = { retries: 1, extraReads: 0, recovered: true };
      break;
    }
    case "E08": {
      const d = json("live/result");
      assert.equal(d.receiverExit, "SIGKILL");
      assert.equal(d.idleModelCalls, 0);
      assert.deepEqual([d.recoveryRuns, d.requests, d.effects, d.emptySecondPass], [1, 1, 1, true]);
      for (const r of [interrupted, refused]) {
        assert.equal(r.collector.interrupt, "killed");
        assert.equal(r.collector.replay, "duplicate");
        assert.deepEqual(r.collector.competition, ["duplicate", "joined"]);
        assert.equal(r.collector.mismatch, "conflict");
        assert.equal(r.collector.obsolete, "stale");
        assert.deepEqual(r.collector.committed, { records: 2, joined: true });
      }
      const processRestart = handoff("api-recovery");
      assert.equal(processRestart.runs.length, 4);
      assert.deepEqual(
        processRestart.runs.map((x) => x.effects),
        [1, 0, 1, 0],
      );
      for (const r of processRestart.runs) {
        assert(r.fiveCompleted && r.waitingCalls === 0);
        assert.deepEqual(r.attempts, [1, 1, 2]);
        assert.deepEqual(r.codes, [404, 409, 200, 409]);
      }
      evidence.apiAtApproval = processRestart.runs.length;
      facts = { effects: d.effects, idleInference: d.idleModelCalls, recovered: true };
      status = "PARTIAL";
      break;
    }
    case "E09": {
      const row = json("study/replay").report.find((v) => v.cut === "stop");
      const stop = cancellation.cancel;
      assert.deepEqual(stop.began, ["running", "running", "waiting_input"]);
      assert.deepEqual(stop.ended, ["cancelled", "cancelled", "cancelled"]);
      assert.deepEqual([stop.stop, stop.repeat, stop.lateApproval], [200, 200, 409]);
      assert.deepEqual([stop.pendingAfter, stop.answerableBefore, stop.answerableAfter], [1, 1, 0]);
      assert.deepEqual([stop.effects, stop.callbacks], [0, 0]);
      evidence.stop = stop;
      assert.equal(row.outcome, "superseded");
      assert.equal(row.inbox, 0);
      assert.equal(pg.revokedDispatch, "0");
      assert.equal(pg.lateChild, "0");
      facts = { stopped: true, lateClaims: 0 };
      status = "PARTIAL";
      break;
    }
    case "E10": {
      assert(
        iphone.sameRun &&
          iphone.webJoinedMs < iphone.desktopExitMs &&
          iphone.activeAtExit.length > 0,
      );
      assert(iphone.desktopExitMs < iphone.pendingAt && iphone.pendingAt < iphone.approvedAt);
      assert(delivery.notification.sameThread && delivery.notification.sameRunAfterRead);
      assert.equal(delivery.notification.hasRunId, false);
      facts = { sameRun: true, mobileRead: iphone.mobileRead };
      assert(facts.mobileRead);
      status = "PARTIAL";
      break;
    }
    case "E11": {
      assert.equal(iphone.mobileChannel, "ios-web");
      assert.equal(iphone.decision, "allow");
      assert(iphone.mobileRead && iphone.phoneDownload.sameArtifact);
      assert.equal(iphone.phoneDownload.digest, iphone.download.sha256);
      assert.deepEqual(
        [iphone.effects, iphone.before, iphone.replay, refused.effects],
        [1, 0, 409, 0],
      );
      assert.equal(refused.mobileChannel, "rn-component");
      facts = { realDevice: false, mobileRead: true, answered: true };
      status = "PARTIAL";
      break;
    }
    case "E12": {
      const bytes = fetchLocal("07-experiments/handoff/evidence/report.md.txt");
      const sha = createHash("sha256").update(bytes).digest("hex");
      for (const r of [interrupted, refused, iphone]) {
        assert.equal(r.download.sha256, sha);
        assert.equal(r.download.bytes, bytes.length);
        assert.deepEqual(
          [r.download.status, r.download.cache, r.download.other, r.download.guest],
          [200, 304, 404, 401],
        );
        assert.equal(charge(r, "attach_file"), 1);
      }
      facts = { bytesEqual: true, otherCache: 404 };
      evidence.bytes = bytes.length;
      break;
    }
    case "E13": {
      const d = handoff("offline");
      assert.deepEqual(
        [d.offline, d.oldGrant, d.staleVersion, d.reacquired],
        ["ECONNREFUSED", 403, 412, 200],
      );
      assert.deepEqual(d.facts, ["waiting_resource", "waiting_input", "running", "completed"]);
      assert.deepEqual(d.commits, [1, 0]);
      facts = { offline: true, resumed: true, effects: 1 };
      status = "PARTIAL";
      break;
    }
    case "E14": {
      assert.equal(delivery.sendRequests, 2);
      assert(delivery.sameRun);
      assert.equal(delivery.artifact.blocks, 1);
      assert.equal(pg.notReplayed, "0");
      assert.deepEqual(pg.lateReceiptAppliedOnce, ["1", "0"]);
      const gateway = json("connector/evidence/gateways");
      assert.equal(gateway.changed, 409);
      assert.equal(gateway.changedBindingAndReusedKey, 409);
      const base = json("authority/result").restricted;
      assert.deepEqual([base.calls, base.effects, base.afterRevoke], [1, 1, 0]);
      facts = { sameRun: true, effects: 1, changedBody: 409 };
      break;
    }
    case "E15": {
      assert.deepEqual(cancellation.cancel.foreign, [404, 404]);
      assert.deepEqual(cancellation.other, {
        differentUsers: true,
        differentSpaces: true,
        sameNonce: true,
        terminal: "completed",
        attachments: 1,
        ownDownload: 200,
        foreignDownload: 404,
      });
      evidence.independent = cancellation.other;
      assert.equal(pg.owner, "1|2|1|1");
      for (const field of ["otherSpace", "otherMember", "membershipReplaced"])
        assert.equal(pg[field], "0|0|0|0");
      assert.equal(delivery.artifact.foreignWithEtag, 404);
      assert.equal(interrupted.foreignApproval, 404);
      assert.equal(pg.databaseRemoved, true);
      assert.deepEqual(json("contention/repeat").contenders, [1, 0, 1]);
      facts = { otherRows: 0, otherCache: 404, independent: true };
      status = "PARTIAL";
      break;
    }
    case "E16": {
      const raw = json("a2ui/evidence/results");
      const model = json("a2ui/model");
      const desktop = json("a2ui/evidence/electron");
      const screens = [...json("a2ui/evidence/screens").results, ...desktop.results];
      assert.equal(model.enterpriseLoads, 0);
      assert.deepEqual(
        model.samples.filter((row) => !row.matched).map((row) => row.id),
        ["status"],
      );
      assert.equal(raw.interleaved.defaultOwner, "other");
      assert.equal(raw.interleaved.guardedOwner, "owner1");
      assert.equal(raw.alone, null);
      assert.equal(raw.command, "chooseFormat");
      assert.equal(raw.activityCount, 1);
      assert.equal(raw.guarded.commands, 1);
      assert.equal(new Set(raw.guarded.rejected).size, 46);
      assert.equal(raw.production, "NOT_VERIFIED");
      assert.equal(screens.length, 3);
      assert(
        desktop.isolated &&
          screens.every(
            (s) =>
              s.cards === 1 &&
              s.commands === 1 &&
              s.restored &&
              s.cleared &&
              s.missingSnapshotText &&
              s.network === 0,
          ),
      );
      const native = /Tests:\s+1 passed, 1 total/.test(
        fetchLocal("07-experiments/a2ui/evidence/native.txt").toString(),
      );
      assert(native);
      evidence.binding = raw.interleaved;
      evidence.windows = screens.length;
      evidence.writes = "in-memory";
      evidence.native = "component";
      evidence.negativeCases = raw.guarded.rejected.length;
      facts = {
        activeCards: raw.activityCount,
        answerWrites: raw.guarded.commands,
        revokedCleared: screens.every((s) => s.cleared),
        nativeTree: native,
        boundToOwner: raw.interleaved.guardedOwner === "owner1",
      };
      status = "PARTIAL";
      break;
    }
    default:
      throw Error("unknown scenario");
  }
  const rows = Object.entries({ start: true, ...facts }).map(([step, value], i) => ({
    scenario: id,
    seq: i + 1,
    step,
    value,
  }));
  assert.deepEqual(readMeasurements(rows, id), { start: true, ...facts });
  for (const bad of [
    [...rows, rows[1]],
    [{ ...rows[0], raw: "forbidden" }, ...rows.slice(1)],
    [{ ...rows[0], scenario: "E00" }, ...rows.slice(1)],
    rows.slice(1),
  ]) {
    assert.throws(() => readMeasurements(bad, id));
  }
  return { id, status, evidence, facts, counterexamples: 4, production: "NOT_VERIFIED" };
}
const arg = process.argv[2] ?? "all";
const mode = plan.milestones.find((m) => m.id === arg);
const targets = arg === "all" ? plan.scenarios.map((r) => r.id) : mode ? mode.cases : [arg];
if (process.argv.includes("--production")) {
  console.log(
    JSON.stringify({
      arg,
      production: "NOT_VERIFIED",
      reason: "仅复核归档。需要候选版本及技术负责人签收。",
    }),
  );
  process.exitCode = 2;
} else {
  const results = targets.map(check);
  const list = plan.scenarios.filter((s) => targets.includes(s.id));
  assert.equal(list.length, targets.length);
  console.log(
    JSON.stringify({ arg, results, observationsOnly: true, production: "NOT_VERIFIED" }, null, 2),
  );
  if (process.argv.includes("--strict") && results.some((r) => r.status !== "OBSERVED"))
    process.exitCode = 3;
}
