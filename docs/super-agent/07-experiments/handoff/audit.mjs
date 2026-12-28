import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fromSources, partition } from "./partition/assign.mjs";

const report = readFileSync(new URL("evidence/report.md.txt", import.meta.url));
const digest = createHash("sha256").update(report).digest("hex");
const input = JSON.parse(readFileSync(new URL("../assistant/sources.json", import.meta.url)));
const lines = report.toString().split("\n");
const table = lines
  .filter((v) => v.includes(".json"))
  .map((v) =>
    v
      .split("|")
      .slice(1, -1)
      .map((x) => x.trim()),
  );
assert.deepEqual(
  table,
  input.map((i) => [i.company, i.date, i.update, `${i.source}.json`]),
);
const dates = table.map((v) => Date.parse(v[1]));
const gaps = dates.slice(1).map((d, i) => (d - dates[i]) / 86400000);
assert(report.toString().includes(`${gaps.join(" 天和 ")} 天`));
const originals = new Map(input.map((item) => [`${item.source}.json`, item]));
const names = [...originals.keys()];

function checkReads(r) {
  const [plan, ...turns] = r.generations;
  assert.equal(plan.role, "plan");
  assert.deepEqual(JSON.parse(plan.text), r.proposal, "recorded proposal");
  const groups =
    "files" in r.proposal ? fromSources(r.proposal, names, names) : partition(r.proposal, names);
  assert.deepEqual(r.groups, groups, "assigned files");

  // Helpers overlap. Compare the order within each assignment, never across helpers.
  const reads = groups.map((files) => r.reads.filter((read) => files.includes(read.name)));
  const pending = new Map();
  for (const { slot, role, text } of turns) {
    assert(Number.isInteger(slot) && groups[slot], "reader assignment");
    const data = JSON.parse(text);
    if (role === `select-${slot}`) {
      assert.equal(data.tool, "read_file");
      assert(data.files.length && new Set(data.files).size === data.files.length);
      assert(
        data.files.every((name) => groups[slot].includes(name)),
        "reader assignment",
      );
      const read = reads[slot].shift();
      assert.equal(data.files[0], read?.name, "selected vs read");
      if (read.fault) {
        assert.equal(r.retry?.slot, slot, "retry owner");
        assert.equal(r.retry.scope, "single-read");
        assert.equal(r.retry.received, "TEMPORARY_READ_UNAVAILABLE");
        assert.equal(reads[slot][0]?.name, read.name, "retry follows failure");
      }
      assert(!pending.has(slot), "unconsumed read");
      if (!read.fault) pending.set(slot, originals.get(read.name));
    } else {
      assert.equal(role, `extract-${slot}`);
      assert(pending.has(slot), "extraction without read");
      const { date, update } = pending.get(slot);
      assert.deepEqual(data, { date, update }, "extracted facts");
      pending.delete(slot);
    }
  }
  assert.equal(pending.size, 0, "missing extraction");
  assert(
    reads.every((remaining) => remaining.length === 0),
    "selected vs read",
  );
}

export function verify(r) {
  assert.equal(r.report, report.toString());
  return checkJourney(r, report);
}

export function checkJourney(r, artifact) {
  const sha = createHash("sha256").update(artifact).digest("hex");
  assert(r.sameRun && r.mobileRead && r.webJoinedMs <= r.desktopExitMs && r.activeAtExit.length);
  assert(
    r.desktopExitMs < r.pendingAt && r.pendingAt <= r.approvedAt && r.approvedAt <= r.finishedMs,
  );
  assert.deepEqual([r.foreignApproval, r.staleApproval, r.replay, r.before], [404, 409, 409, 0]);
  assert(["allow", "deny"].includes(r.decision));
  assert.equal(r.effects, r.decision === "allow" ? 1 : 0);
  const helpers = r.runs.filter((v) => v.trigger === "helper");
  assert.equal(helpers.length, 2);
  assert(helpers.every((h) => h.tools.includes("read_file")));
  assert(
    r.runs.every(
      (run) =>
        run.status === "completed" &&
        Number.isFinite(run.response) &&
        run.started <= run.response &&
        run.response <= run.finished &&
        run.finished <= r.finishedMs,
    ),
  );
  assert.deepEqual(r.tools.toSorted(), r.runs.flatMap((run) => run.tools).sort(), "run tools");
  assert.equal(r.runs.filter((run) => run.attempts.includes("waiting_input")).length, 1);
  assert.equal(
    r.overlapMs,
    Math.min(...helpers.map((h) => h.finished)) - Math.max(...helpers.map((h) => h.started)),
  );
  assert(r.overlapMs > 0);
  const callbacks = r.runs.filter((v) => v.trigger === "helper_result");
  assert.equal(callbacks.length, 2);
  const finish = callbacks.filter((v) => v.tools.includes("attach_file"));
  assert.equal(finish.length, 1);
  assert(finish[0].started >= Math.max(...helpers.map((h) => h.finished)));
  assert.deepEqual(finish[0].attempts, ["waiting_input", "completed"]);
  const [writer] = finish;
  assert.equal(r.resumedTurns, 1, "approval resumes once");
  assert(
    writer.started <= writer.response &&
      writer.response <= r.pendingAt &&
      r.approvedAt <= writer.finished &&
      writer.finished <= r.finishedMs,
    "approval precedes completion",
  );
  assert.deepEqual(
    r.reads
      .filter((v) => !v.fault)
      .map((v) => v.name)
      .sort(),
    names.toSorted(),
  );
  assert.deepEqual(
    r.reads.filter((v) => v.fault).map((v) => v.name),
    r.retry ? ["C.json"] : [],
  );
  checkReads(r);
  if (r.collector) {
    const c = r.collector;
    assert.equal(c.first, r.requests.find((v) => v.role?.startsWith("return-")).role.slice(7));
    assert.deepEqual(
      [c.interrupt, c.replay, c.mismatch, c.obsolete],
      ["killed", "duplicate", "conflict", "stale"],
    );
    assert.deepEqual(c.competition, ["duplicate", "joined"]);
    assert.deepEqual(c.committed, { records: 2, joined: true });
  }
  assert.equal(r.requests.filter((v) => v.response === "write_file").length, 1);
  assert.equal(r.requests.filter((v) => v.response === "attach_file").length, 1);
  assert.equal(r.requests.filter((v) => v.response === "CRM_CREATE_NOTE").length, 1);
  assert.equal(r.download.displayedRows, input.length, "displayed report rows");
  assert.equal(r.download.bytes, artifact.length, "downloaded report bytes");
  assert.equal(r.download.sha256, sha);
  assert.deepEqual(
    [r.download.status, r.download.other, r.download.guest, r.download.cache],
    [200, 404, 401, 304],
  );
  if (r.mobileChannel === "ios-web" || r.mobileChannel === "ios-native-probe")
    assert.deepEqual(
      r.phoneDownload,
      { sameArtifact: true, bytes: artifact.length, digest: sha },
      "phone artifact",
    );
  for (const { input, output } of r.generations) {
    assert(
      Number.isSafeInteger(input) && input >= 0 && Number.isSafeInteger(output) && output >= 0,
      "nonnegative token counts",
    );
  }
  assert.equal(
    r.generations.reduce((sum, g) => sum + g.input, 0),
    r.inputTokens,
  );
  assert.equal(
    r.generations.reduce((sum, g) => sum + g.output, 0),
    r.outputTokens,
  );
  assert(r.generations.every((g) => g.finishMs <= r.pendingAt));
  return {
    channel: r.mobileChannel,
    outcome: r.decision,
    firstResponse: r.runs.find((v) => v.trigger === "user").response,
    overlap: r.overlapMs,
    elapsed: r.finishedMs,
    approvalWait: r.approvedAt - r.pendingAt,
    logicalRequests: r.requests.length,
    tokenInput: r.inputTokens,
    tokenOutput: r.outputTokens,
    reads: r.reads.length,
    failures: r.reads.filter((v) => v.fault).length,
    effects: r.effects,
    bytes: artifact.length,
  };
}

if (import.meta.main) {
  const inputs = process.argv.slice(2);
  const paths = inputs.length
    ? inputs
    : ["pilot", "deny", "ios", "repeat", "deny-repeat"].map(
        (v) => new URL(`evidence/${v}.json`, import.meta.url),
      );
  const samples = paths.map((v) => JSON.parse(readFileSync(v)));
  const rows = samples.map(verify);
  let rejected = 0;
  for (const f of [
    (r) => r.effects++,
    (r) => r.reads.pop(),
    (r) => r.runs.pop(),
    (r) => (r.overlapMs = 0),
    (r) => (r.report = r.report.replace("8 天", "7 天")),
    (r) => (r.download.other = 304),
    (r) => (r.replay = 200),
    (r) => (r.webJoinedMs = r.finishedMs),
  ]) {
    const broken = structuredClone(samples[0]);
    f(broken);
    assert.throws(() => verify(broken));
    rejected++;
  }
  console.log(JSON.stringify({ rows, rejected, gaps, digest }, null, 2));
}
