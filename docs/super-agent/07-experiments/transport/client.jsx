import { MessagePrimitive, ThreadPrimitive, useAuiState } from "@assistant-ui/react";
import { useEffect, useMemo } from "react";
import { createRoot } from "react-dom/client";
import { Candidate } from "#candidate";
import { connect, trace } from "./store.mjs";

const parts = {
  Text: ({ text }) => <span data-text="">{text}</span>,
  tools: {
    Fallback({ args, result, toolCallId }) {
      return (
        <aside data-tool={toolCallId} data-receipt={result?.receipt}>
          {args?.title}
          {result ? " 已读取" : " 读取中"}
        </aside>
      );
    },
  },
  data: {
    by_name: {
      evidence: ({ data }) => (
        <div>
          <a data-evidence="" href="/report" download={data.title}>
            {data.title}
          </a>
        </div>
      ),
    },
  },
};

function Message() {
  const { role, status, attachments } = useAuiState((s) => s.message);
  return (
    <MessagePrimitive.Root data-role={role} data-status={status?.type}>
      <MessagePrimitive.Parts components={parts} />
      {attachments?.map((a) => (
        <div key={a.id} data-file="">
          {a.name}
        </div>
      ))}
      {status?.type === "incomplete" && <strong role="alert">未完成</strong>}
    </MessagePrimitive.Root>
  );
}

function Thread({ runtime, state, pending, submit }) {
  const busy = useAuiState((s) => s.thread.isRunning || s.thread.isLoading);
  useEffect(() => {
    window.send = async (text, csv) => {
      const composer = runtime.thread.composer;
      if (csv) await composer.addAttachment(new File([csv], "dates.csv", { type: "text/csv" }));
      composer.setText(text);
      composer.send();
    };
  }, [runtime]);
  return (
    <ThreadPrimitive.Root data-busy={String(busy)}>
      <ThreadPrimitive.Messages components={{ UserMessage: Message, AssistantMessage: Message }} />
      {pending && (
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            submit([
              {
                interruptId: pending.id,
                status: "resolved",
                payload: { approved: true, version: pending.metadata.version },
              },
            ]).catch((error) => trace.errors.push(`submit:${error.name}`))
          }
        >
          {pending.message}
        </button>
      )}
      <output data-checked={state?.checked}>
        {state?.checked > 0 && `已核对 ${state.checked} 行`}
      </output>
    </ThreadPrimitive.Root>
  );
}

const root = createRoot(document.querySelector("main"));
let generation = 0;
async function load(reason) {
  const epoch = ++generation;
  const response = await fetch("/history");
  if (!response.ok) throw new Error("unavailable");
  const view = await response.json();
  if (epoch !== generation) return;
  trace.reads.push({ reason, revision: view.revision });
  root.render(<Session key={epoch} view={view} />);
}

function Session({ view }) {
  const agent = useMemo(() => connect(view, load), [view]);
  return (
    <Candidate agent={agent} view={view}>
      {(props) => <Thread {...props} />}
    </Candidate>
  );
}
window.addEventListener("online", () => load("online"));
void load("mount");
