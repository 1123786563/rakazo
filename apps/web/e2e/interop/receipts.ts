import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { AppBootstrap, ThreadSnapshot } from "@rakazo/contracts";
import { asSystem, createDb } from "@rakazo/db";
import { activeBotId, expectStoredSend } from "../helpers/helpers";

export async function send(page: Page, text: string) {
  await page.bringToFront();
  const composer = page.locator('textarea[name="chat-message"]');
  await composer.fill(text);
  await expect(composer).toHaveValue(text);
  await page.keyboard.press("Enter");
  const row = page
    .getByTestId("transcript")
    .locator("[data-message-id]")
    .filter({ has: page.getByText(text, { exact: true }) });
  await expect(row).toBeVisible();
  await expectStoredSend(row);
  await expect(composer).toHaveValue("");
}

// Electron windows use their own storage partition. Read through the signed-in renderer.
export async function readThread(page: Page, botId: string, spaceId?: string) {
  return page.evaluate(
    async ({ botId, spaceId }) => {
      const response = await fetch("/rpc/threads/get", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(spaceId ? { "x-rakazo-space-id": spaceId } : {}),
        },
        body: JSON.stringify({ json: { botId } }),
      });
      const body = await response.json();
      return { status: response.status, snapshot: body.json as ThreadSnapshot | undefined };
    },
    { botId, spaceId },
  );
}

export async function checkHistory(
  pages: [Page, Page],
  email: string,
  botId: string,
  name: string,
  expected: string[],
  devices: number,
) {
  const { prisma: db, pool } = createDb(process.env.DATABASE_URL!);
  const prisma = asSystem(db, "check the isolated cross-client test records");
  try {
    const account = await prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
    const sessions = await prisma.session.count({ where: { userId: account.id } });
    expect(sessions).toBe(devices);
    const connections = () =>
      prisma.userDeviceConnection.count({
        where: { device: { userId: account.id, kind: "computer", revokedAt: null } },
      });
    await expect.poll(connections, { message: "One active Electron device socket" }).toBe(1);
    const thread = await prisma.thread.findUniqueOrThrow({
      where: { botId },
      select: { id: true, spaceId: true, bot: { select: { name: true } } },
    });
    expect(thread.bot?.name).toBe(name);
    const stored = await prisma.message.findMany({
      where: { threadId: thread.id },
      orderBy: { seq: "asc" },
      select: { id: true, role: true, seq: true, authorUserId: true },
    });
    const sends = stored.filter((row) => row.role === "user");
    // promptFocus may commit one onboarding choice before the first send wins the thread lock.
    const intro = stored[0]?.role === "bot" ? 1 : 0;
    expect(
      stored.slice(intro).map(({ role }) => role),
      "Exactly one persisted user message and one reply per planned send",
    ).toEqual(expected.flatMap(() => ["user", "bot"]));
    expect(sends.map((row) => row.authorUserId)).toEqual(expected.map(() => account.id));
    expect(stored.map((row) => row.seq)).toEqual(stored.map((_, i) => i));
    const ids = stored.map((row) => row.id);
    expect(new Set(ids).size).toBe(stored.length);
    const verifyRenderer = async (page: Page) => {
      expect(activeBotId(page)).toBe(botId);
      const boot = await page.evaluate(async (botId) => {
        const response = await fetch("/rpc/bootstrap", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ json: { botId } }),
        });
        if (!response.ok) throw new Error(`Bootstrap returned ${response.status}`);
        const { json } = (await response.json()) as { json: AppBootstrap };
        return {
          userId: json.me.userId,
          spaceId: json.me.spaceId,
          threadId: json.thread?.threadId,
          goalsEnabled: json.goalsEnabled,
        };
      }, botId);
      // Neither a trial nor a group grant is configured for this new workspace.
      expect(boot).toEqual({
        userId: account.id,
        spaceId: thread.spaceId,
        threadId: thread.id,
        goalsEnabled: false,
      });
      const { status, snapshot } = await readThread(page, botId);
      expect(status).toBe(200);
      if (!snapshot) throw new Error("No thread returned by the signed-in renderer");
      expect(snapshot.threadId).toBe(thread.id);
      if (intro)
        expect(snapshot.messages[0]!.blocks.map((block) => block.kind)).toEqual(["choice"]);
      expect(snapshot.messages.map(({ id, seq, role }) => ({ id, seq, role }))).toEqual(
        stored.map(({ id, seq, role }) => ({ id, seq, role })),
      );
      const userMessages = snapshot.messages
        .filter((row) => row.role === "user")
        .map(({ id, seq, blocks }) => ({
          id,
          seq,
          text: blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
        }));
      expect(userMessages.map((row) => row.text)).toEqual(expected);
      const transcript = page.getByTestId("transcript");
      const bubbles = transcript.getByTestId("message-user-bubble");
      await expect(bubbles).toHaveCount(expected.length);
      const rows = transcript.locator("[data-message-id]");
      await expect(rows).toHaveCount(stored.length);
      const readOrder = () =>
        rows.evaluateAll((elements) =>
          elements.map((element) => element.getAttribute("data-message-id")),
        );
      await expect.poll(readOrder).toEqual(ids);
      for (const [i, text] of expected.entries()) {
        await expect(bubbles.nth(i).getByText(text, { exact: true })).toBeVisible();
        const reply = snapshot.messages[intro + i * 2 + 1]!;
        expect(
          reply.blocks.some((block) => block.kind === "text" && block.text.includes(text)),
        ).toBe(true);
        const bubble = transcript
          .locator(`[data-message-id="${reply.id}"]`)
          .getByTestId("message-bot-bubble");
        await expect(bubble).toHaveCount(1);
        await expect(bubble).toContainText(text);
      }
      return { userMessages, displayOrder: await readOrder(), goalsEnabled: boot.goalsEnabled };
    };
    const web = await verifyRenderer(pages[0]);
    const desktop = await verifyRenderer(pages[1]);
    expect(desktop).toEqual(web);
    const desktopConnections = await connections();
    expect(desktopConnections).toBe(1);
    return {
      sessions,
      desktopConnections,
      authors: new Set(sends.map((row) => row.authorUserId)).size,
      name: thread.bot!.name,
      botId,
      threadId: thread.id,
      userMessages: web.userMessages,
      displayOrder: { web: web.displayOrder, desktop: desktop.displayOrder },
      goalsEnabled: { web: web.goalsEnabled, desktop: desktop.goalsEnabled },
      entries: stored.map(({ id, seq, role }) => ({ id, seq, role })),
    };
  } finally {
    await db.$disconnect();
    await pool.end();
  }
}
