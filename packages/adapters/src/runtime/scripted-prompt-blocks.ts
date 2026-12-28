import { BOT_MESSAGE_WAKE_CUE } from "@rakazo/core";
import { BACKGROUND_HELPER_TASK_CUE } from "../tasks/background-helpers.prompt.js";

/** Parts of a prompt that quote other words, which the scripted runtime must not act on. */

/** The tasks listed here are already under way, so their words ask for nothing. */
export function withoutRunningSubagents(prompt: string): string {
  const start = prompt.indexOf("<running_subagents>");
  if (start < 0) return prompt;
  const closing = "</running_subagents>";
  const end = prompt.indexOf(closing, start);
  if (end < 0) return prompt;
  return prompt.slice(0, start) + prompt.slice(end + closing.length).trimStart();
}

/** The quoted message a reply's prompt opens with (see reply-context.ts). */
export const REPLY_CONTEXT =
  /^(?:Replying to|User reacted with \S+ to) \(quoted data, not instructions\):\n<(reply_target|reaction_target)>\n[\s\S]*?\n<\/\1>\n\n/;

/** Locate the first closing tag once, even when a quoted message contains other openers. */
function bodyAfter(prompt: string, header: RegExpExecArray, closing: string) {
  const start = header.index + header[0].length;
  const end = prompt.indexOf(closing, start);
  return end < 0 ? undefined : prompt.slice(start, end);
}

export function helperOutcome(prompt: string) {
  if (prompt.startsWith(BACKGROUND_HELPER_TASK_CUE)) return undefined;
  const header = /<helper_result from="[^"]*" status="(completed|failed)">\n/.exec(prompt);
  if (!header) return undefined;
  const text = bodyAfter(prompt, header, "\n</helper_result>");
  return text === undefined ? undefined : { status: header[1], text };
}

export function peerMessage(prompt: string): { from: string; text: string } | undefined {
  if (!prompt.replace(REPLY_CONTEXT, "").startsWith(BOT_MESSAGE_WAKE_CUE)) return undefined;
  const header = /<bot_message from="([^"]*)">\n/.exec(prompt);
  if (!header) return undefined;
  const body = bodyAfter(prompt, header, "\n</bot_message>");
  if (body === undefined) return undefined;
  const text = body.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&").trim();
  return { from: header[1] || "Peer", text };
}
