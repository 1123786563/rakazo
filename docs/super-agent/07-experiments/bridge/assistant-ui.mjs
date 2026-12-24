import assert from "node:assert/strict";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
const { JSDOM } = await import("jsdom");
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { protocolObservations } from "./ag-ui.mjs";

const dom = new JSDOM('<main id="device-a"></main><main id="device-b"></main>');
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function ToolCard({ toolName, result }) {
  return h("aside", { "aria-label": toolName }, result?.receipt ?? "等待批准");
}

function AssistantMessage() {
  return h(
    MessagePrimitive.Root,
    null,
    h(MessagePrimitive.Parts, { components: { tools: { Fallback: ToolCard } } }),
  );
}

const convertMessage = (message) => message;

function Thread({ snapshot }) {
  const runtime = useExternalStoreRuntime({
    messages: snapshot.messages,
    convertMessage,
    isRunning: false,
    onNew: async () => {
      throw new Error("Use the authorized product command");
    },
  });
  return h(
    AssistantRuntimeProvider,
    { runtime },
    h(
      ThreadPrimitive.Root,
      null,
      h(ThreadPrimitive.Messages, { components: { AssistantMessage } }),
    ),
  );
}

function createDevice(id) {
  const mount = document.getElementById(id);
  const root = createRoot(mount);
  let version = 0;
  async function readAuthorized() {
    const read = readAs(id);
    if (read.status === 403) {
      await act(() => root.render(null));
      version = 0;
    } else if (read.value.version > version) {
      await act(() => root.render(h(Thread, { snapshot: read.value })));
      version = read.value.version;
    }
    return read.status;
  }
  return {
    readAuthorized,
    receiveSignal(signal) {
      if (signal.topic === "goal.changed") return readAuthorized();
    },
    view() {
      return {
        version,
        text: mount.textContent,
        toolCards: [...mount.querySelectorAll("aside")].map((card) => card.textContent),
      };
    },
    async close() {
      await act(() => root.unmount());
    },
  };
}

const permissions = new Set(["device-a", "device-b"]);
const reads = [];
let stored;

function readAs(device) {
  const status = permissions.has(device) ? 200 : 403;
  reads.push({ device, status });
  if (status === 403) return { status };
  return { status, value: structuredClone(stored) };
}

function commit(version, text, toolCall, result) {
  stored = {
    version,
    messages: [
      {
        id: "assistant-1",
        role: "assistant",
        content: [
          { type: "text", text },
          {
            type: "tool-call",
            toolCallId: toolCall.id,
            toolName: toolCall.function.name,
            args: JSON.parse(toolCall.function.arguments),
            ...(result ? { result } : {}),
          },
        ],
      },
    ],
  };
  return { topic: "goal.changed" };
}

const protocol = await protocolObservations();
const a = createDevice("device-a");
const b = createDevice("device-b");
try {
  const toolCall = protocol.clean.toolCalls[0];
  commit(1, "请批准更新", toolCall);
  await a.readAuthorized();
  await b.readAuthorized();
  const approvalView = a.view();
  assert.deepEqual(approvalView.toolCards, ["等待批准"]);

  const signal = commit(2, protocol.clean.text, toolCall, JSON.parse(protocol.clean.toolResult));
  assert.deepEqual(Object.keys(signal), ["topic"]);
  await a.receiveSignal(signal);
  const beforeReconnect = b.view();
  assert.equal(beforeReconnect.version, 1);
  await b.readAuthorized();
  const afterReconnect = b.view();
  assert.deepEqual(afterReconnect, a.view());
  assert.equal(afterReconnect.text, "更新完成effect-1");
  assert.deepEqual(afterReconnect.toolCards, ["effect-1"]);

  await a.receiveSignal(signal);
  assert.deepEqual(a.view(), afterReconnect);

  permissions.delete("device-b");
  assert.equal(await b.receiveSignal(signal), 403);
  assert.deepEqual(b.view(), { version: 0, text: "", toolCards: [] });

  console.log(JSON.stringify({
    experiments: ["EXP-03", "EXP-07"],
    protocol,
    approvalView,
    signal,
    beforeReconnect,
    afterReconnect,
    duplicateSignalView: a.view(),
    revokedView: b.view(),
    authorizedReads: reads,
  }, null, 2));
} finally {
  await a.close();
  await b.close();
  dom.window.close();
}
