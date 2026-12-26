import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";

const runtimeUrl = process.env.DATABASE_URL;
const migrationUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE && runtimeUrl && migrationUrl && runtimeUrl !== migrationUrl
    ? describe
    : describe.skip;

describePostgres("goal inbox quote snapshot storage", () => {
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const goalId = randomUUID();
  const userId = randomUUID();
  const otherUserId = randomUUID();
  const membershipId = randomUUID();
  const event = {
    goalId,
    sourceId: "quote",
    epoch: 1n,
    generation: 1n,
    kind: "message",
    inputRef: "synthetic-body-ref",
    payloadHash: "synthetic-body-digest",
    state: "ready",
  };
  const quoteSnapshotCiphertext = "synthetic-sealed-snapshot";
  const key = (seq: bigint) => ({ goalId_seq: { goalId, seq } });
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;

  beforeAll(async () => {
    writer = createDb(runtimeUrl!);
    reader = createDb(runtimeUrl!);
    const system = asSystem(writer.prisma);
    await system.organization.create({
      data: { id: organizationId, name: "Quotes", slug: organizationId, createdAt: new Date() },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Quotes" } });
    for (const id of [userId, otherUserId]) {
      await system.user.create({
        data: { id, name: "Member", email: `${id}@example.test`, emailVerified: false },
      });
      await system.member.create({
        data: {
          id: randomUUID(),
          organizationId,
          userId: id,
          role: "member",
          createdAt: new Date(),
        },
      });
      await system.spaceMember.create({
        data: {
          id: id === userId ? membershipId : randomUUID(),
          organizationId,
          spaceId,
          userId: id,
          role: "owner",
          createdAt: new Date(),
        },
      });
    }
    const bot = await system.bot.create({
      data: { spaceId, userId, name: "Planner", color: "blue" },
    });
    const thread = await system.thread.create({
      data: { spaceId, userId, memberUserId: userId, memberBotId: bot.id },
    });
    const connection = await system.connection.create({
      data: {
        spaceId,
        userId,
        connectorId: "mail",
        provider: "imap",
        displayName: "Quotes",
        status: "connected",
      },
    });
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        botId: bot.id,
        threadId: thread.id,
        creationKey: "quotes",
        creationHash: "quotes",
        instructionRef: "instruction",
        policyRef: "policy",
      },
    });
    await system.goalSource.create({
      data: {
        goalId,
        sourceId: event.sourceId,
        bindingRef: connection.id,
        mode: "append",
        epoch: 1n,
      },
    });
  });

  afterAll(async () => {
    try {
      if (writer) {
        const system = asSystem(writer.prisma);
        await system.goal.deleteMany({ where: { id: goalId } });
        await system.organization.deleteMany({ where: { id: organizationId } });
        await system.user.deleteMany({ where: { id: { in: [userId, otherUserId] } } });
      }
    } finally {
      for (const db of [writer, reader]) {
        if (!db) continue;
        await db.prisma.$disconnect();
        await db.pool.end();
      }
    }
  });

  it("accepts the previous insert shape and keeps the payload identity when a snapshot is saved", async () => {
    await runAsSystem(
      "insert using the prior inbox columns",
      () =>
        writer.prisma.$executeRaw`
        INSERT INTO "goal_inbox"
          ("goalId", "seq", "sourceId", "epoch", "generation", "kind", "eventKey", "inputRef", "payloadHash", "state")
        VALUES (${goalId}, 1, ${event.sourceId}, 1, 1, 'message', 'ordinary',
                ${event.inputRef}, ${event.payloadHash}, 'ready')
      `,
    );
    const system = asSystem(writer.prisma);
    const read = () => asSystem(reader.prisma).goalInbox.findUniqueOrThrow({ where: key(1n) });
    expect(await read()).toMatchObject(event);
    expect(await read()).not.toHaveProperty("quoteSnapshot");
    expect(
      await asSystem(reader.prisma).goalInboxQuoteSnapshot.findUnique({ where: key(1n) }),
    ).toBeNull();
    await system.goalInboxQuoteSnapshot.create({
      data: { goalId, seq: 1n, quoteSnapshotCiphertext },
    });
    expect(
      await asSystem(reader.prisma).goalInboxQuoteSnapshot.findUniqueOrThrow({ where: key(1n) }),
    ).toEqual({ goalId, seq: 1n, quoteSnapshotCiphertext });
    expect(await read()).toMatchObject(event);
    await expect(
      system.goalInboxQuoteSnapshot.create({ data: { goalId, seq: 1n, quoteSnapshotCiphertext } }),
    ).rejects.toMatchObject({ code: "P2002" });
    await expect(
      system.goalInboxQuoteSnapshot.create({ data: { goalId, seq: 99n, quoteSnapshotCiphertext } }),
    ).rejects.toMatchObject({ code: "P2003" });
  });

  it("keeps the event visible to its owner and the snapshot private to the system", async () => {
    const system = asSystem(writer.prisma);
    await system.goalInbox.create({ data: { ...event, seq: 2n, eventKey: "private" } });
    await system.goalInboxQuoteSnapshot.create({
      data: { goalId, seq: 2n, quoteSnapshotCiphertext },
    });
    const inspectAs = (memberId: string) =>
      runAsTenant({ spaceId, userId: memberId }, () =>
        reader.prisma.$transaction(async (tx) => ({
          event: await tx.goalInbox.findUnique({ where: key(2n), select: { eventKey: true } }),
          snapshot: await tx.$queryRaw`
            SELECT "quoteSnapshotCiphertext" FROM "goal_inbox_quote_snapshots"
            WHERE "goalId" = ${goalId} AND "seq" = 2
          `,
        })),
      );
    expect(await inspectAs(userId)).toEqual({ event: { eventKey: "private" }, snapshot: [] });
    expect(await inspectAs(otherUserId)).toEqual({ event: null, snapshot: [] });
    await expect(
      runAsTenant(
        { spaceId, userId },
        () =>
          writer.prisma.$executeRaw`
          INSERT INTO "goal_inbox_quote_snapshots" ("goalId", "seq", "quoteSnapshotCiphertext")
          VALUES (${goalId}, 2, 'unauthorized') ON CONFLICT DO NOTHING
        `,
      ),
    ).rejects.toMatchObject({ meta: { driverAdapterError: { cause: { originalCode: "42501" } } } });
    expect(
      await runAsTenant({ spaceId, userId }, () =>
        writer.prisma.goalInboxQuoteSnapshot.updateMany({
          where: { goalId, seq: 2n },
          data: { quoteSnapshotCiphertext: "unauthorized" },
        }),
      ),
    ).toEqual({ count: 0 });

    await expect(
      runAsSystem("abort quote snapshot write", () =>
        writer.prisma.$transaction(async (tx) => {
          await tx.goalInboxQuoteSnapshot.update({
            where: key(2n),
            data: { quoteSnapshotCiphertext: "rolled-back" },
          });
          throw new Error("abort snapshot update");
        }),
      ),
    ).rejects.toThrow("abort snapshot update");
    expect(
      await asSystem(reader.prisma).goalInboxQuoteSnapshot.findUniqueOrThrow({ where: key(2n) }),
    ).toMatchObject({ quoteSnapshotCiphertext });
  });

  it("keeps a revoked owner's snapshot private and deletes it with the event", async () => {
    const system = asSystem(writer.prisma);
    await system.goalInbox.create({ data: { ...event, seq: 3n, eventKey: "revoked" } });
    await system.goalInboxQuoteSnapshot.create({
      data: { goalId, seq: 3n, quoteSnapshotCiphertext },
    });
    const source = { goalId_sourceId: { goalId, sourceId: event.sourceId } };
    await system.goalSource.update({ where: source, data: { enabled: false } });
    try {
      expect(
        await runAsTenant({ spaceId, userId }, () =>
          reader.prisma.goalInboxQuoteSnapshot.findUnique({ where: key(3n) }),
        ),
      ).toBeNull();
      expect(
        await asSystem(reader.prisma).goalInboxQuoteSnapshot.findUnique({ where: key(3n) }),
      ).toMatchObject({ quoteSnapshotCiphertext });
      await system.goalInbox.delete({ where: key(3n) });
      expect(
        await asSystem(reader.prisma).goalInboxQuoteSnapshot.findUnique({ where: key(3n) }),
      ).toBeNull();
    } finally {
      await system.goalSource.update({ where: source, data: { enabled: true } });
    }
  });

  it("registers the actual database column as never remote", async () => {
    const [column] = await runAsSystem(
      "read quote snapshot column metadata",
      () =>
        reader.prisma.$queryRaw<Array<{ column_name: string }>>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'goal_inbox_quote_snapshots'
          AND column_name = 'quoteSnapshotCiphertext' AND data_type = 'text' AND is_nullable = 'NO'
      `,
    );
    expect(column).toEqual({ column_name: "quoteSnapshotCiphertext" });
    const registry = JSON.parse(
      readFileSync(
        new URL("../../../adapters/src/secrets/secret-holder-columns.json", import.meta.url),
        "utf8",
      ),
    );
    expect(registry.neverRemote).toContain(`goal_inbox_quote_snapshots.${column?.column_name}`);
  });
});
