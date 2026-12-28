import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { JobTransaction } from "@rakazo/adapter-kit";
import { goalJobKey, parseBackgroundJob, runJobKey } from "@rakazo/adapter-kit";
import { isTerminal, messageBlockForArtifact } from "@rakazo/core";
import { goalActionKey, goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { deferred } from "@rakazo/core/test-async";
import {
  APPROVAL_EXPIRED_RESULT,
  asSystem,
  cancelPausedSpaceRuns,
  commitBotUpdate,
  createDb,
  createGoalBudgetService,
  createGoalDb,
  createGroupRepos,
  createOrganizationWithDefaultSpace,
  createThreadEvents,
  ensureMemberThread,
  JsonObject,
  lockGoalForWork,
  openBatchIn,
  readMessageBlocks,
  receiveIn,
  runAsTenant,
  setSpacePaused,
  withResolvedArtifactVersion,
} from "@rakazo/db";
import { unwrapJobPayload } from "@rakazo/logging";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import { findPostableGroup } from "../bots/group-post.js";
import { InMemoryRealtimeFanout } from "../notifications/realtime.js";
import { createRunRuntime, runRuntimeEnvFromProcess } from "../runs/assembly/run-runtime.js";
import type { ExecutorDeps } from "../runs/executor/executor-deps.js";
import { startAttempt } from "../runs/lifecycle/run-attempt.js";
import { claimRun } from "../runs/lifecycle/run-lifecycle.js";
import { pauseGoalForDecision } from "../runs/turn/run-turn-pause.js";
import { GraphileJobPublisher, GraphileJobWorkerHost } from "../runs/wakeups/wakeup.js";
import { LocalArtifactStore } from "../storage/artifacts.js";
import type { GoalAnswerCommand, GoalAnswerDeps } from "./answer.js";
import { submitGoalAnswer } from "./answer.js";
import { createApprovedGroupTool } from "./approved-group-tool.js";
import { claimActionIn } from "./dispatch-permission.js";
import { normalize } from "./envelope.js";
import { createGoalTimers } from "./timer.js";
import { recoverUnsentTool } from "./tool-execution.js";
import { handOffGoalGroupApproval } from "./tool-proposal.js";

type RuntimeParams = Parameters<typeof createRunRuntime>;
const databaseUrl = process.env.DATABASE_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const message = "The updated brief is ready.";
const body = "Approved brief, revision 2";
const name = "brief.txt";
const mimeType = "text/plain";
const grantEpoch = 7n;
const connectionVersion = 5n;
const generation = "3";

describePostgres("approved group posts through the goal runtime (PostgreSQL)", () => {
  let writer: ReturnType<typeof createDb>;
  let observer: typeof writer;
  let db: typeof writer.prisma;
  let read: typeof writer.prisma;
  let jobs: GraphileJobPublisher;
  let dir: string;
  const realtime = new InMemoryRealtimeFanout();

  beforeAll(async () => {
    writer = createDb(databaseUrl!, { encryptContent: true });
    observer = createDb(databaseUrl!, { encryptContent: true });
    db = asSystem(writer.prisma);
    read = asSystem(observer.prisma);
    jobs = new GraphileJobPublisher(writer.pool);
    dir = await mkdtemp(join(tmpdir(), "goal-group-"));
  });

  afterAll(async () => {
    await jobs.close();
    await realtime.close();
    for (const client of [writer, observer]) {
      await client.prisma.$disconnect();
      await client.pool.end();
    }
    await rm(dir, { recursive: true, force: true });
  });

  // Advance only this worker's database clock. Editing expiresAt would invalidate the
  // signed-off request, preview, checkpoint and member decision before the deadline check.
  async function deadlineClock() {
    const schema = `group_clock_${randomUUID().replaceAll("-", "")}`;
    const owner = new Client({
      connectionString: process.env.DATABASE_MIGRATION_URL ?? databaseUrl,
    });
    await owner.connect();
    onTestFinished(async () => {
      try {
        await owner.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      } finally {
        await owner.end();
      }
    });
    const { rows } = await writer.pool.query<{ role: string }>("SELECT current_user AS role");
    await owner.query(`
      CREATE SCHEMA ${schema};
      GRANT USAGE ON SCHEMA ${schema} TO ${owner.escapeIdentifier(rows[0]!.role)};
    `);
    const url = new URL(databaseUrl!);
    url.searchParams.set(
      "options",
      `${url.searchParams.get("options") ?? ""} -c timezone=UTC -c search_path=${schema},pg_catalog,public`.trim(),
    );
    const client = createDb(url.href, { encryptContent: true });
    onTestFinished(async () => {
      await client.prisma.$disconnect();
      await client.pool.end();
    });
    async function expire(
      effectId: string,
      leaseLive: boolean | null,
      expectedRun = leaseLive === null
        ? { status: "queued", leaseFence: 1 }
        : { status: "running", leaseFence: 2 },
    ) {
      await owner.query(`
        CREATE FUNCTION ${schema}.clock_timestamp() RETURNS timestamptz LANGUAGE sql VOLATILE
        AS $$ SELECT '2099-01-01T00:01:00Z'::timestamptz $$;
      `);
      const [clock] = await asSystem(client.prisma).$queryRaw<
        { expired: boolean; leaseLive: boolean | null; status: string; leaseFence: number }[]
      >`
        SELECT r.status, r."leaseFence", a."expiresAt" <= clock_timestamp() AS expired,
               r."leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS "leaseLive"
        FROM goal_actions a JOIN external_effects e ON e.id=a."effectId"
        JOIN runs r ON r.id=e."runId" WHERE e.id=${effectId}
      `;
      expect(clock).toEqual({ expired: true, leaseLive, ...expectedRun });
    }
    return { client, expire };
  }

  async function fixture(
    options: {
      decision?: GoalAnswerCommand["decision"];
      afterPost?: () => void;
      client?: typeof writer;
      peers?: readonly string[];
      timer?: boolean;
    } = {},
  ) {
    const userId = randomUUID();
    const spaceId = randomUUID();
    const goalId = randomUUID();
    const tenant = { spaceId, userId };
    const client = options.client ?? writer;
    const { prisma } = client;
    const artifacts = new LocalArtifactStore(dir);
    const events = createThreadEvents(prisma, realtime);
    const deps = { prisma, jobs, events, realtime, artifacts };
    const executor = deps as unknown as ExecutorDeps;
    const keys: string[] = [];
    onTestFinished(async () => {
      for (const key of keys) await jobs.cancelIn(db, key);
      await db.usageRecord.deleteMany({ where: { spaceId } });
      await db.goal.deleteMany({ where: { spaceId } });
      await db.organization.deleteMany({ where: { id: spaceId } });
      await db.user.deleteMany({ where: { id: userId } });
    });
    await db.user.create({
      data: { id: userId, name: "Planner", email: `${userId}@example.test`, emailVerified: false },
    });
    await createOrganizationWithDefaultSpace(db, {
      orgId: spaceId,
      userId,
      name: "Planning",
      slug: spaceId,
    });
    const { id: membershipId } = await db.spaceMember.findFirstOrThrow({ where: tenant });
    const { id: botId } = await db.bot.create({
      data: { ...tenant, name: "Planner", color: "blue", access: "space" },
    });
    const threadId = await ensureMemberThread(db, { ...tenant, botId });
    const peers = options.peers ?? [randomUUID()];
    if (peers.length)
      await db.bot.createMany({
        data: peers.map((id, i) => ({
          ...tenant,
          id,
          name: `Peer ${i + 1}`,
          color: "blue",
          access: "space",
        })),
      });
    const { id: groupId } = await db.chatGroup.create({
      data: {
        ...tenant,
        name: "Team",
        members: { create: [botId, ...peers].map((botId) => ({ botId })) },
      },
    });
    const { id: groupThread } = await db.thread.create({ data: { ...tenant, groupId } });
    const { id: bindingRef } = await db.connection.create({
      data: {
        ...tenant,
        connectorId: "mail",
        provider: "imap",
        displayName: "Inbox",
        status: "connected",
      },
    });
    const sourceId = "inbox";
    await db.goal.create({
      data: {
        id: goalId,
        spaceId,
        ownerId: userId,
        membershipId,
        botId,
        threadId,
        creationKey: goalId,
        creationHash: "synthetic",
        instructionRef: "brief",
        policyRef: "read",
        generation: BigInt(generation),
        grantEpoch,
      },
    });
    await db.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef,
        mode: "append",
        epoch: connectionVersion,
        enabled: true,
      },
    });

    const context = {
      ...tenant,
      operationId: goalId,
      traceId: goalId,
      signal: new AbortController().signal,
    };
    async function publish(text: string) {
      const bytes = Buffer.from(text);
      const blob = await artifacts.put({ bytes, name, mimeType }, context);
      const family = { ...tenant, groupId, botId, name };
      return withResolvedArtifactVersion(db, family, (tx, version) =>
        tx.artifact.create({
          data: {
            ...family,
            ...version,
            mimeType,
            size: bytes.length,
            storageKey: blob.id,
            hash: createHash("sha256").update(bytes).digest("hex"),
          },
        }),
      );
    }
    const root = await publish("Original brief");
    const artifact = await publish(body);
    expect(await read.artifact.findUniqueOrThrow({ where: { id: artifact.id } })).toMatchObject({
      ...tenant,
      groupId,
      botId,
      rootArtifactId: root.id,
      version: 2,
      memberUserId: null,
      name,
      size: Buffer.byteLength(body),
      hash: createHash("sha256").update(body).digest("hex"),
    });
    expect(
      Buffer.from(await artifacts.getBounded(artifact.storageKey, context, artifact.size)),
    ).toEqual(Buffer.from(body));
    const attachment = `${name}@2`;
    const binding = { goalId, sourceId, epoch: String(connectionVersion) };
    if (options.timer) {
      const { version } = await db.$transaction((tx) =>
        createGoalTimers(jobs).armFollowUpIn(
          tx,
          { goalId, timerId: sourceId, zone: "UTC" },
          "0",
          new Date("2098-01-01T00:00:00Z"),
        ),
      );
      keys.push(
        goalJobKey({ stage: "timer", workId: `${goalId}/${sourceId}`, generation: version }).key,
      );
    }
    const envelope = normalize(
      { ...binding, verified: true, mode: "append" },
      { id: "brief", body },
    );
    const inputRef = `sha256:${artifact.hash}`;
    expect(envelope.payloadRef).toBe(inputRef);
    const opened = await db.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      const received = await receiveIn(tx, binding, envelope);
      expect(received).toMatchObject({
        code: "accepted",
        state: "ready",
        payloadHash: artifact.hash,
      });
      return openBatchIn(tx, goalId, generation);
    });
    if (opened.code !== "batch") throw new Error(opened.reason);
    const { runId, batchId } = opened;
    await db.artifact.update({ where: { id: artifact.id }, data: { runId } });
    expect(await read.goalInbox.findMany({ where: { goalId } })).toMatchObject([
      {
        batchId,
        sourceId,
        epoch: connectionVersion,
        state: "attached",
        inputRef,
        payloadHash: artifact.hash,
      },
    ]);
    const runJob = goalJobKey({ stage: "attempt", workId: runId, generation });
    const { key: backupKey } = runJob;
    keys.push(backupKey);
    async function claimLease(workerId: string) {
      const queued = await read.run.findUniqueOrThrow({ where: { id: runId } });
      const lease = await claimRun(executor, queued, workerId, { batchId, generation });
      if (!lease) throw new Error("Goal Run was not claimed");
      return { workerId, fence: lease.fence };
    }
    async function claim(workerId: string) {
      const attempt = await startAttempt(prisma, runId, await claimLease(workerId));
      if (!attempt) throw new Error("Goal Attempt did not start");
      return attempt;
    }
    const holder = randomUUID();
    const first = await runAsTenant(tenant, () => claim(holder));
    const run = await read.run.findUniqueOrThrow({ where: { id: runId } });
    const producerCallId = randomUUID();
    const budget = createGoalBudgetService(prisma);
    const call = {
      ...tenant,
      goalId,
      runId,
      callId: producerCallId,
      payerRef: spaceId,
      priceVersion: "test-price",
      upperMicros: 4n,
      provider: "fixture",
      model: "offline-fixture",
      fundingSource: "operator" as const,
      window: { startsAt: new Date(0), endsAt: new Date(8e12), capMicros: 10n, currency: "USD" },
    };
    await runAsTenant(tenant, async () => {
      await budget.reserve(call);
      expect(await budget.consume(call)).toBe(true);
      await budget.settle(call, 2n);
    });

    const actionId = goalActionKey(
      goalId,
      "post_to_group",
      { groupId, artifactId: artifact.id },
      "1",
    );
    const args = { group_id: groupId, message };
    const wait = { goalId, batchId, runId, attemptId: first.id, holder, leaseFence: first.fence };
    const proposed = await runAsTenant(tenant, () =>
      handOffGoalGroupApproval(
        {
          deps: executor,
          run,
          attempt: first,
          fence: first.fence,
          secrets: [],
          context,
        },
        {
          name: "post_to_group",
          args,
          goalApproval: true,
          approvedEffectKey: undefined,
          nextApprovedTool: undefined,
        },
        "ask",
        {
          goalId,
          actionId,
          runId,
          attemptId: first.id,
          fence: first.fence,
          producerCallId,
          grantEpoch,
          connectionVersion,
          inputs: [inputRef],
          attachmentInputRef: inputRef,
          connectionBindings: [{ sourceId, bindingRef }],
          groupId,
          message,
          artifactId: artifact.id,
          artifactVersion: artifact.version,
          contentDigest: artifact.hash,
          expiresAt: "2099-01-01T00:00:00Z",
          currency: "USD",
          async wait(decision) {
            await pauseGoalForDecision(deps, wait, decision);
          },
        },
      ),
    );
    expect(proposed).toBe(true);
    const view = await createGoalDb(observer.prisma).goals.get(tenant, { goalId });
    if (view.unchanged || !view.snapshot.pendingApproval) throw new Error("Missing approval card");
    const { messageId, approvalVersion, previewDigest } = view.snapshot.pendingApproval;
    expect(view.snapshot.pendingApproval).toMatchObject({
      actionId,
      runId,
      approvalVersion: String(grantEpoch),
    });
    const command: GoalAnswerCommand = {
      goalId,
      runId,
      messageId,
      actionId,
      commandId: randomUUID(),
      approvalVersion,
      previewDigest,
      decision: options.decision ?? "approve",
    };
    const effect = await read.externalEffect.findFirstOrThrow({ where: { runId } });
    const effectId = effect.id;
    const requestHash = goalActionRequestDigest(JsonObject.parse(effect.request));
    expect(previewDigest).toBe(`ap1:${requestHash}`);
    const effectKey = `goal-wait:${goalActionRequestDigest({ goalId, actionId })}`;
    expect(effect).toMatchObject({
      kind: "post_to_group",
      status: "intended",
      idempotencyKey: effectKey,
      request: {
        tool: "post_to_group",
        args,
        inputs: [inputRef],
        attachment,
        artifactId: artifact.id,
        artifactFamilyId: root.id,
        artifactVersion: 2,
        contentDigest: artifact.hash,
        quoteMicros: 0,
      },
    });
    const job = (workId: string) => goalJobKey({ stage: "attempt", workId, generation: "1" });
    const claimJob = job(`claim/${effectId}`);
    const toolJob = job(`tool/${effectId}`);
    keys.push(claimJob.key, toolJob.key);
    async function backups(...jobKeys: string[]) {
      const rows = await read.$queryRaw<
        Array<{ key: string; name: string; payload: unknown; active: boolean }>
      >`
        SELECT j.key, t.identifier AS name, j.payload, j.attempts < j.max_attempts AS active
        FROM graphile_worker._private_jobs j JOIN graphile_worker._private_tasks t ON t.id = j.task_id
        WHERE j.key = ANY(${jobKeys}::text[])
      `;
      return rows.map(({ key, name, payload, active }) => {
        expect(active).toBe(true);
        const stored = parseBackgroundJob(name, unwrapJobPayload(payload).payload);
        if (stored.name !== "goal.recover") throw new Error("Unexpected recovery job");
        return { key, payload: stored.payload };
      });
    }
    const posts = () => read.message.findMany({ where: { threadId: groupThread } });
    const attempts = () => read.attempt.findMany({ where: { runId }, orderBy: { fence: "asc" } });
    const actions = () => read.goalAction.findMany({ where: { goalId } });
    const effects = () => read.externalEffect.findMany({ where: { spaceId } });
    const ledger = async () => ({
      usage: await read.usageRecord.findMany({ where: { spaceId } }),
      reservations: await read.goalReservation.findMany({ where: { goalId } }),
      windows: await read.goalBudgetWindow.findMany({ where: { goalId } }),
      payments: await read.payment.findMany({ where: { spaceId } }),
    });
    expect(await attempts()).toMatchObject([{ id: first.id, fence: 1, status: "waiting_input" }]);
    expect(await actions()).toMatchObject([
      { state: "pending", attempt: 0n, effectId, waitMessageId: messageId },
    ]);
    expect(await posts()).toEqual([]);
    expect(
      await read.goalCheckpoint.findUniqueOrThrow({
        where: { goalId_stepKey: { goalId, stepKey: `wait:${actionId}` } },
      }),
    ).toMatchObject({
      batchId,
      progress: { producerCallId, artifactRef: messageId, digest: previewDigest },
    });
    const before = await ledger();
    expect(before).toMatchObject({
      usage: [{ runId, callId: producerCallId, costUsd: 0.000002 }],
      reservations: [{ callId: producerCallId, state: "settled", actualMicros: 2n }],
      windows: [{ spentMicros: 2n, heldMicros: 0n }],
      payments: [],
    });

    // Observe the committed post before the receipt replaces the dispatch marker.
    const markers: unknown[] = [];
    const notify = events.notify;
    events.notify = async (thread, seq, firstResponseRunId) => {
      if (thread === groupThread) {
        const [marker] = await read.$queryRaw<unknown[]>`
          SELECT e.status, e.result->>'dispatchedAttempt' AS dispatch,
                 e.result->>'runAttemptId' AS attempt, e.result->>'runFence' AS fence,
                 EXISTS (SELECT 1 FROM graphile_worker._private_jobs j
                         WHERE j.key=${toolJob.key} AND j.attempts < j.max_attempts) AS covered,
                 a.state, m.id AS receipt
          FROM external_effects e JOIN goal_actions a ON a."effectId"=e.id
          JOIN messages m ON m."threadId"=${groupThread} AND m."clientNonce"='group-post:' || e."idempotencyKey"
          WHERE e.id=${effectId} FOR UPDATE OF e, a NOWAIT
        `;
        markers.push(marker);
        options.afterPost?.();
      }
      await notify(thread, seq, firstResponseRunId);
    };
    const approvedGroupGrant = {
      spaceId,
      goalId,
      ownerId: userId,
      membershipId,
      botId,
      groupId,
      grantEpoch: String(grantEpoch),
    };
    const model = vi.fn(() => {
      throw new Error("An approved post must not re-run the model");
    });
    const runtime = createRunRuntime(
      runRuntimeEnvFromProcess({
        NODE_ENV: "test",
        DATA_DIR: dir,
        RAKAZO_GOAL_APPROVED_GROUP_TRIAL: JSON.stringify({
          required: 1,
          producers: [{ supported: [1] }],
          consumers: { api: [{ supported: [1] }], worker: [{ supported: [1] }] },
          grant: approvedGroupGrant,
        }),
      }),
      { stack: { connector: {} }, integrationSettings: {} } as unknown as RuntimeParams[1],
      {
        ...deps,
        billingEnabled: true,
        runtime: { run: model },
        pageRevisionRuntime: {},
      } as unknown as RuntimeParams[2],
    );
    onTestFinished(() => runtime.disposeGoalWakes());
    if (!runtime.goal) throw new Error("The group grant did not enable goal attempts");
    const recover = runtime.jobHandlers["goal.recover"];
    if (!recover) throw new Error("Missing goal recovery handler");
    const { approvalScope } = runtime.goal;
    expect(approvalScope).toEqual(approvedGroupGrant);
    const start = vi.fn(runtime.goal.startAttempt);
    async function submit(afterApproval?: () => Promise<unknown>) {
      const transaction: GoalAnswerDeps["transaction"] = async (session, work) => {
        const result = await runAsTenant(session, () =>
          prisma.$transaction(work, { timeout: 20_000 }),
        );
        if (afterApproval) {
          const change = afterApproval;
          afterApproval = undefined;
          expect(await actions()).toMatchObject([{ state: "approved", attempt: 0n, effectId }]);
          await change();
        }
        return result;
      };
      const outcome = await submitGoalAnswer(
        {
          transaction,
          jobs,
          approvalScope,
          startAttempt: start,
          async prepareContentKeys(space) {
            await client.contentKeys.all(space);
          },
        },
        tenant,
        command,
      );
      // The answer deliberately tolerates failed wakeups. A failed start cannot prove refusal.
      const [wake] = start.mock.results;
      if (wake?.type === "throw") throw wake.value;
      await wake?.value;
      return outcome;
    }
    return {
      artifacts,
      tenant,
      run,
      first,
      claim,
      claimLease,
      artifact,
      publish,
      effectId,
      effectKey,
      effect,
      requestHash,
      binding,
      bindingRef,
      groupId,
      goalId,
      runId,
      batchId,
      botId,
      command,
      submit,
      model,
      start,
      recover,
      approvedGroupGrant,
      deps,
      claimJob,
      toolJob,
      runJob,
      backups,
      runBackups: () => backups(backupKey),
      toolBackups: () => backups(claimJob.key, toolJob.key),
      markers,
      actions,
      effects,
      attempts,
      posts,
      ledger,
      before,
      intent: { runId, batchId, generation, backupKey },
    };
  }

  type Fixture = Awaited<ReturnType<typeof fixture>>;

  async function expireLease(tx: JobTransaction, runId: string, fence = 2) {
    const expiredRows = await tx.$executeRawUnsafe(
      `UPDATE runs SET "leaseExpiresAt" = '1970-01-01' WHERE id=$1 AND "leaseFence"=$2
       AND status='running' AND "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')`,
      runId,
      fence,
    );
    expect(expiredRows).toBe(1);
  }

  function trackReads(f: Fixture) {
    const load = f.artifacts.getBounded.bind(f.artifacts);
    const getBounded = vi.fn(load);
    f.artifacts.getBounded = getBounded;
    return { load, getBounded };
  }

  async function publishNextVersion(f: Fixture) {
    const next = await f.publish("A later revision");
    expect(next).toMatchObject({
      groupId: f.groupId,
      rootArtifactId: f.artifact.rootArtifactId,
      version: 3,
      name,
    });
    expect(next.storageKey).not.toBe(f.artifact.storageKey);
  }

  async function closedAttempts(
    f: Fixture,
    fence: 2 | 3 = 2,
    { submitted = true, successor = false }: { submitted?: boolean; successor?: boolean } = {},
  ) {
    const { runId, goalId } = f;
    if (submitted) expect(f.start).toHaveBeenCalledExactlyOnceWith(f.intent);
    else expect(f.start).not.toHaveBeenCalled();
    const resumed = await f.attempts();
    expect(resumed).toMatchObject([
      { id: f.first.id, runId, status: "waiting_input", fence: 1 },
      ...(fence === 3 ? [{ runId, status: "interrupted", fence: 2 }] : []),
      { runId, status: "completed", fence },
    ]);
    expect(await read.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
      status: "completed",
      leaseFence: fence,
      leaseOwner: null,
    });
    const batches = await read.goalBatch.findMany({ where: { goalId } });
    expect(batches).toHaveLength(successor ? 2 : 1);
    expect(batches.find((batch) => batch.runId === runId)).toMatchObject({
      batchId: f.batchId,
      state: "closed",
    });
    return resumed;
  }

  async function committedPosts(f: Fixture, attemptId: string, fence: 2 | 3 = 2) {
    const posts = await f.posts();
    expect(posts).toMatchObject([
      {
        role: "bot",
        botId: f.botId,
        clientNonce: `group-post:${f.effectKey}`,
        blocks: [{ kind: "text", text: message }, messageBlockForArtifact(f.artifact)],
      },
    ]);
    const receiptRef = posts[0]!.id;
    expect(f.markers).toEqual([
      {
        state: "sending",
        status: "executing",
        dispatch: "1",
        fence: String(fence),
        covered: true,
        attempt: attemptId,
        receipt: receiptRef,
      },
    ]);
    return posts;
  }

  it("posts on the second attempt and replays the original decision without another post or charge", async () => {
    const f = await fixture();
    const result = await f.submit();
    const { actionId, commandId, messageId } = f.command;
    const { runId, goalId, effectId } = f;
    const resumed = await closedAttempts(f);
    const posts = await committedPosts(f, resumed[1]!.id);
    const receiptRef = posts[0]!.id;
    const actions = await f.actions();
    const effects = await f.effects();
    expect(actions).toMatchObject([
      {
        goalId,
        batchId: f.batchId,
        actionId,
        waitMessageId: messageId,
        effectId,
        state: "confirmed",
        attempt: 1n,
        receiptRef,
      },
    ]);
    expect(effects).toMatchObject([
      {
        id: effectId,
        runId,
        idempotencyKey: f.effectKey,
        kind: "post_to_group",
        request: f.effect.request,
        status: "completed",
        result: { outcome: "applied" },
      },
    ]);
    const decision = await read.goalJournal.findUniqueOrThrow({
      where: { goalId_commandKey: { goalId, commandKey: commandId } },
    });
    expect(decision).toMatchObject({
      actorKind: "member",
      subjectRef: actionId,
      reason: "approve",
    });
    expect(result.receipt).toEqual({
      goalId,
      runId,
      messageId,
      actionId,
      commandId,
      decision: "approve",
      revision: String(decision.revision),
    });
    expect(await f.ledger()).toEqual(f.before);
    expect(await f.submit()).toEqual(result);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(f.markers).toHaveLength(1);
    expect(await f.posts()).toEqual(posts);
    expect(await f.actions()).toEqual(actions);
    expect(await f.effects()).toEqual(effects);
    expect(await f.attempts()).toEqual(resumed);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.model).not.toHaveBeenCalled();
  });

  it("recovers the committed group post by lookup after losing its notification", async () => {
    const disconnect = vi.fn<() => void>().mockImplementationOnce(() => {
      throw new Error("Disconnected after the group post committed");
    });
    const f = await fixture({ afterPost: disconnect });
    const { goalId, runId, effectId, claimJob, toolJob, recover } = f;
    const { actionId, messageId } = f.command;
    expect((await f.submit()).receipt.decision).toBe("approve");
    expect(f.start).toHaveBeenCalledExactlyOnceWith(f.intent);
    expect(disconnect).toHaveBeenCalledOnce();
    const attempts = await f.attempts();
    expect(attempts).toMatchObject([
      { id: f.first.id, runId, fence: 1, status: "waiting_input" },
      { runId, fence: 2 },
    ]);
    const posts = await committedPosts(f, attempts[1]!.id);
    const { id: receiptRef, clientNonce } = posts[0]!;
    const action = {
      goalId,
      batchId: f.batchId,
      actionId,
      waitMessageId: messageId,
      effectId,
      attempt: 1n,
    };
    const effect = {
      id: effectId,
      runId,
      idempotencyKey: f.effectKey,
      kind: "post_to_group",
      request: f.effect.request,
    };
    const pending = await f.actions();
    const uncertain = await f.effects();
    expect(pending).toMatchObject([{ ...action, state: "uncertain", receiptRef: null }]);
    expect(uncertain).toMatchObject([
      { ...effect, status: "uncertain", result: { dispatchedAttempt: "1", outcome: "unknown" } },
    ]);
    const backups = await f.toolBackups();
    expect(backups).toEqual([toolJob]);
    expect(await f.ledger()).toEqual(f.before);
    const { payload } = backups[0]!;
    const { getBounded } = trackReads(f);
    await recover(claimJob.payload);
    expect(getBounded).not.toHaveBeenCalled();
    expect(await f.posts()).toEqual(posts);
    expect(await f.actions()).toEqual(pending);
    expect(await f.effects()).toEqual(uncertain);
    expect(await f.toolBackups()).toEqual(backups);

    // Without the nonce, message deduplication cannot mask a second send on a stale claim.
    await db.message.update({
      where: { id: receiptRef, clientNonce },
      data: { clientNonce: null },
    });
    await recover(claimJob.payload);
    expect(getBounded).not.toHaveBeenCalled();
    // Identical text and attachment alone cannot prove this dispatch.
    await expect(recover(payload)).rejects.toMatchObject({ held: true });
    expect(await f.posts()).toEqual([{ ...posts[0]!, clientNonce: null }]);
    expect(await f.actions()).toEqual(pending);
    expect(await f.effects()).toEqual(uncertain);
    expect(await f.toolBackups()).toEqual(backups);
    expect(await f.ledger()).toEqual(f.before);
    await db.message.update({
      where: { id: receiptRef, clientNonce: null },
      data: { clientNonce },
    });

    expect(await f.posts()).toEqual(posts);
    await recover(payload);
    const confirmed = await f.actions();
    const completed = await f.effects();
    expect(confirmed).toMatchObject([{ ...action, state: "confirmed", receiptRef }]);
    expect(completed).toMatchObject([
      { ...effect, status: "completed", result: { outcome: "applied", wasUncertain: true } },
    ]);
    expect(await f.toolBackups()).toEqual([]);
    getBounded.mockClear();
    await recover(claimJob.payload);
    await recover(payload);
    expect(getBounded).not.toHaveBeenCalled();
    expect(await f.actions()).toEqual(confirmed);
    expect(await f.effects()).toEqual(completed);
    expect(await f.toolBackups()).toEqual([]);
    expect(await f.posts()).toEqual(posts);
    expect(await f.attempts()).toEqual(attempts);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.markers).toHaveLength(1);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(f.model).not.toHaveBeenCalled();
    await expireLease(db, runId);
    const original = goalJobKey({
      stage: "attempt",
      workId: runId,
      generation: f.intent.generation,
    });
    expect(original.key).toBe(f.intent.backupKey);
    await recover(original.payload);
    expect(await read.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
      status: "completed",
      leaseFence: 3,
      leaseOwner: null,
    });
    expect(await read.goalBatch.findUniqueOrThrow({ where: { runId } })).toMatchObject({
      state: "closed",
    });
    await recover(original.payload);
    expect(await f.attempts()).toMatchObject([
      { fence: 1, status: "waiting_input" },
      { fence: 2, status: "interrupted" },
      { fence: 3, status: "completed" },
    ]);
    expect(await f.posts()).toEqual(posts);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.model).not.toHaveBeenCalled();
  });

  async function replayAfterClose(f: Fixture) {
    expect(await f.runBackups()).toEqual([]);
    expect(await f.toolBackups()).toEqual([]);
    const { getBounded } = trackReads(f);
    await f.recover(f.claimJob.payload);
    await f.recover(f.toolJob.payload);
    await f.recover(f.runJob.payload);
    expect(getBounded).not.toHaveBeenCalled();
    expect(await f.runBackups()).toEqual([]);
    expect(await f.toolBackups()).toEqual([]);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.model).not.toHaveBeenCalled();
  }

  async function recoverRun(f: Fixture) {
    const backups = await f.runBackups();
    expect(backups).toEqual([f.runJob]);
    await f.recover(backups[0]!.payload);
  }

  async function completedPost(
    f: Fixture,
    postingFence: 2 | 3,
    { closingFence = 3, successor = false }: { closingFence?: 2 | 3; successor?: boolean } = {},
  ) {
    const attempts = await closedAttempts(f, closingFence, { successor });
    const posts = await committedPosts(f, attempts[postingFence - 1]!.id, postingFence);
    const receiptRef = posts[0]!.id;
    const actions = await f.actions();
    const effects = await f.effects();
    expect(actions).toMatchObject([
      { effectId: f.effectId, state: "confirmed", attempt: 1n, receiptRef },
    ]);
    expect(effects).toMatchObject([
      {
        id: f.effectId,
        runId: f.runId,
        idempotencyKey: f.effectKey,
        request: f.effect.request,
        status: "completed",
        result: { outcome: "applied" },
      },
    ]);
    expect(
      await read.goalCheckpoint.findUniqueOrThrow({
        where: { goalId_stepKey: { goalId: f.goalId, stepKey: `decision:${f.command.actionId}` } },
      }),
    ).toMatchObject({
      batchId: f.batchId,
      progress: { artifactRef: receiptRef, digest: f.requestHash },
    });
    await replayAfterClose(f);
    expect(await f.attempts()).toEqual(attempts);
    expect(await f.actions()).toEqual(actions);
    expect(await f.effects()).toEqual(effects);
    expect(await f.posts()).toEqual(posts);
    expect(f.markers).toHaveLength(1);
    return attempts[closingFence - 1]!;
  }

  async function interruptBeforeClaim(f: Fixture) {
    // The answer committed, but its process stopped before starting the Run.
    f.start.mockResolvedValueOnce(undefined);
    expect((await f.submit()).receipt.decision).toBe("approve");
    expect(await f.actions()).toMatchObject([
      { effectId: f.effectId, state: "approved", attempt: 0n, receiptRef: null },
    ]);
    expect(await f.effects()).toMatchObject([{ id: f.effectId, status: "approved", result: null }]);
    expect(await f.toolBackups()).toEqual([]);
    return trackReads(f);
  }

  async function interruptAfterClaim(f: Fixture) {
    const {
      runId,
      goalId,
      effectId,
      command: { actionId },
    } = f;
    const tools = createApprovedGroupTool(f.approvedGroupGrant, f.deps);
    // Stop the first worker at the transaction boundary, before executeClaimedTool.
    f.start.mockImplementationOnce(async () => {
      await runAsTenant(f.tenant, () => f.claim(randomUUID()));
      const claim = await db.$transaction((tx) =>
        claimActionIn(tx, actionId, f.requestHash, async (client) => {
          const policy = await tools.readCurrentPolicy(client, { goalId, actionId, effectId });
          return (
            policy && {
              ...policy,
              protection: { kind: "tool", jobs, timeoutSeconds: 60, marginSeconds: 30 },
            }
          );
        }),
      );
      expect(claim).toEqual({ decision: "permit", goalId, actionId, effectId, attempt: 1n });
    });
    expect((await f.submit()).receipt.decision).toBe("approve");
    const attempts = await f.attempts();
    expect(attempts).toMatchObject([
      { id: f.first.id, fence: 1, status: "waiting_input" },
      { runId, fence: 2, status: "running", finishedAt: null },
    ]);
    const actions = await f.actions();
    const effects = await f.effects();
    expect(actions).toMatchObject([{ effectId, state: "sending", attempt: 1n, receiptRef: null }]);
    expect(effects).toMatchObject([
      { id: effectId, runId, idempotencyKey: f.effectKey, status: "executing", result: null },
    ]);
    const backups = await f.toolBackups();
    expect(backups).toEqual([f.claimJob]);
    const { payload } = backups[0]!;
    const { load, getBounded } = trackReads(f);
    async function held(deliveries = 1) {
      const before = await f.attempts();
      const reads = getBounded.mock.calls.length;
      const results = await Promise.allSettled(
        Array.from({ length: deliveries }, () => f.recover(payload)),
      );
      for (const result of results)
        expect(result).toMatchObject({ status: "rejected", reason: { held: true } });
      expect(getBounded).toHaveBeenCalledTimes(reads);
      expect(await f.toolBackups()).toEqual(backups);
      expect(await f.runBackups()).toEqual([f.runJob]);
      expect(await f.actions()).toEqual(actions);
      expect(await f.effects()).toEqual(effects);
      expect(await f.attempts()).toEqual(before);
      expect(await f.posts()).toEqual([]);
      expect(f.markers).toEqual([]);
      expect(await f.ledger()).toEqual(f.before);
    }
    return { load, getBounded, held };
  }

  async function teamFixture(afterPost?: () => void) {
    const peers = [randomUUID(), randomUUID()] as const;
    const f = await fixture({ peers, afterPost });
    const actor = {
      ...f.tenant,
      email: `${f.tenant.userId}@example.test`,
      isDeploymentOwner: false,
    };
    async function setMembers(...botIds: string[]) {
      const { group } = await runAsTenant(f.tenant, () =>
        createGroupRepos(f.deps.prisma).updateGroup(actor, { groupId: f.groupId, botIds }),
      );
      expect(group.members.map((member) => member.botId)).toEqual(botIds);
    }
    async function expectSenderRemoved(post: { threadId: string; blocks: unknown }) {
      await runAsTenant(f.tenant, async () => {
        const group = await createGroupRepos(observer.prisma).getGroup(actor, f.groupId);
        expect(group.members.map(({ bot }) => bot?.id)).toEqual(peers);
        expect(group.thread).toMatchObject({
          id: post.threadId,
          messages: [{ blocks: post.blocks }],
        });
        expect(
          await findPostableGroup(observer.prisma, f.run, { groupId: f.groupId }),
        ).toHaveProperty("error");
      });
    }
    return { f, peers, setMembers, expectSenderRemoved };
  }

  it("takes over an unmarked claim on the original run when one worker handles the backups in sequence", async () => {
    const { f, peers, setMembers } = await teamFixture();
    const claim = await interruptAfterClaim(f);
    await claim.held();
    // Removing a different member keeps the sender's original approval live.
    await setMembers(peers[0], f.botId);
    await expireLease(db, f.runId);
    await claim.held();
    await recoverRun(f);
    await completedPost(f, 3);
  });

  it("keeps both claim jobs held while the new Run attempt reads the approved file", async () => {
    const f = await fixture();
    const claim = await interruptAfterClaim(f);
    await expireLease(db, f.runId);
    const reading = deferred();
    const release = deferred();
    claim.getBounded.mockImplementationOnce(async (...args) => {
      reading.resolve();
      await release.promise;
      return claim.load(...args);
    });
    const takeover = recoverRun(f);
    try {
      await Promise.race([reading.promise, takeover]);
      expect(claim.getBounded).toHaveBeenCalledExactlyOnceWith(
        f.artifact.storageKey,
        expect.objectContaining({ runId: f.runId }),
        f.artifact.size,
      );
      expect(await f.attempts()).toMatchObject([
        { id: f.first.id, fence: 1, status: "waiting_input" },
        { fence: 2, status: "interrupted" },
        { runId: f.runId, fence: 3, status: "running", finishedAt: null },
      ]);
      const active = await read.$queryRaw`
        SELECT "leaseFence" FROM runs WHERE id=${f.runId} AND status='running'
          AND "leaseOwner" IS NOT NULL AND "leaseExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC')
      `;
      expect(active).toEqual([{ leaseFence: 3 }]);
      await claim.held(2);
    } finally {
      release.resolve();
      await takeover;
    }
    await completedPost(f, 3);
  });

  it.each(["before claim", "after claim", "after claim with legacy settlement"] as const)(
    "closes the original Run when an unsent approval expires %s",
    async (when) => {
      const clock = await deadlineClock();
      const f = await fixture({ client: clock.client });
      const { effectId, runId } = f;
      if (when === "before claim") {
        await interruptBeforeClaim(f);
        await clock.expire(effectId, null);
      } else {
        const claim = await interruptAfterClaim(f);
        await clock.expire(effectId, false);
        if (when === "after claim with legacy settlement") {
          // A worker from the previous release can settle the claim before the Run resumes.
          const send = vi.fn(async () => undefined);
          await recoverUnsentTool(
            f.claimJob.payload,
            { jobs, transaction: (work) => clock.client.prisma.$transaction(work), send },
            async () => false,
          );
          expect(send).not.toHaveBeenCalled();
          expect(await f.actions()).toMatchObject([{ state: "failed", attempt: 1n }]);
          expect(await f.toolBackups()).toEqual([]);
        } else await claim.held();
      }
      await recoverRun(f);
      const attempts = await closedAttempts(f, when === "before claim" ? 2 : 3);
      const actions = await f.actions();
      const effects = await f.effects();
      expect(actions).toMatchObject([
        {
          batchId: f.batchId,
          actionId: f.command.actionId,
          effectId,
          state: "failed",
          attempt: when === "before claim" ? 0n : 1n,
          receiptRef: null,
        },
      ]);
      expect(attempts.at(-1)!.startedAt.getTime()).toBeGreaterThan(actions[0]!.expiresAt.getTime());
      expect(effects).toMatchObject([
        {
          id: effectId,
          runId,
          idempotencyKey: f.effectKey,
          request: f.effect.request,
          status: "completed",
        },
      ]);
      expect(effects[0]!.result).toEqual({ outcome: "not_started", reason: "expired" });
      await replayAfterClose(f);
      expect(await f.attempts()).toEqual(attempts);
      expect(await f.actions()).toEqual(actions);
      expect(await f.effects()).toEqual(effects);
      expect(await f.posts()).toEqual([]);
      expect(f.markers).toEqual([]);
    },
  );

  async function expectSettledWithoutPost(f: Fixture, attempt: bigint) {
    const actions = await f.actions();
    const effects = await f.effects();
    expect(actions).toMatchObject([
      {
        batchId: f.batchId,
        actionId: f.command.actionId,
        effectId: f.effectId,
        waitMessageId: f.command.messageId,
        attempt,
        receiptRef: null,
      },
    ]);
    expect(["invalidated", "failed", "expired", "denied"]).toContain(actions[0]!.state);
    expect(effects).toMatchObject([
      { id: f.effectId, runId: f.runId, idempotencyKey: f.effectKey, request: f.effect.request },
    ]);
    const effect = effects[0]!;
    expect(["denied", "completed"]).toContain(effect.status);
    if (actions[0]!.state === "expired") expect(effect.result).toEqual(APPROVAL_EXPIRED_RESULT);
    else if (effect.status === "completed" || effect.result !== null)
      expect(effect.result).toMatchObject({ outcome: "not_started" });
    expect(effect.result ?? {}).not.toHaveProperty("dispatchedAttempt");
    const run = await read.run.findUniqueOrThrow({
      where: { id: f.runId },
      select: { status: true, leaseOwner: true, leaseExpiresAt: true, batch: true },
    });
    expect(isTerminal(run.status)).toBe(true);
    expect(run.leaseOwner).toBeNull();
    expect(run.batch).toMatchObject({ goalId: f.goalId, batchId: f.batchId });
    expect(run.batch!.state).not.toBe("open");

    const attempts = await f.attempts();
    await replayAfterClose(f);
    expect(await f.attempts()).toEqual(attempts);
    expect(await f.actions()).toEqual(actions);
    expect(await f.effects()).toEqual(effects);
    expect(await f.posts()).toEqual([]);
    expect(
      await read.message.findMany({ where: { runId: f.runId }, select: { id: true } }),
    ).toEqual([{ id: f.command.messageId }]);
    expect(f.markers).toEqual([]);
    return { run, action: actions[0]!, effect };
  }

  it.each(["before takeover", "after takeover"] as const)(
    "cannot revive an unmarked claim by adding the removed sender back %s",
    async (when) => {
      const { f, peers, setMembers } = await teamFixture();
      const { getBounded } = await interruptAfterClaim(f);
      await setMembers(...peers);
      const removed = await f.actions();
      await expireLease(db, f.runId);
      if (when === "after takeover") {
        await recoverRun(f);
        expect(await f.attempts()).toHaveLength(3);
      }
      expect(await f.posts()).toEqual([]);
      await setMembers(f.botId, ...peers);
      if (when === "before takeover") await recoverRun(f);
      else {
        // Give a worker that only refused while the sender was absent another chance.
        await db.run.updateMany({
          where: { id: f.runId, status: "running", leaseFence: 3 },
          data: { leaseExpiresAt: new Date(0) },
        });
        await f.recover(f.runJob.payload);
      }
      expect(await f.posts()).toEqual([]);
      expect(removed).toMatchObject([{ state: "invalidated", attempt: 1n, receiptRef: null }]);
      expect(await f.actions()).toEqual(removed);
      await closedAttempts(f, 3);
      const { effect } = await expectSettledWithoutPost(f, 1n);
      expect(effect).toMatchObject({
        status: "denied",
        result: { outcome: "not_started", reason: "authorization_changed" },
      });
      expect(getBounded).not.toHaveBeenCalled();
    },
  );

  function setGroupPosting(f: Fixture, disabled: boolean, emitBotUpdated: boolean) {
    return runAsTenant(f.tenant, () =>
      commitBotUpdate({
        prisma: writer.prisma,
        notify: async () => undefined,
        spaceId: f.tenant.spaceId,
        botId: f.botId,
        threadId: f.run.threadId,
        expectedDisabledBuiltinTools: disabled ? [] : ["post_to_group"],
        data: { disabledBuiltinTools: disabled ? ["post_to_group"] : [] },
        emitBotUpdated,
      }),
    );
  }

  it.each(["before claim", "after claim"] as const)(
    "invalidates a grant disabled and restored between two worker checks %s",
    async (when) => {
      const f = await fixture();
      const before = when === "before claim";
      const { getBounded } = before ? await interruptBeforeClaim(f) : await interruptAfterClaim(f);
      await setGroupPosting(f, true, before);
      await setGroupPosting(f, false, before);
      const attempt = before ? 0n : 1n;
      expect(await f.actions()).toMatchObject([
        { state: "invalidated", attempt, receiptRef: null },
      ]);
      expect(await f.effects()).toMatchObject([
        {
          status: "denied",
          result: { outcome: "not_started", reason: "authorization_changed" },
        },
      ]);
      if (!before) await expireLease(db, f.runId);
      await recoverRun(f);
      await expectSettledWithoutPost(f, attempt);
      expect(getBounded).not.toHaveBeenCalled();
    },
  );

  it.each(["before claim", "after claim"] as const)(
    "cannot revive an old approval by re-enabling the group tool disabled %s",
    async (when) => {
      const f = await fixture();
      const before = when === "before claim";
      const { getBounded } = before ? await interruptBeforeClaim(f) : await interruptAfterClaim(f);
      await db.bot.update({
        where: { id: f.botId },
        data: { disabledBuiltinTools: ["post_to_group"] },
      });
      if (!before) await expireLease(db, f.runId);
      await recoverRun(f);
      expect(await f.posts()).toEqual([]);

      await db.bot.update({ where: { id: f.botId }, data: { disabledBuiltinTools: [] } });
      // If refusal left the Run interrupted, let the old job actually take over its lease.
      await db.run.updateMany({
        where: { id: f.runId, status: "running" },
        data: { leaseExpiresAt: new Date(0) },
      });
      await f.recover(f.runJob.payload);
      expect(await f.posts()).toEqual([]);
      await expectSettledWithoutPost(f, before ? 0n : 1n);
      expect(getBounded).not.toHaveBeenCalled();
    },
  );

  async function queueFollowUp({ goalId, binding, batchId, runId }: Fixture) {
    const followUp = normalize(
      { ...binding, verified: true, mode: "append" },
      { id: "follow-up", body: "A separate update" },
    );
    await db.$transaction(async (tx) => {
      await lockGoalForWork(tx, goalId);
      expect(await receiveIn(tx, binding, followUp)).toMatchObject({
        code: "accepted",
        state: "ready",
      });
      expect(await openBatchIn(tx, goalId, generation)).toMatchObject({
        code: "noWork",
        reason: "batch_open",
      });
    });
    // Graphile replaces a job with the same key, so one row alone cannot prove one wake.
    const enqueue = vi.spyOn(jobs, "enqueue");
    onTestFinished(() => {
      enqueue.mockRestore();
    });
    const wakes = () =>
      enqueue.mock.calls.flatMap(([job]) =>
        job.name === "run.continue" ? [job.payload.runId] : [],
      );
    async function expectHandoff(status: "connected" | "revoked", ...later: string[]) {
      const batches = await read.goalBatch.findMany({ where: { goalId } });
      const next = batches.find((batch) => batch.state === "open");
      const events = await read.goalInbox.findMany({ where: { goalId }, orderBy: { seq: "asc" } });
      const applied = { state: "applied", batchId };
      const { eventKey } = followUp;
      if (status === "revoked" && later.length === 0) {
        expect(next).toBeUndefined();
        expect(wakes()).toEqual([]);
        expect(events).toMatchObject([applied, { state: "ready", batchId: null, eventKey }]);
        return;
      }
      if (!next?.runId) throw new Error("Lost the second event while closing the original batch");
      const backup = goalJobKey({ stage: "attempt", workId: next.runId, generation });
      const wake = runJobKey(next.runId);
      onTestFinished(async () => {
        await jobs.cancelIn(db, backup.key);
        await jobs.cancelIn(db, wake);
      });
      expect(batches).toHaveLength(2);
      expect(next.runId).not.toBe(runId);
      expect(wakes()).toEqual([next.runId]);
      const attached = { state: "attached", batchId: next.batchId };
      const ready = { state: "ready", batchId: null };
      expect(events).toMatchObject([
        applied,
        { eventKey, ...(status === "connected" ? attached : ready) },
        ...later.map((key, index) => ({
          eventKey: key,
          ...(status === "revoked" && index === 0 ? attached : ready),
        })),
      ]);
      const armed = await read.$queryRaw<{ key: string }[]>`
        SELECT key FROM graphile_worker._private_jobs
        WHERE key IN (${backup.key}, ${wake}) AND attempts < max_attempts
      `;
      expect(armed.map((job) => job.key).sort()).toEqual([backup.key, wake].sort());
      return backup.payload;
    }
    return { expectHandoff, wakes };
  }

  function readHost(f: Fixture) {
    const quote = vi.fn(async () => ({ quoteMicros: "12345" }));
    const reader = createRunRuntime(
      runRuntimeEnvFromProcess({ NODE_ENV: "test", DATA_DIR: dir }),
      { stack: { connector: {} }, integrationSettings: {} } as unknown as RuntimeParams[1],
      {
        ...f.deps,
        prisma: observer.prisma,
        events: createThreadEvents(observer.prisma, realtime),
        billingEnabled: true,
        runtime: { run: f.model },
        pageRevisionRuntime: {},
        goalTrial: {
          spaceId: f.tenant.spaceId,
          producer: 1,
          api: 1,
          worker: 1,
          allowedTools: ["read"],
          read: quote,
        },
      } as unknown as RuntimeParams[2],
    );
    onTestFinished(() => reader.disposeGoalWakes());
    const recover = reader.jobHandlers["goal.recover"];
    if (!recover || !reader.goal) throw new Error("Missing read trial recovery");
    return { recover, quote };
  }

  it.each(["before claim", "after claim"] as const)(
    "leaves the answered group run to the approval host when a read trial recovers first (%s)",
    async (when) => {
      const f = await fixture();
      const { goalId, runId, batchId } = f;
      const before = when === "before claim";
      const { getBounded } = before ? await interruptBeforeClaim(f) : await interruptAfterClaim(f);
      if (!before) await expireLease(db, runId);
      const { quote, recover } = readHost(f);
      const backups = await f.runBackups();
      expect(backups).toEqual([f.runJob]);
      const { payload } = backups[0]!;
      const attempts = await f.attempts();
      const run = () =>
        read.run.findUniqueOrThrow({ where: { id: runId }, include: { batch: true } });
      const original = await run();
      expect(original).toMatchObject({
        status: before ? "queued" : "running",
        leaseFence: before ? 1 : 2,
        batch: { batchId, state: "open" },
      });
      await expect(recover(payload)).rejects.toMatchObject({ held: true });
      expect(quote).not.toHaveBeenCalled();
      expect(getBounded).not.toHaveBeenCalled();
      expect(await run()).toEqual(original);
      expect(await f.attempts()).toEqual(attempts);
      expect(await f.runBackups()).toEqual(backups);
      expect(await f.toolBackups()).toEqual(before ? [] : [f.claimJob]);
      expect(await f.posts()).toEqual([]);
      expect(await read.goalInbox.findMany({ where: { goalId } })).toMatchObject([
        { batchId, state: "attached" },
      ]);
      expect(await read.goalCheckpoint.findMany({ where: { goalId } })).toMatchObject([
        { batchId, stepKey: `wait:${f.command.actionId}` },
      ]);

      const { expectHandoff } = await queueFollowUp(f);
      await f.recover(payload);
      const fence = before ? 2 : 3;
      await completedPost(f, fence, { closingFence: fence, successor: true });
      const next = await expectHandoff("connected");
      if (!next) throw new Error("Missing follow-up backup");
      await recover(next);
      expect(quote).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ goalId, bindingRef: f.bindingRef, stepKey: "read:2" }),
      );
      expect(await read.run.findUniqueOrThrow({ where: { id: next.workId } })).toMatchObject({
        status: "completed",
      });
      expect(await f.posts()).toHaveLength(1);
      expect(await f.ledger()).toEqual(f.before);
      expect(f.model).not.toHaveBeenCalled();
    },
  );

  async function revokeSource(f: Fixture) {
    await db.connection.update({
      where: { id: f.bindingRef, status: "connected" },
      data: { status: "revoked" },
    });
  }

  it.each(["before claim", "after claim"] as const)(
    "settles an unsent approval that expires after its source connection is revoked %s",
    async (when) => {
      const clock = await deadlineClock();
      const f = await fixture({ client: clock.client });
      const before = when === "before claim";
      const { getBounded } = before ? await interruptBeforeClaim(f) : await interruptAfterClaim(f);
      await revokeSource(f);
      await clock.expire(f.effectId, before ? null : false);
      await recoverRun(f);
      await expectSettledWithoutPost(f, before ? 0n : 1n);
      expect(getBounded).not.toHaveBeenCalled();
    },
  );

  it.each(["pending expiry", "member denial"] as const)(
    "closes only the original batch after source revocation with a %s",
    async (when) => {
      const clock = when === "pending expiry" ? await deadlineClock() : undefined;
      const f = await fixture({ client: clock?.client, decision: "deny" });
      const { goalId } = f;
      const { getBounded } = trackReads(f);
      const { expectHandoff } = await queueFollowUp(f);
      if (!clock) {
        f.start.mockResolvedValueOnce(undefined);
        expect((await f.submit()).receipt.decision).toBe("deny");
      }
      await revokeSource(f);
      if (clock) await clock.expire(f.effectId, null, { status: "waiting_input", leaseFence: 1 });
      await recoverRun(f);
      const { action, effect } = await expectSettledWithoutPost(f, 0n);
      await closedAttempts(f, 2, { submitted: !clock });
      expect(action.state).toBe(clock ? "expired" : "denied");
      expect(effect.status).toBe("denied");
      if (!clock) expect(effect.result).toBeNull();
      expect(
        await read.goalJournal.findMany({ where: { goalId, subjectRef: f.command.actionId } }),
      ).toMatchObject([
        clock
          ? { actorKind: "system", reason: "expired" }
          : { actorKind: "member", reason: "deny" },
      ]);
      await expectHandoff("revoked");
      expect(
        await read.connection.findUniqueOrThrow({ where: { id: f.bindingRef } }),
      ).toMatchObject({
        status: "revoked",
      });
      expect(await read.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        phase: "idle",
        generation: BigInt(generation),
        grantEpoch,
      });
      expect(getBounded).not.toHaveBeenCalled();
    },
  );

  async function stopGoal(f: Fixture) {
    const { revision } = await read.goal.findUniqueOrThrow({ where: { id: f.goalId } });
    await createGoalDb(writer.prisma).goals.command(f.tenant, {
      goalId: f.goalId,
      commandId: randomUUID(),
      expectedRevision: revision,
      op: "stop",
    });
  }

  async function recoverCancelledClaim(
    f: Fixture,
    phase: "stopped" | "idle",
    beforeReplay?: () => Promise<void>,
  ) {
    const cancelled = await f.attempts();
    await f.recover(f.runJob.payload);
    await f.recover(f.claimJob.payload);
    await beforeReplay?.();
    const { run, action, effect } = await expectSettledWithoutPost(f, 1n);
    expect(action.state).toBe("invalidated");
    expect(effect.status).toBe("denied");
    expect(effect.result).toEqual({ outcome: "not_started", reason: "authorization_changed" });
    expect(await f.attempts()).toEqual(cancelled);
    expect(await read.goal.findUniqueOrThrow({ where: { id: f.goalId } })).toMatchObject({ phase });
    expect(run).toMatchObject({
      status: "cancelled",
      leaseExpiresAt: null,
      batch: { state: "aborted" },
    });
  }

  it("releases an expired unmarked claim without reopening the stopped goal", async () => {
    const clock = await deadlineClock();
    const f = await fixture({ client: clock.client });
    const { getBounded } = await interruptAfterClaim(f);
    // Only the recovering worker is past the deadline. The owner stops the live goal.
    await clock.expire(f.effectId, false);
    await stopGoal(f);
    await recoverCancelledClaim(f, "stopped");
    expect(getBounded).not.toHaveBeenCalled();
  });

  it("retires a claim when the goal stops between takeover and starting its attempt", async () => {
    const clock = await deadlineClock();
    const f = await fixture({ client: clock.client });
    const { getBounded } = await interruptAfterClaim(f);
    await expireLease(db, f.runId);
    const lease = await runAsTenant(f.tenant, () => f.claimLease(randomUUID()));
    expect(lease.fence).toBe(3);
    await stopGoal(f);
    expect(
      await runAsTenant(f.tenant, () => startAttempt(f.deps.prisma, f.runId, lease)),
    ).toBeUndefined();
    await clock.expire(f.effectId, null, { status: "cancelled", leaseFence: 3 });
    await recoverCancelledClaim(f, "stopped");
    expect(await f.attempts()).toMatchObject([
      { fence: 1, status: "waiting_input" },
      { fence: 2, status: "interrupted" },
    ]);
    expect(getBounded).not.toHaveBeenCalled();
  });

  it.each(["clearing the schedule", "pausing and resuming the Space"] as const)(
    "retires an unmarked claim without a new grant epoch after %s",
    async (change) => {
      const clock = await deadlineClock();
      const clear = change === "clearing the schedule";
      const f = await fixture({ client: clock.client, timer: clear });
      const { goalId, tenant } = f;
      const { getBounded } = await interruptAfterClaim(f);
      if (clear) {
        const { revision } = await read.goal.findUniqueOrThrow({ where: { id: goalId } });
        expect(
          await createGoalDb(writer.prisma).goals.revise(tenant, {
            goalId,
            commandId: randomUUID(),
            expectedRevision: revision,
            patch: { schedule: null },
          }),
        ).toMatchObject({ code: "applied", changedSources: [] });
        expect(await read.goalTimer.findMany({ where: { goalId } })).toMatchObject([
          { timerId: f.binding.sourceId, state: "cancelled" },
        ]);
      } else {
        const { spaceId } = tenant;
        expect(await setSpacePaused(db, spaceId, true)).toBe(true);
        expect(await cancelPausedSpaceRuns(db, createThreadEvents(db, realtime), spaceId)).toBe(1);
        expect(await setSpacePaused(db, spaceId, false)).toBe(true);
      }
      expect(await read.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        generation: BigInt(generation) + (clear ? 1n : 0n),
        grantEpoch,
      });
      expect(await f.actions()).toMatchObject([
        { state: "sending", attempt: 1n, receiptRef: null },
      ]);
      expect(await f.effects()).toMatchObject([{ status: "executing", result: null }]);
      expect(await f.runBackups()).toEqual([f.runJob]);
      expect(await f.toolBackups()).toEqual([f.claimJob]);
      await recoverCancelledClaim(f, "idle", () =>
        clock.expire(f.effectId, null, { status: "cancelled", leaseFence: 2 }),
      );
      expect(
        await read.prunedMessageNonce.count({
          where: { thread: { groupId: f.groupId }, clientNonce: `group-post:${f.effectKey}` },
        }),
      ).toBe(0);
      expect(getBounded).not.toHaveBeenCalled();
    },
  );

  function losePostNotification() {
    throw new Error("Lost the group post notification");
  }

  async function interruptCommittedPost(f: Fixture) {
    expect((await f.submit()).receipt.decision).toBe("approve");
    const attempts = await f.attempts();
    const posts = await committedPosts(f, attempts[1]!.id);
    const pending = await f.actions();
    const uncertain = await f.effects();
    expect(pending).toMatchObject([{ state: "uncertain", attempt: 1n, receiptRef: null }]);
    expect(uncertain).toMatchObject([
      { status: "uncertain", result: { dispatchedAttempt: "1", outcome: "unknown" } },
    ]);
    const backups = await f.toolBackups();
    expect(backups).toEqual([f.toolJob]);
    return { posts, pending, uncertain, backups };
  }

  async function recoverCommittedPost(
    change: "expire" | "publish" | "disable" | "rename" | "revoke" | "remove" | "remove and revoke",
    when?: "before lookup" | "after lookup",
  ) {
    const clock = change === "expire" ? await deadlineClock() : undefined;
    const disconnect = vi.fn(losePostNotification);
    const team =
      change === "remove" || change === "remove and revoke"
        ? await teamFixture(disconnect)
        : undefined;
    const f = team?.f ?? (await fixture({ client: clock?.client, afterPost: disconnect }));
    const { posts, backups } = await interruptCommittedPost(f);
    const { getBounded } = trackReads(f);
    function expectOriginalFile() {
      expect(new Set(getBounded.mock.calls.map(([key]) => key))).toEqual(
        new Set([f.artifact.storageKey]),
      );
      getBounded.mockClear();
    }
    const successor = change === "disable" || change === "remove";
    const revoked = change === "revoke" || change === "remove and revoke";
    const followUp = successor || revoked ? await queueFollowUp(f) : undefined;
    const update = () =>
      change === "disable" ? setGroupPosting(f, true, false) : publishNextVersion(f);
    if (when === "before lookup") await update();
    if (change === "rename")
      await db.chatGroup.update({ where: { id: f.groupId }, data: { name: "Renamed team" } });
    await f.recover(backups[0]!.payload);
    expectOriginalFile();
    const actions = await f.actions();
    const effects = await f.effects();
    expect(actions).toMatchObject([{ state: "confirmed", attempt: 1n, receiptRef: posts[0]!.id }]);
    expect(effects).toMatchObject([
      { status: "completed", result: { outcome: "applied", wasUncertain: true } },
    ]);
    expect(await f.toolBackups()).toEqual([]);
    expect(await read.goalBatch.findUniqueOrThrow({ where: { runId: f.runId } })).toMatchObject({
      state: "open",
    });
    if (when === "after lookup") await update();
    if (team) {
      await team.setMembers(...team.peers);
      await team.expectSenderRemoved(posts[0]!);
    }
    if (revoked) await revokeSource(f);
    if (clock) await clock.expire(f.effectId, false);
    else await expireLease(db, f.runId);
    await recoverRun(f);
    expectOriginalFile();
    const finalAttempt = await completedPost(f, 2, { successor });
    if (followUp) await followUp.expectHandoff(revoked ? "revoked" : "connected");
    if (team) await team.expectSenderRemoved(posts[0]!);
    if (change === "disable") {
      expect(await read.bot.findUniqueOrThrow({ where: { id: f.botId } })).toMatchObject({
        disabledBuiltinTools: ["post_to_group"],
      });
    }
    if (clock)
      expect(finalAttempt.startedAt.getTime()).toBeGreaterThan(actions[0]!.expiresAt.getTime());
    expect(await f.actions()).toEqual(actions);
    expect(await f.effects()).toEqual(effects);
    expect(await f.posts()).toEqual(posts);
    expect(disconnect).toHaveBeenCalledOnce();
  }

  it("finishes a looked-up post after its approval expires without dispatching again", () =>
    recoverCommittedPost("expire"));

  it("closes a confirmed post without handing off input after its source is revoked", () =>
    recoverCommittedPost("revoke"));

  it("closes a confirmed post after sender removal and wakes the next run once", () =>
    recoverCommittedPost("remove"));

  it("closes only the confirmed post after sender removal and source revocation", () =>
    recoverCommittedPost("remove and revoke"));

  it("holds the source connection until the confirmed post and its handoff commit", async () => {
    const { f, peers, setMembers } = await teamFixture(losePostNotification);
    const { posts, backups } = await interruptCommittedPost(f);
    const followUp = await queueFollowUp(f);
    await f.recover(backups[0]!.payload);
    await setMembers(...peers);
    await expireLease(db, f.runId);

    // Race a real status update on another connection after the successor is
    // selected but before commit. Skip a held row so neither side waits on the other.
    let revoked: number | undefined;
    const finalize = f.deps.events.finalizeRun.bind(f.deps.events);
    const closing = vi.spyOn(f.deps.events, "finalizeRun").mockImplementationOnce((input) =>
      finalize({
        ...input,
        async onGoalClosedIn(tx, closed) {
          await input.onGoalClosedIn!(tx, closed);
          revoked = await read.$executeRaw`
            UPDATE connections SET status = 'revoked'
            WHERE id IN (SELECT id FROM connections WHERE id = ${f.bindingRef}
              AND status = 'connected' FOR NO KEY UPDATE SKIP LOCKED)
          `;
        },
      }),
    );
    onTestFinished(() => {
      closing.mockRestore();
    });
    await recoverRun(f);
    await followUp.expectHandoff("connected");
    expect(await f.posts()).toEqual(posts);
    expect(revoked).toBe(0);
    await revokeSource(f);
  });

  async function withOtherInbox() {
    const f = await fixture({ afterPost: losePostNotification });
    const { posts, backups } = await interruptCommittedPost(f);
    await f.recover(backups[0]!.payload);
    const { id: bindingRef } = await db.connection.create({
      data: {
        ...f.tenant,
        connectorId: "mail",
        provider: "imap",
        displayName: "Other inbox",
        status: "connected",
      },
    });
    const other = { ...f.binding, sourceId: "other" };
    await db.goalSource.create({
      data: {
        goalId: f.goalId,
        bindingRef,
        sourceId: other.sourceId,
        mode: "append",
        epoch: connectionVersion,
      },
    });
    return { f, posts, bindingRef, other };
  }

  async function queueLater(binding: Fixture["binding"], id = "later") {
    const input = normalize(
      { ...binding, verified: true, mode: "append" },
      { id, body: "Another update" },
    );
    await db.$transaction(async (tx) => {
      await lockGoalForWork(tx, binding.goalId);
      expect(await receiveIn(tx, binding, input)).toMatchObject({ state: "ready" });
    });
    return input.eventKey;
  }

  async function readSuccessors(f: Fixture, wakes: () => string[], bindings: string[]) {
    const { recover, quote } = readHost(f);
    const seen: string[] = [];
    const where = { goalId: f.goalId };
    for (const [index, bindingRef] of bindings.entries()) {
      const { runId, batchId } = await read.goalBatch.findFirstOrThrow({
        where: { ...where, state: "open" },
      });
      if (!runId) throw new Error("Missing Run for the next read");
      const backup = goalJobKey({ stage: "attempt", workId: runId, generation });
      const wake = runJobKey(runId);
      onTestFinished(async () => {
        await jobs.cancelIn(db, backup.key);
        await jobs.cancelIn(db, wake);
      });
      seen.push(runId);
      expect(wakes()).toEqual(seen);
      const seq = index + 2;
      expect(
        await read.goalInbox.findMany({ where: { ...where, state: "attached" } }),
      ).toMatchObject([{ batchId, seq: BigInt(seq) }]);
      const jobsForRun = await f.backups(backup.key);
      expect(jobsForRun).toEqual([backup]);
      await recover(jobsForRun[0]!.payload);
      expect(quote).toHaveBeenNthCalledWith(
        index + 1,
        expect.objectContaining({ bindingRef, stepKey: `read:${seq}` }),
      );
      expect(await read.run.findUniqueOrThrow({ where: { id: runId } })).toMatchObject({
        status: "completed",
      });
    }
    expect(wakes()).toEqual(seen);
    expect(quote).toHaveBeenCalledTimes(bindings.length);
    expect(await read.goalBatch.count({ where: { ...where, state: "open" } })).toBe(0);
    expect(await read.goalInbox.count({ where: { ...where, state: "applied" } })).toBe(
      bindings.length + 1,
    );
    expect(f.model).not.toHaveBeenCalled();
  }

  it.each([
    { status: "revoked", later: false },
    { status: "revoked", later: true },
    { status: "connected", later: true },
  ] as const)(
    "hands off one live source after a confirmed post (other source $status, later input $later)",
    async ({ status, later }) => {
      const { f, posts, bindingRef, other } = await withOtherInbox();
      const followUp = await queueFollowUp({ ...f, binding: other });
      if (status === "revoked") {
        await db.connection.update({ where: { id: bindingRef }, data: { status } });
      }
      const rest = later ? [await queueLater(f.binding)] : [];
      // Two inputs from one live source cannot jump over another live source.
      if (status === "connected") rest.push(await queueLater(other, "last"));
      await expireLease(db, f.runId);
      await recoverRun(f);
      expect(await f.posts()).toEqual(posts);
      await completedPost(f, 2, { successor: later });
      await followUp.expectHandoff(status, ...rest);
      if (status === "connected") {
        await readSuccessors(f, followUp.wakes, [bindingRef, f.bindingRef, bindingRef]);
        expect(await f.posts()).toEqual(posts);
      }
    },
  );

  it.each(["first", "last"] as const)(
    "reselects only if the disconnect in progress affects the chosen input (disconnect %s)",
    async (position) => {
      const { f, posts, bindingRef, other } = await withOtherInbox();
      const chosen = position === "first";
      const followUp = await queueFollowUp({ ...f, binding: chosen ? other : f.binding });
      const laterKey = await queueLater(chosen ? f.binding : other);
      await expireLease(db, f.runId);
      let attempts = 0;
      const finalize = f.deps.events.finalizeRun.bind(f.deps.events);
      const closing = vi.spyOn(f.deps.events, "finalizeRun").mockImplementationOnce((input) =>
        finalize({
          ...input,
          async onGoalClosedIn(tx, closed) {
            attempts++;
            if (attempts > 1) return input.onGoalClosedIn!(tx, closed);
            // Commit the disconnect before the real finalizer retries. A blocking
            // handoff would wait on this transaction instead of finishing or retrying.
            await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
            let retry: unknown;
            await read.$transaction(async (concurrent) => {
              await concurrent.connection.update({
                where: { id: bindingRef },
                data: { status: "revoked" },
              });
              try {
                await input.onGoalClosedIn!(tx, closed);
              } catch (error) {
                retry = error;
              }
            });
            if (retry) throw retry;
          },
        }),
      );
      onTestFinished(() => {
        closing.mockRestore();
      });
      await recoverRun(f);
      expect(attempts).toBe(chosen ? 2 : 1);
      await followUp.expectHandoff(chosen ? "revoked" : "connected", laterKey);
      expect(await f.posts()).toEqual(posts);
    },
  );

  it("retains a confirmed post for takeover if its connection stays busy through every retry", async () => {
    const f = await fixture({ afterPost: losePostNotification });
    const { posts, backups } = await interruptCommittedPost(f);
    const followUp = await queueFollowUp(f);
    await f.recover(backups[0]!.payload);
    const actions = await f.actions();
    // Run the persisted backup under Graphile's lock. Only advance its due
    // time, then wait for Graphile to acknowledge that specific queue row.
    const worker = new GraphileJobWorkerHost(writer.pool, { concurrency: 1, pollInterval: 50 });
    onTestFinished(() => worker.stop());
    await worker.start({ "goal.recover": f.recover });
    async function runBackup() {
      const [job] = await db.$queryRaw<{ id: bigint }[]>`
        UPDATE graphile_worker._private_jobs SET run_at = clock_timestamp()
        WHERE key = ${f.runJob.key} AND locked_at IS NULL AND attempts < max_attempts
        RETURNING id
      `;
      if (!job) throw new Error("No claimable backup for the original Run");
      await expect
        .poll(
          () => db.$queryRaw`
        SELECT id FROM graphile_worker._private_jobs WHERE id = ${job.id}
      `,
          { timeout: 4_000 },
        )
        .toEqual([]);
      return job.id;
    }
    await expireLease(db, f.runId);
    const previous = await read.$transaction(async (other) => {
      const held = await other.$queryRaw`
        SELECT id FROM connections WHERE id = ${f.bindingRef} FOR NO KEY UPDATE
      `;
      expect(held).toHaveLength(1);
      return runBackup();
    });
    expect((await f.attempts()).at(-1)).toMatchObject({ fence: 3, status: "interrupted" });
    expect(await f.runBackups()).toEqual([f.runJob]);
    const [replacement] = await read.$queryRaw<{ id: bigint }[]>`
      SELECT j.id FROM graphile_worker._private_jobs j JOIN runs r ON r.id = ${f.runId}
      WHERE j.key = ${f.runJob.key} AND j.id <> ${previous} AND j.locked_at IS NULL
        AND j.attempts < j.max_attempts AND j.run_at > (r."leaseExpiresAt" AT TIME ZONE 'UTC')
    `;
    if (!replacement) throw new Error("Lost the replacement backup after contention");
    expect(await read.goalBatch.findMany({ where: { goalId: f.goalId } })).toMatchObject([
      { batchId: f.batchId, state: "open" },
    ]);
    await expireLease(db, f.runId, 3);
    expect(await runBackup()).toBe(replacement.id);
    expect((await f.attempts()).at(-1)).toMatchObject({ fence: 4, status: "completed" });
    expect(await f.runBackups()).toEqual([]);
    await followUp.expectHandoff("connected");
    expect(await f.actions()).toEqual(actions);
    expect(await f.posts()).toEqual(posts);
  });

  it("preserves a newly confirmed post when its room closes before this attempt finishes", async () => {
    const { f } = await teamFixture();
    await queueFollowUp(f);
    const groups = createGroupRepos(f.deps.prisma);
    const actor = {
      ...f.tenant,
      email: `${f.tenant.userId}@example.test`,
      isDeploymentOwner: false,
    };
    const finalize = f.deps.events.finalizeRun.bind(f.deps.events);
    const closing = vi.spyOn(f.deps.events, "finalizeRun").mockImplementationOnce(async (input) => {
      expect(await f.actions()).toMatchObject([{ state: "confirmed", attempt: 1n }]);
      await runAsTenant(f.tenant, () => groups.archiveGroup(actor, f.groupId));
      return finalize(input);
    });
    onTestFinished(() => {
      closing.mockRestore();
    });
    expect((await f.submit()).receipt.decision).toBe("approve");
    expect(closing).toHaveBeenCalledTimes(1);
    const posts = await f.posts();
    expect(posts).toHaveLength(1);
    expect(await f.actions()).toMatchObject([
      { state: "confirmed", attempt: 1n, receiptRef: posts[0]!.id },
    ]);
    expect(await f.effects()).toMatchObject([{ status: "completed" }]);
    const where = { goalId: f.goalId };
    expect(await read.goalBatch.findMany({ where })).toMatchObject([
      { runId: f.runId, state: "open" },
    ]);
    expect(await read.goalCheckpoint.findMany({ where })).toMatchObject([
      { stepKey: `wait:${f.command.actionId}` },
    ]);
    expect(await f.runBackups()).toEqual([f.runJob]);
    expect(await f.toolBackups()).toEqual([]);
    expect(f.markers).toHaveLength(1);
  });

  it.each([
    "archived",
    "below the active member minimum",
    "archived during file read",
    "archived before finalization",
  ] as const)(
    "preserves a confirmed post without closing its approval batch when the group is %s",
    async (change) => {
      const { f, peers } = await teamFixture(losePostNotification);
      const { posts, backups } = await interruptCommittedPost(f);
      await f.recover(backups[0]!.payload);
      const actions = await f.actions();
      const effects = await f.effects();
      expect(actions).toMatchObject([
        { state: "confirmed", attempt: 1n, receiptRef: posts[0]!.id },
      ]);
      expect(effects).toMatchObject([
        { status: "completed", result: { outcome: "applied", wasUncertain: true } },
      ]);
      expect(await f.toolBackups()).toEqual([]);
      const checkpoints = () =>
        read.goalCheckpoint.findMany({ where: { goalId: f.goalId }, orderBy: { stepKey: "asc" } });
      const before = await checkpoints();
      expect(before.map(({ stepKey }) => stepKey)).toEqual([`wait:${f.command.actionId}`]);

      const actor = {
        ...f.tenant,
        email: `${f.tenant.userId}@example.test`,
        isDeploymentOwner: false,
      };
      const groups = createGroupRepos(f.deps.prisma);
      const getTarget = () => runAsTenant(f.tenant, () => groups.getGroupTarget(actor, f.groupId));
      expect(await getTarget()).toMatchObject({ thread: { id: posts[0]!.threadId } });
      const archive = () => runAsTenant(f.tenant, () => groups.archiveGroup(actor, f.groupId));
      const { getBounded, load } = trackReads(f);
      if (change === "archived during file read") {
        getBounded.mockImplementationOnce(async (...args) => {
          const bytes = await load(...args);
          await archive();
          await expect(getTarget()).rejects.toThrow("Resource not found");
          return bytes;
        });
      } else if (change === "archived before finalization") {
        const finalize = f.deps.events.finalizeRun.bind(f.deps.events);
        const closing = vi
          .spyOn(f.deps.events, "finalizeRun")
          .mockImplementationOnce(async (args) => {
            await archive();
            return finalize(args);
          });
        onTestFinished(() => {
          closing.mockRestore();
        });
      } else if (change === "archived") {
        await archive();
      } else {
        const archived = await db.bot.updateMany({
          where: { id: { in: [...peers] } },
          data: { archivedAt: new Date() },
        });
        expect(archived.count).toBe(peers.length);
      }
      if (change === "archived" || change === "below the active member minimum")
        await expect(getTarget()).rejects.toThrow("Resource not found");

      await expireLease(db, f.runId);
      await recoverRun(f);

      if (change === "archived during file read" || change === "archived before finalization") {
        await expect(getTarget()).rejects.toThrow("Resource not found");
        expect(getBounded).toHaveBeenCalledWith(
          f.artifact.storageKey,
          expect.objectContaining({ runId: f.runId }),
          f.artifact.size,
        );
      } else {
        expect(getBounded).not.toHaveBeenCalled();
      }
      const group = await read.chatGroup.findUniqueOrThrow({
        where: { id: f.groupId },
        include: { members: true },
      });
      expect(group.archivedAt === null).toBe(change === "below the active member minimum");
      expect(group.members).toContainEqual(expect.objectContaining({ botId: f.botId }));
      expect(await f.actions()).toEqual(actions);
      expect(await f.effects()).toEqual(effects);
      expect(await f.posts()).toEqual(posts);
      expect(f.markers).toHaveLength(1);
      expect(await checkpoints()).toEqual(before);
      expect(await read.goalBatch.findUniqueOrThrow({ where: { runId: f.runId } })).toMatchObject({
        state: "open",
      });
      expect(await f.runBackups()).toEqual([f.runJob]);
      expect(await f.toolBackups()).toEqual([]);
      expect(f.model).not.toHaveBeenCalled();
    },
  );

  it("keeps an unconfirmed post held if the sender is removed before lookup", async () => {
    const { f, peers, setMembers, expectSenderRemoved } = await teamFixture(losePostNotification);
    const { posts, pending, uncertain, backups } = await interruptCommittedPost(f);
    await setMembers(...peers);
    await expectSenderRemoved(posts[0]!);
    const { getBounded } = trackReads(f);
    const tools = createApprovedGroupTool(f.approvedGroupGrant, f.deps);
    // Recovery can refuse at the policy check before reaching the lookup itself.
    const {
      goalId,
      effectId,
      command: { actionId },
    } = f;
    expect(await tools.lookup!({ goalId, actionId, effectId, attempt: 1n })).toBeUndefined();
    await expect(f.recover(backups[0]!.payload)).rejects.toMatchObject({ held: true });
    expect(getBounded).not.toHaveBeenCalled();
    expect(await f.actions()).toEqual(pending);
    expect(await f.effects()).toEqual(uncertain);
    expect(await f.toolBackups()).toEqual(backups);
    expect(await f.runBackups()).toEqual([f.runJob]);
    expect(await f.posts()).toEqual(posts);
    expect(f.markers).toHaveLength(1);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.model).not.toHaveBeenCalled();
  });

  it("uses the original receipt if the same group was renamed after the post", () =>
    recoverCommittedPost("rename"));
  it.each(["before lookup", "after lookup"] as const)(
    "finishes the original version 2 post when version 3 is published %s",
    (when) => recoverCommittedPost("publish", when),
  );
  it.each(["before lookup", "after lookup"] as const)(
    "finishes the committed post and wakes its successor once with posting disabled %s",
    (when) => recoverCommittedPost("disable", when),
  );

  it("still refuses a new post if the card expires after dispatch while the run lease stays live", async () => {
    const clock = await deadlineClock();
    const f = await fixture({ client: clock.client });
    const load = f.artifacts.getBounded.bind(f.artifacts);
    let expired = false;
    f.artifacts.getBounded = async (...args) => {
      const bytes = await load(...args);
      const [effect] = await f.effects();
      if (effect?.status === "executing") {
        expect(effect.result).toMatchObject({ dispatchedAttempt: "1", runFence: 2 });
        await db.run.update({
          where: { id: f.runId, status: "running", leaseFence: 2 },
          data: { leaseExpiresAt: new Date("2099-01-01T00:06:00Z") },
        });
        await clock.expire(f.effectId, true);
        expired = true;
      }
      return bytes;
    };
    expect((await f.submit()).receipt.decision).toBe("approve");
    expect(expired).toBe(true);
    expect(await f.posts()).toEqual([]);
    expect(f.markers).toEqual([]);
    expect(await f.actions()).toMatchObject([
      { attempt: 1n, state: "uncertain", receiptRef: null },
    ]);
    expect(await f.toolBackups()).toEqual([f.toolJob]);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.model).not.toHaveBeenCalled();

    // A later revocation cannot prove a marked dispatch was never sent.
    const pending = await f.actions();
    const marked = await f.effects();
    await setGroupPosting(f, true, false);
    await expireLease(db, f.runId);
    await recoverRun(f);
    await f.recover(f.claimJob.payload);
    await expect(f.recover(f.toolJob.payload)).rejects.toMatchObject({ held: true });
    expect(await f.actions()).toEqual(pending);
    expect(await f.effects()).toEqual(marked);
    expect(await f.toolBackups()).toEqual([f.toolJob]);
    expect(await f.posts()).toEqual([]);
    expect(f.markers).toEqual([]);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.model).not.toHaveBeenCalled();
  });

  it("closes a denied group card on the original run without posting", async () => {
    const f = await fixture({ decision: "deny" });
    const { goalId, runId, effectId } = f;
    const { actionId, commandId, messageId } = f.command;
    const result = await f.submit();
    expect(result.receipt).toMatchObject({
      goalId,
      runId,
      messageId,
      commandId,
      actionId,
      decision: "deny",
    });
    const attempts = await closedAttempts(f);
    const card = await read.message.findUniqueOrThrow({ where: { id: messageId } });
    expect(readMessageBlocks(card)).toMatchObject({
      intact: true,
      blocks: [
        {
          kind: "ask",
          status: "answered",
          approvalEffectId: effectId,
          answer: "deny",
          selectedIds: ["deny"],
        },
      ],
    });
    expect(await f.actions()).toMatchObject([
      {
        goalId,
        batchId: f.batchId,
        actionId,
        waitMessageId: messageId,
        effectId,
        state: "denied",
        attempt: 0n,
        receiptRef: null,
      },
    ]);
    expect(await f.effects()).toMatchObject([
      { id: effectId, runId, idempotencyKey: f.effectKey, status: "denied", result: null },
    ]);
    expect(await f.toolBackups()).toEqual([]);
    expect(await f.posts()).toEqual([]);
    expect(await f.submit()).toEqual(result);
    expect(f.start).toHaveBeenCalledTimes(1);
    expect(await f.attempts()).toEqual(attempts);
    expect(f.markers).toEqual([]);
    expect(await f.posts()).toEqual([]);
    expect(await f.ledger()).toEqual(f.before);
    expect(f.model).not.toHaveBeenCalled();
  });

  async function refuses(f: Fixture, change: () => Promise<unknown>) {
    expect((await f.submit(change)).receipt.decision).toBe("approve");
    expect(f.start).toHaveBeenCalledExactlyOnceWith(f.intent);
    expect(f.model).not.toHaveBeenCalled();
    expect(f.markers).toEqual([]);
    expect(await f.posts()).toEqual([]);
    expect(await f.actions()).toMatchObject([
      {
        effectId: f.effectId,
        waitMessageId: f.command.messageId,
        attempt: 0n,
        receiptRef: null,
      },
    ]);
    const effects = await f.effects();
    expect(effects).toMatchObject([{ id: f.effectId, idempotencyKey: f.effectKey }]);
    expect(["approved", "denied"]).toContain(effects[0]!.status);
    expect(effects[0]!.result ?? {}).not.toHaveProperty("dispatchedAttempt");
    expect(await f.ledger()).toEqual(f.before);
  }

  it("rejects different bytes at the approved storage key even when the length and metadata match", async () => {
    const f = await fixture();
    await refuses(f, () =>
      writeFile(
        join(dir, "artifacts", f.tenant.spaceId, f.artifact.storageKey),
        Buffer.alloc(f.artifact.size, 65),
      ),
    );
  });

  it("requires the approved group name for a new post", async () => {
    const f = await fixture();
    await refuses(f, () =>
      db.chatGroup.update({ where: { id: f.groupId }, data: { name: "Renamed team" } }),
    );
  });

  it("rejects a newer version in the same group and family", async () => {
    const f = await fixture();
    await refuses(f, () => publishNextVersion(f));
  });

  it("rejects a replacement body even when the tool arguments agree with the new message", async () => {
    const f = await fixture();
    await refuses(f, async () => {
      const { request } = f.effect;
      if (!request || typeof request !== "object" || Array.isArray(request))
        throw new Error("Missing request");
      const message = "Changed after approval";
      await db.externalEffect.update({
        where: { id: f.effectId },
        data: { request: { ...request, message, args: { group_id: f.groupId, message } } },
      });
    });
  });

  it("rejects an effect moved to another Run in the same private chat", async () => {
    const f = await fixture();
    await refuses(f, async () => {
      const other = await db.run.create({
        data: {
          ...f.tenant,
          botId: f.botId,
          threadId: f.run.threadId,
          taskId: f.run.taskId,
          trigger: "goal",
          status: "completed",
        },
      });
      await db.externalEffect.update({ where: { id: f.effectId }, data: { runId: other.id } });
    });
  });

  it("checks the live grant again after the owner approves", async () => {
    const f = await fixture();
    await refuses(f, () =>
      db.goal.update({
        where: { id: f.goalId },
        data: { grantEpoch: { increment: 1n } },
      }),
    );
  });

  it("respects a bot tool disabled after approval even with a matching grant", async () => {
    const f = await fixture();
    await refuses(f, () =>
      db.bot.update({
        where: { id: f.botId },
        data: { disabledBuiltinTools: ["post_to_group"] },
      }),
    );
  });

  it("does not borrow a successor's live lease during the attachment read", async () => {
    const f = await fixture();
    const successor = randomUUID();
    const load = f.artifacts.getBounded.bind(f.artifacts);
    await refuses(f, async () => {
      // Let the original worker read the real file, but fence it out before it can claim the action.
      f.artifacts.getBounded = async (...args) => {
        f.artifacts.getBounded = load;
        const bytes = await load(...args);
        await read.$transaction(async (tx) => {
          await tx.$queryRaw`SELECT id FROM runs WHERE id = ${f.runId} FOR UPDATE NOWAIT`;
          await tx.run.update({
            where: { id: f.runId, status: "running", leaseFence: 2 },
            data: { leaseExpiresAt: new Date(0) },
          });
        });
        await runAsTenant(f.tenant, () => f.claim(successor));
        return bytes;
      };
    });
    expect(await f.attempts()).toMatchObject([
      { fence: 1, status: "waiting_input" },
      { fence: 2, status: "interrupted" },
      { fence: 3, status: "running" },
    ]);
    expect(await read.run.findUniqueOrThrow({ where: { id: f.runId } })).toMatchObject({
      leaseOwner: successor,
      leaseFence: 3,
      status: "running",
    });
  });

  it.each(["connected", "revoked"] as const)(
    "hands off queued input after a group post is withdrawn only with a live source (%s)",
    async (status) => {
      const f = await fixture();
      await interruptBeforeClaim(f);
      const { expectHandoff } = await queueFollowUp(f);
      await setGroupPosting(f, true, false);
      if (status === "revoked") await revokeSource(f);
      await recoverRun(f);
      await expectSettledWithoutPost(f, 0n);
      await expectHandoff(status);
    },
  );
});
