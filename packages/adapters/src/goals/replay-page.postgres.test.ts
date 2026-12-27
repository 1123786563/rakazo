import { Console } from "node:console";
import { createHash, randomUUID } from "node:crypto";
import type { JobPublisher } from "@rakazo/adapter-kit";
import { goalJobKey, runJobKey } from "@rakazo/adapter-kit";
import {
  asSystem,
  createDb,
  IsolationError,
  provisionMessagingIdentity,
  runAsSystem,
  runAsSystemInTransaction,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GraphileJobPublisher } from "../runs/wakeups/wakeup.js";
import type { VerifiedPage } from "./fanout.js";
import { PageUnboundError } from "./fanout.js";
import { createPageIngest } from "./ingest.js";
import { createReplay } from "./replay.js";
import { createGoalWebhookReceiver } from "./webhook-entry.js";

const url = process.env.DATABASE_URL;
const protection = { stage: "attempt", timeoutSeconds: 300, marginSeconds: 30 } as const;

function pageOf(sourceId: string, mode: "snapshot" | "delta", ...versions: string[]): VerifiedPage {
  return {
    sourceId,
    events: versions.map((sourceVersion) => ({
      eventKey: `k${sourceVersion}`,
      kind: "change",
      receivedAt: "2026-01-15T09:00:00.000Z",
      payloadRef: `sha256:h${sourceVersion}`,
      payloadHash: `h${sourceVersion}`,
      stream: { mode, sourceVersion },
    })),
  };
}

function inboxRow(seq: bigint, sourceVersion: bigint, state: string) {
  return { seq, eventKey: `k${sourceVersion}`, sourceVersion, state };
}

describe.runIf(process.env.VERIFY_DATABASE === "1" && url)(
  "real source replay (PostgreSQL)",
  { concurrent: false, shuffle: false },
  () => {
    const connections: ReturnType<typeof createDb>[] = [];
    const keys = new Set<string>();
    let cleanup: (() => Promise<void>) | undefined;
    let publisher: GraphileJobPublisher | undefined;

    function connect(connectionUrl: string) {
      const connection = createDb(connectionUrl);
      connections.push(connection);
      return connection;
    }

    afterAll(async () => {
      try {
        await cleanup?.();
      } finally {
        try {
          await publisher?.close();
        } finally {
          await Promise.all(
            connections.map(async ({ prisma, pool }) => {
              try {
                await prisma.$disconnect();
              } finally {
                await pool.end();
              }
            }),
          );
        }
      }
    });

    const goalId = randomUUID();
    const sources = { append: randomUUID(), snapshot: randomUUID(), delta: randomUUID() };
    const wakes: string[] = [];
    let owner!: ReturnType<typeof createDb>;
    let restarted!: ReturnType<typeof createDb>;
    let db!: ReturnType<typeof createDb>["prisma"];
    let readback!: ReturnType<typeof createDb>["prisma"];
    let jobs!: Pick<JobPublisher, "enqueue" | "enqueueIn" | "cancelIn">;
    let botId!: string;
    let routineId!: string;
    let append!: (
      eventId?: string,
    ) => ReturnType<ReturnType<typeof createGoalWebhookReceiver>["receive"]>;
    let ingest!: ReturnType<typeof createPageIngest>;
    let restartedIngest!: ReturnType<typeof createPageIngest>;
    const older = pageOf(sources.snapshot, "snapshot", "8");
    const delta = pageOf(sources.delta, "delta", "3", "1", "4");
    type Snapshot = Awaited<ReturnType<typeof snapshot>>;
    type IngestResult = Awaited<ReturnType<typeof ingest.ingest>>;
    let first!: Awaited<ReturnType<typeof append>>;
    let appended!: Snapshot;
    let beforeFault!: Snapshot;
    let caughtUp!: Snapshot;
    let oldReceipt!: IngestResult["receipt"];
    let deltaResult!: IngestResult;

    async function sourceSnapshot(sourceId: string) {
      const { cursorVersion } = await readback.goalSource.findUniqueOrThrow({
        where: { goalId_sourceId: { goalId, sourceId } },
        select: { cursorVersion: true },
      });
      const inbox = await readback.goalInbox.findMany({
        where: { goalId, sourceId },
        select: { seq: true, eventKey: true, sourceVersion: true, state: true },
        orderBy: { seq: "asc" },
      });
      return { cursorVersion, inbox };
    }

    async function snapshot() {
      const { nextSeq } = await readback.goal.findUniqueOrThrow({
        where: { id: goalId },
        select: { nextSeq: true },
      });
      const batches = await readback.goalBatch.findMany({
        where: { goalId },
        select: { batchId: true, state: true, runId: true },
        orderBy: { batchId: "asc" },
      });
      const { rows } = await owner.pool.query<{ key: string }>(
        "SELECT key FROM graphile_worker._private_jobs WHERE key = ANY($1::text[]) ORDER BY key",
        [[...keys]],
      );
      return {
        append: await sourceSnapshot(sources.append),
        snapshot: await sourceSnapshot(sources.snapshot),
        delta: await sourceSnapshot(sources.delta),
        nextSeq,
        batches,
        jobKeys: rows.map(({ key }) => key),
        wakes: [...wakes],
      };
    }

    const steps: Array<{
      step: string;
      counts: {
        append: number;
        snapshot: number;
        delta: number;
        batches: number;
        jobs: number;
        wakes: number;
      };
      state: Awaited<ReturnType<typeof snapshot>>;
    }> = [];
    async function record(step: string) {
      const state = await snapshot();
      steps.push({
        step,
        counts: {
          append: state.append.inbox.length,
          snapshot: state.snapshot.inbox.length,
          delta: state.delta.inbox.length,
          batches: state.batches.length,
          jobs: state.jobKeys.length,
          wakes: state.wakes.length,
        },
        state,
      });
      return state;
    }

    async function replayInputs(step: string) {
      expect(await append()).toEqual(first);
      expect(await record(`${step} append`)).toEqual(caughtUp);
      expect((await restartedIngest.ingest(older)).receipt).toEqual(oldReceipt);
      expect(await record(`${step} snapshot`)).toEqual(caughtUp);
      expect((await restartedIngest.ingest(delta)).receipt).toEqual(deltaResult.receipt);
      expect(await record(`${step} delta`)).toEqual(caughtUp);
    }

    beforeAll(async () => {
      const migrationUrl = process.env.DATABASE_MIGRATION_URL;
      if (!migrationUrl) throw new Error("Expected DATABASE_MIGRATION_URL for the fault trigger");
      const writer = connect(url!);
      const reader = connect(url!);
      owner = connect(migrationUrl);
      const graphile = new GraphileJobPublisher(writer.pool);
      publisher = graphile;
      jobs = {
        async enqueue(job) {
          if (job.name === "run.continue") {
            wakes.push(job.payload.runId);
            keys.add(runJobKey(job.payload.runId));
          }
          if (job.replaceKey) keys.add(job.replaceKey);
          await graphile.enqueue(job);
        },
        async enqueueIn(tx, job) {
          if (job.replaceKey) keys.add(job.replaceKey);
          if (job.name === "goal.recover") {
            const { stage, workId, generation } = job.payload;
            keys.add(goalJobKey({ stage, workId, generation }).key);
          }
          await graphile.enqueueIn(tx, job);
        },
        cancelIn: (tx, key) => graphile.cancelIn(tx, key),
      };
      db = asSystem(writer.prisma);
      readback = asSystem(reader.prisma);
      const address = `${randomUUID()}@example.test`;
      const {
        spaceId,
        userId,
        botId: provisionedBotId,
        threadId,
      } = await runAsSystem("provision replay test identity", () =>
        provisionMessagingIdentity(writer.prisma, { provider: "email", address }),
      );
      botId = provisionedBotId;
      cleanup = async () => {
        try {
          for (const key of keys) {
            await db.$transaction((tx) => graphile.cancelIn(tx, key));
          }
        } finally {
          await db.goal.deleteMany({ where: { id: goalId } });
          await db.routine.deleteMany({ where: { spaceId } });
          await db.secret.deleteMany({ where: { spaceId } });
          await db.messagingIdentity.deleteMany({ where: { address } });
          await db.organization.deleteMany({ where: { id: spaceId } });
          await db.user.deleteMany({ where: { id: userId } });
        }
      };

      const { id: membershipId } = await db.spaceMember.findFirstOrThrow({
        where: { spaceId, userId },
      });
      const chat = await db.thread.create({
        data: { spaceId, userId, memberUserId: userId, memberBotId: botId },
      });
      const { id: secretId } = await db.secret.create({
        data: { spaceId, userId, kind: "webhook", ciphertext: "sealed" },
      });
      await db.bot.update({ where: { id: botId }, data: { webhookSecretId: secretId } });
      const connection = await db.connection.create({
        data: {
          spaceId,
          userId,
          connectorId: "mail",
          provider: "imap",
          displayName: "Inbox",
          status: "connected",
        },
      });
      const routine = await db.routine.create({
        data: {
          spaceId,
          userId,
          botId,
          threadId,
          name: "Inbox",
          prompt: "Read",
          crons: [],
          active: true,
          webhookEnabled: true,
        },
      });
      routineId = routine.id;
      await db.goal.create({
        data: {
          id: goalId,
          spaceId,
          ownerId: userId,
          membershipId,
          botId,
          threadId: chat.id,
          creationKey: goalId,
          creationHash: "synthetic",
          instructionRef: "private",
          policyRef: "read",
        },
      });
      for (const mode of ["append", "snapshot", "delta"] as const) {
        await db.goalSource.create({
          data: {
            goalId,
            sourceId: sources[mode],
            mode,
            bindingRef: connection.id,
            routineId: mode === "append" ? routine.id : null,
            cursorVersion: 0n,
            enabled: true,
            epoch: 1n,
          },
        });
      }

      const webhook = createGoalWebhookReceiver(writer.prisma, jobs);
      append = (eventId = "k7") =>
        webhook.receive({
          spaceId,
          userId,
          botId,
          secretId,
          routineIds: [routine.id],
          eventId,
          body: JSON.stringify({ event: "update" }),
        });
      ingest = createPageIngest(writer.prisma, jobs, protection);
    });

    it("append 重投只消费一次", async () => {
      const initial = await record("before delivery");

      first = await append();
      appended = await record("append k7");
      expect(first).toEqual({ receipt: expect.any(String) });
      const nonce = `webhook:${botId}:${createHash("sha256").update("k7").digest("base64url")}`;
      expect(appended.append).toEqual({
        cursorVersion: 0n,
        inbox: [{ seq: initial.nextSeq, eventKey: nonce, sourceVersion: null, state: "attached" }],
      });
      expect(appended.batches).toEqual([
        { batchId: expect.any(String), state: "open", runId: expect.any(String) },
      ]);
      expect(appended.wakes).toEqual([appended.batches[0]?.runId]);
      expect(await append()).toEqual(first);
      expect(await record("append k7 redelivered")).toEqual(appended);
    }, 60_000);

    it("snapshot 逆序不倒退", async () => {
      await ingest.ingest(pageOf(sources.snapshot, "snapshot", "9"));
      const newer = await record("snapshot 9");
      expect(newer.snapshot).toEqual({
        cursorVersion: 9n,
        inbox: [inboxRow(appended.nextSeq, 9n, "ready")],
      });
      oldReceipt = (await ingest.ingest(older)).receipt;
      beforeFault = await record("snapshot 8");
      expect(beforeFault.snapshot).toEqual({
        cursorVersion: 9n,
        inbox: [...newer.snapshot.inbox, inboxRow(newer.nextSeq, 8n, "obsolete")],
      });
      expect(beforeFault.delta).toEqual({ cursorVersion: 0n, inbox: [] });
    }, 60_000);

    it("第一条收据之后中断：零残留，重启后整页找回", async () => {
      // The sequence survives rollback and proves exactly where the scoped trigger fired.
      const fault = `b33_${randomUUID().replaceAll("-", "")}`;
      try {
        await owner.pool.query(`CREATE SEQUENCE public.${fault}`);
        await owner.pool.query(`
        CREATE FUNCTION public.${fault}() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
        BEGIN
          IF nextval('public.${fault}'::regclass) = 2 THEN
            RAISE EXCEPTION 'B33 fault on second receipt';
          END IF;
          RETURN NEW;
        END;
        $$`);
        await owner.pool.query(`
        CREATE TRIGGER ${fault} BEFORE INSERT ON public.goal_inbox
        FOR EACH ROW WHEN (NEW."goalId" = '${goalId}' AND NEW."sourceId" = '${sources.delta}')
        EXECUTE FUNCTION public.${fault}()`);
        await expect(ingest.ingest(delta)).rejects.toThrow("B33 fault on second receipt");
        expect(await record("delta page rolled back")).toEqual(beforeFault);
        const { rows } = await owner.pool.query(`SELECT last_value FROM public.${fault}`);
        expect(String(rows[0]?.last_value)).toBe("2");
      } finally {
        await owner.pool.query(`DROP TRIGGER IF EXISTS ${fault} ON public.goal_inbox`);
        await owner.pool.query(`DROP FUNCTION IF EXISTS public.${fault}()`);
        await owner.pool.query(`DROP SEQUENCE IF EXISTS public.${fault}`);
      }

      restarted = connect(url!);
      restartedIngest = createPageIngest(restarted.prisma, jobs, protection);
      deltaResult = await restartedIngest.ingest(delta);
      const gapped = await record("delta page after restart");
      const seq = beforeFault.nextSeq;
      expect(deltaResult.committed).toBe(1n);
      expect(gapped.delta).toEqual({
        cursorVersion: 1n,
        inbox: [
          inboxRow(seq, 3n, "gap"),
          inboxRow(seq + 1n, 1n, "ready"),
          inboxRow(seq + 2n, 4n, "gap"),
        ],
      });
    }, 60_000);

    it("缺口补齐后才推进", async () => {
      const seq = beforeFault.nextSeq;
      const replay = createReplay(jobs, protection);
      const filled = await restarted.prisma.$transaction((tx) =>
        runAsSystemInTransaction(tx, "fill the test source gap", () =>
          replay.catchUpIn(
            tx,
            { goalId, sourceId: sources.delta, epoch: "1" },
            "1",
            "2",
            pageOf(sources.delta, "delta", "1", "2"),
          ),
        ),
      );
      caughtUp = await record("delta gap filled");
      expect(filled).toEqual({
        code: "page",
        cursor: 4n,
        ready: [
          { seq: seq + 3n, sourceVersion: 2n },
          { seq, sourceVersion: 3n },
          { seq: seq + 2n, sourceVersion: 4n },
        ],
      });
      expect(caughtUp.delta).toEqual({
        cursorVersion: 4n,
        inbox: [
          inboxRow(seq, 3n, "ready"),
          inboxRow(seq + 1n, 1n, "ready"),
          inboxRow(seq + 2n, 4n, "ready"),
          inboxRow(seq + 3n, 2n, "ready"),
        ],
      });
    }, 60_000);

    it("重放整页后匹配集齐全", async () => {
      await replayInputs("replay");
    }, 60_000);

    it("越权来源不推进", async () => {
      const deltaBinding = { goalId_sourceId: { goalId, sourceId: sources.delta } };
      await db.goalSource.update({ where: deltaBinding, data: { enabled: false } });
      expect(await record("delta binding disabled")).toEqual(caughtUp);
      await expect(
        restartedIngest.ingest(pageOf(sources.delta, "delta", "5")),
      ).rejects.toBeInstanceOf(PageUnboundError);
      expect(await record("disabled delta refused")).toEqual(caughtUp);

      await db.routine.update({ where: { id: routineId }, data: { webhookEnabled: false } });
      expect(await record("webhook disabled")).toEqual(caughtUp);
      await expect(append("new-delivery")).rejects.toBeInstanceOf(IsolationError);
      expect(await record("disabled webhook refused")).toEqual(caughtUp);

      await db.goalSource.update({ where: deltaBinding, data: { enabled: true } });
      expect(await record("delta binding restored")).toEqual(caughtUp);
      await db.routine.update({ where: { id: routineId }, data: { webhookEnabled: true } });
      expect(await record("webhook restored")).toEqual(caughtUp);
      await replayInputs("after restoration");

      // Vitest hides intercepted console output for passing tests in CI.
      const evidence = new Console(process.stdout);
      evidence.log(
        JSON.stringify({ final: caughtUp, steps }, (_key, value) =>
          typeof value === "bigint" ? value.toString() : value,
        ),
      );
    }, 60_000);
  },
);
