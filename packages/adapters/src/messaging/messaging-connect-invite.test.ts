import type { AdapterContext } from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { connectInvitePair, sendConnectInvite } from "./messaging-connect-invite.js";

const pair = { requesterBotId: "sender", targetBotId: "target" };
const row = { id: "invite", body: "Connect?" };

function fixture(status: string, deactivatedAt: Date | null = null) {
  const tx = {
    $queryRaw: vi
      .fn()
      .mockResolvedValueOnce([{ spaceId: "s" }, { spaceId: "s" }])
      .mockResolvedValueOnce([{ status }]),
    bot: { findUnique: vi.fn().mockResolvedValue({ userId: "owner" }) },
    user: { findUnique: vi.fn().mockResolvedValue({ deactivatedAt }) },
    messagingOutbound: { findUnique: vi.fn().mockResolvedValue({ id: row.id }) },
  };
  const sendToThread = vi.fn().mockResolvedValue({ handle: "sent" });
  const transact = vi.fn(async (run: (value: typeof tx) => Promise<unknown>) => run(tx));
  const run = () =>
    sendConnectInvite(
      {
        prisma: { $transaction: transact } as unknown as Parameters<
          typeof sendConnectInvite
        >[0]["prisma"],
        messaging: { sendToThread },
      },
      row,
      "thread",
      "provider",
      pair,
      {} as AdapterContext,
    );
  return { run, sendToThread, transact };
}

describe("connect invite transaction", () => {
  it("recognizes only a complete connect pair and sends an authorized pending invite once", async () => {
    expect(connectInvitePair("connect:sender:target")).toEqual(pair);
    expect(connectInvitePair("connect:sender:")).toBeNull();
    const use = fixture("pending");
    await expect(use.run()).resolves.toEqual({
      kind: "sent",
      handle: "sent",
      provider: "provider",
    });
    expect(use.sendToThread).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["revoked", null],
    ["pending", new Date(0)],
  ])("does not send for status %s and deactivation %s", async (status, deactivatedAt) => {
    const use = fixture(status, deactivatedAt);
    await expect(use.run()).resolves.toEqual({ kind: "failed" });
    expect(use.sendToThread).not.toHaveBeenCalled();
  });

  it("lets the backup handle database unavailability before the provider call", async () => {
    const use = fixture("pending");
    const error = Object.assign(new Error("database unavailable"), { code: "57P01" });
    use.transact.mockRejectedValue(error);
    await expect(use.run()).rejects.toBe(error);
    expect(use.sendToThread).not.toHaveBeenCalled();
  });

  it("settles a provider failure after the single send attempt", async () => {
    const use = fixture("pending");
    use.sendToThread.mockRejectedValue(new Error("provider failed"));
    await expect(use.run()).resolves.toEqual({ kind: "failed" });
    expect(use.sendToThread).toHaveBeenCalledTimes(1);
  });
});
