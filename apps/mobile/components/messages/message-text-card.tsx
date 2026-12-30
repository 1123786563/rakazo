import { ph } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { UserMarkdownContext } from "@rakazo/chat-ui/user-markdown";
import type { ComponentProps, ReactNode } from "react";
import { useContext } from "react";
import { Pressable, View } from "react-native";
import type { MobileMessage } from "../../lib/api/mobile-types";
import { blockText } from "../../lib/api/mobile-types";
import { mobileTokens } from "../../lib/appearance/appearance";
import {
  mentionedBots,
  textWithMentions,
  UserMentionsContext,
} from "../../lib/messages/message-mentions";
import { selectableTextFromMarkdown } from "../../lib/messages/selectable-text";
import type { UserBubble } from "../../lib/messages/user-bubble";
import { withUserBubble } from "../../lib/messages/user-bubble";
import { useResolvedAppearance } from "../../lib/native/native";
import type { MessageActionProps } from "../thread/message-bubble";
import { MessageCaption } from "./message-caption";
import { SpeakerLabel } from "./speaker-label";

const OPEN_BOT_ACTION = "open-bot:";

export function MessageTextCard({
  quoteLines,
  message,
  outgoing,
  speaker,
  tint,
  actionProps,
  surfaceGestures = false,
  userBubble,
}: {
  quoteLines?: ReactNode;
  message: MobileMessage;
  outgoing: boolean;
  speaker?: ComponentProps<typeof SpeakerLabel>;
  /** The bubble color of someone else in a shared chat. */
  tint?: string;
  actionProps: MessageActionProps;
  surfaceGestures?: boolean;
  userBubble?: UserBubble;
}) {
  const colorScheme = useResolvedAppearance();
  const tokens = withUserBubble(mobileTokens(), userBubble);
  const contentText = blockText(message);
  const { t } = useLingui();
  const markdown = useContext(UserMarkdownContext);
  const userMentions = useContext(UserMentionsContext);
  if (!contentText && !quoteLines) return null;
  // Offer mentioned bots alongside message actions on the element that reads the caption.
  const bots =
    message.role === "user" && userMentions
      ? mentionedBots(
          textWithMentions(contentText, userMentions.targets, markdown?.parts(contentText)),
        )
      : [];
  const accessibilityActions = bots.length
    ? [
        ...(actionProps.accessibilityActions ?? []),
        ...bots.map((bot) => ({
          name: `${OPEN_BOT_ACTION}${bot.id}`,
          label: t`Open ${ph({ name: bot.name })}`,
        })),
      ]
    : actionProps.accessibilityActions;
  const actions: MessageActionProps = {
    accessibilityActions,
    onAccessibilityAction: (event) => {
      const actionName = event.nativeEvent.actionName;
      const bot = bots.find((candidate) => `${OPEN_BOT_ACTION}${candidate.id}` === actionName);
      if (bot) userMentions?.onOpenBot(bot.id, bot.name);
      else actionProps.onAccessibilityAction?.(event);
    },
  };
  const caption = contentText ? (
    <MessageCaption
      role={message.role}
      received={!outgoing}
      text={contentText}
      tokens={tokens}
      colorScheme={colorScheme}
      streaming={message.id.startsWith("progress:")}
    />
  ) : null;
  // Keep the quote buttons independently focusable. Each also carries the message actions.
  const Surface = surfaceGestures ? View : Pressable;
  // Native Markdown doesn't expose its text to the accessible parent on iOS.
  const replyLabel =
    message.role === "bot"
      ? [speaker?.name, selectableTextFromMarkdown(contentText)].filter(Boolean).join(". ")
      : undefined;
  return (
    <Surface
      {...(quoteLines ? {} : actions)}
      accessible={!quoteLines}
      accessibilityLabel={quoteLines ? undefined : replyLabel}
      onLongPress={surfaceGestures ? undefined : actionProps.onLongPress}
      style={{
        flexShrink: 1,
        minWidth: 0,
        maxWidth: "100%",
        backgroundColor: outgoing ? tokens.chatUser : (tint ?? tokens.muted),
        paddingHorizontal: 14,
        paddingVertical: 9,
        borderRadius: 20,
      }}
    >
      {speaker ? <SpeakerLabel {...speaker} /> : null}
      {quoteLines}
      {quoteLines && caption ? (
        <View accessible accessibilityLabel={replyLabel} {...actions}>
          {caption}
        </View>
      ) : (
        caption
      )}
    </Surface>
  );
}
