import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkRealHistory } from "./real-history.mjs";

// Run against a captured, fully populated test stack. Never write to the database or the receipts.
const [, , directory, modelId] = process.argv;
assert.ok(directory && modelId, "Expected the real run directory and its configured model ID");
const read = (name) => JSON.parse(readFileSync(join(directory, name), "utf8"));
const turns = read("rounds.json");
const snapshot = () => ({ history: read("private/history.json"), sends: read("sends.json") });
const check = ({ history, sends }) => checkRealHistory(turns, history, modelId, sends);
const original = snapshot();
const verified = check(original);
const controls = [];

function reject(reason, inject) {
  const { history, sends } = structuredClone(original);
  const run = history.runs.find((row) => row.id === sends.at(-1));
  const call = history.usage.findLast(
    (row) => row.runId === run.id && row.operationKind === "answer",
  );
  inject({ ...history, sends, run, call });
  assert.throws(
    () => check({ history, sends }),
    (error) => error instanceof assert.AssertionError && error.message.startsWith(reason),
  );
  controls.push(reason);
}

reject("Unexpected number of visible messages", ({ messages }) =>
  messages.push(...messages.slice(-2)),
);
reject("Repeated message ID", ({ messages }) => {
  messages.at(-1).id = messages.at(-3).id;
});
reject("API and storage disagree", ({ messages }) => {
  const later = messages.splice(-2);
  messages.splice(-2, 0, ...later);
});
reject("Stored sequence is not contiguous", ({ db }) => {
  db.at(-1).seq++;
});
reject("Unexpected number of accepted sends", ({ sends }) => sends.push(sends.at(-1)));
reject("Repeated send receipt", ({ sends }) => {
  sends[3] = sends[2];
});
reject("Unexpected model reply", ({ messages }) => {
  messages.at(-1).text = messages.at(-3).text;
});
reject("Wrong author", ({ db }) => {
  db.at(-2).authorUserId = null;
});
reject("Missing or repeated nonce", ({ db }) => {
  db.at(-2).clientNonce = db.at(-4).clientNonce;
});
reject("Reply belongs to a different run", ({ db }) => {
  db.at(-1).runId = db.at(-3).runId;
});
reject("Run did not complete", ({ run }) => {
  run.status = "failed";
});
reject("Wrong source message", ({ run, db }) => {
  run.sourceMessageId = db.at(-4).id;
});
reject("Wrong model", ({ run }) => {
  run.modelId = "unexpected";
});
reject("Missing or unmatched usage", ({ usage, call }) => usage.splice(usage.indexOf(call), 1));
reject("Missing token counts", ({ call }) => {
  call.outputTokens = 0;
});

const restored = snapshot();
assert.deepEqual(restored, original);
assert.deepEqual(check(restored), verified);
console.log(JSON.stringify({ controls, restored: true, replies: verified.length }, null, 2));
