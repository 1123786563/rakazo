import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as delay } from "node:timers/promises";
import { validateDatabase } from "../../always-on/plan/agents/pg.mjs";
import { boot, origin, trace } from "./boot.mjs";
import { assignment } from "./team.prompt.ts";

const { Client } = createRequire(new URL("../../../../packages/db/package.json", import.meta.url))(
  "pg",
);
const core = createRequire(new URL("../../../../packages/testkit/package.json", import.meta.url));
const { answerableAskMessageIds } = await import(core.resolve("@rakazo/core"));
const client = new Client({
  connectionString: validateDatabase(process.env.DATABASE_MIGRATION_URL, "A"),
});
const turns = [],
  pending = Promise.withResolvers(),
  pair = Promise.withResolvers(),
  release = Promise.withResolvers();
const say = (text) => ({ type: "text", text });
const testBody = "停止验证。分别读取两组资料，写入演练备注前等待我批准。";
let helpers = 0;
const broker = async (body) => {
  const last = body.messages.at(-1);
  if (
    JSON.stringify(body.messages.findLast((m) => m.role === "user")?.content).includes(
      "background helper named",
    )
  ) {
    turns.push("helper");
    assert(!body.tools.some((t) => t.function.name === "run_subagent"));
    if (++helpers === 2) pair.resolve();
    await release.promise;
    return say("迟到的合成结果");
  }
  if (last.role === "tool") {
    turns.push("approval");
    return {
      type: "tool",
      id: "sensitive-note",
      name: "CRM_CREATE_NOTE",
      arguments: { recordId: "customer-1", text: "受控备注" },
    };
  }
  if (JSON.stringify(last.content).includes(testBody)) {
    turns.push("parent");
    return {
      type: "tools",
      calls: ["Alpha", "Beta"].map((name, i) => ({
        name: "run_subagent",
        id: "fork-" + i,
        arguments: { name, task: assignment([i ? "B.json" : "A.json"]) },
      })),
    };
  }
  turns.push("unexpected");
  return say("异常回调");
};
const second = async (body, req) => {
  const last = body.messages.at(-1);
  if (req.step === 1) return say("B");
  if (last.role !== "tool")
    return {
      type: "tool",
      id: "store",
      name: "write_file",
      arguments: { path: "other.md", content: "isolated-2" },
    };
  if (last.tool_call_id === "store")
    return {
      type: "tool",
      id: "file",
      name: "attach_file",
      arguments: { path: "other.md", name: "other.md" },
    };
  assert.equal(last.tool_call_id, "file");
  return say("已附上第二个账号的合成文件。");
};
const root = await boot(broker, false);
const peer = await boot(second, false);
const read = (app, who = "web") => app.rpc("threads/get", { botId: app.botId }, who);
const rows = (app) =>
  app.db.run.findMany({
    where: { botId: app.botId, trigger: { in: ["user", "helper", "helper_result"] } },
  });
const download = async (cookie, id) =>
  peer.app.request("/api/artifacts/" + encodeURIComponent(id), { headers: { origin, cookie } });
const issue = (lab, text, clientNonce) =>
  lab.rpc("threads/send", { botId: lab.botId, text, clientNonce });
const taskCount = () => peer.db.task.count({ where: { botId: peer.botId } });
const timeout = new AbortController();
const record = {};
try {
  await client.connect();
  await client.query("LISTEN sa_pending");
  client.on("notification", (msg) => {
    if (msg.channel === "sa_pending") pending.resolve();
  });
  await client.query(
    "CREATE FUNCTION sa_probe_wait() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_notify('sa_pending',''); RETURN NEW; END $$",
  );
  await client.query(
    "CREATE TRIGGER sa_probe AFTER UPDATE OF status ON runs FOR EACH ROW WHEN (NEW.status = 'waiting_input') EXECUTE FUNCTION sa_probe_wait()",
  );
  const before = await taskCount();
  const ordinary = await issue(peer, "从 A 和 B 中仅返回第二个字母。", "simple-input");
  await peer.handles.awaitIdle();
  const direct = await rows(peer);
  const count = await taskCount();
  const items = await read(peer);
  const matching = items.messages.filter((m) =>
    m.blocks.some((b) => b.kind === "text" && b.text === "B"),
  );
  record.simple = {
    taskDelta: count - before,
    runDelta: direct.length,
    tools: peer.calls.length,
    assistantReplies: matching.length,
    helperRuns: direct.filter((x) => x.trigger === "helper").length,
  };
  trace("ordinary", JSON.stringify(record.simple));
  assert.equal(direct[0].id, ordinary.runId);
  assert.deepEqual(record.simple, {
    taskDelta: 1,
    runDelta: 1,
    tools: 0,
    assistantReplies: 1,
    helperRuns: 0,
  });
  const interrupted = await issue(root, testBody, "coincident-nonce");
  await Promise.race([
    Promise.all([pair.promise, pending.promise]),
    delay(45000, null, { signal: timeout.signal }).then(() => {
      throw Error("waiting timeout " + turns.join(","));
    }),
  ]);
  timeout.abort();
  const first = await rows(root),
    running = first.filter((x) => x.trigger === "helper" && x.status === "running");
  trace("progress", JSON.stringify(first.map((x) => [x.trigger, x.status])));
  assert.equal(running.length, 2);
  assert(first.find((r) => r.id === interrupted.runId && r.status === "waiting_input"));
  const view = await read(root, "mobile");
  const msg = view.messages.find((m) =>
    m.blocks.some((b) => b.approvalEffectId && b.status === "pending"),
  );
  assert(msg);
  const owner = first.find((r) => r.id === msg.runId).userId;
  assert(answerableAskMessageIds(view, owner).has(msg.id));
  const approval = msg.blocks.find((b) => b.approvalEffectId);
  const original = {
    botId: root.botId,
    runId: msg.runId,
    expectedThreadId: view.threadId,
    messageId: msg.id,
    approvalEffectId: approval.approvalEffectId,
    answer: "allow",
  };
  const foreign = (path, input) => peer.post("mobile", path, input).then((v) => v.status);
  const forbidden = await foreign("threads/stop", { botId: root.botId });
  const otherAnswer = await foreign("threads/answer", original);
  assert.deepEqual([forbidden, otherAnswer], [404, 404]);
  const [other, request] = await Promise.all([
    issue(peer, "保存第二个账号的合成文件。", "coincident-nonce"),
    root.post("mobile", "threads/stop", { botId: root.botId }),
  ]);
  assert.equal(request.status, 200);
  const stopped = await rows(root);
  trace("stopped", JSON.stringify(stopped.map((x) => [x.trigger, x.status])));
  assert.equal(stopped.length, 3);
  assert(stopped.every((x) => x.status === "cancelled"));
  const stale = (await root.post("web", "threads/answer", original)).status;
  const repeated = (await root.post("web", "threads/stop", { botId: root.botId })).status;
  release.resolve();
  await Promise.all([root.handles.awaitIdle(), peer.handles.awaitIdle()]);
  const late = await rows(root),
    current = await rows(peer);
  assert.equal(late.length, 3);
  assert(late.every((x) => x.status === "cancelled"));
  assert.equal(root.composio.notes.length, 0);
  const peerRun = current.find((r) => r.id === other.runId);
  assert(
    peerRun &&
      peerRun.status === "completed" &&
      peerRun.spaceId !== first[0].spaceId &&
      peerRun.userId !== first[0].userId,
  );
  const assets = (await read(peer)).messages.flatMap((m) => m.blocks).filter((b) => b.artifactId);
  assert.equal(assets.length, 1);
  const ok = await download(peer.sessions.web, assets[0].artifactId);
  const denied = await download(root.sessions.web, assets[0].artifactId);
  assert.equal(await ok.text(), "isolated-2");
  const finalView = await read(root);
  const events = finalView.messages.flatMap((m) => m.blocks);
  record.cancel = {
    began: first.map((x) => x.status).sort(),
    foreign: [forbidden, otherAnswer],
    stop: request.status,
    repeat: repeated,
    lateApproval: stale,
    ended: late.map((x) => x.status).sort(),
    effects: root.composio.notes.length,
    answerableBefore: answerableAskMessageIds(view, owner).size,
    answerableAfter: answerableAskMessageIds(finalView, owner).size,
    pendingAfter: events.filter((b) => b.approvalEffectId && b.status === "pending").length,
    callbacks: late.filter((x) => x.trigger === "helper_result").length,
    turns: turns.sort(),
  };
  record.other = {
    differentUsers: true,
    differentSpaces: true,
    sameNonce: true,
    terminal: peerRun.status,
    attachments: assets.length,
    ownDownload: ok.status,
    foreignDownload: denied.status,
  };
  trace("cancel", JSON.stringify(record.cancel));
  trace("other", JSON.stringify(record.other));
  assert.equal(record.cancel.answerableBefore, 1);
  assert.equal(record.cancel.answerableAfter, 0);
  assert.equal(record.cancel.callbacks, 0);
  assert.deepEqual(record.cancel.turns, ["approval", "helper", "helper", "parent"]);
  assert.equal(record.cancel.lateApproval, 409);
  assert.equal(record.cancel.repeat, 200);
  assert.deepEqual([ok.status, denied.status], [200, 404]);
  writeFileSync(process.env.RAKAZO_TEST_RESULT, JSON.stringify(record));
} finally {
  timeout.abort();
  release.resolve();
  await client.end();
  await Promise.all([root.close(), peer.close()]);
}
