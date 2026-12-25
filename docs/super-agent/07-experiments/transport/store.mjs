import { HttpAgent } from "@ag-ui/client";
import { filter, tap } from "rxjs";

export const trace = { accepted: [], violations: [], reads: [], errors: [] };
window.probe = trace;

export function connect(view, recover) {
  const agent = new HttpAgent({
    url: `${location.origin}/run`,
    threadId: "thread",
    initialState: view.state,
  });
  agent.subscribe({
    onEvent({ event }) {
      trace.accepted.push([event.type, event.metadata?.seq]);
    },
  });
  if (location.search === "?official") return agent;
  // 先核对服务端游标，再让 SDK 的文本累加器消费增量。
  agent.use((input, next) => {
    const seen = new Map();
    let closed = false;
    let fault;
    function accept(event) {
      if (fault) return false;
      const m = event.metadata;
      if (m?.scope !== input.threadId || m.runId !== input.runId || !m.eventId) fault = "scope";
      else if (seen.has(m.eventId)) {
        if (seen.get(m.eventId) === JSON.stringify(event)) {
          trace.violations.push("duplicate");
          return false;
        }
        fault = "conflict";
      } else if (closed) fault = "closed";
      else if (m.seq !== String(seen.size + 1)) fault = "gap";
      if (fault) return false;
      seen.set(m.eventId, JSON.stringify(event));
      closed = event.type === "RUN_FINISHED" || event.type === "RUN_ERROR";
      return true;
    }
    return next.run(input).pipe(
      filter(accept),
      tap({
        complete() {
          if (!closed || fault) {
            trace.violations.push(fault ?? "incomplete");
            void recover("damaged");
          }
        },
        error() {
          trace.violations.push("disconnected");
        },
      }),
    );
  });
  return agent;
}

function attachment(file) {
  return {
    id: file.id,
    type: "document",
    name: file.name,
    contentType: "text/csv",
    status: { type: "complete" },
    content: [
      { type: "file", data: file.id, sourceType: "id", mimeType: "text/csv", filename: file.name },
    ],
  };
}

export const attachments = {
  accept: "text/csv",
  async add({ file }) {
    return {
      id: "local",
      type: "document",
      name: file.name,
      file,
      contentType: file.type,
      status: { type: "requires-action", reason: "composer-send" },
    };
  },
  async send({ file }, options) {
    const response = await fetch("/files", {
      method: "POST",
      body: file,
      headers: { "X-Filename": encodeURIComponent(file.name) },
      signal: options?.signal,
    });
    if (!response.ok) throw new Error("upload");
    return attachment(await response.json());
  },
  async remove() {},
};

export function restore(turns) {
  return turns.flatMap((t, i) => {
    const user = {
      id: `user-${i}`,
      role: "user",
      content: t.question,
      attachments: t.file ? [attachment(t.file)] : [],
    };
    const assistant = { id: `reply-${i}`, role: "assistant", content: [] };
    if (t.pending) {
      assistant.metadata = { custom: { agui: { interrupts: [t.pending] } } };
      assistant.status = { type: "requires-action", reason: "interrupt" };
    }
    if (t.call) {
      assistant.content.push({
        type: "tool-call",
        toolName: t.call.name,
        toolCallId: t.call.id,
        args: { title: t.call.title },
        result: t.result && { receipt: t.result.receipt, rows: t.result.rows },
      });
    }
    if (t.result)
      assistant.content.push({
        type: "data",
        name: "evidence",
        data: { rows: t.result.rows, title: "intervals.txt" },
      });
    if (t.text) assistant.content.push({ type: "text", text: t.text });
    if (t.error) assistant.status = { type: "incomplete", reason: "error", error: t.error };
    return [user, assistant];
  });
}
