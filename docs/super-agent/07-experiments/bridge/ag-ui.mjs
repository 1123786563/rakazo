import assert from "node:assert/strict";
import { HttpAgent } from "@ag-ui/client";
import { EventType } from "@ag-ui/core";
import { EventSchema } from "@ag-ui/core/schemas";
import { EventEncoder } from "@ag-ui/encoder";

const textMessageId = "assistant-1";
const toolCallId = "tool-1";
const threadId = "thread-1";
const runId = "run-1";
const events = [
  { type: EventType.RUN_STARTED, threadId, runId },
  { type: EventType.TEXT_MESSAGE_START, messageId: textMessageId, role: "assistant" },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: textMessageId, delta: "更新" },
  { type: EventType.TEXT_MESSAGE_CONTENT, messageId: textMessageId, delta: "完成" },
  { type: EventType.TEXT_MESSAGE_END, messageId: textMessageId },
  { type: EventType.TOOL_CALL_START, toolCallId, toolCallName: "record_effect" },
  { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: '{"actionId":"fixture-action"}' },
  { type: EventType.TOOL_CALL_END, toolCallId },
  {
    type: EventType.TOOL_CALL_RESULT,
    messageId: "tool-result-1",
    toolCallId,
    content: '{"receipt":"effect-1"}',
    role: "tool",
  },
  { type: EventType.RUN_FINISHED, threadId, runId },
];

function streamEvents(order) {
  const encoder = new EventEncoder();
  const bytes = new TextEncoder().encode(
    order.map((index) => encoder.encode(EventSchema.parse(events[index]))).join(""),
  );
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 13) {
          controller.enqueue(bytes.slice(offset, offset + 13));
        }
        controller.close();
      },
    }),
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

async function parse(order) {
  const agent = new HttpAgent({
    url: "https://fixture.invalid/agent",
    threadId,
    fetch: async () => streamEvents(order),
  });
  const seen = [];
  await agent.runAgent({ runId }, {
    onEvent({ event }) {
      seen.push(event.type);
    },
  });
  return {
    eventTypes: seen,
    text: agent.messages.find(({ id }) => id === textMessageId)?.content,
    toolCalls: agent.messages.flatMap(({ toolCalls }) => toolCalls ?? []),
    toolResult: agent.messages.find(({ role }) => role === "tool")?.content,
  };
}

export async function protocolObservations() {
  const order = events.map((_, index) => index);
  const clean = await parse(order);
  assert.equal(clean.text, "更新完成");
  assert.equal(clean.toolResult, '{"receipt":"effect-1"}');
  assert.equal(clean.toolCalls[0]?.id, toolCallId);

  const replayed = await parse([0, 1, 2, 2, ...order.slice(3)]);
  assert.equal(replayed.text, "更新更新完成");

  const outOfOrder = await parse([0, 1, 3, 2, ...order.slice(4)]);
  assert.equal(outOfOrder.text, "完成更新");

  return { clean, duplicateDeltaText: replayed.text, outOfOrderText: outOfOrder.text };
}
