import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRealHistory, checkWebHistory } from "./real-history.mjs";

// A fifth real submission must fail the same check that accepted the first four.
const [, , directory, model] = process.argv;
assert.ok(directory && model);
const read = (file) => JSON.parse(readFileSync(join(directory, file), "utf8"));
const turns = read("rounds.json");
const history = read("private/history.json");
const sends = read("sends.json");
assert.equal(sends.length, 5);
assert.equal(new Set(sends).size, 5);
const prefix = {
  ...history,
  messages: history.messages.slice(0, -2),
  db: history.db.slice(0, -2),
};
const original = checkRealHistory(turns, prefix, model, sends.slice(0, -1));
for (const file of ["before-restart.json", "after-restart.json"]) {
  assert.deepEqual(read(file), original);
}
const [outgoing, reply] = history.messages.slice(-2);
const [written, answered] = history.db.slice(-2);
const extra = sends.at(-1);
checkWebHistory(read("web/fifth.json"), history);
assert.equal(new Set(history.db.map((row) => row.id)).size, history.db.length);
assert.equal(outgoing.text, turns.at(-1).prompt);
assert.equal(reply.text, turns.at(-1).expectedReply);
assert.ok(written.clientNonce && !prefix.db.some((row) => row.clientNonce === written.clientNonce));
assert.equal(written.authorUserId, history.userId);
for (const [message, row, role, offset] of [
  [outgoing, written, "user", 0],
  [reply, answered, "bot", 1],
]) {
  assert.equal(row.runId, extra);
  assert.equal(row.role, role);
  assert.equal(row.seq, prefix.db.length + offset);
  assert.equal(message.id, row.id);
  assert.equal(message.role, role);
  assert.equal(message.seq, row.seq);
}
const run = history.runs.find((item) => item.id === extra);
assert.equal(run?.status, "completed");
assert.equal(run.modelProvider, "openai-compatible");
assert.equal(run.modelId, model);
assert.equal(run.sourceMessageId, written.id);
assert.equal(run.botId, history.botId);
assert.equal(run.userId, history.userId);
assert.ok(
  history.usage.some(
    (item) =>
      item.runId === extra &&
      item.provider === run.modelProvider &&
      item.model === model &&
      item.operationKind === "answer" &&
      item.usageSource === "provider-reported-via-pi" &&
      item.inputTokens > 0 &&
      item.outputTokens > 0,
  ),
);
const reason = "Unexpected number of visible messages";
assert.throws(
  () => checkRealHistory(turns, history, model, sends),
  (error) => error instanceof assert.AssertionError && error.message.startsWith(reason),
);
const log = readFileSync(join(directory, "stack.log"), "utf8");
assert.ok(log.includes(`AssertionError [ERR_ASSERTION]: ${reason}`));
console.log(
  JSON.stringify({
    before: prefix.db.length,
    after: history.db.length,
    accepted: sends.length,
    reason,
  }),
);
