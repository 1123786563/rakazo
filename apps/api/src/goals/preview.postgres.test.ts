import { createHash, randomUUID } from "node:crypto";
import { LocalArtifactStore } from "@rakazo/adapters";
import { deliveryKey } from "@rakazo/core";
import { asSystem, createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { previewGoalResult } from "./preview.js";

const url = process.env.DATABASE_URL;
describe.runIf(process.env.VERIFY_DATABASE === "1" && url)("private result preview", () => {
  const spaceId = randomUUID();
  const organizationId = randomUUID();
  const userId = randomUUID();
  const goalId = randomUUID();
  const artifactRef = randomUUID();
  const membershipId = randomUUID();
  const scope = { spaceId, userId };
  const input = { goalId, artifactRef, resultVersion: "1" };
  const body = Buffer.from("Private summary");
  const hash = createHash("sha256").update(body).digest("hex");
  let db: ReturnType<typeof createDb>;
  let system: typeof db.prisma;
  beforeAll(async () => {
    db = createDb(url!);
    system = asSystem(db.prisma);
    const createdAt = new Date();
    await system.organization.create({
      data: { id: organizationId, slug: organizationId, name: "Studio", createdAt },
    });
    await system.user.create({
      data: { id: userId, email: `${userId}@example.test`, name: "Owner", emailVerified: false },
    });
    const member = { organizationId, userId, role: "owner", createdAt };
    await system.member.create({ data: { ...member, id: randomUUID() } });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Work" } });
    await system.spaceMember.create({ data: { ...member, id: membershipId, spaceId } });
    const { id: botId } = await system.bot.create({
      data: { ...scope, name: "Helper", color: "blue", conversationMode: "private" },
    });
    const { id: threadId } = await system.thread.create({
      data: { ...scope, memberBotId: botId, memberUserId: userId },
    });
    const anchor = { ...scope, botId, threadId };
    const { id: taskId } = await system.task.create({
      data: { ...anchor, prompt: "Read", status: "completed" },
    });
    const { id: runId } = await system.run.create({
      data: { ...anchor, taskId, status: "completed", trigger: "goal" },
    });
    await system.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        threadId,
        botId,
        creationKey: goalId,
        creationHash: "fixture",
        instructionRef: "private",
        policyRef: "read",
      },
    });
    await system.goal.update({ where: { id: goalId }, data: { resultVersion: 1n } });
    const batch = { goalId, batchId: "b1", generation: 1n };
    await system.goalBatch.create({ data: { ...batch, runId, state: "closed" } });
    await system.artifact.create({
      data: {
        ...scope,
        id: artifactRef,
        memberUserId: userId,
        botId,
        runId,
        name: "brief.txt",
        mimeType: "text/plain",
        size: body.length,
        hash,
        storageKey: "private-brief",
      },
    });
    await system.goalCheckpoint.create({
      data: { ...batch, version: 1n, stepKey: "result@1", progress: { artifactRef, digest: hash } },
    });
    const payloadHash = createHash("sha256")
      .update(JSON.stringify(["goal-result", artifactRef, "1"]))
      .digest("hex");
    await system.goalOutbox.create({
      data: {
        goalId,
        deliveryKey: deliveryKey(goalId, "1", userId, "inbox"),
        recipientKey: userId,
        channel: "inbox",
        generation: 1n,
        grantEpoch: 1n,
        bodyRef: artifactRef,
        payloadHash,
        notBefore: createdAt,
        state: "pending",
      },
    });
  });
  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });
  it("reads only the authorized result and rechecks after storage returns", async () => {
    let reads = 0;
    let bytes = body;
    let revoke = false;
    const artifacts = new (class extends LocalArtifactStore {
      override async getBounded(
        ...[key, context, limit]: Parameters<LocalArtifactStore["getBounded"]>
      ) {
        reads++;
        expect(key).toBe("private-brief");
        expect(context).toMatchObject(scope);
        expect(limit).toBe(body.length);
        if (revoke)
          await system.artifact.update({
            where: { id: artifactRef },
            data: { memberUserId: null },
          });
        return bytes;
      }
    })("unused");
    const deps = { prisma: db.prisma, artifacts };
    expect(await previewGoalResult(deps, scope, { ...input, resultVersion: "2" })).toBeNull();
    expect(
      await previewGoalResult(deps, scope, { ...input, artifactRef: randomUUID() }),
    ).toBeNull();
    expect(await previewGoalResult(deps, { ...scope, userId: randomUUID() }, input)).toBeNull();
    const where = { id: artifactRef };
    await system.artifact.update({ where, data: { mimeType: "text/html" } });
    expect(await previewGoalResult(deps, scope, input)).toBeNull();
    await system.artifact.update({ where, data: { mimeType: "text/plain", size: 262_145 } });
    expect(await previewGoalResult(deps, scope, input)).toBeNull();
    await system.artifact.update({ where, data: { size: body.length } });
    expect(reads).toBe(0);
    expect(await previewGoalResult(deps, scope, input)).toEqual({ content: body.toString() });
    bytes = Buffer.alloc(body.length, 65);
    expect(await previewGoalResult(deps, scope, input)).toBeNull();
    bytes = body;
    revoke = true;
    expect(await previewGoalResult(deps, scope, input)).toBeNull();
    expect(reads).toBe(3);
  });
});
