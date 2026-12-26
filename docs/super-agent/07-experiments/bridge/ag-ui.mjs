import assert from "node:assert/strict";
import { HttpAgent } from "@ag-ui/client";
import { EventType as E } from "@ag-ui/core";
import { EventSchema } from "@ag-ui/core/schemas";
import { EventEncoder } from "@ag-ui/encoder";

const threadId = "thread";
const encoder = new EventEncoder();

function frame(runId, body, outcome = { type: "success" }) {
  return [
    { type: E.RUN_STARTED, threadId, runId },
    ...body,
    { type: E.RUN_FINISHED, threadId, runId, outcome },
  ].map((e, i) =>
    EventSchema.parse({
      ...e,
      metadata: { scope: threadId, runId, eventId: `${runId}/${i + 1}`, seq: String(i + 1) },
    }),
  );
}

function segments({ call, result, text }, branch) {
  const origin = branch ? { subagentRunId: branch } : {};
  const toolCallId = branch ? `${branch}/${call.id}` : call.id;
  const messageId = `message/${toolCallId}`;
  const event = (type, data) => ({ type, ...origin, ...data });
  return [
    event(E.TOOL_CALL_START, { toolCallId, toolCallName: call.name, parentMessageId: messageId }),
    event(E.TOOL_CALL_ARGS, { toolCallId, delta: JSON.stringify({ title: call.args.title }) }),
    event(E.TOOL_CALL_END, { toolCallId }),
    event(E.TOOL_CALL_RESULT, {
      toolCallId,
      messageId: `result/${toolCallId}`,
      role: "tool",
      content: JSON.stringify({ receipt: result.receipt, summary: result.summary }),
    }),
    event(E.TEXT_MESSAGE_START, { messageId: `text/${toolCallId}`, role: "assistant" }),
    event(E.TEXT_MESSAGE_CONTENT, { messageId: `text/${toolCallId}`, delta: text.slice(0, 2) }),
    event(E.TEXT_MESSAGE_CONTENT, { messageId: `text/${toolCallId}`, delta: text.slice(2) }),
    event(E.TEXT_MESSAGE_END, { messageId: `text/${toolCallId}` }),
  ];
}

export function turnEvents(turn) {
  return frame("run-1", segments(turn));
}

export function parallelEvents({ turns, completion }) {
  const start = ["a", "b"].map((subagentRunId) => ({
    type: E.SUBAGENT_STARTED,
    subagentRunId,
    name: turns[subagentRunId].call.args.title,
  }));
  const finish = completion.flatMap((subagentRunId) => [
    ...segments(turns[subagentRunId], subagentRunId),
    { type: E.SUBAGENT_FINISHED, subagentRunId, outcome: { type: "success" } },
  ]);
  return frame("branches", [...start, ...finish]);
}

export function interruptEvents(args) {
  return frame("approval", [], {
    type: "interrupt",
    interrupts: [{ id: "preview-1", reason: "approval", message: args.title }],
  });
}

export function cancelEvents(observed) {
  assert.equal(observed.stored, "canceled");
  assert.deepEqual(observed.effects, []);
  return frame("cancel", [], { type: "cancelled" });
}

export async function decode(events) {
  const sse = events.map((e) => encoder.encode(EventSchema.parse(e))).join("");
  const bytes = new TextEncoder().encode(sse);
  const agent = new HttpAgent({
    url: "https://fixture.invalid/agent",
    threadId,
    fetch: async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            for (let i = 0; i < bytes.length; i += 13) controller.enqueue(bytes.slice(i, i + 13));
            controller.close();
          },
        }),
        { headers: { "Content-Type": "text/event-stream" } },
      ),
  });
  const seen = [];
  await agent.runAgent(
    { runId: events[0].runId },
    {
      onEvent({ event }) {
        seen.push(event);
      },
    },
  );
  return { seen, messages: agent.messages, sse };
}

// 在增量进入可见状态前核对自定义元数据。出现缺口后整批丢弃。
export function replay(events, runId) {
  const seen = new Map();
  const accepted = [];
  for (const event of events) {
    const m = event.metadata;
    if (m?.scope !== threadId || m.runId !== runId) return { read: "scope" };
    if (seen.has(m.eventId)) {
      if (JSON.stringify(event) !== seen.get(m.eventId)) return { read: "conflict" };
      continue;
    }
    if (String(accepted.length + 1) !== m.seq) return { read: "gap" };
    if (accepted.at(-1)?.type === E.RUN_FINISHED) return { read: "closed" };
    seen.set(m.eventId, JSON.stringify(event));
    accepted.push(event);
  }
  if (accepted.at(-1)?.type !== E.RUN_FINISHED) return { read: "incomplete" };
  return { accepted };
}

const textOf = (messages) =>
  messages
    .filter((x) => x.role === "assistant" && x.content)
    .map((x) => x.content)
    .join("");

export async function protocolObservations(turn) {
  const clean = turnEvents(turn);
  const first = clean.findIndex((e) => e.type === E.TEXT_MESSAGE_CONTENT);
  const duplicate = clean.toSpliced(first, 0, clean[first]);
  const reversed = clean.toSpliced(first, 2, clean[first + 1], clean[first]);
  const missing = clean.toSpliced(first, 1);
  const conflict = clean.toSpliced(first + 1, 0, { ...clean[first], delta: "冲突" });
  const mixed = structuredClone(clean);
  mixed[first].metadata.scope = "other";
  const raw = await decode(clean);
  assert.equal(textOf(raw.messages), turn.text);
  const rawDup = await decode(duplicate);
  const rawReversed = await decode(reversed);
  const duplicateDeltaText = textOf(rawDup.messages);
  const outOfOrderText = textOf(rawReversed.messages);
  assert.equal(duplicateDeltaText, "周报周报已存档");
  assert.equal(outOfOrderText, "已存档周报");
  const deduped = replay(rawDup.seen, "run-1");
  assert.deepEqual(deduped.accepted, raw.seen);
  const repaired = await decode(deduped.accepted);
  assert.equal(textOf(repaired.messages), turn.text);
  const closed = [
    ...clean,
    {
      ...clean[first],
      metadata: { ...clean[first].metadata, seq: String(clean.length + 1), eventId: "late" },
    },
  ];
  const controls = {};
  for (const [name, events] of Object.entries({
    reversed,
    missing,
    conflict,
    mixed,
    closed,
    cut: clean.slice(0, -1),
  })) {
    controls[name] = replay(events, "run-1").read;
  }
  assert.deepEqual(controls, {
    reversed: "gap",
    missing: "gap",
    conflict: "conflict",
    mixed: "scope",
    closed: "closed",
    cut: "incomplete",
  });
  assert.equal(raw.sse.includes(turn.call.args.actionId), false);
  return {
    bytesPerChunk: 13,
    clean: raw.seen,
    messages: raw.messages,
    duplicateDeltaText,
    outOfOrderText,
    replayedSeq: rawDup.seen.map((e) => e.metadata.seq),
    reorderedSeq: rawReversed.seen.map((e) => e.metadata.seq),
    repairedText: textOf(repaired.messages),
    controls,
  };
}
