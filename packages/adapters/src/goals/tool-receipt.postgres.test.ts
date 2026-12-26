import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { goalJobKey } from "@rakazo/adapter-kit";
import { chooseEffectRecovery } from "@rakazo/core";
import { goalActionKey, goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { asSystem, createDb, runAsSystem, runAsTenant } from "@rakazo/db";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import { createGoalBackups } from "./backup.js";
import { executeClaimedTool } from "./tool-execution.js";
import type { OriginalAction, VerifiedToolReceipt } from "./tool-receipt.js";
import { bindToolReceipt, recordToolReceiptIn } from "./tool-receipt.js";

const url = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && url ? describe : describe.skip;
const request = { recipient: "room-a", attachment: "draft@2", devices: [], quoteMicros: 1 };
const requestHash = goalActionRequestDigest(request);
const applied = (action: OriginalAction, receiptRef = "proof1") => ({
  ...action,
  effectKey: action.actionId,
  requestHash,
  outcome: "applied" as const,
  receiptRef,
});
const proof = (action: OriginalAction, ref?: string) =>
  bindToolReceipt("lookup", applied(action, ref));
const unknown = (action: OriginalAction) =>
  bindToolReceipt("send", {
    ...action,
    effectKey: action.actionId,
    requestHash,
    outcome: "unknown",
  });
const absent = (action: OriginalAction) =>
  bindToolReceipt("lookup", { ...applied(action, "absence1"), outcome: "definitelyAbsent" });

describePostgres("recordToolReceiptIn (PostgreSQL)", () => {
  const db = createDb(url!, { poolMax: 5 });
  const system = asSystem(db.prisma);
  const other = createDb(url!);
  const reader = asSystem(other.prisma);
  const monitor = new Pool({ connectionString: url, max: 2 });
  const publisher = new GraphileJobPublisher(monitor);
  const backups = createGoalBackups(publisher);
  const keys = new Set<string>();
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  let botId: string;
  let threadId: string;
  let taskId: string;

  beforeAll(async () => {
    await system.organization.create({
      data: { id: organizationId, name: "Receipts", slug: organizationId, createdAt: new Date() },
    });
    await system.space.create({ data: { id: spaceId, organizationId, name: "Goals" } });
    await system.user.create({
      data: { id: userId, email: `${userId}@example.test`, name: "Ada", emailVerified: false },
    });
    const member = { organizationId, userId, role: "owner", createdAt: new Date() };
    await system.member.create({ data: { ...member, id: randomUUID() } });
    await system.spaceMember.create({ data: { ...member, id: membershipId, spaceId } });
    botId = (await system.bot.create({ data: { spaceId, userId, name: "Planner", color: "blue" } }))
      .id;
    threadId = (
      await system.thread.create({
        data: { spaceId, userId, memberBotId: botId, memberUserId: userId },
      })
    ).id;
    taskId = (
      await system.task.create({
        data: { spaceId, userId, botId, threadId, prompt: "Send the draft", status: "queued" },
      })
    ).id;
  });

  afterEach(async () => {
    for (const key of keys) await publisher.cancel(key);
    keys.clear();
  });

  afterAll(async () => {
    try {
      await system.goal.deleteMany({ where: { spaceId } });
      await system.organization.deleteMany({ where: { id: organizationId } });
      await system.user.deleteMany({ where: { id: userId } });
    } finally {
      await publisher.close();
      await monitor.end();
      for (const client of [db, other]) {
        await client.prisma.$disconnect();
        await client.pool.end();
      }
    }
  });

  const workId = (a: OriginalAction) => `tool/${a.effectId}`;
  const backupKey = (a: OriginalAction) =>
    goalJobKey({
      stage: "attempt",
      workId: workId(a),
      generation: String(a.attempt),
    }).key;

  async function dispatch(
    goalId: string = randomUUID(),
    production = false,
  ): Promise<OriginalAction> {
    const batchId = randomUUID();
    const actionId = goalActionKey(goalId, "send", request, batchId);
    const effectId = randomUUID();
    const attempt = 2n;
    const action = { goalId, actionId, effectId, attempt };
    await system.$transaction(async (tx) => {
      const { generation } = await tx.goal.upsert({
        where: { id: goalId },
        create: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId,
          creationKey: goalId,
          creationHash: "creation",
          instructionRef: "draft",
          policyRef: "policy",
          ...(production && { phase: "running" }),
        },
        update: { generation: { increment: 1 } },
      });
      const run = await tx.run.create({
        data: {
          spaceId,
          botId,
          threadId,
          taskId,
          userId,
          status: "queued",
          trigger: production ? "goal" : "user",
        },
      });
      await tx.goalBatch.create({
        data: { goalId, batchId, runId: run.id, generation, state: "open" },
      });
      await tx.externalEffect.create({
        data: {
          id: effectId,
          spaceId,
          runId: run.id,
          kind: "send",
          idempotencyKey: actionId,
          status: "executing",
          request,
        },
      });
      await tx.goalAction.create({
        data: {
          ...action,
          batchId,
          requestHash,
          state: "sending",
          grantEpoch: 1n,
          connectionVersion: 1n,
          expiresAt: production ? new Date(Date.now() + 60_000) : new Date("2026-01-15T09:00:00Z"),
        },
      });
      for (const version of production ? ["1", "3"] : ["1", "2", "3"]) {
        keys.add(await backups.coverIn(tx, "attempt", workId(action), version, 300, 30));
      }
      keys.add(await backups.coverIn(tx, "delivery", workId(action), "2", 300, 30));
    });
    return action;
  }

  const record = (action: OriginalAction, receipt: VerifiedToolReceipt) =>
    system.$transaction((tx) => recordToolReceiptIn(tx, action, receipt), { timeout: 20_000 });

  // The xmin values detect even an update that wrote the same values back.
  async function snapshot(a: OriginalAction) {
    const [state] = await reader.$queryRaw<
      Array<{
        state: string;
        attempt: bigint;
        receiptRef: string | null;
        status: string;
        result: unknown;
        actionVersion: string;
        effectVersion: string;
      }>
    >`
      SELECT a.state, a.attempt, a."receiptRef", e.status, e.result,
             a.xmin::text AS "actionVersion", e.xmin::text AS "effectVersion"
      FROM goal_actions a JOIN external_effects e ON e.id = a."effectId"
      WHERE a."goalId" = ${a.goalId} AND a."actionId" = ${a.actionId} AND e.id = ${a.effectId}
    `;
    if (!state) throw new Error("missing action or effect");
    const jobs = await monitor.query<{ key: string; id: string }>(
      "select key, id::text from graphile_worker._private_jobs where key = any($1::text[]) order by key",
      [[...keys].filter((key) => key.includes(workId(a)))],
    );
    return { ...state, jobs: jobs.rows };
  }

  it("records one destination write despite a lost response, then confirms only its lookup", async () => {
    const action = await dispatch(randomUUID(), true);
    const foreign = await dispatch();
    const received: string[] = [];
    const records = new Map<string, string>();
    const server = createServer((req, res) => {
      const key = String(req.headers["idempotency-key"]);
      if (req.method === "POST") {
        let body = "";
        req.setEncoding("utf8");
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          received.push(key);
          records.set(key, goalActionRequestDigest(JSON.parse(body)));
          req.socket.destroy();
        });
      } else {
        res.end(
          JSON.stringify({ effectKey: key, requestHash: records.get(key), receiptRef: "proof1" }),
        );
      }
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("missing receiver port");
      const endpoint = `http://127.0.0.1:${address.port}/`;
      const headers = { "idempotency-key": action.actionId };
      keys.add(backupKey(action));
      const outcome = await executeClaimedTool(
        { decision: "permit", ...action },
        { effectKey: action.actionId, input: request },
        {
          jobs: publisher,
          transaction: (work) => db.prisma.$transaction(work),
          async send(sent, signal) {
            await fetch(endpoint, {
              method: "POST",
              headers: { "idempotency-key": sent.effectKey },
              body: JSON.stringify(sent.input),
              signal,
            });
            return undefined;
          },
        },
      );
      expect(outcome).toEqual({ kind: "uncertain", reason: "adapter_interrupted" });
      expect(received).toEqual([action.actionId]);
      const pending = await snapshot(action);
      expect(pending).toMatchObject({ state: "uncertain", status: "uncertain", receiptRef: null });
      expect(pending.jobs).toHaveLength(4);
      expect(pending.jobs.map(({ key }) => key)).toContain(backupKey(action));
      const capabilities = {
        lookup: true,
        readPermitted: true,
        writePermitted: false,
        dedupUntil: null,
      };
      const now = new Date().toISOString();
      expect(chooseEffectRecovery({ state: pending.state }, capabilities, now)).toBe("lookup");
      expect(
        chooseEffectRecovery({ state: pending.state }, { ...capabilities, lookup: false }, now),
      ).toBe("review");
      const untouched = await snapshot(foreign);
      const stale = { ...action, attempt: 1n };
      expect(await record(action, proof(foreign))).toMatchObject({ code: "unresolved" });
      expect(await record(stale, proof(stale))).toEqual({
        code: "unresolved",
        reason: "stale_attempt",
      });
      const inconclusive = bindToolReceipt("lookup", {
        ...action,
        effectKey: action.actionId,
        requestHash,
        outcome: "unknown",
      });
      expect(await record(action, inconclusive)).toEqual({ code: "unresolved", reason: "unknown" });
      expect(await snapshot(action)).toEqual(pending);
      expect(await snapshot(foreign)).toEqual(untouched);

      const response = await fetch(endpoint, { headers });
      const lookup = (await response.json()) as {
        effectKey: string;
        requestHash: string;
        receiptRef: string;
      };
      expect(lookup).toEqual({ effectKey: action.actionId, requestHash, receiptRef: "proof1" });
      expect(
        chooseEffectRecovery({ state: pending.state, lookupResult: "applied" }, capabilities, now),
      ).toBe("done");
      const receipt = bindToolReceipt("lookup", { ...action, ...lookup, outcome: "applied" });
      expect(await record(action, receipt)).toEqual({
        code: "confirmed",
        recorded: true,
        receiptRef: "proof1",
      });
      const settled = await snapshot(action);
      expect(settled).toMatchObject({
        state: "confirmed",
        status: "completed",
        receiptRef: "proof1",
        attempt: 2n,
      });
      expect(settled.result).toEqual({ outcome: "applied", wasUncertain: true });
      expect(settled.jobs).toEqual(pending.jobs.filter(({ key }) => key !== backupKey(action)));
      expect(await record(action, receipt)).toEqual({
        code: "confirmed",
        recorded: false,
        receiptRef: "proof1",
      });
      expect(await record(stale, absent(stale))).toMatchObject({ code: "unresolved" });
      expect(await record(action, proof(action, "replacement"))).toMatchObject({
        code: "unresolved",
      });
      expect(await snapshot(action)).toEqual(settled);
      expect(await snapshot(foreign)).toEqual(untouched);
      expect(received).toEqual([action.actionId]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("accepts a late original response on a closed batch without advancing the next action", async () => {
    const old = await dispatch();
    await record(old, unknown(old));
    await system.goalBatch.updateMany({ where: { goalId: old.goalId }, data: { state: "closed" } });
    const next = await dispatch(old.goalId);
    const before = await snapshot(next);
    const receipt = bindToolReceipt("send", applied(old));
    expect(await record(next, receipt)).toMatchObject({ code: "unresolved" });
    expect(await record(old, receipt)).toMatchObject({ code: "confirmed", recorded: true });
    expect(await snapshot(old)).toMatchObject({
      state: "confirmed",
      status: "completed",
      receiptRef: "proof1",
    });
    expect(await snapshot(next)).toEqual(before);
  });

  it("rejects empty, fabricated, untrusted, misbound and conflicting proof without writes", async () => {
    const action = await dispatch();
    const before = await snapshot(action);
    const valid = applied(action);
    const bad = [
      { ...proof(action) },
      bindToolReceipt("lookup", { ...valid, conflict: true }),
      bindToolReceipt("lookup", { ...valid, receiptRef: "proof\uD800" }),
      bindToolReceipt("lookup", { ...valid, receiptRef: "" }),
      bindToolReceipt("lookup", { ...valid, receiptRef: " \t " }),
      bindToolReceipt("model" as "lookup", valid),
      bindToolReceipt("lookup", { ...valid, effectKey: "another-key" }),
      bindToolReceipt("lookup", { ...valid, requestHash: "other-input" }),
      bindToolReceipt("lookup", { ...valid, goalId: "another-goal" }),
      bindToolReceipt("lookup", { ...valid, actionId: "another-action" }),
      bindToolReceipt("lookup", { ...valid, effectId: "another-effect" }),
      bindToolReceipt("lookup", { ...valid, attempt: 1n }),
    ];
    for (const receipt of bad) {
      expect(await record(action, receipt)).toMatchObject({ code: "unresolved" });
    }
    const tenant = await runAsTenant({ spaceId, userId }, () =>
      db.prisma.$transaction((tx) => recordToolReceiptIn(tx, action, proof(action))),
    );
    expect(tenant).toMatchObject({ code: "unresolved" });
    expect(await snapshot(action)).toEqual(before);
    await system.externalEffect.update({
      where: { id: action.effectId },
      data: { request: { ...request, recipient: "room-b" } },
    });
    const changed = await snapshot(action);
    expect(await record(action, proof(action))).toMatchObject({ code: "unresolved" });
    expect(await snapshot(action)).toEqual(changed);
  });

  it("fails only on definitive absence and never replaces that decision", async () => {
    const action = await dispatch();
    await record(action, unknown(action));
    const pending = await snapshot(action);
    expect(await record(action, absent(action))).toEqual({
      code: "unresolved",
      reason: "not_applied",
    });
    const failed = await snapshot(action);
    expect(failed).toMatchObject({ state: "failed", status: "failed", receiptRef: null });
    expect(failed.jobs).toEqual(pending.jobs.filter(({ key }) => key !== backupKey(action)));
    const stale = { ...action, attempt: 1n };
    expect(await record(stale, proof(stale))).toMatchObject({ code: "unresolved" });
    expect(await record(action, proof(action))).toMatchObject({ code: "unresolved" });
    expect(await snapshot(action)).toEqual(failed);
  });

  it("rolls back both rows and the exact backup cancellation", async () => {
    const action = await dispatch();
    const before = await snapshot(action);
    await expect(
      system.$transaction(async (tx) => {
        expect(await recordToolReceiptIn(tx, action, proof(action))).toMatchObject({
          code: "confirmed",
          recorded: true,
        });
        expect(await snapshot(action)).toEqual(before);
        throw new Error("rollback receipt");
      }),
    ).rejects.toThrow("rollback receipt");
    expect(await snapshot(action)).toEqual(before);
  });

  async function waitForBlocked(holderPid: number) {
    await vi.waitFor(
      async () => {
        const waiting = await monitor.query(
          `SELECT pid FROM pg_stat_activity WHERE datname = current_database()
               AND wait_event_type = 'Lock' AND pg_blocking_pids(pid) @> ARRAY[$1::int]`,
          [holderPid],
        );
        expect(waiting.rowCount).toBe(1);
      },
      { timeout: 8_000, interval: 50 },
    );
  }

  it("holds the action while waiting for its effect and respects an intervening terminal result", async () => {
    const action = await dispatch();
    const before = await snapshot(action);
    const probe = await runAsSystem("probe blocked receipt", () => other.pool.connect());
    let pending: ReturnType<typeof record> | undefined;
    try {
      await system.$transaction(
        async (tx) => {
          const [holder] = await tx.$queryRaw<Array<{ pid: number }>>`
          UPDATE external_effects SET status = 'completed', result = '{"previous":true}'::jsonb
          WHERE id = ${action.effectId} RETURNING pg_backend_pid() AS pid
        `;
          pending = record(action, proof(action));
          await waitForBlocked(holder!.pid);
          await expect(
            probe.query(
              'SELECT 1 FROM goal_actions WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE NOWAIT',
              [action.goalId, action.actionId],
            ),
          ).rejects.toMatchObject({ code: "55P03" });
        },
        { timeout: 20_000 },
      );
      expect(await pending).toEqual({ code: "unresolved", reason: "conflict" });
      const after = await snapshot(action);
      expect(after.actionVersion).toBe(before.actionVersion);
      expect(after.jobs).toEqual(before.jobs);
      expect(after.result).toEqual({ previous: true });
    } finally {
      probe.release();
      await pending;
    }
  }, 30_000);

  it("locks both rows until commit and only one concurrent confirmation takes effect", async () => {
    const action = await dispatch();
    const before = await snapshot(action);
    const receipt = proof(action);
    const probe = await runAsSystem("probe tool receipt locks", () => other.pool.connect());
    let second: ReturnType<typeof record> | undefined;
    try {
      const first = await system.$transaction(
        async (tx) => {
          const [holder] = await tx.$queryRaw<
            Array<{ pid: number }>
          >`SELECT pg_backend_pid() AS pid`;
          const result = await recordToolReceiptIn(tx, action, receipt);
          await expect(
            probe.query(
              'SELECT 1 FROM goal_actions WHERE "goalId" = $1 AND "actionId" = $2 FOR UPDATE NOWAIT',
              [action.goalId, action.actionId],
            ),
          ).rejects.toMatchObject({ code: "55P03" });
          await expect(
            probe.query("SELECT 1 FROM external_effects WHERE id = $1 FOR UPDATE NOWAIT", [
              action.effectId,
            ]),
          ).rejects.toMatchObject({ code: "55P03" });
          second = record(action, receipt);
          await waitForBlocked(holder!.pid);
          return result;
        },
        { timeout: 20_000 },
      );
      expect(first).toMatchObject({ code: "confirmed", recorded: true });
      expect(await second).toEqual({ code: "confirmed", recorded: false, receiptRef: "proof1" });
      const after = await snapshot(action);
      expect(after).toMatchObject({
        state: "confirmed",
        status: "completed",
        receiptRef: "proof1",
      });
      expect(after.jobs).toEqual(before.jobs.filter(({ key }) => key !== backupKey(action)));
    } finally {
      probe.release();
      await second;
    }
  }, 30_000);
});
