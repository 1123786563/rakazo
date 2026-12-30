import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { Browser, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import type { ThreadSnapshot } from "@rakazo/contracts";
import { asSystem, createDb } from "@rakazo/db";
import { activeBotId, completeOnboarding, rpc, signup } from "../helpers/helpers";
import type { simulators } from "./mobile";
import { runFlow } from "./mobile";
import { readThread } from "./receipts";

export async function checkRevocation(
  browser: Browser,
  web: Page,
  desktop: Page,
  devices: ReturnType<typeof simulators>,
  code: string,
  output: string,
) {
  const { userId, spaceId: personalSpace } = await rpc<{ userId: string; spaceId: string }>(
    web,
    "me",
    {},
  );
  const personalBot = activeBotId(web);
  const owner = await browser.newPage();
  const clients = [
    ["web", web],
    ["desktop", desktop],
  ] as const;
  const name = `Access${code}`;
  const text = `Shared${code}`;
  const shot = (page: Page, file: string) =>
    page.screenshot({
      path: path.join(output, `${file}.png`),
      scale: "css",
      animations: "disabled",
    });
  try {
    await signup(owner, `owner${code}@rakazo.test`, "password12", "Owner");
    await completeOnboarding(owner);
    const { id: spaceId } = await rpc<{ id: string }>(owner, "spaces/create", {
      name: `Shared ${code}`,
    });
    const { url } = await rpc<{ url: string }>(owner, "spaces/invites/create", { spaceId });
    await rpc(web, "spaces/invites/accept", { token: new URL(url).pathname.split("/").pop() });
    const call = (p: Page, action: string, json: unknown) =>
      p.request.post(new URL(`/rpc/${action}`, p.url()).href, {
        headers: { "x-rakazo-space-id": spaceId },
        data: { json },
      });
    const created = await call(owner, "bots/create", {
      name,
      description: "",
      computerMode: "team",
    });
    expect(created.ok()).toBe(true);
    const {
      json: { id: botId },
    } = (await created.json()) as { json: { id: string } };
    const sent = await call(owner, "threads/send", { botId, text });
    expect(sent.ok()).toBe(true);
    const row = (client: Page) =>
      client.locator("aside").first().locator(`[data-roster-bot-id="${botId}"]`);
    const vars = {
      SPACE_ID: spaceId,
      SHARED_ID: botId,
      SHARED_NAME: name,
      SHARED_MESSAGE: text,
      PERSONAL_BOT: `Sync${code}`,
    };
    const allowedReads: Record<string, number> = {};
    for (const [key, client] of clients) {
      await client.reload();
      await expect(row(client)).toBeVisible({ timeout: 30000 });
      await row(client).click();
      await expect(client.getByTestId("transcript").getByText(text, { exact: true })).toBeVisible();
      const allowed = await readThread(client, botId, spaceId);
      expect(allowed.status).toBe(200);
      expect(allowed.snapshot?.botId).toBe(botId);
      allowedReads[key] = allowed.status;
      await shot(client, `${key}-06-authorized`);
    }
    for (const device of devices) {
      // VoiceOver reads the sender and message as one unit in a shared thread.
      const label = device.platform === "ios" ? `Owner, ${text}` : text;
      await runFlow(device, "authorized", { ...vars, SHARED_LABEL: label }, output);
    }
    await owner.bringToFront();
    await rpc(owner, "spaces/members/remove", { spaceId, userId });
    const statuses: Record<string, number> = {};
    const personalReads: Record<string, number> = {};
    for (const [key, client] of clients) {
      // Revocation navigates away from the shared thread. Run the read checks after the new shell mounts.
      await expect(row(client)).toHaveCount(0, { timeout: 30000 });
      await expect(client.locator(`[data-roster-bot-id="${personalBot}"]`)).toBeVisible();
      await expect(client.getByTestId("user-menu-trigger")).toBeVisible();
      await expect(client.getByTestId("transcript")).toBeVisible();
      const denied = await readThread(client, botId, spaceId);
      statuses[key] = denied.status;
      // The RPC actor is scoped to the requested space. Losing membership returns 401.
      expect(denied.status).toBe(401);
      expect(denied.snapshot?.messages).toBeUndefined();
      const personal = await readThread(client, personalBot, personalSpace);
      expect(personal.status).toBe(200);
      expect(personal.snapshot?.botId).toBe(personalBot);
      personalReads[key] = personal.status;
      await expect(client.getByText(text, { exact: true })).toHaveCount(0);
      await expect(client.getByPlaceholder(`Message ${name}`)).toHaveCount(0);
      await shot(client, `${key}-07-revoked`);
    }
    for (const device of devices) await runFlow(device, "revoked", vars, output);
    const retained = await call(owner, "threads/get", { botId });
    expect(retained.ok()).toBe(true);
    const { json: history } = (await retained.json()) as { json: ThreadSnapshot };
    const originals = history.messages.filter((m) => m.role === "user");
    expect(originals).toHaveLength(1);
    expect(originals[0]!.blocks).toContainEqual(expect.objectContaining({ kind: "text", text }));
    const { prisma: db, pool } = createDb(process.env.DATABASE_URL!);
    const prisma = asSystem(db, "check the isolated cross-client test records");
    try {
      const member = await prisma.spaceMember.count({ where: { spaceId, userId } });
      expect(member).toBe(0);
      await writeFile(
        path.join(output, "permissions.json"),
        JSON.stringify(
          {
            member,
            allowed: allowedReads,
            denied: statuses,
            personal: personalReads,
            owner: retained.status(),
            ownerMessage: text,
            native: devices.map(({ platform }) => platform),
          },
          null,
          2,
        ),
      );
    } finally {
      await db.$disconnect();
      await pool.end();
    }
  } finally {
    await owner.close();
  }
}
