import { randomUUID } from "node:crypto";
import { createRouterClient } from "@orpc/server";
import { AppBootstrapSchema } from "@rakazo/contracts";
import { asSystem, createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { RouterDeps } from "../router.js";
import { createRouter } from "../router.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("goal trial bootstrap", () => {
  const organizationId = randomUUID();
  const trialSpace = randomUUID();
  const otherSpace = randomUUID();
  const first = actor(trialSpace);
  const second = actor(otherSpace);
  let db: ReturnType<typeof createDb>;

  function actor(spaceId: string) {
    const userId = randomUUID();
    return { userId, spaceId, email: `${userId}@example.test`, isDeploymentOwner: false };
  }

  beforeAll(async () => {
    db = createDb(url!, { encryptContent: true });
    const setup = asSystem(db.prisma);
    const createdAt = new Date();
    await setup.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Studio", createdAt },
    });
    for (const { userId, spaceId, email } of [first, second]) {
      await setup.user.create({ data: { id: userId, name: "Planner", email } });
      const member = { organizationId, userId, role: "owner", createdAt };
      await setup.member.create({ data: { id: randomUUID(), ...member } });
      await setup.space.create({ data: { id: spaceId, organizationId, name: "Quotes" } });
      await setup.spaceMember.create({ data: { id: randomUUID(), spaceId, ...member } });
    }
    await setup.spaceMember.create({
      data: {
        id: randomUUID(),
        organizationId,
        userId: first.userId,
        role: "owner",
        createdAt,
        spaceId: otherSpace,
      },
    });
  });

  afterAll(async () => {
    if (!db) return;
    try {
      const setup = asSystem(db.prisma);
      await setup.organization.deleteMany({ where: { id: organizationId } });
      await setup.user.deleteMany({ where: { id: { in: [first.userId, second.userId] } } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  const current = { supported: [1] };
  const trial = {
    spaceId: trialSpace,
    required: 1,
    producers: [current],
    consumers: { api: [current], worker: [current] },
  };

  function trialRouter(goalTrial?: RouterDeps["goalTrial"]) {
    return createRouter({
      prisma: db.prisma,
      goalTrial,
      env: {
        defaultProvider: "fake",
        defaultModel: "example",
        webOrigin: "http://127.0.0.1:5173",
        sandboxProvider: "fake",
      },
      events: {},
      jobs: {},
      dataDir: "/tmp/rakazo-goal-test",
    } as unknown as RouterDeps);
  }

  function client(goalTrial?: RouterDeps["goalTrial"], who: typeof first | null = first) {
    return createRouterClient(trialRouter(goalTrial), { context: { actor: who } });
  }

  it("advertises the trial only in the authenticated Space", async () => {
    const bootstrap = await client(trial).bootstrap({ inbox: true });
    expect(bootstrap).toMatchObject({
      goalsEnabled: true,
      me: { spaceId: first.spaceId, userId: first.userId },
    });
    expect(AppBootstrapSchema.parse(bootstrap).goalsEnabled).toBe(true);
    expect(await client(trial, second).bootstrap({ inbox: true })).toMatchObject({
      goalsEnabled: false,
      me: { spaceId: second.spaceId, userId: second.userId },
    });
    await expect(client(trial, null).bootstrap({ inbox: true })).rejects.toMatchObject({
      code: "UNAUTHORIZED",
    });
  });

  it("recomputes the trial flag when the same member switches Spaces", async () => {
    const router = trialRouter(trial);
    for (const spaceId of [trialSpace, otherSpace, trialSpace]) {
      const actor = { ...first, spaceId };
      const member = createRouterClient(router, { context: { actor } });
      expect(await member.bootstrap({})).toMatchObject({
        goalsEnabled: spaceId === trialSpace,
        me: { userId: first.userId, spaceId },
      });
    }
  });

  it("closes for missing configuration and an incompatible process", async () => {
    expect((await client().bootstrap({})).goalsEnabled).toBe(false);
    const missingWorker = { ...trial, consumers: { api: [current, current], worker: [] } };
    expect((await client(missingWorker).bootstrap({})).goalsEnabled).toBe(false);
    const oldConsumer = { ...trial, consumers: { api: [current], worker: [{ supported: [0] }] } };
    expect((await client(oldConsumer).bootstrap({})).goalsEnabled).toBe(false);

    const { goalsEnabled: _goalsEnabled, ...legacy } = await client(trial).bootstrap({});
    expect(AppBootstrapSchema.parse(legacy)).not.toHaveProperty("goalsEnabled");
  });
});
