import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { SurfaceRequest } from "../../05-contracts/surface.ts";
import { pending } from "./decision.mjs";
import { load } from "./wire.mjs";

const api = createRequire(new URL("../../../../apps/api/package.json", import.meta.url));
const { appContract } = await import(pathToFileURL(api.resolve("@rakazo/contracts")));
const { next } = load();
const { target } = next;
const surface = {
  target,
  nonce: "tap1",
  version: "1.0",
  action: {
    surfaceId: target.surfaceId,
    sourceComponentId: "table",
    name: "chooseFormat",
    timestamp: "2026-12-25T00:00:00.000Z",
    context: {},
  },
};
const request = {
  botId: "reporter",
  runId: target.runId,
  messageId: target.messageId,
  expectedThreadId: target.threadId,
  clientNonce: surface.nonce,
  answer: { surface },
};
const existing = appContract.threads.answer["~orpc"].inputSchema;
const parsed = SurfaceRequest.parse(request);
const db = pending(next);
assert.equal(db.answer("owner", parsed.answer.surface).status, 200);
const mapped = db.commands[0];
assert.deepEqual(existing.parse(mapped), mapped);
const stripped = existing.parse({ ...mapped, surface });
assert.deepEqual(stripped, mapped);
assert(!existing.safeParse(request).success);
const errors = {
  staleThread: { expectedThreadId: "another" },
  wrongRun: { runId: "another" },
  wrongMessage: { messageId: "another" },
  otherKey: { clientNonce: "another" },
  hybrid: { answer: { selectedIds: ["table"], surface } },
  sensitive: { approvalEffectId: "approval" },
  freeform: { answer: { otherAnswer: "x", surface } },
  badIdentifier: { botId: "x\0y" },
};
for (const [name, patch] of Object.entries(errors))
  assert(!SurfaceRequest.safeParse({ ...request, ...patch }).success, name);
console.log(
  JSON.stringify(
    {
      oldAcceptedPlainChoice: true,
      oldStrippedExtraTarget: true,
      oldRejectedNested: true,
      candidateAcceptedNested: true,
      invalidRejected: Object.keys(errors),
      production: "NOT_VERIFIED",
    },
    null,
    2,
  ),
);
