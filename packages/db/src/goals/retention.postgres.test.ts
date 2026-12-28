import { randomUUID } from "node:crypto";
import { MessageBlock, ProductEventSchema } from "@rakazo/contracts";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDb } from "../database/client.js";
import { asSystem, runAsSystem, runAsTenant } from "../database/row-security.js";
import { encryptText } from "../encryption/content-crypto.js";
import {
  contentEncryptionOf,
  openGoalContent,
  protectGoalContent,
} from "../encryption/content-encryption.js";
import { searchHistory } from "../history/history-retrieval.js";
import type { GoalRetainedRefs, GoalRetentionPolicy } from "../index.js";
import { goalChangesTopic, purgeGoalIn } from "../index.js";
import { controlGoalIn } from "./control.js";
import { readPrivateGoalDraft } from "./private-draft.js";
import { receiveIn } from "./receive.js";

const url = process.env.DATABASE_URL;
const postgres = process.env.VERIFY_DATABASE && url ? describe : describe.skip;
const policy = { removeBody: true, keepUnsettled: true } as const;
const material = "orchidmaterial";
const body = [{ kind: "text", text: material }];
const emptyBody = [{ kind: "text", text: "" }];

function fixture() {
  const db = createDb(url!, { encryptContent: true });
  const other = createDb(url!, { encryptContent: true });
  const w = asSystem(db.prisma);
  const r = asSystem(other.prisma);
  const organizationId = randomUUID();
  const spaceId = randomUUID();
  const userId = randomUUID();
  const membershipId = randomUUID();
  const goalId = randomUUID();
  const siblingId = randomUUID();
  const now = new Date();
  const session = { spaceId, userId };
  const member = { organizationId, ...session, role: "owner", createdAt: now };
  const callIds = Array.from({ length: 2 }, () => randomUUID()).sort();

  async function seed() {
    await w.organization.create({
      data: {
        id: organizationId,
        name: "Test",
        slug: organizationId,
        createdAt: now,
      },
    });
    await w.space.create({
      data: { id: spaceId, organizationId, name: "Test" },
    });
    await w.user.create({
      data: {
        id: userId,
        name: "Test",
        email: `${userId}@example.test`,
        emailVerified: false,
      },
    });
    await w.member.create({
      data: {
        id: randomUUID(),
        organizationId,
        userId,
        role: "owner",
        createdAt: now,
      },
    });
    await w.spaceMember.create({ data: { id: membershipId, ...member } });
    const { id: botId } = await w.bot.create({
      data: {
        ...session,
        name: "Test",
        color: "blue",
        conversationMode: "private",
      },
    });
    const { id: threadId } = await w.thread.create({
      data: {
        ...session,
        memberBotId: botId,
        memberUserId: userId,
        historyCompactionSummary: "oldsummary",
        nextMessageSeq: 7,
        nextEventSeq: 1,
        historyCompactedUpToSeq: 0,
        historyCompactionRetryAfterSeq: 1,
      },
    });
    const { id: sourceId } = await w.connection.create({
      data: {
        ...session,
        connectorId: "mail",
        provider: "imap",
        displayName: "Feed",
        status: "connected",
      },
    });
    const content = {
      spaceId,
      ownerId: userId,
      encryption: contentEncryptionOf(db.prisma)!,
    };
    const instructionRef = await runAsSystem("seal fixture", () =>
      protectGoalContent(content, "oldinstruction"),
    );
    const base = {
      spaceId,
      ownerId: userId,
      membershipId,
      botId,
      threadId,
      policyRef: "read",
    };
    await w.goal.create({
      data: {
        ...base,
        id: goalId,
        creationKey: goalId,
        creationHash: "h",
        instructionRef,
        checkpointVersion: 1n,
        readVersion: 1n,
        nextSeq: 4n,
      },
    });
    const sibling = {
      ...base,
      id: siblingId,
      creationKey: siblingId,
      creationHash: "s",
      instructionRef: "control",
    };
    await w.goal.create({ data: sibling });
    await w.goalSource.create({
      data: {
        goalId,
        sourceId,
        bindingRef: sourceId,
        mode: "delta",
        cursorVersion: 1n,
        cursorRef: "c",
        ruleRef: "r",
        replayUntil: now,
      },
    });
    const chat = { ...session, botId, threadId };
    const task = await w.task.create({
      data: {
        ...chat,
        prompt: material,
        status: "completed",
        routineScript: material,
        codeModeActivity: material,
      },
    });
    const { id: runId } = await w.run.create({
      data: {
        ...chat,
        taskId: task.id,
        status: "completed",
        trigger: "goal",
        checkpoint: material,
        error: material,
      },
    });
    const attempt = await w.attempt.create({
      data: { runId, fence: 1, status: "completed", error: material },
    });
    const batchId = runId;
    const event = await w.event.create({
      data: {
        spaceId,
        threadId,
        botId,
        runId,
        seq: 0,
        type: "thread.progress",
        payload: { text: material },
      },
    });
    await w.goalBatch.create({
      data: { goalId, batchId, runId, generation: 1n, state: "closed" },
    });
    const messages = [];
    for (const seq of [0, 1, 2, 3, 4, 5, 6]) {
      messages.push(
        await w.message.create({
          data: {
            threadId,
            runId: seq === 0 ? runId : null,
            botId,
            seq,
            role: "bot",
            blocks: seq === 6 ? [{ kind: "text", text: "unrelated" }] : body,
            replyQuote: material,
            replyQuotes: [],
            pinnedAt: now,
            cartedAt: now,
            cartEntries: [{ entryId: "entry" }],
            toolHistory: material,
          },
        }),
      );
    }
    const [runMessage, artifact, input, intent, card, outbound, unrelated] = messages.map(
      ({ id }) => id,
    );
    await w.goalCheckpoint.create({
      data: {
        goalId,
        batchId,
        version: 1n,
        generation: 1n,
        stepKey: "step",
        progress: { artifactRef: artifact, digest: "d" },
      },
    });
    await w.goalInbox.create({
      data: {
        goalId,
        sourceId,
        batchId,
        epoch: 1n,
        generation: 1n,
        seq: 1n,
        eventKey: "k",
        kind: "change",
        inputRef: input,
        payloadHash: "h",
        sourceVersion: 1n,
        state: "applied",
      },
    });
    for (const [seq, state] of [
      [2n, "gap"],
      [3n, "held"],
    ] as const) {
      await w.goalInbox.create({
        data: {
          goalId,
          sourceId,
          epoch: 1n,
          generation: 1n,
          seq,
          eventKey: String(seq),
          kind: "change",
          inputRef: input,
          payloadHash: "h",
          sourceVersion: seq,
          state,
        },
      });
    }
    const request = { operation: "send" };
    const { id: effectId } = await w.externalEffect.create({
      data: {
        spaceId,
        runId,
        kind: "send",
        idempotencyKey: goalId,
        status: "uncertain",
        request,
      },
    });
    await w.goalAction.create({
      data: {
        goalId,
        batchId,
        effectId,
        actionId: "z",
        intentRef: intent,
        waitMessageId: card,
        requestHash: goalActionRequestDigest(request),
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: now,
        attempt: 1n,
        state: "uncertain",
      },
    });
    await w.goalAction.create({
      data: {
        goalId,
        batchId,
        actionId: "a",
        requestHash: "hash",
        grantEpoch: 1n,
        connectionVersion: 1n,
        expiresAt: now,
        state: "confirmed",
        receiptRef: "receipt-a",
      },
    });
    await w.$executeRaw`INSERT INTO goal_outbox ("goalId","deliveryKey","recipientKey",channel,
      generation,"grantEpoch","actionId","bodyRef","payloadHash","notBefore",state,attempt,"receiptRef")
      VALUES (${goalId},'z','r','external',1,1,'z',${outbound},'h',now(),'uncertain',1,NULL),
             (${goalId},'a','r','app',1,1,NULL,NULL,'h',now(),'accepted',1,'receipt-d')`;
    await w.$executeRaw`INSERT INTO goal_budget_windows ("goalId","startsAt","endsAt",currency,"capMicros","heldMicros")
      VALUES (${goalId},'2026-01-01T00:00:00Z','2026-02-01T00:00:00Z','USD',10,7)`;
    await w.$executeRaw`INSERT INTO goal_reservations ("goalId","startsAt","callId","payerRef","priceVersion","upperMicros",state)
      VALUES (${goalId},'2026-01-01T00:00:00Z',${callIds[1]},'payer','v1',4,'unknown'),
             (${goalId},'2026-01-01T00:00:00Z',${callIds[0]},'payer','v1',3,'held')`;
    return {
      chat,
      threadId,
      sourceId,
      runId,
      batchId,
      taskId: task.id,
      attemptId: attempt.id,
      eventId: event.id,
      runMessage: runMessage!,
      artifact: artifact!,
      input: input!,
      intent: intent!,
      card: card!,
      outbound: outbound!,
      unrelated: unrelated!,
      effectId,
      content,
      instructionRef,
      sibling,
    };
  }

  async function close() {
    try {
      await w.organization.deleteMany({ where: { id: organizationId } });
      await w.user.deleteMany({ where: { id: userId } });
    } finally {
      for (const client of [db, other]) {
        await client.prisma.$disconnect();
        await client.pool.end();
      }
    }
  }

  return {
    db,
    other,
    w,
    r,
    goalId,
    siblingId,
    member,
    membershipId,
    session,
    callIds,
    now,
    seed,
    close,
  };
}

postgres("purgeGoalIn (PostgreSQL)", () => {
  let f: ReturnType<typeof fixture>;
  let d: Awaited<ReturnType<typeof f.seed>>;

  beforeEach(async () => {
    f = fixture();
    d = await f.seed();
  }, 30_000);
  afterEach(() => f.close(), 30_000);

  const stop = () =>
    runAsTenant(f.session, () =>
      f.db.prisma.$transaction((tx) =>
        controlGoalIn(tx, f.session, {
          goalId: f.goalId,
          commandId: randomUUID(),
          expectedRevision: 1n,
          op: "stop",
        }),
      ),
    );
  const cutoff = async () =>
    (await f.r.$queryRaw<{ t: Date }[]>`SELECT clock_timestamp()::timestamptz(3) AS t`)[0]!.t;
  const purge = async (p: GoalRetentionPolicy = policy, asOf?: Date, id = f.goalId) => {
    const date = asOf ?? (await cutoff());
    return runAsSystem("purge stopped goal", () =>
      f.db.prisma.$transaction((tx) => purgeGoalIn(tx, id, p, date)),
    );
  };
  const search = () =>
    runAsTenant(f.session, () => searchHistory(f.other.prisma, d.chat, { query: material }));
  const visible = (id: string) =>
    runAsTenant(f.session, () => f.other.prisma.goal.count({ where: { id } }));
  const snapshot = () => f.r.$queryRaw`
    SELECT g.xmin::text AS goal, s.xmin::text AS source, i.xmin::text AS inbox,
      t.xmin::text AS thread, m.xmin::text AS message, e.xmin::text AS event,
      r.xmin::text AS run, a.xmin::text AS attempt, k.xmin::text AS task, g."nextSeq",
      (SELECT count(*) FROM goal_journal WHERE "goalId"=g.id) AS decisions
    FROM goals g JOIN goal_sources s ON s."goalId"=g.id JOIN goal_inbox i ON i."goalId"=g.id
    JOIN threads t ON t.id=${d.threadId} JOIN messages m ON m.id=${d.runMessage}
    JOIN events e ON e.id=${d.eventId} JOIN runs r ON r.id=${d.runId}
    JOIN attempts a ON a.id=${d.attemptId} JOIN tasks k ON k.id=${d.taskId}
    WHERE g.id=${f.goalId} ORDER BY i.seq
  `;

  it("erases encrypted bodies, indexes and the summary before unlinking", async () => {
    const { r, goalId, siblingId } = f;
    expect(await visible(goalId)).toBe(1);
    expect((await search()).messages).toHaveLength(6);
    expect(
      await r.$queryRaw`SELECT cardinality("searchTokens") > 0 AS indexed FROM messages WHERE id=${d.runMessage}`,
    ).toEqual([{ indexed: true }]);
    await runAsSystem("read original instruction", async () => {
      expect(await openGoalContent(d.content, d.instructionRef)).toBe("oldinstruction");
    });
    await stop();
    await purge();
    const goal = await r.goal.findUniqueOrThrow({ where: { id: goalId } });
    expect(goal).toMatchObject({
      phase: "stopped",
      threadId: null,
      membershipId: f.membershipId,
      instructionRef: "purged:v1",
    });
    await runAsSystem("check tombstone", () =>
      expect(openGoalContent(d.content, goal.instructionRef)).rejects.toThrow(),
    );
    expect(await visible(goalId)).toBe(0);
    expect(await visible(siblingId)).toBe(1);
    expect(await r.goalSource.findFirstOrThrow({ where: { goalId } })).toMatchObject({
      enabled: false,
      cursorRef: null,
      ruleRef: null,
      replayUntil: null,
    });
    expect(
      await r.goalInbox.findMany({
        where: { goalId },
        orderBy: { seq: "asc" },
        select: { inputRef: true, seq: true, state: true },
      }),
    ).toEqual([
      { inputRef: null, seq: 1n, state: "applied" },
      { inputRef: null, seq: 2n, state: "obsolete" },
      { inputRef: null, seq: 3n, state: "obsolete" },
    ]);
    expect(await r.goalCheckpoint.findFirstOrThrow({ where: { goalId } })).toMatchObject({
      progress: { artifactRef: d.artifact, digest: "d" },
    });
    for (const id of [d.runMessage, d.artifact, d.input, d.intent, d.card, d.outbound]) {
      const message = await r.message.findUniqueOrThrow({
        where: { id },
        select: {
          blocks: true,
          searchTokens: true,
          toolHistory: true,
          replyQuote: true,
          replyQuotes: true,
          cartedAt: true,
          cartEntries: true,
          pinnedAt: true,
        },
      });
      expect(message).toEqual({
        blocks: emptyBody,
        searchTokens: [],
        toolHistory: null,
        replyQuote: null,
        replyQuotes: null,
        cartedAt: null,
        cartEntries: [],
        pinnedAt: null,
      });
      expect(MessageBlock.safeParse((message.blocks as unknown[])[0]).success).toBe(true);
    }
    expect(await r.message.findUniqueOrThrow({ where: { id: d.unrelated } })).toMatchObject({
      blocks: [{ kind: "text", text: "unrelated" }],
      replyQuote: material,
    });
    expect(await r.thread.findUniqueOrThrow({ where: { id: d.threadId } })).toMatchObject({
      historyCompactionSummary: null,
      historyCompactionGeneration: 1,
      historyCompactedUpToSeq: null,
      historyCompactionRetryAfterSeq: null,
    });
    const event = await r.event.findUniqueOrThrow({ where: { id: d.eventId } });
    expect(event.payload).toEqual({});
    expect(
      ProductEventSchema.safeParse({
        ...event,
        createdAt: event.createdAt.toISOString(),
      }).success,
    ).toBe(true);
    expect(
      await r.task.findUniqueOrThrow({
        where: { id: d.taskId },
        select: { prompt: true, routineScript: true, codeModeActivity: true },
      }),
    ).toEqual({
      prompt: `goal:${goalId}`,
      routineScript: null,
      codeModeActivity: null,
    });
    expect(await r.run.findUniqueOrThrow({ where: { id: d.runId } })).toMatchObject({
      checkpoint: null,
      error: null,
    });
    expect(await r.attempt.findUniqueOrThrow({ where: { id: d.attemptId } })).toMatchObject({
      error: null,
    });
    expect((await search()).messages).toHaveLength(0);
  });

  it("retains sorted reconciliation keys and permits an exact repeat without writes", async () => {
    const { goalId, callIds, r, w } = f;
    await stop();
    const first: GoalRetainedRefs = await purge();
    expect(first).toEqual({
      goalId,
      actions: [
        { actionId: "a", effectId: null, receiptRef: "receipt-a" },
        { actionId: "z", effectId: d.effectId, receiptRef: null },
      ],
      deliveries: [
        {
          deliveryKey: "a",
          recipientKey: "r",
          channel: "app",
          actionId: null,
          receiptRef: "receipt-d",
        },
        {
          deliveryKey: "z",
          recipientKey: "r",
          channel: "external",
          actionId: "z",
          receiptRef: null,
        },
      ],
      callIds,
    });
    const after = await snapshot();
    expect(after).toHaveLength(3);
    expect(await purge()).toEqual(first);
    expect(await snapshot()).toEqual(after);
    expect(
      await r.$queryRaw`SELECT a."actionId",e.id,b."runId",p."callId",p.state,w."heldMicros"
      FROM goal_outbox o JOIN goal_actions a USING ("goalId","actionId")
      JOIN goal_batches b ON b."goalId"=a."goalId" AND b."batchId"=a."batchId"
      JOIN external_effects e ON e.id=a."effectId" AND e."runId"=b."runId"
      JOIN goal_reservations p ON p."goalId"=o."goalId"
      JOIN goal_budget_windows w ON w."goalId"=p."goalId" AND w."startsAt"=p."startsAt"
      WHERE o."goalId"=${goalId} AND o."deliveryKey"='z' AND o."recipientKey"='r'
        AND o.channel='external' AND o.attempt=1 AND a.attempt=1 AND e."idempotencyKey"=${goalId}
        AND o.state='uncertain' AND a.state='uncertain' ORDER BY p."callId"`,
    ).toEqual(
      callIds.map((callId, i) => ({
        actionId: "z",
        id: d.effectId,
        runId: d.runId,
        callId,
        state: i ? "unknown" : "held",
        heldMicros: 7n,
      })),
    );
    const accept = (attempt: bigint) => w.$executeRaw`UPDATE goal_outbox SET state='confirmed',
      "receiptRef"='receipt-1' WHERE "goalId"=${goalId} AND "deliveryKey"='z'
      AND "recipientKey"='r' AND channel='external' AND attempt=${attempt} AND state='uncertain'`;
    expect(await accept(2n)).toBe(0);
    expect(await accept(1n)).toBe(1);
    expect(await accept(1n)).toBe(0);
    expect((await purge()).deliveries[1]).toEqual({
      deliveryKey: "z",
      recipientKey: "r",
      channel: "external",
      actionId: "z",
      receiptRef: "receipt-1",
    });
  });

  it("refuses same-version replay and a new event key without waking or writing", async () => {
    const { goalId, w, now, r } = f;
    const { sourceId } = d;
    await stop();
    await purge();
    const after = await snapshot();
    expect(after).toHaveLength(3);
    for (const eventKey of ["k", "late"]) {
      expect(
        await w.$transaction((tx) =>
          receiveIn(
            tx,
            { goalId, sourceId, epoch: "1" },
            {
              goalId,
              sourceId,
              sourceEpoch: "1",
              eventKey,
              kind: "change",
              receivedAt: now.toISOString(),
              payloadRef: d.input,
              payloadHash: "h",
              stream: { mode: "delta", sourceVersion: "1" },
            },
          ),
        ),
      ).toEqual({ code: "held", reason: "source_disabled", start: false });
    }
    expect(await snapshot()).toEqual(after);
    expect(await r.goalInbox.count({ where: { goalId } })).toBe(3);
    expect(await r.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
      instructionRef: "purged:v1",
      nextSeq: 4n,
    });
  });

  it.each([
    { removeBody: false, previouslyPurged: false },
    { removeBody: true, previouslyPurged: false },
    { removeBody: true, previouslyPurged: true },
  ])(
    "applies removeBody=$removeBody only to the selected title and quotes (legacy purge=$previouslyPurged)",
    async ({ removeBody, previouslyPurged }) => {
      const { goalId, siblingId, w, r } = f;
      const { sourceId } = d;
      await w.goalSource.create({
        data: { goalId: siblingId, sourceId, bindingRef: sourceId, mode: "delta" },
      });
      await w.goalInbox.create({
        data: {
          goalId: siblingId,
          seq: 1n,
          sourceId,
          epoch: 1n,
          generation: 1n,
          eventKey: "sibling",
          kind: "change",
          payloadHash: "h",
          sourceVersion: 1n,
          state: "ready",
        },
      });
      await w.$executeRaw`
        UPDATE goals SET "displayTitleCiphertext" = 'sealed-title'
        WHERE id IN (${goalId}, ${siblingId})
      `;
      await w.goalInboxQuoteSnapshot.createMany({
        data: [
          { goalId, seq: 1n, quoteSnapshotCiphertext: "sealed-quote" },
          { goalId: siblingId, seq: 1n, quoteSnapshotCiphertext: "sibling-quote" },
        ],
      });
      await stop();
      if (previouslyPurged) {
        await w.goal.update({ where: { id: goalId }, data: { instructionRef: "purged:v1" } });
      }
      await purge({ ...policy, removeBody });

      expect(await r.goal.findUniqueOrThrow({ where: { id: goalId } })).toMatchObject({
        displayTitleCiphertext: removeBody ? null : "sealed-title",
      });
      expect(await r.goal.findUniqueOrThrow({ where: { id: siblingId } })).toMatchObject({
        displayTitleCiphertext: "sealed-title",
      });
      const quote = (id: string) =>
        r.goalInboxQuoteSnapshot.findUnique({
          where: { goalId_seq: { goalId: id, seq: 1n } },
          select: { quoteSnapshotCiphertext: true },
        });
      expect(await quote(goalId)).toEqual(
        removeBody ? null : { quoteSnapshotCiphertext: "sealed-quote" },
      );
      expect(await quote(siblingId)).toEqual({ quoteSnapshotCiphertext: "sibling-quote" });
      expect(
        await r.goalInbox.findUniqueOrThrow({
          where: { goalId_seq: { goalId, seq: 1n } },
        }),
      ).toMatchObject({ eventKey: "k", payloadHash: "h", state: "applied" });
    },
  );

  it("invalidates in-flight compaction even when there is no saved summary", async () => {
    await f.w.thread.update({
      where: { id: d.threadId },
      data: {
        historyCompactionSummary: null,
        historyCompactedUpToSeq: null,
        historyCompactionRetryAfterSeq: null,
      },
    });
    const thread = () => f.r.thread.findUniqueOrThrow({ where: { id: d.threadId } });
    const generation = (await thread()).historyCompactionGeneration;
    await stop();
    await purge();
    expect((await thread()).historyCompactionGeneration).toBe(generation + 1);
    await purge();
    expect((await thread()).historyCompactionGeneration).toBe(generation + 1);
  });

  it("closes a readable private draft across stop and purge with the app role", async () => {
    const { goalId, membershipId, session, db, other, w, r } = f;
    const ref = `goal-draft:${randomUUID()}`;
    const stepKey = "private-draft";
    const digest = "draft-digest";
    const ciphertext = encryptText(
      await db.contentKeys.current(session.spaceId),
      {
        table: "goal_private_drafts",
        column: "contentCiphertext",
        rowId: JSON.stringify([membershipId, goalId, "1", stepKey, ref, digest]),
        owner: session.userId,
      },
      material,
    );
    await w.goalCheckpoint.create({
      data: {
        goalId,
        batchId: d.batchId,
        version: 2n,
        generation: 1n,
        stepKey,
        progress: { artifactRef: ref, digest },
      },
    });
    await w.$executeRaw`
      INSERT INTO goal_private_drafts (ref, "goalId", "stepKey", "grantEpoch", "contentCiphertext")
      VALUES (${ref}, ${goalId}, ${stepKey}, 1, ${ciphertext})
    `;
    const read = () =>
      runAsTenant(session, () =>
        readPrivateGoalDraft(other.prisma, other.contentKeys, session, {
          goalId,
          ref,
        }),
      );
    expect(await r.$queryRaw`SELECT current_user AS role`).toEqual([{ role: "rakazo_app" }]);
    expect(await read()).toBe(material);
    await stop();
    await expect(read()).rejects.toThrow();
    await purge();
    await expect(read()).rejects.toThrow();
    expect(await r.goalCheckpoint.findFirstOrThrow({ where: { goalId, stepKey } })).toMatchObject({
      progress: { artifactRef: ref, digest },
    });
  });

  it("keeps old references inaccessible after the same account rejoins", async () => {
    const { goalId, siblingId, w, r } = f;
    await stop();
    await purge();
    expect(await visible(siblingId)).toBe(1);
    await w.spaceMember.delete({ where: { id: f.membershipId } });
    const { id: membershipId } = await w.spaceMember.create({
      data: { ...f.member, id: randomUUID() },
    });
    expect(await visible(goalId)).toBe(0);
    expect(await visible(siblingId)).toBe(0);
    const newSibling = randomUUID();
    await w.goal.create({
      data: {
        ...d.sibling,
        id: newSibling,
        creationKey: newSibling,
        membershipId,
      },
    });
    expect(await visible(newSibling)).toBe(1);
    expect(
      await runAsTenant(f.session, () =>
        f.other.prisma.goalCheckpoint.count({ where: { goalId } }),
      ),
    ).toBe(0);
    expect(await r.thread.findUniqueOrThrow({ where: { id: d.threadId } })).toMatchObject({
      historyCompactionSummary: null,
      historyCompactionGeneration: 1,
    });
    expect((await search()).messages).toHaveLength(0);
  });

  it("disables sources without erasing or unlinking when removeBody is false", async () => {
    await stop();
    const first = await purge({ ...policy, removeBody: false });
    expect(first.callIds).toEqual(f.callIds);
    expect(await f.r.goalSource.findFirstOrThrow({ where: { goalId: f.goalId } })).toMatchObject({
      enabled: false,
      cursorRef: null,
      ruleRef: null,
      replayUntil: null,
    });
    expect(await visible(f.goalId)).toBe(1);
    expect((await search()).messages).toHaveLength(6);
    const after = await snapshot();
    expect(after).toHaveLength(3);
    expect(await purge({ ...policy, removeBody: false })).toEqual(first);
    expect(await snapshot()).toEqual(after);
  });

  it("rejects invalid inputs, an unknown goal, missing stop evidence and an early cutoff", async () => {
    await expect(purge()).rejects.toMatchObject({ code: "goal_not_stopped" });
    await expect(purge(policy, undefined, randomUUID())).rejects.toMatchObject({
      code: "goal_not_found",
    });
    for (const value of [
      null,
      { removeBody: "true", keepUnsettled: true },
      { removeBody: true, keepUnsettled: false },
    ]) {
      await expect(purge(value as GoalRetentionPolicy)).rejects.toMatchObject({
        code: "invalid_retention_policy",
      });
    }
    await expect(purge(policy, new Date(NaN))).rejects.toMatchObject({
      code: "invalid_as_of",
    });
    await expect(purge(policy, "2026-12-26" as unknown as Date)).rejects.toMatchObject({
      code: "invalid_as_of",
    });
    await f.w.goal.update({
      where: { id: f.siblingId },
      data: { phase: "stopped" },
    });
    await expect(purge(policy, undefined, f.siblingId)).rejects.toMatchObject({
      code: "goal_not_stopped",
    });
    await stop();
    await expect(purge(policy, new Date(0))).rejects.toMatchObject({
      code: "retention_not_due",
    });
  });

  it("requires an explicit system context", async () => {
    const asOf = await cutoff();
    const call = () => f.db.prisma.$transaction((tx) => purgeGoalIn(tx, f.goalId, policy, asOf));
    await expect(runAsTenant(f.session, call)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(call()).rejects.toThrow("purgeGoalIn requires system context");
  });

  it.each([
    "armed timer",
    "open batch",
    "active run",
    "pending action",
    "pending delivery",
    "live delivery lease",
  ])("rejects a busy goal with %s without changing rows", async (obstacle) => {
    const { goalId, w, now } = f;
    await stop();
    switch (obstacle) {
      case "armed timer":
        await w.goalTimer.create({
          data: {
            goalId,
            timerId: d.sourceId,
            version: 1n,
            dueAt: now,
            state: "armed",
            zone: "UTC",
          },
        });
        break;
      case "open batch":
        await w.goalBatch.create({
          data: { goalId, batchId: "open", generation: 2n, state: "open" },
        });
        break;
      case "active run":
        await w.run.update({
          where: { id: d.runId },
          data: { status: "running" },
        });
        break;
      case "pending action":
        await w.goalAction.create({
          data: {
            goalId,
            batchId: d.batchId,
            actionId: "pending",
            intentRef: d.input,
            waitMessageId: d.artifact,
            requestHash: "hash",
            grantEpoch: 2n,
            connectionVersion: 1n,
            expiresAt: now,
            state: "pending",
          },
        });
        break;
      case "pending delivery":
      case "live delivery lease": {
        const live = obstacle === "live delivery lease";
        const state = live ? "sending" : "pending";
        const leaseUntil = live ? new Date(now.getTime() + 3_600_000) : null;
        await w.$executeRaw`INSERT INTO goal_outbox ("goalId","deliveryKey","recipientKey",channel,
            generation,"grantEpoch","payloadHash","notBefore",state,"leaseUntil")
            VALUES (${goalId},'busy','r','app',2,2,'h',now(),${state},${leaseUntil})`;
        break;
      }
    }
    const before = await snapshot();
    expect(before).toHaveLength(3);
    await expect(purge()).rejects.toMatchObject({ code: "goal_busy" });
    expect(await snapshot()).toEqual(before);
  });

  it("keeps sending receipts with an expired lease", async () => {
    await stop();
    await f.w.$executeRaw`INSERT INTO goal_outbox ("goalId","deliveryKey","recipientKey",channel,
      generation,"grantEpoch","payloadHash","notBefore",state,"leaseUntil")
      VALUES (${f.goalId},'expired','r','app',2,2,'h',now(),'sending',now() - interval '1 minute')`;
    expect((await purge()).deliveries).toContainEqual({
      deliveryKey: "expired",
      recipientKey: "r",
      channel: "app",
      actionId: null,
      receiptRef: null,
    });
  });

  it("signals the original member once after commit, with no signal for preview, rollback or repeat", async () => {
    await stop();
    const topic = goalChangesTopic({
      spaceId: f.session.spaceId,
      memberId: f.membershipId,
    });
    const listener = await f.other.pool.connect();
    const received: { topic: string; payload: string }[] = [];
    listener.on("notification", ({ channel, payload }) => {
      if (channel !== "rakazo_events" || !payload) return;
      const signal: { topic: string; payload: string } = JSON.parse(payload);
      received.push(signal);
    });
    const listenQuery = (text: string) => {
      const query = { text, query_timeout: 5_000 };
      return listener.query(query);
    };
    const expectSignals = async (expected: typeof received) => {
      // A listener round trip drains notifications from commits preceding it.
      await listenQuery("SELECT 1");
      expect(received.splice(0)).toEqual(expected);
    };
    try {
      await listenQuery("LISTEN rakazo_events");
      await purge({ ...policy, removeBody: false });
      await expectSignals([]);

      const asOf = await cutoff();
      await expect(
        runAsSystem("abort retention notification", () =>
          f.db.prisma.$transaction(async (tx) => {
            await purgeGoalIn(tx, f.goalId, policy, asOf);
            await expectSignals([]);
            throw new Error("rollback notification probe");
          }),
        ),
      ).rejects.toThrow("rollback notification probe");
      await expectSignals([]);

      await runAsSystem("commit retention notification", () =>
        f.db.prisma.$transaction(async (tx) => {
          await purgeGoalIn(tx, f.goalId, policy, asOf);
          await expectSignals([]);
        }),
      );
      await expectSignals([{ topic, payload: JSON.stringify({ type: "goals" }) }]);

      await purge();
      await expectSignals([]);
    } finally {
      listener.release(true);
    }
  });

  it("leaves no changes when the caller rolls back", async () => {
    await stop();
    const asOf = await cutoff();
    const before = await snapshot();
    expect(before).toHaveLength(3);
    await expect(
      runAsSystem("abort retention", () =>
        f.db.prisma.$transaction(async (tx) => {
          await purgeGoalIn(tx, f.goalId, policy, asOf);
          expect(await tx.goal.findUniqueOrThrow({ where: { id: f.goalId } })).toMatchObject({
            threadId: null,
          });
          throw new Error("rollback probe");
        }),
      ),
    ).rejects.toThrow("rollback probe");
    expect(await snapshot()).toEqual(before);
    expect((await search()).messages).toHaveLength(6);
  });
});
