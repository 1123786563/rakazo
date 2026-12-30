import assert from "node:assert/strict";
import { randomInt } from "node:crypto";

export function realTurns() {
  const words = ["Maple", "Cedar", "Amber", "Coral", "River"];
  const code = words[randomInt(words.length)] + randomInt(101, 999);
  return ["web", "desktop", "ios", "android"].map((client, index) => {
    const digit = (index + 1) * 2;
    const prompt =
      index === 0
        ? `My trip code is ${code} Remember it for this chat and reply only with the code followed immediately by the digit ${digit} without spaces`
        : `Use the original trip code from my first message and append the digit ${digit} to it Reply with just the combined code without spaces`;
    return { client, prompt, expectedReply: code + digit };
  });
}

export function checkWebHistory({ messages, draftEmpty }, history, count = history.db.length) {
  assert.equal(draftEmpty, true);
  assert.deepEqual(
    messages.map((row) => row.id),
    history.db.slice(0, count).map((row) => row.id),
  );
  for (const [i, row] of messages.entries()) {
    const expected = history.messages[i];
    assert.equal(row.index, i);
    assert.equal(row.role, expected.role === "bot" ? "assistant" : "user");
    if (expected.kinds.includes("text")) assert.equal(row.text, expected.text);
  }
}

// The optional first-run card can share the first run with the first answer.
export function checkRealHistory(turns, history, modelId, sends) {
  const { messages, db, runs, usage, userId, botId } = history;
  assert.ok(history.threadId && history.spaceId && botId && userId);
  assert.deepEqual(
    turns.map((turn) => turn.client),
    ["web", "desktop", "ios", "android"],
  );
  const start = messages[0]?.role === "bot" ? 1 : 0;
  if (start) assert.ok(messages[0].kinds.some((kind) => kind === "ask" || kind === "choice"));
  assert.equal(messages.length, start + turns.length * 2, "Unexpected number of visible messages");
  assert.equal(
    new Set(messages.map((message) => message.id)).size,
    messages.length,
    "Repeated message ID",
  );
  assert.deepEqual(
    messages.map(({ id, seq, role }) => ({ id, seq, role })),
    db.map(({ id, role }, seq) => ({ id, seq, role })),
    "API and storage disagree on message order or role",
  );
  assert.deepEqual(
    db.map((m) => m.seq),
    db.map((_, seq) => seq),
    "Stored sequence is not contiguous",
  );
  assert.equal(sends.length, turns.length, "Unexpected number of accepted sends");
  assert.equal(new Set(sends).size, turns.length, "Repeated send receipt");
  const nonces = new Set();
  return turns.map(({ client, prompt, expectedReply }, index) => {
    const offset = start + 2 * index;
    const [outgoing, reply] = messages.slice(offset, offset + 2);
    assert.equal(outgoing.role, "user");
    assert.equal(outgoing.text, prompt);
    assert.equal(reply.role, "bot");
    assert.equal(reply.text, expectedReply, "Unexpected model reply");
    assert.ok(!prompt.includes(expectedReply));
    const stored = db[offset];
    assert.equal(stored.authorUserId, userId, "Wrong author");
    assert.ok(stored.clientNonce && !nonces.has(stored.clientNonce), "Missing or repeated nonce");
    nonces.add(stored.clientNonce);
    assert.equal(stored.runId, sends[index], "Send receipt points to a different run");
    assert.equal(db[offset + 1].runId, stored.runId, "Reply belongs to a different run");
    const run = runs.find((r) => r.id === stored.runId);
    assert.equal(run?.status, "completed", "Run did not complete");
    assert.equal(run.sourceMessageId, stored.id, "Wrong source message");
    assert.equal(run.userId, userId);
    assert.equal(run.botId, botId);
    assert.equal(run.modelProvider, "openai-compatible");
    assert.equal(run.modelId, modelId, "Wrong model");
    const call = usage.findLast((row) => row.runId === run.id && row.operationKind === "answer");
    assert.equal(call?.provider, run.modelProvider, "Missing or unmatched usage");
    assert.equal(call.model, modelId);
    assert.equal(call.usageSource, "provider-reported-via-pi");
    assert.ok(call.inputTokens > 0 && call.outputTokens > 0, "Missing token counts");
    return {
      client,
      reply: reply.text,
      userMessageId: outgoing.id,
      replyId: reply.id,
      inputTokens: call.inputTokens,
      outputTokens: call.outputTokens,
    };
  });
}
