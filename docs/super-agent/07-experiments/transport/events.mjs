import assert from "node:assert/strict";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { EventType as E } from "@ag-ui/core";
import { EventSchema } from "@ag-ui/core/schemas";

// 只有这些事实进入实验日志。序号按投影片段递增，和事实修订号分开。
const durable = new Set([
  "asked",
  "paused",
  "approved",
  "called",
  "returned",
  "answered",
  "failed",
]);
export function journal(path) {
  writeFileSync(path, "", { flag: "wx" });
  const read = () => readFileSync(path, "utf8").split("\n").filter(Boolean).map(JSON.parse);
  return {
    read,
    record(event) {
      if (durable.has(event.kind)) appendFileSync(path, `${JSON.stringify(event)}\n`);
      return String(9007199254740992n + BigInt(read().length));
    },
    snapshot() {
      const turns = [];
      const records = read();
      for (const event of records) {
        const turn = turns.at(-1);
        switch (event.kind) {
          case "asked":
            turns.push({ question: event.text, file: event.file });
            break;
          case "paused":
            turn.pending = event.wait;
            break;
          case "approved":
            delete turn.pending;
            break;
          case "called":
            turn.call = { id: event.id, name: event.name, title: event.title };
            break;
          case "returned":
            assert.equal(turn.call.id, event.id);
            turn.result = event.result;
            break;
          case "answered":
          case "failed":
            turn.text = event.text;
            turn.error = event.code;
            break;
        }
      }
      return {
        turns,
        revision: String(9007199254740992n + BigInt(records.length)),
        state: { checked: turns.at(-1)?.result?.rows ?? 0 },
      };
    },
  };
}

function project(event, runId, key) {
  const messageId = `${key}/text`;
  const toolCallId = event.id;
  switch (event.kind) {
    case "asked":
    case "approved":
      return [];
    case "started":
      return [
        { type: E.RUN_STARTED, threadId: "thread", runId },
        { type: E.STATE_SNAPSHOT, snapshot: { checked: 0 } },
      ];
    case "paused":
      return [
        {
          type: E.RUN_FINISHED,
          threadId: "thread",
          runId,
          outcome: { type: "interrupt", interrupts: [event.wait] },
        },
      ];
    case "called":
      return [
        {
          type: E.TOOL_CALL_START,
          toolCallId,
          toolCallName: event.name,
          parentMessageId: `${key}/tool`,
        },
        { type: E.TOOL_CALL_ARGS, toolCallId, delta: JSON.stringify({ title: event.title }) },
        { type: E.TOOL_CALL_END, toolCallId },
      ];
    case "returned":
      return [
        {
          type: E.TOOL_CALL_RESULT,
          toolCallId,
          messageId: `${key}/result`,
          role: "tool",
          content: JSON.stringify({ receipt: event.result.receipt, rows: event.result.rows }),
        },
        {
          type: E.CUSTOM,
          name: "evidence",
          value: { rows: event.result.rows, title: "intervals.txt" },
        },
        {
          type: E.STATE_DELTA,
          delta: [{ op: "replace", path: "/checked", value: event.result.rows }],
        },
      ];
    case "writing":
      return [{ type: E.TEXT_MESSAGE_START, messageId, role: "assistant" }];
    case "fragment":
      return [{ type: E.TEXT_MESSAGE_CONTENT, messageId, delta: event.text }];
    case "written":
      return [{ type: E.TEXT_MESSAGE_END, messageId }];
    case "answered":
      return [{ type: E.RUN_FINISHED, threadId: "thread", runId, outcome: { type: "success" } }];
    case "failed":
      return [{ type: E.RUN_ERROR, message: "日期核对失败", code: event.code }];
    default:
      throw new Error(event.kind);
  }
}

export function publisher(log, runId, key, trace, send) {
  let seq = 0;
  const domain = [];
  trace.domain.push(domain);
  return async (event) => {
    if (event.kind === "called" || event.kind === "returned")
      event = { ...event, id: `${key}/${event.id}` };
    const revision = log.record(event);
    const frames = project(event, runId, key);
    domain.push({ ...event, revision, frames: frames.length });
    for (const frame of frames) {
      const metadata = {
        scope: "thread",
        runId,
        revision,
        seq: String(++seq),
        eventId: `${key}/${seq}`,
      };
      await send(EventSchema.parse({ ...frame, metadata }));
    }
  };
}
