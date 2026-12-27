import { randomUUID } from "node:crypto";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PrismaClient } from "../database/client.js";
import { createDb } from "../database/client.js";
import { asSystem, runAsTenant } from "../database/row-security.js";
import { createGoalDb } from "./index.js";
import { IdempotencyConflictError } from "./journal.js";

const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
type Member = { userId: string; membershipId: string; threadId: string };

describePostgres("explicit goal draft permits", () => {
  const suffix = randomUUID();
  const organization = `goal-create-org-${suffix}`;
  const space = `goal-create-space-${suffix}`;
  const otherSpace = `goal-create-other-${suffix}`;
  let runtime: ReturnType<typeof createDb>;
  let prisma: PrismaClient;
  let system: PrismaClient;
  let botId = "";
  let ada: Member;
  let bea: Member;
  let inbox = "";
  let archive = "";
  const userIds: string[] = [];

  const addUser = async (name: string): Promise<{ userId: string }> => {
    const userId = `goal-create-${name}-${suffix}`;
    userIds.push(userId);
    await system.user.create({
      data: { id: userId, name, email: `${userId}@example.test`, emailVerified: false },
    });
    await system.member.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    return { userId };
  };

  // A member instance in the Space, with its private chat with the Space's planner.
  const join = async (user: { userId: string }, chatBotId = botId): Promise<Member> => {
    const membership = await system.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId: organization,
        spaceId: space,
        userId: user.userId,
        role: "owner",
        createdAt: new Date(),
      },
    });
    const thread = await system.thread.create({
      data: {
        spaceId: space,
        userId: user.userId,
        memberBotId: chatBotId,
        memberUserId: user.userId,
      },
    });
    return { userId: user.userId, membershipId: membership.id, threadId: thread.id };
  };

  const addConnection = (spaceId: string, userId: string, displayName: string): Promise<string> =>
    system.connection
      .create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName,
          status: "connected",
        },
        select: { id: true },
      })
      .then((row) => row.id);

  beforeAll(async () => {
    runtime = createDb(databaseUrl!, { encryptContent: true });
    prisma = runtime.prisma;
    system = asSystem(prisma);
    const now = new Date();
    await system.organization.create({
      data: { id: organization, name: "Goal create", slug: organization, createdAt: now },
    });
    await system.space.create({ data: { id: space, organizationId: organization, name: "Goals" } });
    await system.space.create({
      data: { id: otherSpace, organizationId: organization, name: "Other" },
    });
    const adaUser = await addUser("ada");
    const beaUser = await addUser("bea");
    botId = (
      await system.bot.create({
        data: { spaceId: space, userId: adaUser.userId, name: "Planner", color: "blue" },
      })
    ).id;
    ada = await join(adaUser);
    bea = await join(beaUser);
    inbox = await addConnection(space, adaUser.userId, "Inbox");
    archive = await addConnection(space, adaUser.userId, "Archive");
  });

  afterAll(async () => {
    if (!runtime) return;
    await runtime.prisma.$disconnect();
    await runtime.pool.end();
  });

  const actor = () => ({ spaceId: space, userId: ada.userId });
  const selection = () => ({ threadId: ada.threadId, botId });
  const intent = () =>
    normalizeCreateGoal(
      {
        ...selection(),
        commandId: randomUUID(),
        instruction: "Review the selected inbox",
        sourceSelections: [inbox],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "0", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    );

  it("keeps unconfigured permits closed and scopes the read to the current private chat", async () => {
    const { goals } = createGoalDb(prisma, undefined, "draft-permit");
    expect(Reflect.ownKeys(goals).sort()).toEqual(["createPermittedDraft", "readDraftPermit"]);
    await expect(goals.readDraftPermit(actor(), selection())).resolves.toBeNull();
    await expect(
      goals.readDraftPermit({ spaceId: space, userId: bea.userId }, selection()),
    ).rejects.toThrow();
    const request = intent();
    await expect(goals.createPermittedDraft(actor(), request, "1")).rejects.toThrow();
    expect(await system.goal.count({ where: { creationKey: request.commandId } })).toBe(0);
  });

  it("revalidates version, scope and deadline before the first write and preserves the same-key replay", async () => {
    const { goals } = createGoalDb(prisma, undefined, "draft-permit");
    const admin = createDb(process.env.DATABASE_MIGRATION_URL!);
    const other = createDb(databaseUrl!, { encryptContent: true });
    try {
      await admin.prisma.$executeRaw`
        INSERT INTO goal_draft_permits VALUES (
          ${space}, ${ada.membershipId}, ${ada.threadId}, ${botId}, ARRAY[${inbox}]::text[],
          'USD', 0, clock_timestamp() + interval '1 hour', 1, NULL
        )
      `;
      await runAsTenant(actor(), async () => {
        expect(await prisma.$queryRaw`SELECT 1 FROM goal_draft_permits`).toEqual([]);
      });
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 2, sources = ARRAY[${inbox}, ${archive}]::text[]
        WHERE member_id = ${ada.membershipId}
      `;
      const disconnected = intent();
      expect(await goals.readDraftPermit(actor(), selection())).toMatchObject({
        sources: [inbox, archive],
        version: "2",
      });
      await system.connection.delete({ where: { id: archive } });
      await expect(goals.readDraftPermit(actor(), selection())).resolves.toBeNull();
      await expect(goals.createPermittedDraft(actor(), disconnected, "2")).rejects.toThrow();
      expect(await system.goal.count({ where: { creationKey: disconnected.commandId } })).toBe(0);
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 3, sources = ARRAY[${inbox}]::text[]
        WHERE member_id = ${ada.membershipId}
      `;
      const projection = await createGoalDb(
        other.prisma,
        undefined,
        "draft-permit",
      ).goals.readDraftPermit(actor(), selection());
      expect(projection).toMatchObject({
        sources: [inbox],
        currency: "USD",
        capMicros: "0",
        version: "3",
      });
      const request = intent();
      await expect(
        goals.createPermittedDraft(actor(), { ...request, sourceSelections: [archive] }, "3"),
      ).rejects.toThrow();
      await expect(
        goals.createPermittedDraft(
          actor(),
          { ...request, budgetSelection: { capMicros: "1", currency: "USD" } },
          "3",
        ),
      ).rejects.toThrow();
      await expect(
        goals.createPermittedDraft(
          actor(),
          { ...request, budgetSelection: { capMicros: "0", currency: "CAD" } },
          "3",
        ),
      ).rejects.toThrow();
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 4 WHERE member_id = ${ada.membershipId}
      `;
      await expect(goals.createPermittedDraft(actor(), request, "3")).rejects.toThrow();
      expect(await system.goal.count({ where: { creationKey: request.commandId } })).toBe(0);
      const created = await goals.createPermittedDraft(actor(), request, "4");
      expect(
        await Promise.all([
          system.run.count({ where: { spaceId: space } }),
          system.goalTimer.count({ where: { goalId: created.id } }),
          system.goalOutbox.count({ where: { goalId: created.id } }),
          system.payment.count({ where: { spaceId: space } }),
        ]),
      ).toEqual([0, 0, 0, 0]);
      expect(created.phase).toBe("idle");
      expect(created.sources.map((source) => source.sourceId)).toEqual([inbox]);
      expect(await asSystem(other.prisma).goal.count({ where: { id: created.id } })).toBe(1);
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 5, expires_at = clock_timestamp()
        WHERE member_id = ${ada.membershipId}
      `;
      const fresh = intent();
      await expect(goals.createPermittedDraft(actor(), fresh, "5")).rejects.toThrow();
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 6, revoked_at = clock_timestamp(),
          expires_at = clock_timestamp() + interval '1 hour'
        WHERE member_id = ${ada.membershipId}
      `;
      await expect(goals.createPermittedDraft(actor(), fresh, "6")).rejects.toThrow();
      expect(await system.goal.count({ where: { creationKey: fresh.commandId } })).toBe(0);
      await expect(goals.createPermittedDraft(actor(), request, "4")).resolves.toEqual(created);
      await admin.prisma.$executeRaw`
        UPDATE goal_draft_permits SET version = 7, trial_cap_micros = 10,
          revoked_at = NULL, expires_at = clock_timestamp() + interval '1 hour'
        WHERE member_id = ${ada.membershipId}
      `;
      const paid = { ...intent(), budgetSelection: { capMicros: "10", currency: "USD" } };
      const aboveCap = { ...paid, budgetSelection: { ...paid.budgetSelection, capMicros: "11" } };
      const independent = createGoalDb(other.prisma, undefined, "draft-permit").goals;
      await expect(independent.readDraftPermit(actor(), selection())).resolves.toMatchObject({
        capMicros: "10",
        version: "7",
      });
      await expect(goals.createPermittedDraft(actor(), aboveCap, "7")).rejects.toThrow();
      await expect(goals.createPermittedDraft(actor(), paid, "6")).rejects.toThrow();
      await expect(
        goals.createPermittedDraft({ ...actor(), userId: bea.userId }, paid, "7"),
      ).rejects.toThrow();
      expect(await system.goal.count({ where: { creationKey: paid.commandId } })).toBe(0);

      const [first, second] = await Promise.all([
        goals.createPermittedDraft(actor(), paid, "7"),
        independent.createPermittedDraft(actor(), paid, "7"),
      ]);
      expect(second).toEqual(first);
      expect(first.phase).toBe("idle");
      await expect(independent.createPermittedDraft(actor(), aboveCap, "7")).rejects.toThrow(
        IdempotencyConflictError,
      );
      expect(await system.goal.count({ where: { creationKey: paid.commandId } })).toBe(1);
      expect(
        await Promise.all([
          system.run.count({ where: { spaceId: space } }),
          system.goalTimer.count({ where: { goalId: first.id } }),
          system.goalOutbox.count({ where: { goalId: first.id } }),
          system.payment.count({ where: { spaceId: space } }),
        ]),
      ).toEqual([0, 0, 0, 0]);
    } finally {
      await Promise.all([admin.prisma.$disconnect(), other.prisma.$disconnect()]);
      await Promise.all([admin.pool.end(), other.pool.end()]);
    }
  });
});
