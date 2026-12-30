import { expect, it } from "vitest";

type NoteToolEvent = { tool: "CRM_CREATE_NOTE"; actionId: string; note: string };

/**
 * Exercise receiver for the synthetic customer note. A recovered turn may repeat the tool event
 * for one business action, so the receiver records one receipt and writes one note per action.
 */
function noteReceiver() {
  const accepted = new Set<string>();
  const receipts: { actionId: string; note: string }[] = [];
  const notes: string[] = [];
  return {
    accept(event: NoteToolEvent): void {
      if (accepted.has(event.actionId)) return;
      accepted.add(event.actionId);
      receipts.push({ actionId: event.actionId, note: event.note });
      notes.push(event.note);
    },
    receipts,
    notes,
  };
}

/**
 * Approved decisions write one note after zero notes before the decision; denied decisions always
 * write zero notes. A replayed turn that produces a second note fails the check.
 */
function assertEffect(approved: boolean, before: number, after: number): void {
  if (!Number.isSafeInteger(before) || before < 0)
    throw new Error("before must be a non-negative integer");
  if (!Number.isSafeInteger(after) || after < 0)
    throw new Error("after must be a non-negative integer");
  if (before !== 0) throw new Error("notes before approval must be zero");
  if (approved) {
    if (after === 1) return;
    if (after > 1) throw new Error("turn replay produced a second note");
    throw new Error("approved action must write exactly one note");
  }
  if (after !== 0) throw new Error("denied action must write zero notes");
}

const event: NoteToolEvent = {
  tool: "CRM_CREATE_NOTE",
  actionId: "act-1",
  note: "synthetic note",
};
const sample = { approved: true, before: 0, after: 1 };

it("approves the given sample with one note and one receipt", () => {
  const receiver = noteReceiver();
  const before = receiver.receipts.length;
  receiver.accept(event);
  const after = receiver.receipts.length;
  expect([before, after]).toEqual([sample.before, sample.after]);
  expect(receiver.notes).toEqual([event.note]);
  expect(assertEffect(sample.approved, before, after)).toBeUndefined();
});

it("keeps two replayed tool events but one acceptance", () => {
  const receiver = noteReceiver();
  const toolEvents = [event, { ...event }];
  for (const toolEvent of toolEvents) receiver.accept(toolEvent);
  expect(toolEvents).toHaveLength(2);
  expect(receiver.receipts).toHaveLength(1);
  expect(receiver.notes).toEqual([event.note]);
  expect(assertEffect(true, 0, receiver.receipts.length)).toBeUndefined();
});

it("writes zero notes when the same sample is denied", () => {
  const receiver = noteReceiver();
  const before = receiver.receipts.length;
  const denied = { ...sample, approved: false };
  const after = receiver.receipts.length;
  expect([before, after]).toEqual([0, 0]);
  expect(receiver.notes).toEqual([]);
  expect(assertEffect(denied.approved, before, after)).toBeUndefined();
});

it("fails a boundary copy that flips approval to denied after a note was written", () => {
  const receiver = noteReceiver();
  receiver.accept(event);
  const deniedAfterWrite = { ...sample, approved: false };
  expect(receiver.receipts).toHaveLength(1);
  expect(() => assertEffect(deniedAfterWrite.approved, 0, receiver.receipts.length)).toThrow(
    "denied action must write zero notes",
  );
});

it("fails when a note existed before the decision or approval writes none", () => {
  expect(() => assertEffect(true, 1, 2)).toThrow("notes before approval must be zero");
  expect(() => assertEffect(true, 0, 0)).toThrow("approved action must write exactly one note");
});

it("fails when a replayed turn loses the action key and writes a second note", () => {
  const receiver = noteReceiver();
  const replayed = [event, { ...event, actionId: "act-1-replay" }];
  for (const toolEvent of replayed) receiver.accept(toolEvent);
  expect(receiver.receipts).toHaveLength(2);
  expect(receiver.notes).toEqual([event.note, event.note]);
  expect(() => assertEffect(sample.approved, 0, receiver.receipts.length)).toThrow(
    "turn replay produced a second note",
  );
});
