import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, realpath, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline";
import { createDb, runAsTenant } from "@rakazo/db";
import { sessionCookieHeader } from "@rakazo/testkit";
import { withClientApi } from "@rakazo/testkit/client-api";
import { createWebServer } from "../../server/standalone-server.ts";
import { checkRealHistory, realTurns } from "./real-history.mjs";

process.umask(0o077);
const [directory, baseUrl, modelId] = process.argv.slice(2);
const root = await realpath(directory);
assert.equal(path.dirname(root), await realpath(".tmp"));
assert.match(path.basename(root), /^real-agent\.[a-zA-Z0-9]+$/);
assert.match(baseUrl, /^http:\/\/127[.]0[.]0[.]1:\d+\/v1$/);
assert.ok(modelId?.trim());
const origin = "http://127.0.0.1:5195";
const turns = realTurns();
const save = (file, data) =>
  writeFile(path.join(root, file), JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });

async function post(route, body, cookie) {
  return fetch(origin + route, {
    method: "POST",
    headers: { origin, "content-type": "application/json", ...(cookie && { cookie }) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000),
  });
}

async function setup() {
  const email = "qa" + randomBytes(8).toString("hex") + "@example.test";
  const password = randomBytes(16).toString("hex");
  const signup = await post("/api/auth/sign-up/email", { email, password, name: "River" });
  assert.ok(signup.ok, "QA signup returned " + signup.status);
  const cookie = sessionCookieHeader(signup);
  assert.ok(cookie);
  async function rpc(proc, json = {}) {
    const response = await post("/rpc/" + proc, { json }, cookie);
    assert.ok(response.ok, proc + " returned " + response.status);
    return (await response.json()).json;
  }
  const me = await rpc("me");
  if (me.needsSignupSurvey) await rpc("onboarding/signupSurvey");
  const connection = await rpc("models/connect", {
    provider: "openai-compatible",
    baseUrl,
    modelId,
    apiProtocol: "chat-completions",
    makeDefault: true,
    maxTokens: 512,
  });
  assert.equal(connection.modelId, modelId);
  const { botId } = await rpc("onboarding/firstBot");
  assert.ok(botId);
  const { bots } = await rpc("bootstrap", { inbox: true });
  const bot = bots.find((entry) => entry.id === botId)?.name;
  assert.equal(bot, "Chief");
  const read = () => rpc("threads/get", { botId });
  const { threadId } = await read();
  const anonymous = await post("/rpc/threads/get", { json: { botId } });
  assert.equal(anonymous.status, 401);
  await anonymous.body?.cancel();
  await save("private/account.json", { email, password, bot });
  await save("rounds.json", turns);
  return { read, botId, threadId, userId: me.userId, spaceId: me.spaceId };
}

async function readHistory(actor, prisma) {
  const { threadId, userId, botId, spaceId } = actor;
  const snapshot = await actor.read();
  assert.equal(snapshot.threadId, threadId);
  const messages = snapshot.messages.map(({ id, seq, role, blocks }) => ({
    id,
    seq,
    role,
    kinds: blocks.map((block) => block.kind),
    text: blocks
      .filter((block) => block.kind === "text")
      .map((block) => block.text)
      .join(""),
  }));
  const db = await prisma.message.findMany({
    where: { threadId },
    orderBy: { seq: "asc" },
    select: { id: true, seq: true, role: true, runId: true, authorUserId: true, clientNonce: true },
  });
  const runs = await prisma.run.findMany({
    where: { threadId },
    select: {
      id: true,
      status: true,
      botId: true,
      userId: true,
      modelProvider: true,
      modelId: true,
      sourceMessageId: true,
    },
  });
  const usage = await prisma.usageRecord.findMany({
    where: { userId, botId },
    orderBy: { createdAt: "asc" },
    select: {
      runId: true,
      provider: true,
      model: true,
      operationKind: true,
      usageSource: true,
      inputTokens: true,
      outputTokens: true,
    },
  });
  return { threadId, userId, botId, spaceId, messages, db, runs, usage };
}

await mkdir(path.join(root, "private"));
await withClientApi(path.join(root, "private/data"), "pi", async (start) => {
  const sends = [];
  const observe = async (route, response) => {
    if (route === "/rpc/threads/send" && response.ok) {
      const body = await response.clone().json();
      sends.push(body.json.runId);
      await save("sends.json", sends);
    }
  };
  const db = createDb(process.env.DATABASE_URL);
  const web = createWebServer(root, process.env);
  const cli = createInterface({ input: process.stdin });
  try {
    await start(undefined, observe);
    web.listen(5195, "127.0.0.1");
    await once(web, "listening");
    const actor = await setup();
    const snapshot = async () => {
      const history = await runAsTenant(actor, () => readHistory(actor, db.prisma));
      await save("private/history.json", history);
      return history;
    };
    const check = async () => checkRealHistory(turns, await snapshot(), modelId, sends);
    console.log("Ready", origin + "/sign-in", root);
    console.log("Use private/account.json and rounds.json. Send once per client in order.");
    console.log(
      "After the fourth reply type verify. After reading back on all clients type finish. Use quit to abort.",
    );
    let verified;
    for await (const command of cli) {
      if (command === "quit") break;
      if (command === "verify") {
        const before = await check();
        await save("before-restart.json", before);
        await start(undefined, observe);
        verified = await check();
        assert.deepEqual(verified, before);
        await save("after-restart.json", verified);
        console.log("Four turns verified after API restart. Read back now.");
      } else if (command === "finish") {
        assert.ok(verified, "Run verify before finish");
        assert.deepEqual(await check(), verified);
        await save("verified.json", { modelId, anonymousRead: 401, turns: verified });
        console.log("History unchanged. Verification complete.");
        return;
      } else {
        const { messages, runs } = await snapshot();
        console.log(
          "Successful sends",
          sends.length,
          "of",
          turns.length,
          "messages",
          messages.length,
          "run states",
          runs.map((run) => run.status),
        );
      }
    }
    process.exitCode = 1;
  } finally {
    cli.close();
    web.close();
    web.closeAllConnections();
    await db.prisma.$disconnect();
    await db.pool.end();
    await rm(path.join(root, "private/account.json"), { force: true });
    await rm(path.join(root, "private/desktop-profile"), { recursive: true, force: true });
  }
});
