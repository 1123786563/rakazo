import { randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import {
  approvedGoalBindingsHoldIn,
  claimedGoalBindingsHoldIn,
} from "@rakazo/db/approved-goal-binding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem } from "../database/row-security.js";
import { requireGoalScope } from "./scope.js";

const url = process.env.DATABASE_URL;
const postgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const at = new Date("2026-01-15T12:00:00Z");
const tenant = { spaceId: randomUUID(), userId: randomUUID() };
const organizationId = randomUUID();

postgres("claimed goal bindings (PostgreSQL)", () => {
  const db = createDb(url!);
  const reader = createDb(url!);
  const write = asSystem(db.prisma, "seed claimed goal bindings");
  const read = asSystem(reader.prisma, "recheck claimed goal bindings");
  let membershipId: string;
  let botId: string;
  let threadId: string;

  beforeAll(async () => {
    await write.organization.create({
      data: { id: organizationId, name: "Test", slug: organizationId, createdAt: at },
    });
    await write.space.create({ data: { id: tenant.spaceId, organizationId, name: "Goals" } });
    await write.user.create({
      data: { id: tenant.userId, name: "Owner", email: `${tenant.userId}@example.test` },
    });
    const member = { userId: tenant.userId, organizationId, role: "owner", createdAt: at };
    await write.member.create({ data: { id: randomUUID(), ...member } });
    membershipId = (
      await write.spaceMember.create({
        data: { id: randomUUID(), spaceId: tenant.spaceId, ...member },
      })
    ).id;
    botId = (await write.bot.create({ data: { ...tenant, name: "Planner", color: "blue" } })).id;
    threadId = (
      await write.thread.create({
        data: { ...tenant, memberBotId: botId, memberUserId: tenant.userId },
      })
    ).id;
  });

  afterAll(async () => {
    try {
      await write.goal.deleteMany({ where: { spaceId: tenant.spaceId } });
      await write.organization.deleteMany({ where: { id: organizationId } });
      await write.user.deleteMany({ where: { id: tenant.userId } });
    } finally {
      await Promise.all([db.prisma.$disconnect(), reader.prisma.$disconnect()]);
      await Promise.all([db.pool.end(), reader.pool.end()]);
    }
  });

  async function fixture() {
    const goalId = randomUUID();
    const batchId = randomUUID();
    const actionId = randomUUID();
    const sourceId = "mail";
    const route = { ...tenant, botId, threadId };
    const connection = () =>
      write.connection.create({
        data: {
          ...tenant,
          connectorId: "mail",
          provider: "imap",
          displayName: "Mail",
          status: "connected",
        },
      });
    const original = await connection();
    const replacement = await connection();
    await write.goal.create({
      data: {
        id: goalId,
        spaceId: tenant.spaceId,
        ownerId: tenant.userId,
        membershipId,
        botId,
        threadId,
        creationKey: goalId,
        creationHash: goalId,
        instructionRef: "brief",
        policyRef: "policy",
        phase: "ready",
        generation: 2n,
        grantEpoch: 4n,
      },
    });
    const task = await write.task.create({
      data: { ...route, prompt: "Check draft", status: "queued" },
    });
    const { id: runId } = await write.run.create({
      data: { ...route, taskId: task.id, status: "queued", trigger: "goal" },
    });
    await write.goalBatch.create({
      data: { goalId, batchId, runId, generation: 2n, state: "open" },
    });
    await write.goalSource.create({
      data: { goalId, sourceId, epoch: 5n, bindingRef: original.id, mode: "append" },
    });
    const request = {
      inputs: ["brief@2"],
      connectionBindings: [{ sourceId, bindingRef: original.id }],
    };
    const { id: effectId } = await write.externalEffect.create({
      data: {
        spaceId: tenant.spaceId,
        runId,
        kind: "post_to_group",
        idempotencyKey: actionId,
        status: "approved",
        request,
      },
    });
    await write.goalAction.create({
      data: {
        goalId,
        batchId,
        actionId,
        effectId,
        requestHash: goalActionRequestDigest(request),
        grantEpoch: 4n,
        connectionVersion: 5n,
        state: "approved",
        attempt: 2n,
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      },
    });
    const binding = { ...tenant, goalId, batchId, runId, actionId, effectId };
    const claimed = {
      ...binding,
      attempt: 2n,
      requestHash: goalActionRequestDigest(request),
      generation: 2n,
      grantEpoch: 4n,
      memberId: membershipId,
      threadId,
      botId,
    };
    const check = (overrides: Partial<typeof claimed> = {}) =>
      withLocks((tx) => claimedGoalBindingsHoldIn(tx, { ...claimed, ...overrides }));
    const approved = () => withLocks((tx) => approvedGoalBindingsHoldIn(tx, binding));
    function withLocks(
      test: (tx: Parameters<typeof claimedGoalBindingsHoldIn>[0]) => Promise<boolean>,
    ) {
      return read.$transaction(async (tx) => {
        await requireGoalScope(tx, tenant, goalId);
        await tx.$queryRaw`SELECT id FROM goals WHERE id = ${goalId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "batchId" FROM goal_batches WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} FOR SHARE`;
        await tx.$queryRaw`SELECT id FROM runs WHERE id = ${runId} FOR SHARE`;
        await tx.$queryRaw`SELECT "actionId" FROM goal_actions WHERE "goalId" = ${goalId} AND "actionId" = ${actionId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM external_effects WHERE id = ${effectId} FOR UPDATE`;
        return test(tx);
      });
    }
    const setState = (state: string, status: string) =>
      write.$transaction(async (tx) => {
        await tx.goalAction.update({
          where: { goalId_actionId: { goalId, actionId } },
          data: { state },
        });
        await tx.externalEffect.update({ where: { id: effectId }, data: { status } });
      });
    const snapshot = async () => ({
      action: await read.goalAction.findUniqueOrThrow({
        where: { goalId_actionId: { goalId, actionId } },
      }),
      effect: await read.externalEffect.findUniqueOrThrow({ where: { id: effectId } }),
    });
    return {
      binding,
      request,
      sourceId,
      original,
      replacement,
      check,
      approved,
      setState,
      snapshot,
    };
  }

  it("keeps approved and claimed state combinations separate and reads the same attempt twice", async () => {
    const scene = await fixture();
    for (const [state, status, approved, claimed] of [
      ["approved", "approved", true, false],
      ["sending", "approved", false, false],
      ["approved", "executing", false, false],
      ["sending", "executing", false, true],
      ["denied", "executing", false, false],
    ] as const) {
      await scene.setState(state, status);
      const before = await scene.snapshot();
      expect(await scene.approved(), `${state}/${status}`).toBe(approved);
      expect(await scene.check(), `${state}/${status}`).toBe(claimed);
      expect(await scene.check()).toBe(claimed);
      expect(await scene.snapshot()).toEqual(before);
    }
  });

  it("refuses a different attempt, generation, grant, identity or original record", async () => {
    const scene = await fixture();
    const other = await fixture();
    await scene.setState("sending", "executing");
    const before = await scene.snapshot();
    for (const claim of [
      { attempt: 1n },
      { attempt: 3n },
      { attempt: 0n },
      { requestHash: "new-digest" },
      { generation: 1n },
      { grantEpoch: 3n },
      { userId: randomUUID() },
      { memberId: randomUUID() },
      { threadId: randomUUID() },
      { botId: randomUUID() },
      { effectId: other.binding.effectId },
      { runId: other.binding.runId },
      { batchId: other.binding.batchId },
      { actionId: other.binding.actionId },
    ]) {
      expect(await scene.check(claim)).toBe(false);
    }
    expect(await scene.check()).toBe(true);
    expect(await scene.snapshot()).toEqual(before);
  });

  it("refuses a same-epoch rebind, loss of the original connection, and substituted request bytes", async () => {
    const scene = await fixture();
    await scene.setState("sending", "executing");
    const where = { goalId_sourceId: { goalId: scene.binding.goalId, sourceId: scene.sourceId } };
    await write.goalSource.update({ where, data: { bindingRef: scene.replacement.id } });
    const before = await scene.snapshot();
    expect(await scene.check()).toBe(false);
    await write.goalSource.update({
      where,
      data: { bindingRef: scene.original.id, enabled: false },
    });
    expect(await scene.check()).toBe(false);
    await write.goalSource.update({ where, data: { enabled: true } });
    await write.connection.update({
      where: { id: scene.original.id },
      data: { status: "disconnected" },
    });
    expect(await scene.check()).toBe(false);
    expect(await scene.snapshot()).toEqual(before);
    await write.connection.update({
      where: { id: scene.original.id },
      data: { status: "connected" },
    });
    expect(await scene.check()).toBe(true);
    await write.externalEffect.update({
      where: { id: scene.binding.effectId },
      data: { request: { ...scene.request, inputs: ["brief@3"] } },
    });
    const changed = await scene.snapshot();
    expect(await scene.check()).toBe(false);
    expect(await scene.snapshot()).toEqual(changed);
    await expect(
      write.goalAction.update({
        where: {
          goalId_actionId: { goalId: scene.binding.goalId, actionId: scene.binding.actionId },
        },
        data: { requestHash: goalActionRequestDigest({ ...scene.request, inputs: ["brief@3"] }) },
      }),
    ).rejects.toThrow("A goal action keeps the binding it was written with");
    expect(await scene.snapshot()).toEqual(changed);
  });
});
