import { answerableAskMessageIds, isApprovalAskBlock } from "@rakazo/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

type NoteRequest = { recordId: string; text: string };
type Receipt = { artifactId: unknown; record: unknown };
type RequestNote = (artifactId: string, record: string) => NoteRequest | null;

// The card's given input: the attachment id the application returned for the report, and the one
// customer the pilot may ask about.
const sample: Receipt = { artifactId: "file-1", record: "customer-1" };

// The CRM_CREATE_NOTE arguments the handoff dispatch sends once a share receipt carries an
// attachment.
const expected: NoteRequest = { recordId: "customer-1", text: "三份测试材料已核对" };

// Boundary copies of the sample: each changes only the field its refusal names.
const refusals: [string, Receipt][] = [
  ["no attachment was returned", { ...sample, artifactId: "" }],
  ["the attachment id is whitespace", { ...sample, artifactId: " \t\n" }],
  ["the attachment id is missing", { ...sample, artifactId: undefined }],
  ["the attachment id is not text", { ...sample, artifactId: 7 }],
  ["the customer was changed", { ...sample, record: "customer-2" }],
  ["the customer id differs only by case", { ...sample, record: "Customer-1" }],
  ["the customer id carries a trailing space", { ...sample, record: "customer-1 " }],
  ["no customer is named", { ...sample, record: "" }],
];

// A round as a replay may deliver it: two refused receipts, the ask, the same receipt again, then
// another attachment for the same customer.
const replayedRound: Receipt[] = [
  { artifactId: "", record: sample.record },
  { artifactId: sample.artifactId, record: "customer-2" },
  sample,
  sample,
  { artifactId: "file-2", record: sample.record },
];

/**
 * The tool approval entry after the share receipts of one round. Each request the pilot makes
 * becomes an intended CRM_CREATE_NOTE effect with a pending ask on the thread, and the run waits
 * for the person's answer instead of running the tool.
 */
function approvalEntry(requestNote: RequestNote, receipts: Receipt[]) {
  const effects: { id: string; request: NoteRequest }[] = [];
  const blocks = receipts.flatMap((receipt) => {
    const request = requestNote(receipt.artifactId as string, receipt.record as string);
    if (request === null) return [];
    const effect = { id: `effect-${effects.length + 1}`, request };
    effects.push(effect);
    return [
      {
        kind: "ask",
        status: "pending",
        approvalEffectId: effect.id,
        actions: [
          { id: "allow", label: "Allow" },
          { id: "deny", label: "Deny" },
        ],
      },
    ];
  });
  const snapshot = {
    messages: [{ id: "message-1", runId: "run-1", blocks }],
    run: {
      id: "run-1",
      status: blocks.length > 0 ? "waiting_input" : "completed",
      userId: "user-1",
    },
  };
  /** The requests the app still shows as waiting for the person's answer. */
  const waiting = () => {
    if (!answerableAskMessageIds(snapshot, "user-1").has("message-1")) return [];
    return effects
      .filter((effect) =>
        blocks.some((block) => isApprovalAskBlock(block) && block.approvalEffectId === effect.id),
      )
      .map((effect) => effect.request);
  };
  return { waiting };
}

async function load(): Promise<RequestNote> {
  return (await import("./note.js")).requestNote;
}

function ask(requestNote: RequestNote, receipt: Receipt): NoteRequest | null {
  return requestNote(receipt.artifactId as string, receipt.record as string);
}

beforeEach(() => {
  vi.resetModules();
});

describe("requestNote", () => {
  it("turns the share receipt's attachment id into the CRM_CREATE_NOTE request for customer-1", async () => {
    expect(ask(await load(), sample)).toEqual(expected);
  });

  it("generates no second request when the share receipt arrives again", async () => {
    const requestNote = await load();
    expect(ask(requestNote, sample)).toEqual(expected);
    expect(ask(requestNote, sample)).toBeNull();
  });

  it.each(refusals)("generates no request when %s", async (_reason, receipt) => {
    expect(ask(await load(), receipt)).toBeNull();
  });

  it("leaves one request waiting at the tool approval entry", async () => {
    expect(approvalEntry(await load(), [sample]).waiting()).toEqual([expected]);
  });

  it("asks once in a replayed round, and only for the receipt that carries the attachment", async () => {
    const requestNote = await load();
    expect(replayedRound.map((receipt) => ask(requestNote, receipt))).toEqual([
      null,
      null,
      expected,
      null,
      null,
    ]);
  });

  it("leaves nothing waiting at the tool approval entry when every receipt is refused", async () => {
    expect(
      approvalEntry(
        await load(),
        refusals.map(([_reason, receipt]) => receipt),
      ).waiting(),
    ).toEqual([]);
  });
});
