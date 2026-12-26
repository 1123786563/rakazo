import { randomBytes, randomUUID } from "node:crypto";
import type { GoalSession, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  ContentDecryptionError,
  contentEncryptionOf,
  createDb,
  LocalKeyProvider,
  runAsTenant,
  sealGoalDisplayTitle,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { listGoals, readGoal } from "@rakazo/db/goal-queries";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGoalReads, goalReadPorts } from "./read.js";

const url = process.env.DATABASE_URL;

describe.skipIf(process.env.VERIFY_DATABASE !== "1" || !url)("goal display title reads", () => {
  const organizationId = randomUUID();
  const owner = { userId: randomUUID(), spaceId: randomUUID() } satisfies GoalSession;
  const otherMember = { ...owner, userId: randomUUID() };
  const otherSpace = { ...owner, spaceId: randomUUID() };
  const titled = randomUUID();
  const older = randomUUID();
  const title = "Review the quarterly plan";
  let writer: ReturnType<typeof createDb>;
  let reader: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let reads: ReturnType<typeof createGoalReads>;
  let ciphertext: string;

  const setCiphertext = (id: string, displayTitleCiphertext: string | null) =>
    system.goal.update({ where: { id }, data: { displayTitleCiphertext } });

  beforeAll(async () => {
    const keyProvider = new LocalKeyProvider([{ id: "goal-display-test", key: randomBytes(32) }]);
    writer = createDb(url!, { keyProvider, encryptContent: true });
    reader = createDb(url!, { keyProvider, encryptContent: true });
    system = asSystem(writer.prisma, "seed display title reads");
    reads = createGoalReads(goalReadPorts(reader.prisma));

    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, name: "Goal reads", slug: organizationId, createdAt },
    });
    for (const spaceId of [owner.spaceId, otherSpace.spaceId]) {
      await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    }
    for (const userId of [owner.userId, otherMember.userId]) {
      await system.user.create({
        data: { id: userId, name: "Reader", email: `${userId}@example.test`, emailVerified: false },
      });
      await system.member.create({
        data: { id: randomUUID(), organizationId, userId, role: "owner", createdAt },
      });
    }
    const membershipId = randomUUID();
    for (const session of [owner, otherMember, otherSpace]) {
      await system.spaceMember.create({
        data: {
          ...session,
          organizationId,
          id: session === owner ? membershipId : randomUUID(),
          role: "owner",
          createdAt,
        },
      });
    }
    const { id: botId } = await system.bot.create({
      data: { ...owner, name: "Planner", color: "blue" },
    });
    const { id: threadId } = await system.thread.create({
      data: { ...owner, memberUserId: owner.userId, memberBotId: botId },
    });
    for (const [id, phase] of [
      [titled, "running"],
      [older, "idle"],
    ] as const) {
      await system.goal.create({
        data: {
          id,
          spaceId: owner.spaceId,
          ownerId: owner.userId,
          membershipId,
          botId,
          threadId,
          creationKey: id,
          creationHash: id,
          instructionRef: "test-instruction",
          policyRef: "test-policy",
          phase,
          revision: 1n,
        },
      });
    }
    const encryption = contentEncryptionOf(writer.prisma);
    if (!encryption) throw new Error("Expected a content encryption context");
    const sealedTitle = await sealGoalDisplayTitle(
      { goalId: titled, ownerId: owner.userId, spaceId: owner.spaceId, encryption },
      title,
    );
    if (sealedTitle === null) throw new Error("Expected a sealed title");
    ciphertext = sealedTitle;
    await setCiphertext(titled, ciphertext);
  });

  afterAll(async () => {
    if (!writer) return;
    try {
      await system.goal.deleteMany({ where: { spaceId: owner.spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: { in: [owner.userId, otherMember.userId] } } });
    } finally {
      await reader?.prisma.$disconnect();
      await reader?.pool.end();
      await writer.prisma.$disconnect();
      await writer.pool.end();
    }
  });

  it("opens the committed title in detail and the returned page, preserving the cursor shape", async () => {
    expect(await reads.get(owner, { goalId: titled })).toEqual({
      unchanged: false,
      snapshot: { id: titled, revision: 1n, phase: "running", displayTitle: title, sources: [] },
    });
    const page = await reads.list(owner, { limit: 1 });
    expect(page.items).toMatchObject([{ id: titled, displayTitle: title }]);
    expect(page.items[0]).not.toHaveProperty("displayTitleCiphertext");
    expect(JSON.parse(Buffer.from(page.nextCursor!, "base64url").toString("utf8"))).toEqual({
      v: 1,
      u: owner.userId,
      s: owner.spaceId,
      f: "all",
      p: 2,
      t: expect.any(String),
      i: titled,
    });
    expect(await reads.list(owner, { limit: 1, after: page.nextCursor })).toMatchObject({
      items: [{ id: older, displayTitle: null }],
      nextCursor: null,
    });
  });

  it("returns null for legacy and explicitly cleared titles", async () => {
    await setCiphertext(titled, null);
    try {
      for (const goalId of [older, titled]) {
        expect(await reads.get(owner, { goalId })).toMatchObject({
          unchanged: false,
          snapshot: { displayTitle: null },
        });
      }
      expect((await reads.list(owner, { limit: 2 })).items).toMatchObject([
        { id: titled, displayTitle: null },
        { id: older, displayTitle: null },
      ]);
    } finally {
      await setCiphertext(titled, ciphertext);
    }
  });

  it("matches a known revision without opening an unreadable title", async () => {
    await setCiphertext(titled, "unreadable");
    try {
      expect(await reads.get(owner, { goalId: titled, knownRevision: "1" })).toEqual({
        unchanged: true,
        revision: 1n,
      });
    } finally {
      await setCiphertext(titled, ciphertext);
    }
  });

  it("opens only the returned row when the extra pagination probe cannot be opened", async () => {
    await setCiphertext(older, ciphertext);
    try {
      const page = await reads.list(owner, { limit: 1 });
      expect(page.items).toMatchObject([{ id: titled, displayTitle: title }]);
      expect(page.nextCursor).toEqual(expect.any(String));
      await expect(reads.list(owner, { limit: 1, after: page.nextCursor })).rejects.toBeInstanceOf(
        ContentDecryptionError,
      );
    } finally {
      await setCiphertext(older, null);
    }
  });

  it("keeps owner and Space authorization and rejects a cursor from another Space", async () => {
    for (const session of [otherMember, otherSpace]) {
      await expect(reads.get(session, { goalId: titled })).rejects.toMatchObject({
        kind: "NOT_FOUND",
        code: "NOT_FOUND",
      });
      expect(await reads.list(session, { limit: 2 })).toEqual({ items: [], nextCursor: null });
    }
    const { nextCursor } = await reads.list(owner, { limit: 1 });
    expect(nextCursor).toEqual(expect.any(String));
    await expect(reads.list(otherSpace, { limit: 1, after: nextCursor })).rejects.toMatchObject({
      kind: "BAD_REQUEST",
      code: "invalid_cursor",
    });
  });

  it("refuses a sealed title when a direct caller omits the encryption context", async () => {
    const missingContext = {
      name: "ContentDecryptionError",
      message: "Goal display title cannot be opened without content encryption",
    };
    await expect(
      runAsTenant(owner, () =>
        reader.prisma.$transaction(
          (tx) => readGoal(tx, owner, titled),
          THREAD_LOCK_TRANSACTION_OPTIONS,
        ),
      ),
    ).rejects.toMatchObject(missingContext);
    await expect(
      runAsTenant(owner, () =>
        reader.prisma.$transaction(
          (tx) => listGoals(tx, owner, "all", null, 1),
          THREAD_LOCK_TRANSACTION_OPTIONS,
        ),
      ),
    ).rejects.toMatchObject(missingContext);
  });

  it("rejects another goal's ciphertext without changing the persisted rows", async () => {
    await setCiphertext(older, ciphertext);
    try {
      await expect(reads.get(owner, { goalId: older })).rejects.toBeInstanceOf(
        ContentDecryptionError,
      );
      await expect(reads.list(owner, { limit: 2 })).rejects.toBeInstanceOf(ContentDecryptionError);
      for (const id of [older, titled]) {
        expect(
          await system.goal.findUniqueOrThrow({
            where: { id },
            select: { displayTitleCiphertext: true, revision: true },
          }),
        ).toEqual({ displayTitleCiphertext: ciphertext, revision: 1n });
      }
    } finally {
      await setCiphertext(older, null);
    }
  });
});
