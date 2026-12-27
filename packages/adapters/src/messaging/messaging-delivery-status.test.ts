import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it, vi } from "vitest";
import type {
  DeliveryOutcome,
  DeliveryRecord,
  MergedDeliveryStatus,
  VerifiedDeliveryReceipt,
} from "./messaging-delivery-status.js";
import {
  applyMessagingOutboundStatus,
  consumeEarlyDeliveryReceipt,
  mergeDeliveryStatus,
  normalizeDeliveryStatus,
  pruneStaleDeliveryReceipts,
} from "./messaging-delivery-status.js";

type OutboundRow = {
  id: string;
  provider: string | null;
  identityId: string | null;
  threadId: string | null;
  providerHandle: string | null;
  status: string;
  deliveryStatus: string | null;
  deliveryTransport: string | null;
  deliveryErrorCode: string | null;
  deliveredAt: Date | null;
};

type ReceiptRow = {
  id: string;
  provider: string;
  handle: string;
  status: string;
  transport: string | null;
  errorCode: string | null;
  occurredAt: Date;
  updatedAt: Date;
};

function createFakePrisma(seed: { outbound?: OutboundRow[]; receipts?: ReceiptRow[] } = {}) {
  const outbound = [...(seed.outbound ?? [])];
  const receipts = [...(seed.receipts ?? [])];

  const tx = {
    messagingOutbound: {
      findMany: vi.fn(async ({ where }: { where: { provider: string; providerHandle: string } }) =>
        outbound
          .filter(
            (row) => row.provider === where.provider && row.providerHandle === where.providerHandle,
          )
          .map((row) => ({ ...row })),
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<OutboundRow> }) => {
          const row = outbound.find((candidate) => candidate.id === where.id)!;
          Object.assign(row, data);
          return { ...row };
        },
      ),
    },
    messagingDeliveryReceipt: {
      findUnique: vi.fn(
        async ({ where }: { where: { provider_handle: { provider: string; handle: string } } }) => {
          const found = receipts.find(
            (r) =>
              r.provider === where.provider_handle.provider &&
              r.handle === where.provider_handle.handle,
          );
          return found ? { ...found } : null;
        },
      ),
      create: vi.fn(async ({ data }: { data: Omit<ReceiptRow, "id" | "updatedAt"> }) => {
        const row: ReceiptRow = {
          id: `rcpt-${receipts.length + 1}`,
          updatedAt: new Date(),
          ...data,
        };
        receipts.push(row);
        return { ...row };
      }),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<ReceiptRow> }) => {
          const row = receipts.find((candidate) => candidate.id === where.id)!;
          Object.assign(row, data, { updatedAt: new Date() });
          return { ...row };
        },
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const index = receipts.findIndex((candidate) => candidate.id === where.id);
        if (index >= 0) receipts.splice(index, 1);
      }),
      deleteMany: vi.fn(async ({ where }: { where: { updatedAt: { lt: Date } } }) => {
        const kept = receipts.filter((row) => row.updatedAt >= where.updatedAt.lt);
        const count = receipts.length - kept.length;
        receipts.splice(0, Infinity, ...kept);
        return { count };
      }),
    },
  };

  const prisma = {
    ...tx,
    $transaction: vi.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaClient;

  return { prisma, tx, outbound, receipts };
}

describe("delivery status transitions", () => {
  it("normalizes provider status tokens and ignores unknown values", () => {
    expect(normalizeDeliveryStatus("sent")).toBe("sent");
    expect(normalizeDeliveryStatus("DELIVERED")).toBe("delivered");
    expect(normalizeDeliveryStatus("read")).toBe("read");
    expect(normalizeDeliveryStatus("ERROR")).toBe("failed");
    expect(normalizeDeliveryStatus("DECLINED")).toBe("failed");
    expect(normalizeDeliveryStatus("FAILED")).toBe("failed");
    expect(normalizeDeliveryStatus("QUEUED")).toBeNull();
  });

  it("merges delivery states monotonically and keeps failures terminal over delayed sent", () => {
    expect(mergeDeliveryStatus("accepted", "sent")).toBe("sent");
    expect(mergeDeliveryStatus("sent", "delivered")).toBe("delivered");
    expect(mergeDeliveryStatus("delivered", "read")).toBe("read");
    // Out-of-order callbacks never downgrade.
    expect(mergeDeliveryStatus("delivered", "sent")).toBe("delivered");
    expect(mergeDeliveryStatus("delivered", "failed")).toBe("delivered");
    expect(mergeDeliveryStatus("read", "delivered")).toBe("read");
    expect(mergeDeliveryStatus("read", "failed")).toBe("read");
    // Failure overrides accepted/sent and cannot be undone by delayed sent.
    expect(mergeDeliveryStatus("accepted", "failed")).toBe("failed");
    expect(mergeDeliveryStatus("failed", "sent")).toBe("failed");
  });
});

describe("provider-scoped receipt correlation and early callbacks", () => {
  it("scopes delivery status updates to the matching provider when handles collide", async () => {
    const db = createFakePrisma({
      outbound: [
        {
          id: "out-linq",
          provider: "linq",
          identityId: "id-linq",
          threadId: null,
          providerHandle: "shared-handle",
          status: "sent",
          deliveryStatus: "accepted",
          deliveryTransport: null,
          deliveryErrorCode: null,
          deliveredAt: null,
        },
        {
          id: "out-sendblue",
          provider: "sendblue",
          identityId: "id-sb",
          threadId: null,
          providerHandle: "shared-handle",
          status: "sent",
          deliveryStatus: "accepted",
          deliveryTransport: null,
          deliveryErrorCode: null,
          deliveredAt: null,
        },
      ],
    });

    await applyMessagingOutboundStatus(db.prisma, {
      type: "status",
      provider: "linq",
      handle: "shared-handle",
      status: "FAILED",
      transport: "SMS",
      errorCode: "4005",
    });

    expect(db.outbound[0]).toMatchObject({
      status: "failed",
      deliveryStatus: "failed",
      deliveryTransport: "SMS",
      deliveryErrorCode: "4005",
    });
    expect(db.outbound[1]).toMatchObject({
      status: "sent",
      deliveryStatus: "accepted",
      deliveryTransport: null,
      deliveryErrorCode: null,
    });
  });

  it("buffers callbacks that arrive before providerHandle is stored and reconciles them on finish", async () => {
    const db = createFakePrisma();

    // Delivered arrives first, then an out-of-order sent arrives — both before finish().
    await applyMessagingOutboundStatus(db.prisma, {
      type: "status",
      provider: "linq",
      handle: "msg-early-1",
      status: "DELIVERED",
      transport: "iMessage",
    });
    await applyMessagingOutboundStatus(db.prisma, {
      type: "status",
      provider: "linq",
      handle: "msg-early-1",
      status: "SENT",
      transport: "SMS",
    });

    expect(db.receipts).toHaveLength(1);
    expect(db.receipts[0]).toMatchObject({
      provider: "linq",
      handle: "msg-early-1",
      status: "delivered",
      transport: "iMessage",
    });

    const merged = await consumeEarlyDeliveryReceipt(
      db.tx as unknown as Parameters<typeof consumeEarlyDeliveryReceipt>[0],
      { provider: "linq", handle: "msg-early-1" },
    );

    expect(merged).toMatchObject({
      status: "sent",
      deliveryStatus: "delivered",
      deliveryTransport: "iMessage",
      deliveryErrorCode: null,
    });
    expect(merged.deliveredAt).toBeInstanceOf(Date);
    expect(db.receipts).toHaveLength(0);
  });

  it("reconciles an early failure receipt so finish records status=failed immediately", async () => {
    const db = createFakePrisma();

    await applyMessagingOutboundStatus(db.prisma, {
      type: "status",
      provider: "linq-whatsapp",
      handle: "wa-msg-1",
      status: "FAILED",
      errorCode: "recipient_country_restricted",
    });

    const merged = await consumeEarlyDeliveryReceipt(
      db.tx as unknown as Parameters<typeof consumeEarlyDeliveryReceipt>[0],
      { provider: "linq-whatsapp", handle: "wa-msg-1" },
    );

    expect(merged).toEqual({
      status: "failed",
      deliveryStatus: "failed",
      deliveryTransport: null,
      deliveryErrorCode: "recipient_country_restricted",
      deliveredAt: null,
    });
  });

  it("prunes orphaned early receipts older than 24 hours", async () => {
    const now = new Date("2026-12-08T12:00:00.000Z");
    const db = createFakePrisma({
      receipts: [
        {
          id: "old",
          provider: "linq",
          handle: "h-old",
          status: "delivered",
          transport: null,
          errorCode: null,
          occurredAt: new Date("2026-12-07T10:00:00.000Z"),
          updatedAt: new Date("2026-12-07T10:00:00.000Z"),
        },
        {
          id: "fresh",
          provider: "linq",
          handle: "h-fresh",
          status: "delivered",
          transport: null,
          errorCode: null,
          occurredAt: new Date("2026-12-08T11:30:00.000Z"),
          updatedAt: new Date("2026-12-08T11:30:00.000Z"),
        },
      ],
    });

    await pruneStaleDeliveryReceipts(db.prisma, now);
    expect(db.receipts.map((r) => r.id)).toEqual(["fresh"]);
  });
});

// The business delivery key of TASK-0036 (`deliveryKey` in @rakazo/core): goal, result version,
// recipient and channel, each written with its length. The core entry does not export that
// function at this card's base, so its encoding is written here; the merge treats a key as opaque.
const keyOf = (recipient: string, version = "3", goal = "goal-1", channel = "app") =>
  `dk1:${[goal, version, recipient, channel].map((part) => `${part.length}:${part}`).join("")}`;

describe("verified delivery receipts", () => {
  const receipt = (overrides: Partial<VerifiedDeliveryReceipt> = {}): VerifiedDeliveryReceipt => ({
    key: keyOf("u1"),
    recipient: "u1",
    attempt: "2",
    state: "confirmed",
    ...overrides,
  });
  const record = (overrides: Partial<DeliveryRecord> = {}): DeliveryRecord => ({
    key: keyOf("u1"),
    recipient: "u1",
    attempt: "2",
    state: "accepted",
    readVersion: null,
    ...overrides,
  });

  it("keeps a confirmed delivery confirmed when its acceptance arrives late and notices it only once", () => {
    // The card's scene: one key, recipient u1, attempt 2, receipts confirmed, accepted, confirmed.
    const events: DeliveryOutcome[] = ["confirmed", "accepted", "failed", "confirmed"];
    let current: DeliveryRecord | null = null;
    let notices = 0;
    const seen: Array<MergedDeliveryStatus["ignored"]> = [];
    for (const state of events) {
      const merged: MergedDeliveryStatus = mergeDeliveryStatus(current, receipt({ state }));
      if (merged.notify) notices += 1;
      seen.push(merged.ignored);
      current = merged.record;
    }
    expect(current).toEqual({
      key: keyOf("u1"),
      recipient: "u1",
      attempt: "2",
      state: "confirmed",
      readVersion: null,
    });
    expect(notices).toBe(1);
    expect(seen).toEqual([null, "state", "state", "state"]);
  });

  it("folds one delivery while preserving read position across historical and duplicate receipts", () => {
    const start = record({ state: null, readVersion: "9" });
    const cases = [
      { event: receipt({ state: "accepted" }), state: "accepted", notify: false, ignored: null },
      {
        event: receipt({ state: "confirmed", attempt: "1" }),
        state: "accepted",
        notify: false,
        ignored: "attempt",
      },
      {
        event: receipt({ state: "confirmed", recipient: "u2" }),
        state: "accepted",
        notify: false,
        ignored: "recipient",
      },
      { event: receipt({ state: "confirmed" }), state: "confirmed", notify: true, ignored: null },
      {
        event: receipt({ state: "accepted" }),
        state: "confirmed",
        notify: false,
        ignored: "state",
      },
      { event: receipt({ state: "failed" }), state: "confirmed", notify: false, ignored: "state" },
      {
        event: receipt({ state: "confirmed" }),
        state: "confirmed",
        notify: false,
        ignored: "state",
      },
    ] as const;

    let current = start;
    for (const { event, state, notify, ignored } of cases) {
      const actual = mergeDeliveryStatus(current, event);
      expect(actual).toEqual({ record: { ...start, state }, notify, ignored });
      current = actual.record;
    }
  });

  it("does not move the record or its read position for another recipient or a forged older attempt", () => {
    // The card's control: keep the key, name u2, then a forged older attempt.
    const before = record({ readVersion: "3" });
    expect(mergeDeliveryStatus(before, receipt({ recipient: "u2" }))).toEqual({
      record: before,
      notify: false,
      ignored: "recipient",
    });
    expect(mergeDeliveryStatus(before, receipt({ attempt: "1" }))).toEqual({
      record: before,
      notify: false,
      ignored: "attempt",
    });
    expect(mergeDeliveryStatus(before, receipt({ key: keyOf("u9") }))).toEqual({
      record: before,
      notify: false,
      ignored: "key",
    });
    // A receipt that would otherwise confirm the delivery changes nothing while it is misplaced.
    expect(mergeDeliveryStatus(before, receipt({ recipient: "u2" })).record).toEqual(before);
  });

  it("never counts an acceptance as the member having read the result", () => {
    const unread = record({ state: null, readVersion: null });
    const accepted = mergeDeliveryStatus(unread, receipt({ state: "accepted" }));
    expect(accepted).toEqual({
      record: { ...unread, state: "accepted" },
      notify: false,
      ignored: null,
    });
    expect(accepted.record.readVersion).toBeNull();
    const read = record({ readVersion: "3" });
    expect(mergeDeliveryStatus(read, receipt({ state: "confirmed" })).record.readVersion).toBe("3");
  });

  it("leaves an unknown delivery unknown when timeouts arrive, and settles it only on a channel's answer", () => {
    const unknown = mergeDeliveryStatus(record({ state: null }), receipt({ state: "uncertain" }));
    expect(unknown.record.state).toBe("uncertain");
    expect(unknown.notify).toBe(false);
    // A second timeout says nothing new and never turns the delivery into a failure.
    expect(mergeDeliveryStatus(unknown.record, receipt({ state: "uncertain" }))).toEqual({
      record: unknown.record,
      notify: false,
      ignored: "state",
    });
    expect(mergeDeliveryStatus(unknown.record, receipt({ state: "accepted" })).record.state).toBe(
      "accepted",
    );
    expect(mergeDeliveryStatus(unknown.record, receipt({ state: "failed" })).record.state).toBe(
      "failed",
    );
    // A known acceptance or failure is not undone by a late unknown answer.
    expect(
      mergeDeliveryStatus(record({ state: "accepted" }), receipt({ state: "uncertain" })).record
        .state,
    ).toBe("accepted");
    expect(
      mergeDeliveryStatus(record({ state: "failed" }), receipt({ state: "uncertain" })).record
        .state,
    ).toBe("failed");
  });

  it("keeps a known failure against a later acceptance and lets a later confirmation prove the delivery", () => {
    const failed = record({ state: "failed" });
    expect(mergeDeliveryStatus(failed, receipt({ state: "accepted" }))).toEqual({
      record: failed,
      notify: false,
      ignored: "state",
    });
    expect(mergeDeliveryStatus(failed, receipt({ state: "confirmed" }))).toEqual({
      record: { ...failed, state: "confirmed" },
      notify: true,
      ignored: null,
    });
  });

  it("starts a record from a receipt when none is kept yet", () => {
    const confirmed = mergeDeliveryStatus(null, receipt({ state: "confirmed" }));
    expect(confirmed).toEqual({
      record: {
        key: keyOf("u1"),
        recipient: "u1",
        attempt: "2",
        state: "confirmed",
        readVersion: null,
      },
      notify: true,
      ignored: null,
    });
    const accepted = mergeDeliveryStatus(undefined, receipt({ state: "accepted" }));
    expect(accepted.notify).toBe(false);
    expect(accepted.record.state).toBe("accepted");
  });

  it("refuses a malformed receipt or record before merging anything", () => {
    const badReceipts: unknown[] = [
      receipt({ key: "" }),
      receipt({ recipient: " " }),
      receipt({ attempt: "02" }),
      receipt({ attempt: "x" }),
      receipt({ attempt: "9223372036854775808" }),
      { ...receipt(), state: "read" },
    ];
    for (const bad of badReceipts)
      expect(() => mergeDeliveryStatus(record(), bad as VerifiedDeliveryReceipt)).toThrow(
        TypeError,
      );
    expect(
      mergeDeliveryStatus(null, receipt({ attempt: "9223372036854775807" })).record.attempt,
    ).toBe("9223372036854775807");
    const badRecords: unknown[] = [
      false,
      "",
      0,
      { ...record(), attempt: "2.0" },
      { ...record(), key: 7 },
      { ...record(), state: "delivered" },
    ];
    for (const bad of badRecords)
      expect(() => mergeDeliveryStatus(bad as DeliveryRecord, receipt())).toThrow(TypeError);
  });
});
