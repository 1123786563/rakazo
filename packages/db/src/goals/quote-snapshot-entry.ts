import { createHash } from "node:crypto";
import { z } from "zod";
import type { Prisma, PrismaClient } from "../database/client.js";
import { currentDbContext, runAsSystemInTransaction } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import {
  ContentDecryptionError,
  ciphertextKeyId,
  decryptText,
  encryptText,
} from "../encryption/content-crypto.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";
import { lockGoalForWork } from "./open-batch.js";

const MAX_INT64 = 9223372036854775807n;
const decimal64 = z
  .string()
  .refine((value) => /^(?:0|[1-9][0-9]{0,18})$/.test(value) && BigInt(value) <= MAX_INT64);
const quoteSchema = z.strictObject({
  quoteMicros: decimal64,
  currency: z.string().regex(/^[A-Z]{3}$/),
  quoteVersion: decimal64.refine((value) => value !== "0"),
});
type QuoteSnapshot = z.infer<typeof quoteSchema>;

interface QuoteLocation {
  goalId: string;
  sourceId: string;
  bindingRef: string;
  epoch: bigint;
  seq: bigint;
  eventKey: string;
  spaceId: string;
  userId: string;
  payloadHash: string;
}

function location(row: QuoteLocation) {
  return {
    table: "goal_inbox_quote_snapshots",
    column: "quoteSnapshotCiphertext",
    rowId: JSON.stringify([
      row.spaceId,
      row.goalId,
      row.sourceId,
      row.bindingRef,
      String(row.epoch),
      String(row.seq),
      row.eventKey,
      row.payloadHash,
    ]),
    owner: row.userId,
  };
}

type QuoteSnapshotKeys = Readonly<{ spaceId: string }>;

const quoteStepKey = ({ sourceId, epoch, seq }: QuoteLocation) =>
  JSON.stringify([sourceId, String(epoch), String(seq)]);

const quoteProgressSchema = z.strictObject({
  artifactRef: z.string().regex(/^goal-draft:[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
});

type QuoteReceipt = z.infer<typeof quoteProgressSchema> & { stepKey: string };

const preparedKeys = new WeakMap<
  QuoteSnapshotKeys,
  {
    verifyDraft(
      row: QuoteLocation & { membershipId: string },
      receipt: QuoteReceipt,
      grantEpoch: bigint,
      sealed: string,
      quoteMicros?: string,
    ): boolean;
    seal(row: QuoteLocation, quote: QuoteSnapshot): string;
    open(row: QuoteLocation, ciphertext: string): QuoteSnapshot | undefined;
  }
>();

/** Load key material before starting the receipt or read transaction. */
export async function prepareQuoteSnapshotKeys(
  prisma: PrismaClient,
  spaceId: string,
  mode: "read" | "write",
): Promise<QuoteSnapshotKeys> {
  const context = currentDbContext();
  if (!context || (context.kind === "tenant" && (mode !== "read" || context.spaceId !== spaceId)))
    throw new IsolationError();
  const ring = contentEncryptionOf(prisma)?.ring;
  const writeKey =
    mode === "write" && ring?.encryptWrites ? await ring.current(spaceId) : undefined;
  const keys = new Map(
    (mode === "read" ? ((await ring?.all(spaceId)) ?? []) : []).map((key) => [key.id, key]),
  );

  const scope = Object.freeze({ spaceId });
  preparedKeys.set(scope, {
    verifyDraft(row, receipt, grantEpoch, sealed, quoteMicros) {
      if (row.spaceId !== spaceId) return false;
      const id = ciphertextKeyId(sealed);
      const key = id ? keys.get(id) : undefined;
      if (!key || key.spaceId !== spaceId) return false;
      try {
        // The location must match the one used by persistPrivateGoalDraftIn.
        const content = decryptText(
          key,
          {
            table: "goal_private_drafts",
            column: "contentCiphertext",
            owner: row.userId,
            rowId: JSON.stringify([
              row.membershipId,
              row.goalId,
              String(grantEpoch),
              receipt.stepKey,
              receipt.artifactRef,
              receipt.digest,
            ]),
          },
          sealed,
        );
        const decoded: unknown = JSON.parse(content);
        return (
          Array.isArray(decoded) &&
          (decoded.length === 3 ||
            (decoded.length === 5 &&
              typeof decoded[3] === "string" &&
              typeof decoded[4] === "string")) &&
          decoded[0] === row.goalId &&
          decoded[1] === receipt.stepKey &&
          decimal64.safeParse(decoded[2]).success &&
          (quoteMicros === undefined || decoded[2] === quoteMicros) &&
          content === JSON.stringify(decoded) &&
          createHash("sha256").update(content).digest("hex") === receipt.digest
        );
      } catch (error) {
        if (error instanceof ContentDecryptionError || error instanceof SyntaxError) return false;
        throw error;
      }
    },
    seal(row, quote) {
      if (!writeKey || writeKey.spaceId !== spaceId || row.spaceId !== spaceId)
        throw new IsolationError();
      return encryptText(writeKey, location(row), JSON.stringify(quote));
    },
    open(row, ciphertext) {
      if (row.spaceId !== spaceId) return undefined;
      const keyId = ciphertextKeyId(ciphertext);
      const key = keyId ? keys.get(keyId) : undefined;
      if (!key || key.spaceId !== spaceId) return undefined;
      try {
        const decoded: unknown = JSON.parse(decryptText(key, location(row), ciphertext));
        const quote = quoteSchema.safeParse(decoded);
        return quote.success ? quote.data : undefined;
      } catch (error) {
        if (error instanceof ContentDecryptionError || error instanceof SyntaxError)
          return undefined;
        throw error;
      }
    },
  });
  return scope;
}

/** The trusted subscription calls this only for a newly accepted receipt, before opening its batch. */
export async function storeQuoteSnapshotIn(
  keys: QuoteSnapshotKeys,
  tx: Prisma.TransactionClient,
  row: QuoteLocation,
  quote: QuoteSnapshot,
) {
  if (currentDbContext()?.kind !== "system") throw new IsolationError();
  const [authorised] = await tx.$queryRaw<Array<{ id: string }>>`
    WITH locked AS MATERIALIZED (
    SELECT g.id,g."endsAt" FROM goals g
    JOIN space_members m ON m.id=g."membershipId" AND m."spaceId"=g."spaceId" AND m."userId"=g."ownerId"
    JOIN goal_sources s ON s."goalId"=g.id AND s."sourceId"=${row.sourceId}
    JOIN connections c ON c.id=s."bindingRef" AND c."spaceId"=g."spaceId"
      AND (c."userId" IS NULL OR c."userId"=g."ownerId") AND c.status='connected'
    JOIN goal_inbox i ON i."goalId"=g.id AND i.seq=${row.seq} AND i."sourceId"=s."sourceId"
      AND i.epoch=s.epoch AND i.generation=g.generation AND i."payloadHash"=${row.payloadHash}
      AND i."eventKey"=${row.eventKey}
    WHERE g.id=${row.goalId} AND g."spaceId"=${row.spaceId} AND g."ownerId"=${row.userId}
      AND g.phase NOT IN ('paused','stopped') AND s.epoch=${row.epoch} AND s.enabled
      AND s."bindingRef"=${row.bindingRef} AND i."batchId" IS NULL AND i.state='ready'
      AND NOT EXISTS (
        SELECT 1 FROM goal_inbox_quote_snapshots q WHERE q."goalId"=i."goalId" AND q.seq=i.seq
      )
    FOR SHARE OF g,m,s,c,i
    ) SELECT id FROM locked WHERE "endsAt" IS NULL OR "endsAt" > (clock_timestamp() AT TIME ZONE 'UTC')
  `;
  if (!authorised) throw new IsolationError();
  const prepared = preparedKeys.get(keys);
  if (!prepared) throw new IsolationError();
  const ciphertext = prepared.seal(row, quoteSchema.parse(quote));
  await tx.goalInboxQuoteSnapshot.create({
    data: { goalId: row.goalId, seq: row.seq, quoteSnapshotCiphertext: ciphertext },
  });
}

type QuoteClaim = {
  goalId: string;
  batchId: string;
  runId: string;
  attemptId: string;
  generation: bigint;
  grantEpoch: bigint;
  seq: bigint;
  workerId: string;
  fence: number;
  userId: string;
  spaceId: string;
};

type HeldQuote = QuoteLocation & {
  ciphertext: string | null;
  membershipId: string;
  checkpointVersion: bigint;
};

const wait = { kind: "wait" } as const;

async function withHeldQuotes<T>(
  tx: Prisma.TransactionClient,
  claim: QuoteClaim,
  prefix: boolean,
  read: (rows: HeldQuote[], live: () => Promise<boolean>) => Promise<T>,
) {
  const context = currentDbContext();
  if (
    context?.kind !== "tenant" ||
    context.userId !== claim.userId ||
    context.spaceId !== claim.spaceId
  )
    return wait;

  return runAsSystemInTransaction(tx, "read a claimed goal quote", async () => {
    let threadId: string | null;
    try {
      threadId = await lockGoalForWork(tx, claim.goalId);
    } catch (error) {
      if (error instanceof IsolationError) return wait;
      throw error;
    }
    if (!threadId) return wait;

    const rows = await tx.$queryRaw<HeldQuote[]>`
      SELECT i."goalId", i."sourceId", i.epoch, i.seq, i."eventKey", i."payloadHash", g."spaceId",
             g."ownerId" AS "userId", s."bindingRef",
             CASE WHEN NOT ${prefix} THEN q."quoteSnapshotCiphertext" END AS ciphertext,
             g."membershipId", g."checkpointVersion"
      FROM goal_inbox i
      JOIN goal_inbox_quote_snapshots q ON q."goalId"=i."goalId" AND q.seq=i.seq
      JOIN goals g ON g.id=i."goalId" AND g.generation=i.generation
      JOIN goal_batches b ON b."goalId"=g.id AND b."batchId"=i."batchId" AND b.generation=g.generation
      JOIN runs r ON r.id=b."runId" AND r."spaceId"=g."spaceId" AND r."userId"=g."ownerId"
        AND r."threadId"=g."threadId" AND r."botId"=g."botId"
      JOIN attempts a ON a."runId"=r.id AND a.fence=r."leaseFence" AND a.status='running'
      JOIN goal_sources s ON s."goalId"=g.id AND s."sourceId"=i."sourceId" AND s.epoch=i.epoch AND s.enabled
      JOIN connections c ON c.id=s."bindingRef" AND c."spaceId"=g."spaceId"
        AND (c."userId" IS NULL OR c."userId"=g."ownerId") AND c.status='connected'
      WHERE g.id=${claim.goalId} AND g."spaceId"=${claim.spaceId} AND g."ownerId"=${claim.userId}
        AND g."threadId"=${threadId} AND g.phase='running' AND g.generation=${claim.generation}
        AND g."grantEpoch"=${claim.grantEpoch}
        AND i.seq BETWEEN CASE WHEN ${prefix} THEN 1 ELSE ${claim.seq} END AND ${claim.seq}
        AND i.state='attached' AND b."batchId"=${claim.batchId} AND b.state='open'
        AND r.id=${claim.runId} AND r.trigger='goal' AND r.status='running'
        AND r."leaseOwner"=${claim.workerId} AND r."leaseFence"=${claim.fence} AND a.id=${claim.attemptId}
      ORDER BY i.seq
      FOR SHARE OF g,i,b,r,a,s,c,q
    `;
    if (rows.at(-1)?.seq !== claim.seq) return wait;
    if (prefix) {
      // An invalid source or missing snapshot must not disappear through an inner join.
      const attached = await tx.goalInbox.findMany({
        where: { goalId: claim.goalId, batchId: claim.batchId, seq: { lte: claim.seq } },
        orderBy: { seq: "asc" },
        select: { seq: true },
      });
      if (
        attached.length !== rows.length ||
        attached.some(({ seq }, index) => seq !== rows[index]?.seq)
      )
        return wait;
    }

    async function live() {
      const [clock] = await tx.$queryRaw<Array<{ live: boolean }>>`
        SELECT r."leaseExpiresAt" > now.utc AND (g."endsAt" IS NULL OR g."endsAt" > now.utc) AS live
        FROM runs r, goals g, (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS utc) AS now
        WHERE r.id=${claim.runId} AND g.id=${claim.goalId}
      `;
      return clock?.live === true;
    }

    return (await live()) ? read(rows, live) : wait;
  });
}

function openHeldQuote(keys: QuoteSnapshotKeys, row: HeldQuote) {
  const quote = row.ciphertext && preparedKeys.get(keys)?.open(row, row.ciphertext);
  if (!quote) return wait;
  return {
    kind: "quote",
    ...quote,
    sourceId: row.sourceId,
    epoch: row.epoch,
    seq: row.seq,
    bindingRef: row.bindingRef,
    payloadHash: row.payloadHash,
    stepKey: quoteStepKey(row),
  } as const;
}

/** Read only the exact attached event and the live attempt holding it. */
export async function readQuoteSnapshotIn(
  keys: QuoteSnapshotKeys,
  tx: Prisma.TransactionClient,
  claim: QuoteClaim,
) {
  return withHeldQuotes(tx, claim, false, async ([row]) => (row ? openHeldQuote(keys, row) : wait));
}

type OpenBatchReceipt = QuoteReceipt & { seq: bigint; version: bigint };

/** Inspect an attached step after proving every earlier step in the same open batch. */
export async function readOpenBatchQuoteIn(
  keys: QuoteSnapshotKeys,
  tx: Prisma.TransactionClient,
  claim: QuoteClaim,
) {
  return withHeldQuotes(tx, claim, true, async (rows, live) => {
    const prepared = preparedKeys.get(keys);
    const current = rows.at(-1);
    if (!prepared || keys.spaceId !== claim.spaceId || !current) return wait;

    const stepKeys = rows.map(quoteStepKey);
    const [checkpoints, drafts] = await Promise.all([
      tx.goalCheckpoint.findMany({
        where: { goalId: claim.goalId, stepKey: { in: stepKeys } },
      }),
      tx.goalPrivateDraft.findMany({
        where: { goalId: claim.goalId, stepKey: { in: stepKeys } },
      }),
    ]);
    const checkpointsByStep = new Map(checkpoints.map((row) => [row.stepKey, row]));
    const draftsByStep = new Map(drafts.map((row) => [row.stepKey, row]));
    let previous: OpenBatchReceipt | null = null;

    for (const row of rows) {
      const stepKey = quoteStepKey(row);
      const checkpoint = checkpointsByStep.get(stepKey);
      const draft = draftsByStep.get(stepKey);
      if (!checkpoint) {
        if (draft || row !== current) return wait;
        const snapshot = await tx.goalInboxQuoteSnapshot.findUnique({
          where: { goalId_seq: { goalId: row.goalId, seq: row.seq } },
          select: { quoteSnapshotCiphertext: true },
        });
        if (!snapshot || !(await live())) return wait;
        const quote = openHeldQuote(keys, { ...row, ciphertext: snapshot.quoteSnapshotCiphertext });
        return quote.kind === "quote"
          ? { ...quote, previous, checkpointVersion: row.checkpointVersion }
          : wait;
      }

      const progress = quoteProgressSchema.safeParse(checkpoint.progress);
      if (
        !progress.success ||
        checkpoint.schemaVersion !== 1 ||
        checkpoint.batchId !== claim.batchId ||
        checkpoint.generation !== claim.generation ||
        checkpoint.version <= (previous?.version ?? 0n) ||
        checkpoint.version > row.checkpointVersion ||
        !draft ||
        draft.ref !== progress.data.artifactRef ||
        draft.grantEpoch !== claim.grantEpoch ||
        !prepared.verifyDraft(
          row,
          { stepKey, ...progress.data },
          claim.grantEpoch,
          draft.contentCiphertext,
        )
      )
        return wait;

      const saved = { stepKey, ...progress.data, seq: row.seq, version: checkpoint.version };
      if (row === current) {
        return (await live()) ? ({ kind: "committed", receipt: saved, previous } as const) : wait;
      }
      previous = saved;
    }
    return wait;
  });
}

const QUOTE_HISTORY_LIMIT = 16;

type HistoricalQuote = QuoteLocation & {
  membershipId: string;
  draftCiphertext: string | null;
  ciphertext: string;
  batchId: string;
  checkpointBatchId: string | null;
  checkpointGeneration: bigint | null;
  version: bigint | null;
  stepKey: string | null;
  artifactRef: string | null;
  digest: string | null;
};

/** Certifies the closed, contiguous equal segment immediately before this attempt's attached quote. */
export async function provePreviousQuoteIn(
  keys: QuoteSnapshotKeys,
  tx: Prisma.TransactionClient,
  claim: Parameters<typeof readQuoteSnapshotIn>[2],
) {
  const wait = { kind: "wait" } as const;
  const current = await readQuoteSnapshotIn(keys, tx, claim);
  if (current.kind !== "quote") return wait;
  if (current.seq === 1n) return { kind: "first" } as const;

  const history = await runAsSystemInTransaction(
    tx,
    "prove contiguous applied quotes",
    () =>
      tx.$queryRaw<HistoricalQuote[]>`
      SELECT i."goalId", i."sourceId", i.epoch, i.seq, i."eventKey", i."payloadHash", i."batchId",
        ${current.bindingRef} AS "bindingRef", ${claim.spaceId} AS "spaceId",
        ${claim.userId} AS "userId", q."quoteSnapshotCiphertext" AS ciphertext,
        c."batchId" AS "checkpointBatchId", c.generation AS "checkpointGeneration",
        g."membershipId", d."contentCiphertext" AS "draftCiphertext",
        c.version, c."stepKey", c.progress->>'artifactRef' AS "artifactRef",
        c.progress->>'digest' AS digest
      FROM goal_inbox i
      JOIN goal_inbox_quote_snapshots q ON q."goalId" = i."goalId" AND q.seq = i.seq
      JOIN goal_batches b ON b."goalId" = i."goalId" AND b."batchId" = i."batchId"
        AND b.generation = i.generation AND b.state = 'closed'
      JOIN goals g ON g.id = i."goalId"
      LEFT JOIN goal_checkpoints c ON c."goalId" = i."goalId"
        AND c."stepKey" = concat('[', to_json(i."sourceId")::text, ',',
          to_json(i.epoch::text)::text, ',', to_json(i.seq::text)::text, ']')
      LEFT JOIN goal_private_drafts d ON d."goalId" = i."goalId" AND d."stepKey" = c."stepKey"
        AND d.ref = c.progress->>'artifactRef' AND d."grantEpoch" = ${claim.grantEpoch}
      WHERE i."goalId" = ${claim.goalId} AND i."sourceId" = ${current.sourceId}
        AND i.epoch = ${current.epoch} AND i.generation = ${claim.generation}
        AND i.state = 'applied' AND i.seq < ${current.seq}
        AND i.seq >= ${current.seq - BigInt(QUOTE_HISTORY_LIMIT)}
      ORDER BY i.seq DESC
      FOR SHARE OF i,b,q
    `,
  );

  if (history.length === 0 && current.seq <= BigInt(QUOTE_HISTORY_LIMIT + 1)) {
    // Inbox sequence numbers span generations. A retired batch can account for a
    // sequence number, but cannot supply a quote or a draft to the new grant.
    const prefix = await runAsSystemInTransaction(
      tx,
      "prove a quote source has no predecessor",
      () =>
        tx.$queryRaw<{ seq: bigint }[]>`
        SELECT i.seq FROM goal_inbox i
        JOIN goal_batches b ON b."goalId" = i."goalId" AND b."batchId" = i."batchId"
          AND b.generation = i.generation
        WHERE i."goalId" = ${claim.goalId} AND i.seq BETWEEN 1 AND ${current.seq - 1n}
          AND (
            (i.generation = ${claim.generation} AND i."sourceId" <> ${current.sourceId}
              AND i.state = 'applied' AND b.state = 'closed')
            OR (i.generation < ${claim.generation} AND (
              (i.state = 'held' AND b.state = 'aborted')
              OR (i.state = 'applied' AND b.state = 'closed')
            ))
          )
        ORDER BY i.seq
        FOR SHARE OF i,b
      `,
    );
    if (
      BigInt(prefix.length) === current.seq - 1n &&
      (await readQuoteSnapshotIn(keys, tx, claim)).kind === "quote"
    )
      return { kind: "first" } as const;
    return wait;
  }

  let expected = current.seq - 1n;
  let precedingQuote: string | undefined;
  for (const row of history) {
    if (row.seq !== expected) return wait;
    const quote = preparedKeys.get(keys)?.open(row, row.ciphertext);
    if (
      !quote ||
      quote.currency !== current.currency ||
      (precedingQuote !== undefined && quote.quoteMicros !== precedingQuote)
    )
      return wait;
    precedingQuote = quote.quoteMicros;
    if (row.stepKey !== null) {
      const { stepKey, artifactRef, digest, version } = row;
      if (
        row.checkpointBatchId !== row.batchId ||
        row.checkpointGeneration !== claim.generation ||
        !artifactRef ||
        !digest ||
        !row.draftCiphertext ||
        !preparedKeys
          .get(keys)
          ?.verifyDraft(
            row,
            { stepKey, artifactRef, digest },
            claim.grantEpoch,
            row.draftCiphertext,
            quote.quoteMicros,
          ) ||
        version === null ||
        (await readQuoteSnapshotIn(keys, tx, claim)).kind !== "quote"
      )
        return wait;
      return {
        kind: "proved",
        precedingSeq: current.seq - 1n,
        anchor: { seq: row.seq, batchId: row.batchId, version, stepKey, artifactRef, digest },
      } as const;
    }
    expected--;
  }
  return wait;
}

/** Confirm an unchanged quote from its sealed input and the preceding published draft.
 * An unchanged read has no new receipt of its own. */
export async function unchangedQuoteIn(
  keys: QuoteSnapshotKeys,
  tx: Prisma.TransactionClient,
  claim: QuoteClaim,
) {
  const proof = await provePreviousQuoteIn(keys, tx, claim);
  if (proof.kind !== "proved") return false;
  const { anchor } = proof;
  const result = await withHeldQuotes(tx, claim, false, async ([row], live) => {
    if (!row || anchor.version !== row.checkpointVersion) return false;
    const current = openHeldQuote(keys, row);
    if (current.kind !== "quote") return false;
    // Drafts are immutable. Only a matching published receipt may justify an unchanged read.
    const draft = await tx.goalPrivateDraft.findUnique({
      where: {
        ref: anchor.artifactRef,
        goalId: claim.goalId,
        stepKey: anchor.stepKey,
        grantEpoch: claim.grantEpoch,
      },
      select: { contentCiphertext: true },
    });
    return (
      !!draft &&
      !!preparedKeys
        .get(keys)
        ?.verifyDraft(
          row,
          anchor,
          claim.grantEpoch,
          draft.contentCiphertext,
          current.quoteMicros,
        ) &&
      (await live())
    );
  });
  return result === true;
}
