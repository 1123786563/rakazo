import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { asSystem, createDb } from "@rakazo/db";
import { activeBotId, expectReply, rpc } from "../helpers/helpers";
import type { simulators } from "./mobile";
import { runFlow } from "./mobile";
import { readThread, send } from "./receipts";

export async function attachRelayFile(desktop: Page, code: string) {
  const stem = `Proof${code}`;
  const name = `${stem}.txt`;
  const body = `Sample${code}`;
  const bytes = Buffer.from(body);
  const text = `File${code}`;
  await desktop
    .locator('input[type="file"]')
    .setInputFiles({ name, mimeType: "text/plain", buffer: bytes });
  await expect(desktop.getByRole("button", { name: `Remove ${name}`, exact: true })).toBeVisible();
  return { stem, name, body, bytes, text };
}

export async function finishJourney(
  web: Page,
  desktop: Page,
  devices: ReturnType<typeof simulators>,
  code: string,
  botId: string,
  output: string,
  record: (step: string) => Promise<void>,
) {
  const clients = [
    ["web", web],
    ["desktop", desktop],
  ] as const;
  const bot = `Sync${code}`;
  const { userId, spaceId } = await rpc<{ userId: string; spaceId: string }>(web, "me", {});
  const row = (client: Page) =>
    client.locator("aside").first().locator(`[data-roster-bot-id="${botId}"]`);
  const shot = (p: Page, file: string) =>
    p.screenshot({ path: path.join(output, `${file}.png`), animations: "disabled", scale: "css" });
  for (const [, client] of clients) {
    await row(client).click();
    await expect(client.getByPlaceholder(`Message ${bot}`)).toBeVisible();
    expect(activeBotId(client)).toBe(botId);
  }

  const { stem, name, body, bytes, text } = await attachRelayFile(desktop, code);
  await send(desktop, text);
  await expectReply(web, botId, text);
  const preview = (p: Page) =>
    p.getByTestId("transcript").getByRole("button", { name: `Preview ${name}`, exact: true });
  await expect(preview(desktop)).toBeVisible();
  await shot(desktop, "desktop-08-file");
  await preview(web).click();
  const dialog = web.getByRole("dialog", { name, exact: true });
  await expect(dialog.getByText(body, { exact: true })).toBeVisible();
  await shot(web, "web-08-file");
  const download = web.waitForEvent("download");
  await dialog.getByRole("button", { name: `Download ${name}`, exact: true }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe(name);
  const downloadBytes = await readFile(await saved.path());
  expect(downloadBytes).toEqual(bytes);
  await web.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  const { prisma: db, pool } = createDb(process.env.DATABASE_URL!);
  const prisma = asSystem(db, "check the isolated cross-client test records");
  try {
    const artifacts = await prisma.artifact.findMany({
      where: { userId, spaceId, name },
      select: { id: true, name: true, mimeType: true, size: true },
    });
    expect(artifacts).toHaveLength(1);
    const file = artifacts[0]!;
    expect(file).toMatchObject({ mimeType: "text/plain", size: bytes.length });
    for (const [, client] of clients) {
      const { status, snapshot } = await readThread(client, botId);
      expect(status).toBe(200);
      const files = snapshot?.messages
        .filter((message) => message.role === "user")
        .flatMap(({ blocks }) => blocks.filter((block) => block.kind === "file"));
      expect(files).toEqual([
        expect.objectContaining({ artifactId: file.id, name, size: bytes.length }),
      ]);
    }
    await writeFile(
      path.join(output, "file.json"),
      JSON.stringify(
        { ...file, downloadSha256: createHash("sha256").update(downloadBytes).digest("hex") },
        null,
        2,
      ),
    );
    for (const device of devices) {
      await runFlow(
        device,
        "file",
        {
          PERSONAL_BOT: bot,
          FILE_STEM: stem,
          FILE_MESSAGE: text,
          FILE_BODY: body,
          FILE_BYTES: String(bytes.length),
        },
        output,
      );
    }
    await record("Desktop upload matched the browser download, database and native previews");

    await row(web).click({ button: "right" });
    await web.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await web
      .getByRole("alertdialog", { name: `Delete ${bot}?` })
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    for (const [key, client] of clients) {
      await expect(row(client)).toHaveCount(0, { timeout: 45000 });
      await expect(client.getByPlaceholder("Message Chief")).toBeVisible();
      await shot(client, `${key}-09-removed`);
    }
    const remainingBots = await prisma.bot.count({ where: { id: botId } });
    expect(remainingBots).toBe(0);
    const remainingThreads = await prisma.thread.count({ where: { botId } });
    expect(remainingThreads).toBe(0);
    await record("Web deleted the test bot, Electron left it and its database thread was removed");

    // A phone in Activity mode lists recent runs only. Give the surviving bot a fresh one.
    const retained = `Retained${code}`;
    const chiefId = activeBotId(web);
    expect(chiefId).not.toBe(botId);
    expect(activeBotId(desktop)).toBe(chiefId);
    await send(web, retained);
    await expectReply(web, chiefId, retained);
    await expect(
      desktop.getByTestId("transcript").getByText(retained, { exact: true }),
    ).toBeVisible();
    const active = () => prisma.session.count({ where: { userId } });
    const sessions = [await active()];
    expect(sessions[0]).toBe(devices.length + 2);
    const ended = async () => {
      const next = sessions.at(-1)! - 1;
      await expect
        .poll(active, { message: "Only the client that signed out lost its session" })
        .toBe(next);
      sessions.push(await active());
      expect(sessions.at(-1)).toBe(next);
    };
    for (const device of devices) {
      await runFlow(device, "sign-out", { PERSONAL_BOT: bot, RETAINED: retained }, output);
      await ended();
    }
    for (const [key, client] of clients) {
      const chief = activeBotId(client);
      expect((await readThread(client, chief)).status).toBe(200);
      await client.getByTestId("user-menu-trigger").click();
      await client.getByRole("button", { name: "Log out", exact: true }).click();
      await expect(client).toHaveURL(/\/sign-in(?:\?|$)/);
      await expect(client.getByRole("heading", { name: "Sign in to Rakazo" })).toBeVisible();
      await expect(client.getByTestId("transcript")).toHaveCount(0);
      expect((await readThread(client, chief)).status).toBe(401);
      await shot(client, `${key}-10-signed-out`);
      await ended();
    }
    await writeFile(
      path.join(output, "closure.json"),
      JSON.stringify({ remainingBots, remainingThreads, sessions }, null, 2),
    );
    await record("All clients signed out independently and the test account has zero sessions");
  } finally {
    await db.$disconnect();
    await pool.end();
  }
}
