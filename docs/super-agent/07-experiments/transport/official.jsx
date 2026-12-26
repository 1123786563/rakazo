import { AssistantRuntimeProvider, ExportedMessageRepository } from "@assistant-ui/react";
import {
  useAgUiInterrupts,
  useAgUiRuntime,
  useAgUiState,
  useAgUiSubmitInterruptResponses,
} from "@assistant-ui/react-ag-ui";
import { useMemo } from "react";
import { attachments, restore, trace } from "./store.mjs";

function Content({ runtime, children }) {
  const interrupts = useAgUiInterrupts();
  const submit = useAgUiSubmitInterruptResponses();
  const state = useAgUiState();
  return children({ runtime, state, pending: interrupts[0], submit });
}

export function Candidate({ agent, view, children }) {
  const history = useMemo(
    () => ({
      async load() {
        return { ...ExportedMessageRepository.fromArray(restore(view.turns)), state: view.state };
      },
      async append() {},
    }),
    [view],
  );
  const runtime = useAgUiRuntime({
    agent,
    adapters: { history, attachments },
    resumeTranscript: "appended",
    onError: (error) => trace.errors.push(error.name),
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Content runtime={runtime}>{children}</Content>
    </AssistantRuntimeProvider>
  );
}
