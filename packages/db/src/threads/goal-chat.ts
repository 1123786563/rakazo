import type { ProductEvent, ThreadMessage } from "@rakazo/contracts";
import { MessageBlock } from "@rakazo/contracts";
import { replyMetadata } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsSystem, runAsSystemInTransaction } from "../database/row-security.js";

function isAsk(block: unknown): block is Extract<MessageBlock, { kind: "ask" }> {
  return !!block && typeof block === "object" && "kind" in block && block.kind === "ask";
}

// A reference outlives the original decision. Don't copy its destination or imply a current state.
const GOAL_QUOTE = "Goal approval";

// These ids come from visible messages or their saved replies. Never load the goal itself.
async function boundCards(db: Pick<Prisma.TransactionClient, "goalAction">, ids: string[]) {
  const rows = await db.goalAction.findMany({
    where: { waitMessageId: { in: [...new Set(ids)] } },
    select: { waitMessageId: true },
  });
  return new Set(rows.map((row) => row.waitMessageId));
}

export async function replyParentBlocks(
  tx: Prisma.TransactionClient,
  parent: { id: string; blocks: unknown },
) {
  const parsed = MessageBlock.array().safeParse(parent.blocks);
  if (!parsed.success) return;
  if (!parsed.data.some(isAsk)) return parsed.data;
  const bound = await runAsSystemInTransaction(tx, "keep goal titles out of new replies", () =>
    boundCards(tx, [parent.id]),
  );
  if (!bound.has(parent.id)) return parsed.data;
  return parsed.data.map(
    (block): MessageBlock =>
      block.kind === "ask"
        ? { kind: "ask", answerInGoal: true, text: GOAL_QUOTE, status: block.status }
        : block,
  );
}

type Reply = ReturnType<typeof replyMetadata>;

function parentIds(row: Reply) {
  const ids = row.replyQuotes?.map((item) => item.messageId) ?? [];
  if (row.replyToMessageId) ids.push(row.replyToMessageId);
  return ids;
}

function visibleReply(row: Reply, bound: ReadonlySet<string | null>) {
  const fields: Reply = {};
  if (row.replyToMessageId && bound.has(row.replyToMessageId)) {
    if (row.replyQuote) fields.replyQuote = GOAL_QUOTE;
    if (row.replyPreview) fields.replyPreview = { ...row.replyPreview, text: GOAL_QUOTE };
  }
  if (row.replyQuotes?.some((item) => bound.has(item.messageId))) {
    fields.replyQuotes = row.replyQuotes.map((item) =>
      bound.has(item.messageId) ? { ...item, quote: GOAL_QUOTE } : item,
    );
  }
  return fields;
}

function fallbackText(block: Extract<MessageBlock, { kind: "ask" }>) {
  if (block.status !== "answered") return "Review this request in Goals.";
  if (block.expired) return "This goal request expired.";
  if (block.answer === "allow") return "Approved in Goals";
  if (block.answer === "deny") return "Declined in Goals";
  return "This goal request is closed.";
}

// Never forward the frozen transport details or the ordinary chat actions. An older
// client can still show the fallback title. Preserve the status of this specific frame.
function notice(block: MessageBlock): MessageBlock {
  if (block.kind !== "ask") return block;
  const answered = block.status === "answered";
  return {
    kind: "ask",
    answerInGoal: true,
    text: fallbackText(block),
    status: answered ? "answered" : "pending",
    ...(answered && block.expired ? { expired: true } : {}),
    ...(answered && (block.answer === "allow" || block.answer === "deny")
      ? { answer: block.answer }
      : {}),
  };
}

// Search first selects only tenant-visible candidates. For pure asks, look up
// just the binding so a hidden card cannot consume a search result slot.
export async function withoutGoalCards<T extends { id: string; onlyAsks: boolean }>(
  prisma: PrismaClient,
  rows: T[],
) {
  const ids = rows.filter((row) => row.onlyAsks).map((row) => row.id);
  if (!ids.length) return rows;
  const bound = await runAsSystem("omit bound cards from chat search", () =>
    boundCards(prisma, ids),
  );
  return rows.filter((row) => !bound.has(row.id));
}

// Lists can include the last message of a chat even when the viewer can't read its goal.
// Look up only loaded asks on the current page, after decryption and before taking an excerpt.
export async function goalPreviewRows<T extends { id: string; blocks: unknown }>(
  client: PrismaClient | Prisma.TransactionClient,
  rows: T[],
): Promise<T[]> {
  const ids = rows.flatMap((row) =>
    Array.isArray(row.blocks) && row.blocks.some(isAsk) ? [row.id] : [],
  );
  if (!ids.length) return rows;
  const why = "keep goal details out of conversation previews";
  const read = () => boundCards(client, ids);
  const bound =
    "$transaction" in client
      ? await runAsSystem(why, read)
      : await runAsSystemInTransaction(client, why, read);
  return rows.map((row) =>
    bound.has(row.id) && Array.isArray(row.blocks)
      ? { ...row, blocks: row.blocks.map((block) => (isAsk(block) ? notice(block) : block)) }
      : row,
  );
}

export async function goalChatMessages(prisma: PrismaClient, messages: ThreadMessage[]) {
  const ids = messages.flatMap((row) => {
    const parents = parentIds(row);
    if (row.blocks.some(isAsk)) parents.push(row.id);
    return parents;
  });
  if (!ids.length) return messages;
  const bound = await runAsSystem("show only goal notices in chats and replies", () =>
    boundCards(prisma, ids),
  );
  if (!bound.size) return messages;
  return messages.map((row) => ({
    ...row,
    ...visibleReply(row, bound),
    blocks: bound.has(row.id) ? row.blocks.map(notice) : row.blocks,
  }));
}

export async function goalChatEvent(
  prisma: PrismaClient,
  event: ProductEvent,
): Promise<ProductEvent> {
  if (event.type !== "thread.message.created" && event.type !== "thread.message.updated")
    return event;
  const { messageId, blocks } = event.payload;
  const reply = replyMetadata(event.payload);
  const ids = parentIds(reply);
  if (typeof messageId === "string" && Array.isArray(blocks) && blocks.some(isAsk))
    ids.push(messageId);
  if (!ids.length) return event;
  const bound = await runAsSystem("show only goal notices in chat events and replies", () =>
    boundCards(prisma, ids),
  );
  if (!bound.size) return event;
  const payload: ProductEvent["payload"] = { ...event.payload, ...visibleReply(reply, bound) };
  if (typeof messageId === "string" && bound.has(messageId) && Array.isArray(blocks))
    payload.blocks = blocks.map((block) => (isAsk(block) ? notice(block) : block));
  return { ...event, payload };
}
