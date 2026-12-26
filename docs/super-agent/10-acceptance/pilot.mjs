import assert from "node:assert/strict";
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "../05-contracts/zod.mjs";

// Review data only. The independent witness must check physical devices and build provenance.
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const device = z.strictObject({
  station: digest,
  session: digest,
  physical: z.literal(true),
  build: digest,
});
const branch = z.strictObject({
  run: digest,
  task: digest,
  thread: digest,
  start: z.int().nonnegative(),
  end: z.int().positive(),
  sources: z.array(z.enum(["A", "B", "C"])).min(1),
});
const receipt = z.strictObject({
  schema: z.literal(2),
  runtime: z.strictObject({
    planner: z.literal("pi"),
    executor: z.literal("pi"),
    orchestrator: z.literal("rakazo"),
    enterpriseSdkInstalled: z.literal(false),
    enterpriseSdkLoads: z.literal(0),
  }),
  candidate: digest,
  trial: digest,
  decision: z.enum(["allow", "deny"]),
  desktop: device,
  peer: device,
  environment: z.literal("isolated-candidate"),
  user: digest,
  opener: digest,
  goal: digest,
  readGoal: digest,
  action: digest,
  answeredAction: digest,
  firstRun: digest,
  duplicateRun: digest,
  helpers: z.tuple([branch, branch]),
  desktopExited: z.literal(true),
  resumeAttempt: z.literal(2),
  collectorExit: z.literal("SIGKILL"),
  beforeEffects: z.literal(0),
  confirmedEffects: z.int().nonnegative(),
  joins: z.literal(1),
  waitingModelCalls: z.literal(0),
  foreignStatus: z.literal(404),
  anonymousStatus: z.literal(401),
  replayStatus: z.literal(409),
  report: digest,
  download: digest,
  downloadOn: digest,
  bytes: z.int().positive(),
  cleanup: z.literal("confirmed"),
});
const manifest = z.strictObject({
  schema: z.literal(1),
  candidate: digest,
  allow: digest,
  deny: digest,
});
function review({ index, signature, key, candidate, read }) {
  assert.equal(key.asymmetricKeyType, "ed25519");
  assert(verify(null, index, key, signature), "signature");
  const meta = manifest.parse(JSON.parse(index));
  assert.equal(meta.candidate, digest.parse(candidate));
  const expected = readFileSync(
    new URL("../07-experiments/handoff/evidence/report.md.txt", import.meta.url),
  );
  const seen = new Set();
  let builds;
  for (const verdict of ["allow", "deny"]) {
    const bytes = read(verdict + ".json");
    assert.equal(sha(bytes), meta[verdict]);
    const r = receipt.parse(JSON.parse(bytes));
    assert.equal(r.candidate, meta.candidate);
    assert.equal(r.decision, verdict);
    assert.notEqual(r.desktop.station, r.peer.station);
    assert.notEqual(r.desktop.session, r.peer.session);
    assert.equal(r.peer.station, r.downloadOn);
    const pair = [r.desktop.build, r.peer.build];
    builds ??= pair;
    assert.deepEqual(pair, builds);
    assert.equal(r.user, r.opener);
    assert.equal(r.goal, r.readGoal);
    assert.equal(r.action, r.answeredAction);
    assert.equal(r.firstRun, r.duplicateRun);
    const [a, b] = r.helpers;
    assert(Math.min(a.end, b.end) > Math.max(a.start, b.start), "overlap");
    assert.deepEqual([...a.sources, ...b.sources].sort(), ["A", "B", "C"]);
    for (const id of [
      r.trial,
      r.goal,
      r.action,
      r.firstRun,
      a.run,
      b.run,
      a.task,
      b.task,
      a.thread,
      b.thread,
    ]) {
      assert(!seen.has(id), "duplicate identity");
      seen.add(id);
    }
    assert.equal(r.confirmedEffects, Number(verdict === "allow"));
    const file = read(verdict + ".md");
    assert.equal(file.length, r.bytes);
    assert.equal(r.report, r.download);
    assert.equal(sha(file), r.download);
    assert(file.equals(expected), "fixture report");
  }
  return {
    bundle: "CONSISTENT",
    pair: 2,
    review: "REQUIRES_HUMAN_WITNESS",
    production: "NOT_VERIFIED",
  };
}
function smallFile(path) {
  const stat = lstatSync(path);
  assert(stat.isFile() && stat.size <= 65536 && stat.size > 0);
  return readFileSync(path);
}
function selfTest() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const candidate = sha("candidate");
  const template = (v) => {
    const id = (n) => sha(v + "-" + n);
    const machine = (n) => ({
      station: sha(n),
      session: id(n + "-session"),
      physical: true,
      build: sha(n + "-binary"),
    });
    const helper = (n, start, end, sources) => ({
      run: id("run" + n),
      task: id("task" + n),
      thread: id("thread" + n),
      start,
      end,
      sources,
    });
    const file = readFileSync(
      new URL("../07-experiments/handoff/evidence/report.md.txt", import.meta.url),
    );
    return {
      schema: 2,
      runtime: {
        planner: "pi",
        executor: "pi",
        orchestrator: "rakazo",
        enterpriseSdkInstalled: false,
        enterpriseSdkLoads: 0,
      },
      candidate,
      trial: id("trial"),
      decision: v,
      desktop: machine("pc"),
      peer: machine("phone"),
      environment: "isolated-candidate",
      user: id("user"),
      opener: id("user"),
      goal: id("goal"),
      readGoal: id("goal"),
      action: id("action"),
      answeredAction: id("action"),
      firstRun: id("root"),
      duplicateRun: id("root"),
      helpers: [helper("a", 1, 10, ["A", "C"]), helper("b", 2, 14, ["B"])],
      desktopExited: true,
      resumeAttempt: 2,
      collectorExit: "SIGKILL",
      beforeEffects: 0,
      confirmedEffects: Number(v === "allow"),
      joins: 1,
      waitingModelCalls: 0,
      foreignStatus: 404,
      anonymousStatus: 401,
      replayStatus: 409,
      report: sha(file),
      download: sha(file),
      downloadOn: sha("phone"),
      bytes: file.length,
      cleanup: "confirmed",
    };
  };
  const sample = (mutation) => {
    const a = template("allow"),
      b = template("deny");
    mutation?.(a, b);
    const data = {};
    for (const [key, row] of [
      ["allow", a],
      ["deny", b],
    ]) {
      data[key + ".json"] = Buffer.from(JSON.stringify(row));
      data[key + ".md"] = readFileSync(
        new URL("../07-experiments/handoff/evidence/report.md.txt", import.meta.url),
      );
    }
    const index = Buffer.from(
      JSON.stringify({
        schema: 1,
        candidate,
        allow: sha(data["allow.json"]),
        deny: sha(data["deny.json"]),
      }),
    );
    return {
      index,
      signature: sign(null, index, privateKey),
      key: publicKey,
      candidate,
      read: (name) => data[name],
    };
  };
  assert.equal(review(sample()).production, "NOT_VERIFIED");
  let rejected = 0;
  for (const change of [
    (a) => (a.schema = 1),
    (a) => (a.runtime.planner = "external"),
    (_a, b) => (b.runtime.executor = "external"),
    (a) => (a.runtime.orchestrator = "external"),
    (a) => (a.runtime.enterpriseSdkInstalled = true),
    (_a, b) => (b.runtime.enterpriseSdkLoads = 1),
    (a) => (a.peer.physical = false),
    (a) => (a.peer.station = a.desktop.station),
    (a) => (a.peer.session = a.desktop.session),
    (a) => (a.opener = sha("other")),
    (a) => (a.readGoal = sha("other")),
    (a) => (a.answeredAction = sha("stale")),
    (a) => (a.duplicateRun = sha("other")),
    (a) => (a.helpers[1].start = 11),
    (a) => (a.helpers[1].sources = ["A"]),
    (a) => (a.helpers[1].task = a.helpers[0].task),
    (a) => (a.helpers[1].thread = a.helpers[0].thread),
    (a) => (a.beforeEffects = 1),
    (a) => (a.confirmedEffects = 2),
    (_a, b) => (b.confirmedEffects = 1),
    (a, b) => (b.trial = a.trial),
    (_a, b) => (b.candidate = sha("different")),
    (_a, b) => (b.peer.build = sha("new")),
    (a) => (a.downloadOn = a.desktop.station),
    (a) => (a.foreignStatus = 304),
    (a) => (a.replayStatus = 200),
    (a) => (a.joins = 2),
    (a) => (a.waitingModelCalls = 1),
    (a) => (a.cleanup = "missing"),
    (a) => (a.email = "synthetic"),
  ]) {
    assert.throws(() => review(sample(change)));
    rejected++;
  }
  for (const override of [
    { candidate: sha("stale") },
    { signature: Buffer.alloc(64) },
    { key: generateKeyPairSync("ed25519").publicKey },
    { read: (name) => (name.endsWith(".md") ? Buffer.from("wrong") : sample().read(name)) },
    { read: () => Buffer.from("{}") },
  ]) {
    assert.throws(() => review({ ...sample(), ...override }));
    rejected++;
  }
  return {
    sample: "SYNTHETIC",
    pairs: 1,
    rejected,
    physicalDevicesVerified: 0,
    production: "NOT_VERIFIED",
  };
}
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--self-test")
  console.log(JSON.stringify(selfTest(), null, 2));
else if (args.length !== 3) {
  console.log(JSON.stringify({ bundle: "MISSING", production: "NOT_VERIFIED" }));
  process.exitCode = 2;
} else {
  try {
    const [dir, publicKey, candidate] = args;
    const read = (name) => smallFile(join(dir, name));
    const key = createPublicKey(smallFile(publicKey));
    const result = review({
      index: read("manifest.json"),
      signature: read("manifest.sig"),
      key,
      candidate,
      read,
    });
    console.log(JSON.stringify(result));
  } catch {
    console.log(JSON.stringify({ bundle: "INVALID", production: "NOT_VERIFIED" }));
    process.exitCode = 3;
  }
}
