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
  const ciphertext = "synthetic-sealed-snapshot";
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
    const read = () => asSystem(reader.prisma).goalInbox.findUniqueOrThrow({ where: key(1n) });
    expect(await read()).toMatchObject({ ...event, quoteSnapshotCiphertext: null });
    await asSystem(writer.prisma).goalInbox.update({
      where: key(1n),
      data: { quoteSnapshotCiphertext: ciphertext },
    });
    expect(await read()).toMatchObject({ ...event, quoteSnapshotCiphertext: ciphertext });
    await expect(
      asSystem(writer.prisma).goalInbox.create({
        data: { ...event, seq: 9n, eventKey: "ordinary" },
      }),
    ).rejects.toMatchObject({ code: "P2002" });
  });

  it("keeps snapshot rows behind the inbox policies and rolls back an aborted write", async () => {
    await asSystem(writer.prisma).goalInbox.create({
      data: { ...event, seq: 2n, eventKey: "private", quoteSnapshotCiphertext: ciphertext },
    });
    const readAs = (memberId: string) =>
      runAsTenant({ spaceId, userId: memberId }, () =>
        reader.prisma.goalInbox.findUnique({
          where: key(2n),
          select: { eventKey: true, quoteSnapshotCiphertext: true },
        }),
      );
    expect(await readAs(userId)).toEqual({
      eventKey: "private",
      quoteSnapshotCiphertext: ciphertext,
    });
    expect(await readAs(otherUserId)).toBeNull();
    expect(
      await runAsTenant({ spaceId, userId }, () =>
        writer.prisma.goalInbox.updateMany({
          where: { goalId, seq: 2n },
          data: { quoteSnapshotCiphertext: "unauthorized" },
        }),
      ),
    ).toEqual({ count: 0 });

    await expect(
      runAsSystem("abort quote snapshot write", () =>
        writer.prisma.$transaction(async (tx) => {
          await tx.goalInbox.update({
            where: key(2n),
            data: { quoteSnapshotCiphertext: "rolled-back" },
          });
          throw new Error("abort snapshot update");
        }),
      ),
    ).rejects.toThrow("abort snapshot update");
    expect(
      await asSystem(reader.prisma).goalInbox.findUniqueOrThrow({ where: key(2n) }),
    ).toMatchObject({ quoteSnapshotCiphertext: ciphertext });
  });

  it("registers the actual database column as never remote", async () => {
    const [{ column_name }] = await runAsSystem(
      "read quote snapshot column metadata",
      () =>
        reader.prisma.$queryRaw<Array<{ column_name: string }>>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'goal_inbox'
          AND column_name = 'quoteSnapshotCiphertext' AND data_type = 'text'
          AND is_nullable = 'YES' AND column_default IS NULL
      `,
    );
    const registry = JSON.parse(
      readFileSync(
        new URL("../../../adapters/src/secrets/secret-holder-columns.json", import.meta.url),
        "utf8",
      ),
    );
    expect(registry.neverRemote).toContain(`goal_inbox.${column_name}`);
  });
});
