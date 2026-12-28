import { createHash, randomUUID } from "node:crypto";
import type { MessagingSurface } from "@rakazo/adapter-kit";
import { goalJobKey, RetryJobLaterError } from "@rakazo/adapter-kit";
import { createRunRuntime, GraphileJobPublisher, submitDeviceResult } from "@rakazo/adapters";
import { APP_USAGE_TODAY, normalizeCreateGoal } from "@rakazo/contracts";
import { goalActionKey, goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import type { PrismaClient } from "@rakazo/db";
import {
  asSystem,
  createDb,
  createGoalDb,
  createPool,
  LocalKeyProvider,
  openBatchIn,
  provisionMessagingIdentity,
  runAsSystem,
  stageDeliveryIn,
} from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const snapshotAt = new Date("2026-01-15T09:00:00Z");
const acceptedAt = "2026-01-15T09:01:00Z";
const usage = {
  status: "ok",
  from: "2026-01-15T00:00:00Z",
  to: acceptedAt,
  timeZone: "UTC",
  apps: [{ name: "Synthetic app", packageName: "test.example.app", foregroundMs: 1_000 }],
} as const;
const request = { app: "Synthetic app" };
type Db = ReturnType<typeof createDb>;
type Receipt = {
  key: string;
  scope: string;
  digest: string;
  attempt: number;
  acceptedAt: string;
  result: typeof usage;
};
type Binding = Omit<Receipt, "acceptedAt" | "result">;

function receiver(history: Binding) {
  const accepted: Receipt[] = [{ ...history, acceptedAt, result: usage }];
  let sends = 0;
  return {
    lookup(key: string) {
      const receipt = accepted.find((item) => item.key === key);
      return receipt && { ...receipt };
    },
    send(binding: Binding) {
      sends++;
      accepted.push({ ...binding, acceptedAt, result: usage });
    },
    counts: () => ({ accepted: accepted.length, sends }),
  };
}

function withDatabase(url: URL, name: string) {
  const target = new URL(url);
  target.pathname = `/${name}`;
  return target.href;
}

function connect(url: string) {
  return createDb(url, {
    encryptContent: true,
    keyProvider: new LocalKeyProvider([{ id: "a35-test", key: Buffer.alloc(32, 35) }]),
  });
}

async function close(db: Db) {
  try {
    await db.prisma.$disconnect();
  } finally {
    await db.pool.end();
  }
}

async function seed(db: Db, branch: "safe" | "fault") {
  const system = asSystem(db.prisma);
  const organizationId = `a35-${branch}-org`;
  const spaceId = `a35-${branch}-space`;
  const userId = `a35-${branch}-user`;
  const scope = { userId, spaceId };
  const createdAt = snapshotAt;
  await system.organization.create({
    data: { id: organizationId, slug: organizationId, name: "Restore", createdAt },
  });
  await system.user.create({
    data: { id: userId, name: "Test member", email: `${userId}@example.test` },
  });
  await system.member.create({
    data: { id: `a35-${branch}-member`, organizationId, userId, role: "owner", createdAt },
  });
  await system.space.create({ data: { id: spaceId, organizationId, name: "Restore" } });
  await system.spaceMember.create({
    data: {
      id: `a35-${branch}-membership`,
      organizationId,
      spaceId,
      userId,
      role: "owner",
      createdAt,
    },
  });
  const bot = await system.bot.create({ data: { ...scope, name: "Restore", color: "blue" } });
  const thread = await system.thread.create({
    data: { ...scope, memberBotId: bot.id, memberUserId: userId },
  });
  const connection = await system.connection.create({
    data: {
      ...scope,
      connectorId: "mail",
      provider: "imap",
      displayName: "Fixture",
      status: "connected",
    },
  });
  const goal = await createGoalDb(db.prisma).goals.create(
    scope,
    normalizeCreateGoal(
      {
        commandId: randomUUID(),
        botId: bot.id,
        threadId: thread.id,
        instruction: "Track synthetic events",
        sourceSelections: [connection.id],
        policySelection: { mode: "read" },
        budgetSelection: { capMicros: "10", currency: "USD" },
        schedule: { zone: "UTC", at: "09:00" },
      },
      [],
    ),
  );
  const goalId = goal.id;
  const [source] = goal.sources;
  if (!source) throw new Error("A35 目标没有已绑定的来源");
  await system.goalInbox.create({
    data: {
      goalId,
      seq: 1n,
      sourceId: source.sourceId,
      epoch: source.epoch,
      generation: 1n,
      eventKey: "snapshot",
      kind: "change",
      payloadHash: "fixture",
      receivedAt: snapshotAt,
      state: "ready",
    },
  });
  for (const state of ["pending", "deferred", "sending", "uncertain"]) {
    await system.$executeRaw`
      INSERT INTO goal_outbox
        ("goalId", "deliveryKey", "recipientKey", channel, generation, "grantEpoch",
         "payloadHash", "notBefore", state, "leaseUntil")
      VALUES (${goalId}, ${state}, 'fixture', 'app', 1, 1, 'fixture', ${snapshotAt},
        ${state}, ${state === "sending" ? new Date(acceptedAt) : null})
    `;
  }

  const runScope = { ...scope, botId: bot.id, threadId: thread.id };
  const task = await system.task.create({
    data: { ...runScope, prompt: "Fixture", status: "running" },
  });
  const run = await system.run.create({
    data: { ...runScope, taskId: task.id, trigger: "user", status: "running" },
  });
  const deadline = new Date(Date.now() + 60 * 60_000);
  const session = await system.session.create({
    data: { id: `a35-${branch}-session`, userId, token: randomUUID(), expiresAt: deadline },
  });
  const device = await system.userDevice.create({
    data: {
      userId,
      name: "Synthetic phone",
      platform: "android",
      kind: "mobile",
      tokenHash: randomUUID(),
      sessionId: session.id,
      grants: { create: { action: APP_USAGE_TODAY } },
    },
  });
  const phone = { id: device.id, userId, platform: device.platform, sessionId: session.id };
  const binding = (occurrence: string): Binding => ({
    key: goalActionKey(goalId, APP_USAGE_TODAY, { deviceId: phone.id }, occurrence),
    scope: spaceId,
    digest: goalActionRequestDigest(request),
    attempt: 1,
  });
  async function claimed(occurrence: string) {
    const expected = binding(occurrence);
    const effect = await system.externalEffect.create({
      data: {
        spaceId,
        runId: run.id,
        kind: "phone_app_usage",
        idempotencyKey: expected.key,
        status: "executing",
        request,
        createdAt,
      },
    });
    const invocation = await system.deviceInvocation.create({
      data: {
        ...scope,
        runId: run.id,
        effectId: effect.id,
        deviceId: phone.id,
        action: APP_USAGE_TODAY,
        actionVersion: 1,
        input: request,
        deadline,
        phase: "claimed",
        createdAt,
      },
    });
    return { expected, effectId: effect.id, invocationId: invocation.id };
  }
  return {
    goal,
    scope,
    phone,
    first: await claimed("effect1"),
    rollback: await claimed("rollback-effect1"),
    expired: await claimed("expired-effect"),
    revoked: await claimed("revoked-effect"),
    ordinary: await claimed("ordinary-effect"),
    missing: binding("missing-effect1"),
    unknown: binding("effect2"),
  };
}

/** Publish an owner's result, stage its approved delivery, then close the original batch. */
async function stageOwnerDelivery(prisma: PrismaClient) {
  const system = asSystem(prisma);
  const generation = 7n;
  const goalId = randomUUID();
  const address = `goal-claim-${goalId}@example.test`;
  const chat = await runAsSystem("goal claim fixture", () =>
    provisionMessagingIdentity(prisma, { provider: "email", address }),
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
    const actionId = "a1";
    await tx.goalAction.create({
      data: {
        goalId,
        batchId: "b1",
        actionId,
        state: "approved",
        effectId,
        requestHash,
        grantEpoch: 9n,
        connectionVersion: 1n,
        attempt: 7n,
        expiresAt: new Date(Date.now() + 300_000),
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
    await tx.goal.update({
      where: { id: goalId },
      data: { checkpointVersion: 1n },
    });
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
    await tx.run.update({
      where: { id: run.id, status: "running" },
      data: { status: "completed" },
    });
    return staged;
  });

  return {
    goalId,
    generation,
    identity,
    destination,
    artifactRef,
    version,
    request,
    requestHash,
    effectId,
    row,
    session: { userId: chat.userId, spaceId: chat.spaceId },
  };
}

/** Use the real outbound queue without opening a connection to a vendor. */
function offlineGoalMessaging(
  sendToThread: MessagingSurface["sendToThread"],
  threadId: string,
): MessagingSurface {
  return {
    describe: () => ({
      id: "fixture",
      contractVersion: "1",
      adapterVersion: "0.1.0",
      capabilities: { providers: [] },
    }),
    platforms: () => [
      {
        provider: "email",
        capabilities: { direct: true, files: true, groups: false, receipt: null },
      },
    ],
    handleWebhook: () => null,
    onInbound: () => undefined,
    acknowledge: async () => {},
    openDirectThread: async () => threadId,
    sendToThread,
  };
}

describe("restoring a snapshot before a delivery receipt", () => {
  const copies: string[] = [];
  const connections: Db[] = [];
  let admin: ReturnType<typeof createPool> | undefined;
  let safe: Db;
  let reader: Db;
  let fixture: Awaited<ReturnType<typeof seed>>;
  let stopReceiver: ReturnType<typeof receiver>;
  let receiptReceiver: ReturnType<typeof receiver>;
  let rollbackReceiver: ReturnType<typeof receiver>;
  let delivery: Awaited<ReturnType<typeof stageOwnerDelivery>>;
  let unknown: typeof delivery;
  let liveUrl: string;

  beforeAll(async () => {
    const board = process.env.RAKAZO_BOARD_POSTGRES_URL;
    const template = new URL(board ?? process.env.CI_POSTGRES_URL?.trim() ?? "");
    const owner = new URL(process.env.DATABASE_MIGRATION_URL ?? "");
    const runtime = new URL(process.env.DATABASE_URL ?? "");
    const base = template.pathname.slice(1);
    const source = owner.pathname.slice(1);
    // The board allocates a private database. GitHub Actions shares a template across files,
    // so only use the per-file copy created by pin-test-env.ts, never the CI template itself.
    const isolated = board
      ? template.host === "127.0.0.1:5541" &&
        /^rakazo_(?:[a-j]_[a-f0-9]{32}|x[a-f0-9]{12}_[a-f0-9]{20})$/.test(base) &&
        (source === base || new RegExp(`^${base}_[a-f0-9]{21,32}$`).test(source))
      : process.env.GITHUB_ACTIONS === "true" &&
        process.env.COPY_TEST_DATABASE === "1" &&
        template.host === "127.0.0.1:5432" &&
        base === "rakazo" &&
        /^rakazo_[a-f0-9]{32}$/.test(source);
    if (
      process.env.VERIFY_DATABASE !== "1" ||
      !isolated ||
      ![template, owner, runtime].every(
        (url) =>
          url.protocol === "postgres:" && url.host === template.host && !url.search && !url.hash,
      ) ||
      runtime.pathname !== owner.pathname
    ) {
      throw new Error("A35 requires an isolated board database or a per-file CI database copy");
    }
    const sourceDb = connect(runtime.href);
    try {
      expect((await sourceDb.pool.query("SELECT current_database() AS name")).rows).toEqual([
        { name: source.slice(0, 63) },
      ]);
      fixture = await seed(sourceDb, "safe");
      const encrypted = createDb(runtime.href, { encryptContent: true });
      try {
        delivery = await stageOwnerDelivery(encrypted.prisma);
        unknown = await stageOwnerDelivery(encrypted.prisma);
      } finally {
        await close(encrypted);
      }
      liveUrl = owner.href;
    } finally {
      await close(sourceDb);
    }

    stopReceiver = receiver(fixture.first.expected);
    receiptReceiver = receiver(fixture.first.expected);
    rollbackReceiver = receiver(fixture.rollback.expected);

    const maintenance = withDatabase(owner, "postgres");
    admin = createPool(maintenance);
    const suffix = randomUUID().slice(0, 8);
    const safeName = `${base}_a35s_${suffix}`;
    const safeUrl = withDatabase(runtime, safeName);
    await admin.query(`CREATE DATABASE "${safeName}" TEMPLATE "${source.slice(0, 63)}"`);
    copies.push(safeName);
    await admin.query(`ALTER DATABASE "${safeName}" SET timezone TO 'UTC'`);
    process.stderr.write(`A35 PostgreSQL 模板副本：${source.slice(0, 63)} → ${safeName}\n`);
    for (const url of [safeUrl, safeUrl]) connections.push(connect(url));
    [safe, reader] = connections as [Db, Db];
    expect((await reader.pool.query("SELECT current_database() AS name")).rows).toEqual([
      { name: safeName },
    ]);
  }, 120_000);

  afterAll(async () => {
    const failures = (await Promise.allSettled(connections.map(close))).filter(
      (item) => item.status === "rejected",
    );
    if (admin) {
      try {
        for (const name of copies) {
          try {
            await admin.query(`DROP DATABASE "${name}"`);
          } catch (reason) {
            failures.push({ status: "rejected", reason });
          }
        }
        const { rows } = await admin.query(
          "SELECT datname FROM pg_database WHERE datname = ANY($1::text[])",
          [copies],
        );
        process.stderr.write(
          `A35 清理核查：SELECT datname FROM pg_database WHERE datname = ANY($1::text[]) ` +
            `参数 ${JSON.stringify(copies)}，结果 ${JSON.stringify(rows)}\n`,
        );
        expect(rows).toEqual([]);
      } finally {
        await admin.end();
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);

  it("回档后停止拒绝旧工作，并保留在途和未知投递", async () => {
    const { scope, goal } = fixture;
    const goalId = goal.id;
    const inspect = asSystem(reader.prisma);
    expect(await inspect.goalInbox.count({ where: { goalId, state: "ready" } })).toBe(1);
    expect(stopReceiver.counts()).toEqual({ accepted: 1, sends: 0 });
    const command = {
      goalId,
      commandId: randomUUID(),
      expectedRevision: goal.revision,
      op: "stop",
    } as const;
    const stopped = await createGoalDb(safe.prisma).goals.command(scope, command);
    expect(stopped.receipt).toMatchObject({ code: "applied", phase: "stopped", revision: 2n });
    const open = (generation: string) =>
      runAsSystem("A35 replay batch", () =>
        safe.prisma.$transaction((tx) => openBatchIn(tx, goalId, generation)),
      );
    expect(await open("1")).toEqual({ code: "noWork", reason: "stale_generation" });
    expect(await open("2")).toEqual({ code: "noWork", reason: "not_idle" });
    expect(await inspect.goalBatch.count({ where: { goalId } })).toBe(0);
    expect(await inspect.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
      phase: "stopped",
      revision: 2n,
      generation: 2n,
      grantEpoch: 2n,
    });
    const history = await createGoalDb(reader.prisma).goals.history(scope, { goalId, limit: 10 });
    expect(history.rows).toContainEqual(expect.objectContaining({ revision: 2n, op: "stopped" }));
    expect(
      await inspect.$queryRaw`
      SELECT "deliveryKey", state FROM goal_outbox WHERE "goalId" = ${goalId} ORDER BY "deliveryKey"
    `,
    ).toEqual([
      { deliveryKey: "deferred", state: "cancelled" },
      { deliveryKey: "pending", state: "cancelled" },
      { deliveryKey: "sending", state: "sending" },
      { deliveryKey: "uncertain", state: "uncertain" },
    ]);
    expect(stopReceiver.counts()).toEqual({ accepted: 1, sends: 0 });
  });

  function submit(
    entry: typeof fixture.first,
    receipt: Receipt | undefined,
    signals: string[],
    cancelIn: () => Promise<void> = async () => {},
  ) {
    // 基线设备入口没有恢复回执绑定参数。以下绑定核对只属于合成证据夹具。
    const expected = entry.expected;
    if (
      !receipt ||
      receipt.key !== expected.key ||
      receipt.scope !== expected.scope ||
      receipt.digest !== expected.digest ||
      receipt.attempt !== expected.attempt
    )
      return false;
    return submitDeviceResult(
      {
        prisma: safe.prisma,
        jobs: { enqueueIn: async () => {}, cancelIn },
        events: {
          publishSpaceChange: async (scope) => {
            signals.push(scope);
          },
        },
      },
      fixture.phone,
      entry.invocationId,
      receipt.result,
    );
  }

  async function readEffect(entry: typeof fixture.first) {
    const inspect = asSystem(reader.prisma);
    const effect = await inspect.externalEffect.findUniqueOrThrow({
      where: { id: entry.effectId },
    });
    const invocation = await inspect.deviceInvocation.findUniqueOrThrow({
      where: { id: entry.invocationId },
    });
    return {
      effect: { status: effect.status, result: effect.result },
      invocation: {
        phase: invocation.phase,
        result: invocation.result,
        updatedAt: invocation.updatedAt,
      },
    };
  }

  it("从独立接收器查证并只补已有设备效果，重复提交无新增写入", async () => {
    const { first } = fixture;
    const signals: string[] = [];
    expect(await readEffect(first)).toMatchObject({
      effect: { status: "executing", result: null },
      invocation: { phase: "claimed", result: null },
    });
    const receipt = receiptReceiver.lookup(first.expected.key);
    expect(Date.parse(receipt!.acceptedAt)).toBeGreaterThan(snapshotAt.getTime());
    expect(receiptReceiver.counts()).toEqual({ accepted: 1, sends: 0 });
    expect(await submit(first, receipt, signals)).toBe(true);
    const committed = await readEffect(first);
    expect(committed).toMatchObject({
      effect: { status: "completed", result: usage },
      invocation: { phase: "succeeded", result: usage },
    });
    expect(await submit(first, receipt, signals)).toBe(false);
    expect(await readEffect(first)).toEqual(committed);
    expect(signals).toEqual([`device-invocation:${first.invocationId}`]);
    expect(receiptReceiver.counts()).toEqual({ accepted: 1, sends: 0 });
  });

  it("夹具拒绝错配证据，设备入口写入后遇事务故障则零残留", async () => {
    const { rollback } = fixture;
    const receipt = rollbackReceiver.lookup(rollback.expected.key)!;
    const signals: string[] = [];
    const prior = await readEffect(rollback);
    for (const mismatch of [{ scope: "foreign" }, { digest: "different" }, { attempt: 2 }]) {
      expect(await submit(rollback, { ...receipt, ...mismatch }, signals)).toBe(false);
      expect(await readEffect(rollback)).toEqual(prior);
    }
    const faultError = new Error("A35 injected failure after device writes");
    await expect(
      submit(rollback, receipt, signals, async () => {
        throw faultError;
      }),
    ).rejects.toThrow(faultError.message);
    expect(await readEffect(rollback)).toEqual(prior);
    expect(signals).toEqual([]);
    expect(rollbackReceiver.counts()).toEqual({ accepted: 1, sends: 0 });
  });

  it("回档后普通设备操作仍可用，逾期操作与撤销授权的旧回执无写入", async () => {
    const { goal, expired, revoked, ordinary, phone } = fixture;
    const writer = asSystem(safe.prisma);
    const inspect = asSystem(reader.prisma);
    expect(await inspect.goal.findUniqueOrThrow({ where: { id: goal.id } })).toMatchObject({
      phase: "stopped",
    });

    const signals: string[] = [];
    expect(
      await submit(ordinary, receiver(ordinary.expected).lookup(ordinary.expected.key), signals),
    ).toBe(true);
    expect(await readEffect(ordinary)).toMatchObject({
      effect: { status: "completed", result: usage },
      invocation: { phase: "succeeded", result: usage },
    });
    expect(signals).toEqual([`device-invocation:${ordinary.invocationId}`]);
    signals.length = 0;

    await writer.deviceInvocation.update({
      where: { id: expired.invocationId },
      data: { deadline: snapshotAt },
    });
    const expiredReceiver = receiver(expired.expected);
    const expiredBefore = await readEffect(expired);
    expect(await submit(expired, expiredReceiver.lookup(expired.expected.key), signals)).toBe(
      false,
    );
    expect(await readEffect(expired)).toEqual(expiredBefore);

    await writer.deviceGrant.deleteMany({ where: { deviceId: phone.id, action: APP_USAGE_TODAY } });
    expect(
      await inspect.deviceGrant.count({ where: { deviceId: phone.id, action: APP_USAGE_TODAY } }),
    ).toBe(0);
    const revokedReceiver = receiver(revoked.expected);
    const revokedBefore = await readEffect(revoked);
    expect(await submit(revoked, revokedReceiver.lookup(revoked.expected.key), signals)).toBe(
      false,
    );
    expect(await readEffect(revoked)).toEqual(revokedBefore);
    expect(signals).toEqual([]);
    for (const recipient of [expiredReceiver, revokedReceiver]) {
      expect(recipient.counts()).toEqual({ accepted: 1, sends: 0 });
    }
  });

  it("回档到原渠道行缺失时应先查单，不得再次派发已生效的原键", async () => {
    const { goalId, row, destination } = delivery;
    const key = `goal-delivery:${row.deliveryKey}`;
    const receiverDb = createPool(liveUrl);
    const table = `a35_receiver_${randomUUID().replaceAll("-", "")}`;
    const effects = async () =>
      (
        await receiverDb.query<{ receipt: string }>(
          `SELECT receipt FROM "${table}" WHERE send_key = $1 ORDER BY receipt`,
          [key],
        )
      ).rows;
    const send = vi.fn<MessagingSurface["sendToThread"]>(async ({ idempotencyKey }) => {
      expect(idempotencyKey).toBe(key);
      await receiverDb.query(`INSERT INTO "${table}" VALUES ($1, $2)`, [key, randomUUID()]);
      throw new Error("offline response lost after independent receiver commit");
    });
    type Host = Parameters<typeof createRunRuntime>;
    type Lookup = NonNullable<Host[2]["goalDeliveryReceiptLookup"]>;
    const lookup = vi.fn<Lookup>(async ({ idempotencyKey, destination: frozen }) => {
      expect(idempotencyKey).toBe(key);
      expect(frozen).toEqual(destination);
      const [match, duplicate] = await effects();
      return match && !duplicate
        ? { providerHandle: match.receipt, status: "accepted" }
        : undefined;
    });
    const recover = async (
      url: string,
      item: typeof delivery,
      mode: "live" | "reconcile-only",
      capability?: Lookup,
    ) => {
      const { row, goalId, generation, session } = item;
      const { payload } = goalJobKey({
        stage: "delivery",
        workId: row.workId,
        generation: String(generation),
      });
      const db = createDb(url, { encryptContent: true });
      const jobs = new GraphileJobPublisher(db.pool);
      const host = createRunRuntime(
        {
          defaultProvider: "fake",
          defaultModel: "fixture",
          webOrigin: "http://localhost:5173",
          encryptionKey: "test-key",
        } as Host[0],
        { stack: { connector: {} }, integrationSettings: {} } as unknown as Host[1],
        {
          prisma: db.prisma,
          jobs,
          events: {},
          runtime: { run: vi.fn() },
          pageRevisionRuntime: {},
          messaging: offlineGoalMessaging(send, `dm-${goalId}`),
          artifacts: { get: async () => Buffer.from("approved-body") },
          goalRecoveryEnabled: true,
          goalRecoveryOptions: { spaceId: session.spaceId },
          goalDeliveryReceiptLookup: capability,
          goalDeliveryMode: mode === "live" ? undefined : mode,
        } as unknown as Host[2],
      );
      try {
        await host.jobHandlers["goal.recover"]!(payload);
      } finally {
        host.disposeGoalWakes();
        await jobs.close();
        await close(db);
      }
    };
    try {
      await receiverDb.query(
        `CREATE TABLE "${table}" (send_key text NOT NULL, receipt uuid NOT NULL)`,
      );
      const originalUrl = process.env.DATABASE_URL!;
      const snapshotUrl = withDatabase(new URL(originalUrl), copies[0]!);
      const restored = asSystem(reader.prisma);
      // No old item in either restored Space may remain eligible for a new send.
      const stillSendable = () =>
        restored.goalOutbox.count({
          where: {
            channel: "external",
            goal: { spaceId: { in: [delivery.session.spaceId, unknown.session.spaceId] } },
            OR: [
              { state: { in: ["pending", "deferred", "sending"] } },
              {
                deliveryAttempts: { some: { outbound: { status: { in: ["pending", "retry"] } } } },
              },
            ],
          },
        });
      expect(await stillSendable()).toBe(2);
      expect(
        await restored.messagingOutbound.findUnique({ where: { idempotencyKey: key } }),
      ).toBeNull();
      expect(await effects()).toEqual([]);
      await recover(originalUrl, delivery, "live");
      const original = await effects();
      expect(original).toEqual([{ receipt: expect.any(String) }]);
      expect(
        await restored.messagingOutbound.findUnique({ where: { idempotencyKey: key } }),
      ).toBeNull();
      // The older replica still has a future send time. A new ordinary host
      // must not turn the end of quiet hours into a second external effect.
      const due = async (notBefore: Date) =>
        restored.goalOutbox.updateMany({
          where: { goalId, channel: "external", state: { in: ["pending", "deferred"] } },
          data: { notBefore },
        });
      expect(await due(new Date(Date.now() + 60_000))).toEqual({ count: 1 });
      await recover(snapshotUrl, delivery, "reconcile-only", lookup);
      expect.soft(await effects()).toEqual(original);
      expect.soft(lookup).toHaveBeenCalledOnce();
      expect.soft(send).toHaveBeenCalledOnce();
      const afterRestore = await effects();
      expect.soft(await due(new Date(0))).toEqual({ count: 0 });
      expect.soft(await stillSendable()).toBe(1);
      const restoredDelivery = await restored.goalOutbox.findFirstOrThrow({
        where: { goalId, channel: "external" },
      });
      process.stderr.write(
        `A35 原键恢复：效果 ${original.length}→${afterRestore.length}，查单 ${lookup.mock.calls.length}，状态 ${restoredDelivery.state}\n`,
      );
      expect.soft(restoredDelivery).toMatchObject({
        state: "accepted",
        receiptRef: expect.any(String),
      });
      expect(
        await restored.messagingOutbound.findUniqueOrThrow({ where: { idempotencyKey: key } }),
      ).toMatchObject({ providerHandle: original[0]!.receipt, deliveryStatus: "accepted" });
      const unknownKey = `goal-delivery:${unknown.row.deliveryKey}`;
      const miss = vi.fn<Lookup>(async (query) => {
        expect(query).toEqual({ idempotencyKey: unknownKey, destination: unknown.destination });
        return undefined;
      });
      await expect(recover(snapshotUrl, unknown, "reconcile-only", miss)).rejects.toBeInstanceOf(
        RetryJobLaterError,
      );
      expect(miss).toHaveBeenCalledOnce();
      const state = async () => ({
        goal: await restored.goalOutbox.findFirstOrThrow({
          where: { goalId: unknown.goalId, channel: "external" },
          select: {
            state: true,
            attempt: true,
            receiptRef: true,
            goal: { select: { ownerId: true } },
          },
        }),
        channel: await restored.messagingOutbound.findUniqueOrThrow({
          where: { idempotencyKey: unknownKey },
          select: { id: true, status: true, providerHandle: true, claimedAt: true },
        }),
      });
      const quarantined = await state();
      expect(quarantined).toMatchObject({
        goal: {
          state: "uncertain",
          attempt: 1n,
          receiptRef: null,
          goal: { ownerId: unknown.session.userId },
        },
        channel: { status: "sent", providerHandle: null, claimedAt: null },
      });
      const pendingKey = goalJobKey({
        stage: "delivery",
        workId: unknown.row.workId,
        generation: String(unknown.generation),
      });
      const { rows } = await reader.pool.query(
        "SELECT key FROM graphile_worker._private_jobs WHERE key=$1 AND attempts<max_attempts",
        [pendingKey.key],
      );
      expect(rows).toEqual([{ key: pendingKey.key }]);
      expect(await stillSendable()).toBe(0);
      await recover(snapshotUrl, delivery, "live");
      expect(await effects()).toEqual(afterRestore);
      await expect(recover(snapshotUrl, unknown, "live")).rejects.toBeInstanceOf(
        RetryJobLaterError,
      );
      expect(await state()).toEqual(quarantined);
      expect(send).toHaveBeenCalledOnce();
      expect(await effects()).toEqual(original);
    } finally {
      await receiverDb.query(`DROP TABLE IF EXISTS "${table}"`);
      await receiverDb.end();
    }
  });
});
