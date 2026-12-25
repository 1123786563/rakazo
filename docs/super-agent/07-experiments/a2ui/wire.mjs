import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { layout } from "../../05-contracts/surface.ts";
import { activity } from "./profile.mjs";

export function load() {
  const samples = JSON.parse(readFileSync(new URL("model.json", import.meta.url))).samples;
  const sections = layout(samples[0].output.text);
  assert.deepEqual(sections, ["progress", "sources", "format"]);
  const sources = JSON.parse(
    readFileSync(new URL("../assistant/sources.json", import.meta.url)),
  ).map(({ company, update }) => `${company}公司　${update}`);
  const target = {
    threadId: "thread",
    runId: "run1",
    messageId: "owner1",
    surfaceId: "surface1",
    scope: "audience1",
    profile: "rk-report-1",
    revision: 1,
  };
  const start = {
    target,
    sources: sources.slice(0, 1),
    total: 3,
    visible: true,
    ordinaryQuestion: false,
  };
  const next = {
    ...start,
    target: { ...target, revision: 2 },
    sources: sources.slice(0, 2),
    ordinaryQuestion: true,
  };
  return { start, next, sections };
}

export function dependency(dir) {
  const req = createRequire(resolve(dir, "package.json"));
  return (name) => import(pathToFileURL(req.resolve(name)));
}

export async function stream(dir, start, next, sections) {
  const lib = dependency(dir);
  const { HttpAgent } = await lib("@ag-ui/client");
  const { EventSchema } = await lib("@ag-ui/core/schemas");
  const { EventEncoder } = await lib("@ag-ui/encoder");
  const { threadId, runId, messageId } = start.target;
  const events = [
    { type: "RUN_STARTED", threadId, runId },
    { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId, delta: "正在核对资料" },
    { type: "TEXT_MESSAGE_END", messageId },
    activity(start, sections),
    activity(next, sections, true),
    {
      type: "RUN_FINISHED",
      threadId,
      runId,
      outcome: {
        type: "interrupt",
        interrupts: [{ id: "question", reason: "input", message: "选择报告格式" }],
      },
    },
  ];
  const encoder = new EventEncoder();
  const encoded = events.map((e) => encoder.encode(EventSchema.parse(e))).join("");
  const bytes = new TextEncoder().encode(encoded);
  const frames = [];
  const client = new HttpAgent({
    url: "https://fixture.invalid/stream",
    threadId,
    fetch: async () =>
      new Response(
        new ReadableStream({
          start(ctrl) {
            for (let i = 0; i < bytes.length; i += 13) ctrl.enqueue(bytes.slice(i, i + 13));
            ctrl.close();
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      ),
  });
  await client.runAgent({ runId }, { onEvent: ({ event }) => frames.push(event) });
  assert.deepEqual(frames, events);
  const activities = frames.filter((e) => e.activityType);
  const messages = client.messages;
  assert.equal(messages.filter((m) => m.role === "activity").length, 1);
  assert.deepEqual(
    messages.find((m) => m.role === "activity").content.a2ui_operations,
    activities[1].patch[0].value,
  );
  return { activities, messages, frames, bytes: bytes.length };
}
