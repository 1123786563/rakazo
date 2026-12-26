import { createHash, randomUUID } from "node:crypto";
import { goalJobKey } from "@rakazo/adapter-kit";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import type { Prisma, PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createPool,
  provisionMessagingIdentity,
  runAsSystem,
  stageDeliveryIn,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalBackups } from "./backup.js";
import { createDeliveryClaims } from "./send-claim.js";

const runtimeUrl = process.env.DATABASE_URL;
const ownerUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres =
  process.env.VERIFY_DATABASE === "1" && runtimeUrl && ownerUrl ? describe : describe.skip;

describePostgres("claim goal delivery (PostgreSQL)", () => {
  let db: ReturnType<typeof createDb>;
  let system: PrismaClient;
  let owner: Pool;
  let jobs: GraphileJobPublisher;

  beforeAll(() => {
    db = createDb(runtimeUrl!);
    system = asSystem(db.prisma);
    owner = createPool(ownerUrl!);
    jobs = new GraphileJobPublisher(db.pool);
  });

  afterAll(async () => {
    await jobs?.close();
    await owner?.end();
    if (db) {
      await db.prisma.$disconnect();
      await db.pool.end();
    }
  });

  async function fixture(
    options: { quietUntil?: Date; expiresAt?: Date; generation?: bigint } = {},
  ) {
    const generation = options.generation ?? 7n;
    const goalId = randomUUID();
    const address = `goal-claim-${goalId}@example.test`;
    const chat = await runAsSystem("goal claim fixture", () =>
      provisionMessagingIdentity(db.prisma, { provider: "email", address }),
    );
    const membership = await system.spaceMember.findFirstOrThrow({
      where: { spaceId: chat.spaceId, userId: chat.userId },
    });
    const identity = await system.messagingIdentity.findFirstOrThrow({
      where: { botId: chat.botId, userId: chat.userId },
    });
    const thread = await system.thread.upsert({
      where: { memberBotId_memberUserId: { memberBotId: chat.botId, memberUserId: chat.userId } },
      create: {
        spaceId: chat.spaceId,
        userId: chat.userId,
        memberBotId: chat.botId,
        memberUserId: chat.userId,
      },
      update: {},
    });
    const destination = {
      id: identity.id,
      address,
      provider: identity.provider,
      installationId: identity.installationId,
    };
    const artifactRef = randomUUID();
    const version = "4";
    const attachment = `${artifactRef}@${version}`;
    const bindingRef = randomUUID();
    const request = {
      destination,
      recipientKey: identity.id,
      attachment,
      audience: "owner",
      inputs: [attachment],
      connectionBindings: [{ sourceId: "mail", bindingRef }],
    };
    const requestHash = goalActionRequestDigest(request);
    const effectId = randomUUID();
    const row = await system.$transaction(async (tx) => {
      await tx.goal.create({
        data: {
          id: goalId,
          spaceId: chat.spaceId,
          ownerId: chat.userId,
          membershipId: membership.id,
          botId: chat.botId,
          threadId: thread.id,
          creationKey: goalId,
          creationHash: "hash",
          instructionRef: "instruction",
          policyRef: "policy",
          generation,
          grantEpoch: 9n,
          revision: 4n,
        },
      });
      await tx.connection.create({
        data: {
          id: bindingRef,
          spaceId: chat.spaceId,
          userId: chat.userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Mail",
          status: "connected",
        },
      });
      await tx.goalSource.create({
        data: { goalId, sourceId: "mail", mode: "append", bindingRef },
      });
      const anchor = {
        spaceId: chat.spaceId,
        botId: chat.botId,
        userId: chat.userId,
        threadId: thread.id,
      };
      const task = await tx.task.create({
        data: { ...anchor, prompt: "Send result", status: "queued" },
      });
      const run = await tx.run.create({
        data: { ...anchor, taskId: task.id, status: "running", trigger: "goal" },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId: "b1", runId: run.id, state: "open", generation },
      });
      await tx.externalEffect.create({
        data: {
          id: effectId,
          spaceId: chat.spaceId,
          runId: run.id,
          kind: "send",
          status: "approved",
          idempotencyKey: effectId,
          request,
        },
      });
      await tx.goalAction.create({
        data: {
          goalId,
          batchId: "b1",
          actionId: "a1",
          state: "approved",
          effectId,
          requestHash,
          grantEpoch: 9n,
          connectionVersion: 1n,
          attempt: 7n,
          expiresAt: options.expiresAt ?? new Date(Date.now() + 300_000),
        },
      });
      const body = "approved-body";
      const digest = createHash("sha256").update(body).digest("hex");
      await tx.artifact.create({
        data: {
          id: artifactRef,
          spaceId: chat.spaceId,
          botId: chat.botId,
          userId: chat.userId,
          memberUserId: chat.userId,
          runId: run.id,
          name: "result.txt",
          mimeType: "text/plain",
          size: Buffer.byteLength(body),
          hash: digest,
          storageKey: artifactRef,
        },
      });
      // A result counter starts at zero and advances one version per publication.
      for (let current = 1n; current <= BigInt(version); current++) {
        await tx.goal.update({ where: { id: goalId }, data: { resultVersion: current } });
      }
      await tx.goalCheckpoint.create({
        data: {
          goalId,
          batchId: "b1",
          generation,
          version: 1n,
          stepKey: `result@${version}`,
          progress: { artifactRef, digest },
        },
      });
      await tx.goal.update({ where: { id: goalId }, data: { checkpointVersion: 1n } });
      const [staged] = await stageDeliveryIn(
        tx,
        { goalId, artifactRef, version },
        { recipientKey: identity.id, channels: ["external"] },
        { actionId: "a1" },
      );
      if (!staged) throw new Error("Could not stage the test delivery");
      await tx.goalBatch.update({
        where: { goalId_batchId: { goalId, batchId: "b1" } },
        data: { state: "closed" },
      });
      return staged;
    });

    const claims = createDeliveryClaims({
      jobs,
      async readDecisionIn(_tx, { effect, delivery, goal }, now) {
        // The fixture supplies policy for an owner-only email. B22 reads and locks the live identity.
        if (
          !effect ||
          delivery.bodyRef !== artifactRef ||
          `${delivery.bodyRef}@${version}` !== request.attachment
        )
          return { kind: "cancelled" };
        const allowed = {
          recipientKey: destination.id,
          channel: "external",
          payloadHash: row.payloadHash,
          grantEpoch: goal.grantEpoch,
          external: { destination, requestHash, connectionVersion: 1n },
        };
        if (options.quietUntil && options.quietUntil > now) {
          return { ...allowed, kind: "deferred", until: options.quietUntil };
        }
        return { ...allowed, kind: "allowed" };
      },
    });
    const network = vi.fn();
    const claim = (tx: Prisma.TransactionClient, expected = generation.toString()) =>
      claims.claimDeliveryIn(tx, row.workId, expected);
    async function dispatch(beforeDispatch?: () => Promise<unknown>) {
      const result = await system.$transaction((tx) => claim(tx));
      await beforeDispatch?.();
      if (
        result.kind === "sending" &&
        (await system.$transaction((tx) => claims.ownsDeliveryIn(tx, result)))
      )
        network(result);
      return result;
    }
    async function state() {
      const { rows } = await owner.query<{
        state: string;
        attempt: string;
        leaseUntil: Date | null;
      }>('SELECT state, attempt, "leaseUntil" FROM goal_outbox WHERE "goalId"=$1', [goalId]);
      return rows[0];
    }
    async function backups() {
      const { rows } = await owner.query<{ key: string; payload: unknown; run_at: Date }>(
        "SELECT key, payload, run_at FROM graphile_worker._private_jobs WHERE payload->>'workId'=$1 ORDER BY key",
        [row.workId],
      );
      return rows.map((job) => ({ ...job, payload: unwrapJobPayload(job.payload).payload }));
    }

    return { row, identity, effectId, claim, claims, dispatch, state, backups, network };
  }

  it("one concurrent winner claims the exact B20 row and fences its own backup", async () => {
    const f = await fixture();
    const [a, b] = await Promise.all([f.dispatch(), f.dispatch()]);
    expect([a.kind, b.kind].sort()).toEqual(["deferred", "sending"]);
    const sending = a.kind === "sending" ? a : b;
    expect(sending).toMatchObject({
      goalId: f.row.goalId,
      deliveryKey: f.row.deliveryKey,
      recipientKey: f.identity.id,
      channel: "external",
      generation: 7n,
      attempt: 1n,
      actionId: "a1",
      actionAttempt: 7n,
    });
    expect(await f.state()).toMatchObject({ state: "sending", attempt: "1" });
    const { key, payload } = goalJobKey({
      stage: "delivery",
      workId: f.row.workId,
      generation: "7",
    });
    expect(await f.backups()).toEqual([{ key, payload, run_at: expect.any(Date) }]);
    expect(f.network).toHaveBeenCalledTimes(1);
    if (sending.kind !== "sending") throw new Error("Expected a sending claim");
    expect(
      await system.$transaction((tx) =>
        f.claims.ownsDeliveryIn(tx, { ...sending, actionAttempt: 1n }),
      ),
    ).toBe(false);
  });

  it.each(["grant", "recipient"] as const)(
    "reads the new %s after a competing transaction releases the goal lock",
    async (change) => {
      const f = await fixture();
      const writer = await owner.connect();
      const pending = deferred<number>();
      let claim: ReturnType<typeof system.$transaction> | undefined;
      try {
        await writer.query("BEGIN");
        await writer.query("SELECT 1 FROM goals WHERE id=$1 FOR UPDATE", [f.row.goalId]);
        claim = system.$transaction(
          async (tx) => {
            const [{ pid }] = await tx.$queryRaw<[{ pid: number }]>`SELECT pg_backend_pid() AS pid`;
            pending.resolve(pid);
            return f.claim(tx);
          },
          { timeout: 15_000 },
        );
        const pid = await pending.promise;
        await vi.waitFor(
          async () => {
            const { rows } = await writer.query<{ blocked: boolean }>(
              "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked",
              [pid],
            );
            expect(rows[0]?.blocked).toBe(true);
          },
          { timeout: 5000 },
        );
        if (change === "grant") {
          await writer.query('UPDATE goals SET "grantEpoch"="grantEpoch"+1 WHERE id=$1', [
            f.row.goalId,
          ]);
        } else {
          await writer.query("UPDATE messaging_identities SET address=$1 WHERE id=$2", [
            `different-${f.row.goalId}@example.test`,
            f.identity.id,
          ]);
        }
        await writer.query("COMMIT");
        const result = await claim;
        if ((result as { kind: string }).kind === "sending") f.network(result);
        expect(result).toEqual({ kind: "cancelled" });
        expect(f.network).not.toHaveBeenCalled();
        expect(await f.state()).toEqual({ state: "cancelled", attempt: "0", leaseUntil: null });
        expect(await f.backups()).toEqual([]);
      } finally {
        await writer.query("ROLLBACK");
        writer.release();
        await claim?.catch(() => undefined);
      }
    },
  );

  it("leaves one future wakeup and no send or increment during quiet", async () => {
    const until = new Date(Date.now() + 120_000);
    const f = await fixture({ quietUntil: until });
    const result = await Promise.all([f.dispatch(), f.dispatch()]);
    expect(result).toEqual(
      Array.from({ length: 2 }, () => ({
        kind: "deferred",
        reason: "quiet",
        until,
      })),
    );
    expect(await f.state()).toEqual({ state: "deferred", attempt: "0", leaseUntil: null });
    expect(await f.backups()).toMatchObject([
      {
        run_at: until,
        ...goalJobKey({ stage: "delivery", workId: f.row.workId, generation: "7" }),
      },
    ]);
    expect(f.network).not.toHaveBeenCalled();
  });

  it("keeps the frozen generation backup across held and expired claims", async () => {
    const f = await fixture({ generation: 8n });
    const sending = await system.$transaction((tx) => f.claim(tx));
    if (sending.kind !== "sending") throw new Error("Expected a sending claim");
    expect(sending).toMatchObject({ generation: 8n, attempt: 1n });
    const lease = sending.leaseUntil;
    const backups = await f.backups();
    expect(backups).toEqual([
      {
        ...goalJobKey({ stage: "delivery", workId: f.row.workId, generation: "8" }),
        run_at: expect.any(Date),
      },
    ]);
    expect(await system.$transaction((tx) => f.claim(tx))).toEqual({
      kind: "deferred",
      reason: "held",
      until: lease,
    });
    expect(await f.backups()).toEqual(backups);

    await system.goalOutbox.updateMany({
      where: { goalId: f.row.goalId },
      data: { leaseUntil: new Date(0) },
    });
    expect(await system.$transaction((tx) => f.claim(tx))).toEqual({
      kind: "deferred",
      reason: "reconcile",
    });
    expect(await f.state()).toEqual({ state: "uncertain", attempt: "1", leaseUntil: null });
    expect(await f.backups()).toEqual(backups);
    expect(await system.$transaction((tx) => f.claims.ownsDeliveryIn(tx, sending))).toBe(false);
  });

  it("ignores an old callback and cancels only the frozen generation backup", async () => {
    const f = await fixture({ generation: 8n });
    const queue = createGoalBackups(jobs);
    await system.$transaction(async (tx) => {
      await queue.coverIn(tx, "delivery", f.row.workId, "8", 120, 0);
      await queue.coverIn(tx, "delivery", f.row.workId, "1", 120, 0);
    });
    const backups = await f.backups();
    expect(backups).toHaveLength(2);
    expect(await system.$transaction((tx) => f.claim(tx, "7"))).toEqual({ kind: "cancelled" });
    expect(await f.backups()).toEqual(backups);

    await system.goal.update({ where: { id: f.row.goalId }, data: { grantEpoch: 10n } });
    expect(await system.$transaction((tx) => f.claim(tx))).toEqual({ kind: "cancelled" });
    expect(await f.state()).toMatchObject({ state: "cancelled", attempt: "0" });
    const other = goalJobKey({ stage: "delivery", workId: f.row.workId, generation: "1" });
    expect(await f.backups()).toEqual(backups.filter(({ key }) => key === other.key));
  });

  it("rolls back the claimed row and Graphile backup together", async () => {
    const f = await fixture();
    expect(await system.$transaction((tx) => f.claim(tx, "8"))).toEqual({ kind: "cancelled" });
    await expect(
      system.$transaction(async (tx) => {
        expect(await f.claim(tx)).toMatchObject({ kind: "sending", attempt: 1n });
        throw new Error("roll back claim");
      }),
    ).rejects.toThrow("roll back claim");
    expect(await f.state()).toEqual({ state: "pending", attempt: "0", leaseUntil: null });
    expect(await f.backups()).toEqual([]);
  });

  it("never treats an expired sending claim as permission to dispatch again", async () => {
    const f = await fixture();
    const sending = await system.$transaction((tx) => f.claim(tx));
    if (sending.kind !== "sending") throw new Error("Expected a sending claim");
    await owner.query(
      'UPDATE goal_outbox SET "leaseUntil"=clock_timestamp()-interval \'1 second\' WHERE "goalId"=$1',
      [f.row.goalId],
    );
    expect(await f.dispatch()).toEqual({ kind: "deferred", reason: "reconcile" });
    expect(await system.$transaction((tx) => f.claims.ownsDeliveryIn(tx, sending))).toBe(false);
    const backups = await f.backups();
    expect(await f.dispatch()).toEqual({ kind: "deferred", reason: "reconcile" });
    expect(await f.state()).toEqual({ state: "uncertain", attempt: "1", leaseUntil: null });
    expect(await f.backups()).toEqual(backups);
    expect(f.network).not.toHaveBeenCalled();
  });

  it("cancels the staged row if the goal moved to a new generation", async () => {
    const f = await fixture();
    await system.goal.update({ where: { id: f.row.goalId }, data: { generation: 8n } });
    expect(await f.dispatch()).toEqual({ kind: "cancelled" });
    expect(await f.state()).toMatchObject({ state: "cancelled", attempt: "0" });
    expect(f.network).not.toHaveBeenCalled();
  });

  it("rejects a changed effect request even when the action stays approved", async () => {
    const f = await fixture();
    await system.externalEffect.update({
      where: { id: f.effectId },
      data: { request: { attachment: "replacement" } },
    });
    expect(await f.dispatch()).toEqual({ kind: "cancelled" });
    expect(await f.state()).toMatchObject({ state: "cancelled", attempt: "0" });
    expect(f.network).not.toHaveBeenCalled();
  });

  it("revokes authorization after committed claim and before the send boundary", async () => {
    const f = await fixture();
    const result = await f.dispatch(() =>
      system.goal.update({ where: { id: f.row.goalId }, data: { grantEpoch: 10n } }),
    );
    expect(result.kind).toBe("sending");
    expect(f.network).not.toHaveBeenCalled();
    expect(await f.state()).toMatchObject({ state: "sending", attempt: "1" });
    expect(await f.backups()).toHaveLength(1);
  });

  it("checks the provider binding again after the claim commits", async () => {
    const f = await fixture();
    const sending = await system.$transaction((tx) => f.claim(tx));
    if (sending.kind !== "sending") throw new Error("Expected a sending claim");
    await system.messagingIdentity.update({
      where: { id: f.identity.id },
      data: { provider: "test-changed" },
    });
    expect(await system.$transaction((tx) => f.claims.ownsDeliveryIn(tx, sending))).toBe(false);
    expect(f.network).not.toHaveBeenCalled();
  });
});
