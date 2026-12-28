import { createApp } from "@rakazo/api/app";
import { asSystem, createDb } from "@rakazo/db";

type ChildInput = {
  goalId: string;
  spaceId: string;
  userId: string;
  urls: string[];
  dataDir: string;
  origin: string;
};

async function main({ goalId, spaceId, userId, urls, dataDir, origin }: ChildInput) {
  const databaseUrl = process.env.DATABASE_URL;
  if (process.env.VERIFY_DATABASE !== "1" || !databaseUrl)
    throw new Error("Expected isolated test database");
  const db = createDb(databaseUrl);
  const system = asSystem(db.prisma);
  let app: Awaited<ReturnType<typeof createApp>> | undefined;
  try {
    const bindings = await system.goalSource.findMany({
      where: { goalId, enabled: true, goal: { spaceId, ownerId: userId } },
      include: { routine: true },
    });
    if (bindings.length !== 3) throw new Error("Expected three persisted bindings");
    const current = { supported: [1] };
    const reads: string[] = [];
    const version = "3";
    app = await createApp({
      databaseUrl,
      dataDir,
      encryptionKey: "offline-a33-goal-encryption-key",
      sandboxProvider: "fake",
      agentRuntime: "scripted",
      wakeupDriver: "memory",
      contentEncryption: true,
      webOrigin: origin,
      authUrl: origin,
      goalTrial: {
        spaceId,
        required: 1,
        producers: [current],
        consumers: { api: [current], worker: [current] },
        quoteSubscriptionFor({ routineId, url }) {
          if (!urls.includes(url)) return;
          const binding = bindings.find((row) => row.routineId === routineId);
          if (!binding) return;
          return {
            ...binding,
            protocol: "synthetic-quote-v1",
            currency: "USD",
            minorDigits: 2,
            quoteVersion: version,
          };
        },
      },
      routineHttp: {
        resolveHostname: async () => [{ address: "203.0.113.10", family: 4 }],
        async fetch(input) {
          const url = String(input);
          if (!urls.includes(url)) throw new Error("Unexpected offline quote destination");
          reads.push(url);
          return Response.json({
            protocol: "synthetic-quote-v1",
            currency: "USD",
            version,
            amountMinor: "2750",
          });
        },
      },
    });
    const wake = app.wakeOfflineRoutine;
    if (!wake) throw new Error("Missing registered routine wake");
    const now = Date.now;
    for (const { routine } of bindings) {
      if (!routine?.nextRunAt) throw new Error("Missing persisted wake time");
      const scheduledFor = routine.nextRunAt.toISOString();
      Date.now = () => Date.parse(scheduledFor);
      try {
        await wake({ routineId: routine.id, scheduledFor });
      } finally {
        Date.now = now;
      }
    }
    const snapshots = await system.goalInboxQuoteSnapshot.count({ where: { goalId } });
    process.stdout.write(
      `A33_COLD_START ${JSON.stringify({ pid: process.pid, reads, snapshots })}\n`,
    );
  } finally {
    try {
      await app?.stop();
    } finally {
      await Promise.all([db.prisma.$disconnect(), db.pool.end()]);
    }
  }
}
await main(JSON.parse(process.argv[2] ?? "null"));
