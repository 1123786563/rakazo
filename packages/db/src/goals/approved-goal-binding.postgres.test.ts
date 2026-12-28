import { randomUUID } from "node:crypto";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { approvedGoalBindingsHoldIn } from "@rakazo/db/approved-goal-binding";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem } from "../database/row-security.js";
import { requireGoalScope } from "./scope.js";

const url = process.env.DATABASE_URL;
const postgres = process.env.VERIFY_DATABASE === "1" && url ? describe : describe.skip;
const at = new Date("2026-01-15T12:00:00Z");
const tenant = { spaceId: randomUUID(), userId: randomUUID() };
const organizationId = randomUUID();

postgres("approved goal bindings (PostgreSQL)", () => {
  const db = createDb(url!);
  const reader = createDb(url!);
  const write = asSystem(db.prisma, "seed approved goal bindings");
  const read = asSystem(reader.prisma, "recheck approved goal bindings");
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

  async function fixture(requestHash?: string) {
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
        requestHash: requestHash ?? goalActionRequestDigest(request),
        grantEpoch: 4n,
        connectionVersion: 5n,
        state: "approved",
        expiresAt: new Date("2099-01-01T00:00:00Z"),
      },
    });
    const binding = { ...tenant, goalId, batchId, runId, actionId, effectId };
    const check = (claim = binding) =>
      read.$transaction(async (tx) => {
        await requireGoalScope(tx, tenant, goalId);
        await tx.$queryRaw`SELECT id FROM goals WHERE id = ${goalId} FOR UPDATE`;
        await tx.$queryRaw`SELECT "batchId" FROM goal_batches WHERE "goalId" = ${goalId} AND "batchId" = ${batchId} FOR SHARE`;
        await tx.$queryRaw`SELECT "actionId" FROM goal_actions WHERE "goalId" = ${goalId} AND "actionId" = ${actionId} FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM external_effects WHERE id = ${effectId} FOR UPDATE`;
        return approvedGoalBindingsHoldIn(tx, claim);
      });
    const snapshot = async () => ({
      action: await read.goalAction.findUniqueOrThrow({
        where: { goalId_actionId: { goalId, actionId } },
      }),
      effect: await read.externalEffect.findUniqueOrThrow({ where: { id: effectId } }),
    });
    return { binding, request, sourceId, original, replacement, check, snapshot };
  }

  it("uses the stored request and the exact live binding without writing", async () => {
    const scene = await fixture();
    const before = await scene.snapshot();
    await expect(scene.check()).resolves.toBe(true);
    expect(await scene.snapshot()).toEqual(before);
  });

  it("refuses a same-owner same-epoch replacement and a disconnected original", async () => {
    const scene = await fixture();
    const where = { goalId_sourceId: { goalId: scene.binding.goalId, sourceId: scene.sourceId } };
    await write.goalSource.update({ where, data: { bindingRef: scene.replacement.id } });
    const before = await scene.snapshot();
    await expect(scene.check()).resolves.toBe(false);
    await write.goalSource.update({ where, data: { bindingRef: scene.original.id } });
    await write.connection.update({
      where: { id: scene.original.id },
      data: { status: "disconnected" },
    });
    await expect(scene.check()).resolves.toBe(false);
    expect(await scene.snapshot()).toEqual(before);
  });

  it("refuses another batch, run, effect or subject and a newer grant", async () => {
    const scene = await fixture();
    const other = await fixture();
    const before = await scene.snapshot();
    for (const claim of [
      { batchId: other.binding.batchId },
      { runId: other.binding.runId },
      { effectId: other.binding.effectId },
      { userId: randomUUID() },
    ]) {
      await expect(scene.check({ ...scene.binding, ...claim })).resolves.toBe(false);
    }
    await write.goal.update({ where: { id: scene.binding.goalId }, data: { grantEpoch: 5n } });
    await expect(scene.check()).resolves.toBe(false);
    expect(await scene.snapshot()).toEqual(before);
  });

  it("rejects a substituted request and a missing approval digest without writes", async () => {
    const scene = await fixture();
    const where = { id: scene.binding.effectId };
    await write.externalEffect.update({
      where,
      data: { request: { ...scene.request, inputs: ["brief@3"] } },
    });
    const substituted = await scene.snapshot();
    await expect(scene.check()).resolves.toBe(false);
    expect(await scene.snapshot()).toEqual(substituted);
    const withoutDigest = await fixture("unavailable");
    const missing = await withoutDigest.snapshot();
    await expect(withoutDigest.check()).resolves.toBe(false);
    expect(await withoutDigest.snapshot()).toEqual(missing);
  });
});
