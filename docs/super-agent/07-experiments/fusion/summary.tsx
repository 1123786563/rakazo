import { EventSchema } from "@ag-ui/core/schemas";
import type { ThreadMessageLike } from "@assistant-ui/react";
import {
  AssistantRuntimeProvider,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
} from "@assistant-ui/react";
import { Text } from "@astryxdesign/core/Text";
import { setupI18n } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import "./tailwind.css";

const content = msg`三份资料都已核对。甲改进了离线访问，乙增加了导出功能，丙调整了共享权限。`;
const i18n = setupI18n({
  locale: "zh",
  messages: {
    zh: {
      [content.id]: "三份资料都已核对。甲改进了离线访问，乙增加了导出功能，丙调整了共享权限。",
    },
  },
});
const frame = EventSchema.parse({
  type: "TEXT_MESSAGE_CONTENT",
  messageId: "summary-v1",
  delta: i18n._(content),
});
if (frame.type !== "TEXT_MESSAGE_CONTENT") throw new Error("missing summary");
const messages: ThreadMessageLike[] = [
  { id: frame.messageId, role: "assistant", content: frame.delta },
];
function TextPart({ text }: { text: string }) {
  return (
    <div className="min-w-[0px]" data-origin="assistant-ui">
      <Text>{text}</Text>
    </div>
  );
}
function Message() {
  return (
    <MessagePrimitive.Root>
      <MessagePrimitive.Parts components={{ Text: TextPart }} />
    </MessagePrimitive.Root>
  );
}
const convertMessage = (message: ThreadMessageLike) => message;
export function Summary() {
  const runtime = useExternalStoreRuntime({
    messages,
    convertMessage,
    isRunning: false,
    onNew: async () => {
      throw new Error("read-only");
    },
  });
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Messages components={{ AssistantMessage: Message }} />
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}
