import assert from "node:assert/strict";
import { HttpAgent } from "@ag-ui/client";
import { EventType as E } from "@ag-ui/core";
import { EventSchema } from "@ag-ui/core/schemas";
import { EventEncoder } from "@ag-ui/encoder";
import { elapsed } from "./model.mjs";

// Only committed text is sent over the in-process SSE stream.
export function observer(t0) {
  const encoder = new EventEncoder();
  const bytes = new TextEncoder();
  const run = { threadId: "thread", runId: "test" };
  const messageId = "visible";
  const seen = [];
  let stream;
  const body = new ReadableStream({
    start(c) {
      stream = c;
    },
  });
  const agent = new HttpAgent({
    url: "https://fixture.invalid/agent",
    threadId: run.threadId,
    fetch: async () => new Response(body, { headers: { "Content-Type": "text/event-stream" } }),
  });
  const received = agent.runAgent(
    { runId: run.runId },
    {
      onEvent({ event }) {
        if (event.type === E.TEXT_MESSAGE_CONTENT)
          seen.push({ at: elapsed(t0), text: event.delta });
      },
    },
  );
  const emit = (event) => stream.enqueue(bytes.encode(encoder.encode(EventSchema.parse(event))));
  emit({ type: E.RUN_STARTED, ...run });
  emit({ type: E.TEXT_MESSAGE_START, messageId, role: "assistant" });
  return {
    publish(delta) {
      emit({ type: E.TEXT_MESSAGE_CONTENT, messageId, delta });
    },
    async end(state) {
      emit({ type: E.TEXT_MESSAGE_END, messageId });
      if (state === "partial" || state === "uncertain") emit({ type: E.RUN_ERROR, message: state });
      else
        emit({
          type: E.RUN_FINISHED,
          ...run,
          outcome: { type: state === "canceled" ? "cancelled" : "success" },
        });
      stream.close();
      await received;
      assert(seen.length > 0);
      return seen;
    },
  };
}
