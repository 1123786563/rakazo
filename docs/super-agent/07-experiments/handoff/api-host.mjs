import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { boot, origin, trace } from "./boot.mjs";
import { goal } from "./team.prompt.ts";

// The original login cookies only pass over this test process's private IPC pipe.
const readMessage = async () => (await once(process, "message"))[0];
process.send({ type: "ready" });
const { config, reconnect, fault } = await readMessage();
const app = await boot(null, fault, config, reconnect);
const { db, handles, rpc, post, botId, sessions, composio } = app;
const send = { botId, text: goal, clientNonce: "restart-one-intent" };
const report = readFileSync(new URL("evidence/report.md.txt", import.meta.url));
const digest = (data) => createHash("sha256").update(data).digest("hex");
const runs = () =>
  db.run.findMany({
    where: { botId, trigger: { in: ["user", "helper", "helper_result"] } },
    orderBy: { createdAt: "asc" },
    include: { attempts: true },
  });
async function snapshot(who) {
  const thread = await rpc("threads/get", { botId }, who);
  const messages = thread.messages.filter((m) => m.blocks.some((b) => b.approvalEffectId));
  assert.equal(messages.length, 1, "one approval message");
  const m = messages[0],
    ask = m.blocks.find((b) => b.approvalEffectId);
  const files = thread.messages
    .flatMap((m) => m.blocks)
    .filter((b) => b.kind === "file" && b.artifactId);
  assert.equal(files.length, 1, "one attachment");
  return {
    ref: {
      botId,
      runId: m.runId,
      messageId: m.id,
      approvalEffectId: ask.approvalEffectId,
      expectedThreadId: thread.threadId,
    },
    status: ask.status,
    answer: ask.answer,
    file: files[0].artifactId,
  };
}
async function attachment(id) {
  const get = (role, tag) =>
    app.app.request("/api/artifacts/" + encodeURIComponent(id), {
      headers: {
        origin,
        ...(role ? { cookie: sessions[role] } : {}),
        ...(tag ? { "if-none-match": tag } : {}),
      },
    });
  const owner = await get("web");
  assert.equal(owner.status, 200, "download from previous session");
  const bytes = Buffer.from(await owner.arrayBuffer());
  assert(bytes.equals(report), "wrong report");
  const tag = owner.headers.get("etag");
  assert(tag);
  const codes = [
    owner.status,
    (await get("web", tag)).status,
    (await get("foreign", tag)).status,
    (await get(null)).status,
  ];
  assert.deepEqual(codes, [200, 304, 404, 401]);
  return { bytes: bytes.length, sha256: digest(bytes), codes };
}
try {
  if (!reconnect) {
    const original = await rpc("threads/send", send);
    assert.equal((await rpc("threads/send", send)).runId, original.runId);
    await handles.awaitIdle();
    const view = await snapshot("web");
    assert.equal(view.status, "pending");
    const all = await runs();
    assert.equal(all.length, 5);
    const helpers = all.filter((x) => x.trigger === "helper");
    assert.equal(helpers.length, 2);
    assert(
      helpers.every(
        (x) =>
          x.botOutcomeReturnedAt &&
          x.delegatedFromRunId === original.runId &&
          x.status === "completed",
      ),
    );
    const overlapMs =
      Math.min(...helpers.map((x) => +x.completedAt)) -
      Math.max(...helpers.map((x) => +x.startedAt));
    assert(overlapMs > 0);
    assert.equal(new Set(helpers.map((x) => x.taskId)).size, 2);
    assert.equal(new Set(helpers.map((x) => x.threadId)).size, 2);
    const waiting = all.find((r) => r.id === view.ref.runId);
    assert(waiting);
    assert.equal(composio.notes.length, 0);
    const evidence = {
      overlapMs,
      distinctHelpers: helpers.length,
      originalReused: true,
      reads: app.reads,
      waiting: waiting.status,
      attempts: waiting.attempts.length,
      attachment: await attachment(view.file),
      effects: composio.notes.length,
    };
    process.send({
      type: "waiting",
      reconnect: { botId, sessions },
      identity: { view, root: original.runId, ids: all.map((r) => r.id).sort() },
      evidence,
    });
    await readMessage();
    assert.fail("original API should be terminated by controller");
  } else {
    // Reconstruct from the member's authorized read first. No run/approval/file ids in the reconnect message.
    const fresh = await snapshot("mobile");
    const observed = await runs();
    assert.equal(fresh.status, "pending");
    const previous = observed.find((r) => r.id === fresh.ref.runId);
    assert(previous);
    const beforeDownload = await attachment(fresh.file);
    assert.equal(composio.notes.length, 0);
    const root = (await rpc("threads/send", send, "web")).runId;
    assert.deepEqual(await snapshot("web"), fresh);
    process.send({
      type: "reattached",
      identity: { view: fresh, root, ids: observed.map((r) => r.id).sort() },
      beforeDownload,
      attempts: previous.attempts.length,
      waiting: previous.status,
    });
    const { decision } = await readMessage();
    assert(["allow", "deny"].includes(decision));
    const answer = (role, ref, choice) =>
      post(role, "threads/answer", { ...ref, answer: choice }).then((r) => r.status);
    const other = await answer("foreign", fresh.ref, "allow");
    const stale = await answer("mobile", { ...fresh.ref, approvalEffectId: "old-effect" }, "allow");
    const accepted = await answer("mobile", fresh.ref, decision);
    const replay = await answer("web", fresh.ref, decision === "allow" ? "deny" : "allow");
    trace("answer", other, stale, accepted, replay);
    assert.deepEqual([other, stale, accepted, replay], [404, 409, 200, 409]);
    await handles.awaitIdle();
    const after = await snapshot("web");
    assert.deepEqual(after.ref, fresh.ref);
    assert.equal(after.answer, decision);
    assert.equal(after.status, "answered");
    assert.equal(after.file, fresh.file);
    const all = await runs();
    assert.deepEqual(all.map((r) => r.id).sort(), observed.map((r) => r.id).sort());
    assert(
      all.every((x) => x.status === "completed"),
      "completed once",
    );
    assert.equal(composio.notes.length, Number(decision === "allow"));
    assert.deepEqual(app.reads, [], "old reads repeated");
    const end = all.find((x) => x.id === fresh.ref.runId);
    process.send({
      type: "done",
      evidence: {
        decision,
        answerCodes: [other, stale, accepted, replay],
        after: after.status,
        attempts: end.attempts.length,
        runCount: all.length,
        completed: all.filter((r) => r.status === "completed").length,
        effects: composio.notes.length,
        replayedReads: app.reads.length,
        attachment: await attachment(after.file),
      },
    });
  }
} finally {
  await app.close();
  process.disconnect();
}
