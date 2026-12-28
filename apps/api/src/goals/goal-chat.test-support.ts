import { randomUUID } from "node:crypto";
import type { RouterClient } from "@orpc/server";
import type { PrismaClient } from "@rakazo/db";
import { expect } from "vitest";
import type { createRouter } from "../router.js";

/** Simulate a quote saved before chat hid the destination, then read it through the public routes. */
export async function checkGoalReply(
  client: RouterClient<ReturnType<typeof createRouter>>,
  system: PrismaClient,
  input: { botId: string; threadId: string; seq: number; id: string; title: string },
) {
  const { botId, threadId, seq, id, title } = input;
  const row = await system.message.findFirstOrThrow({ where: { threadId, seq } });
  expect(row.replyToMessageId).toBe(id);
  expect(row.replyQuote).toBeTruthy();
  expect.soft(row.replyQuote).not.toContain(title);
  await system.message.update({ where: { id: row.id }, data: { replyQuote: title } });
  const page = await client.threads.messages({ botId, around: { messageId: row.id } });
  const reply = page.messages.find((item) => item.id === row.id);
  expect(reply?.replyPreview?.text).toBeTruthy();
  expect(reply?.replyQuote).toBe(reply?.replyPreview?.text);
  expect(JSON.stringify(reply)).not.toContain(title);

  const { userId, spaceId } = await system.bot.findUniqueOrThrow({ where: { id: botId } });
  const computer = await system.computer.create({
    data: {
      userId,
      spaceId,
      scope: "dedicated",
      scopeKey: randomUUID(),
      homeKey: randomUUID(),
      kind: "fake",
    },
  });
  await system.bot.update({
    where: { id: botId },
    data: { computerId: computer.id, instructions: "" },
  });
  const { history } = await client.export.bot({ botId });
  expect.soft(history.find((item) => item.id === row.id)?.replyQuote).toBe(row.replyQuote);
  expect
    .soft(history.find((item) => item.id === id)?.blocks)
    .toMatchObject([{ kind: "ask", answerInGoal: true, status: "answered", answer: "deny" }]);
  expect.soft(JSON.stringify(history)).not.toContain(title);

  const ordinary = await system.message.create({
    data: { threadId, botId, role: "bot", seq: seq + 1, blocks: [{ kind: "text", text: title }] },
  });
  const { hits } = await client.search.query({ q: title });
  const ids = hits.flatMap((hit) => (hit.kind === "message" ? [hit.messageId] : []));
  expect(ids).toContain(ordinary.id);
  expect(ids).not.toContain(id);
  expect((await system.message.findUniqueOrThrow({ where: { id: row.id } })).replyQuote).toBe(
    title,
  );
}
