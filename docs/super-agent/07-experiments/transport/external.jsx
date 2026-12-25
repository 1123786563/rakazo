import { AssistantRuntimeProvider, useExternalStoreRuntime } from "@assistant-ui/react";
import { useState } from "react";
import { attachments, restore, trace } from "./store.mjs";

function userInput(message) {
  const content = [
    ...message.content,
    ...message.attachments.map((file) => ({
      type: "document",
      source: { type: "file", value: file.id, mimeType: file.contentType },
      metadata: { filename: file.name },
    })),
  ];
  return { role: "user", id: message.id, content };
}

// 此实验每次运行只产生一个根答复。子运行的同名调用需再按分支分组。
function apply(reply, e) {
  const parts = reply.content;
  switch (e.type) {
    case "TOOL_CALL_START":
      parts.push({
        type: "tool-call",
        toolCallId: e.toolCallId,
        toolName: e.toolCallName,
        argsText: "",
      });
      break;
    case "TOOL_CALL_ARGS":
      parts.find((p) => p.toolCallId === e.toolCallId).argsText += e.delta;
      break;
    case "TOOL_CALL_END": {
      const tool = parts.find((p) => p.toolCallId === e.toolCallId);
      tool.args = JSON.parse(tool.argsText);
      break;
    }
    case "TOOL_CALL_RESULT":
      parts.find((p) => p.toolCallId === e.toolCallId).result = JSON.parse(e.content);
      break;
    case "CUSTOM":
      parts.push({ type: "data", name: e.name, data: e.value });
      break;
    case "TEXT_MESSAGE_START":
      parts.push({ type: "text", text: "" });
      break;
    case "TEXT_MESSAGE_CONTENT":
      parts.at(-1).text += e.delta;
      break;
    case "RUN_FINISHED":
      reply.status =
        e.outcome?.type === "interrupt"
          ? { type: "requires-action", reason: "interrupt" }
          : { type: "complete", reason: "stop" };
      break;
    case "RUN_ERROR":
      reply.status = { type: "incomplete", reason: "error", error: e.code };
      break;
  }
}
const convertMessage = (m) => m;

export function Candidate({ agent, view, children }) {
  const [messages, setMessages] = useState(() => restore(view.turns));
  const [pending, setPending] = useState(view.turns.at(-1)?.pending);
  const [state, setState] = useState(view.state);
  const [busy, setBusy] = useState(false);
  async function run(user, resume) {
    setBusy(true);
    setPending(undefined);
    const prefix = user ? [...messages, user] : messages.slice(0, -1);
    const reply = {
      id: `answer-${prefix.length}`,
      role: "assistant",
      content: [],
      status: { type: "running" },
    };
    agent.messages = user ? [...agent.messages, userInput(user)] : [];
    const show = () => setMessages([...prefix, structuredClone(reply)]);
    try {
      await agent.runAgent(
        { resume },
        {
          onEvent({ event }) {
            apply(reply, event);
            if (event.outcome?.type === "interrupt") setPending(event.outcome.interrupts[0]);
            show();
          },
          onStateChanged({ state }) {
            setState(structuredClone(state));
          },
        },
      );
    } catch (error) {
      trace.errors.push(error.name);
      reply.status = { type: "incomplete", reason: "error", error: "stream" };
      show();
    } finally {
      setBusy(false);
    }
  }
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isRunning: busy,
    adapters: { attachments },
    onNew: (message) => run({ ...message, id: `user-${messages.length}` }),
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      {children({ runtime, state, pending, submit: (responses) => run(undefined, responses) })}
    </AssistantRuntimeProvider>
  );
}
