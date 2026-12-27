import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { Pool } from "pg";
import { describe, expect, it } from "vitest";
import type {
  DeliveryIdentity,
  DeliveryRecovery,
  FrozenDeliveryCapabilities,
  VerifiedDeliveryReceipt,
} from "./reconcile.js";
import { reconcileDelivery } from "./reconcile.js";

const databaseUrl = process.env.DATABASE_MIGRATION_URL;
const describePostgres = process.env.VERIFY_DATABASE && databaseUrl ? describe : describe.skip;
const identity = {
  key: "d1",
  recipientKey: "synthetic-u1",
  generation: "7",
  attempt: "2",
} as const;
const expiry = 1000;
const original = { ...identity, ref: "1", status: "accepted" } as const;
const uncertain = { kind: "uncertain", key: identity.key, reviewOwner: "delivery" } as const;

function capabilities(lookup: boolean, dedupUntil: number | null): FrozenDeliveryCapabilities {
  return {
    recipientKey: identity.recipientKey,
    generation: identity.generation,
    attempt: identity.attempt,
    lookup,
    dedupUntil,
    reviewOwner: "delivery",
  };
}

async function withReceiver(
  work: (receiver: {
    recovery: DeliveryRecovery;
    effects(): Promise<VerifiedDeliveryReceipt[]>;
    requests: string[];
    clock: { now: number };
    acceptAndDisconnect(rollback?: boolean): Promise<void>;
  }) => Promise<void>,
): Promise<void> {
  const writer = new Pool({ connectionString: databaseUrl, max: 1 });
  const observer = new Pool({ connectionString: databaseUrl, max: 1 });
  const table = `b25_receiver_${randomUUID().replaceAll("-", "")}`;
  const clock = { now: 100 };
  const requests: string[] = [];
  const columns = `key, recipient AS "recipientKey", generation, attempt, id::text AS ref, 'accepted' AS status`;
  await writer.query(
    `CREATE TABLE ${table} (id bigint GENERATED ALWAYS AS IDENTITY, key text NOT NULL, recipient text NOT NULL, generation text NOT NULL, attempt text NOT NULL)`,
  );

  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url ?? "/", "http://localhost");
      const fields = ["key", "recipientKey", "generation", "attempt"].map((field) =>
        url.searchParams.get(field),
      );
      const where = `FROM ${table} WHERE key=$1 AND recipient=$2 AND generation=$3 AND attempt=$4 ORDER BY id LIMIT 1`;
      requests.push(`${request.method} ${fields.join("/")}`);
      if (request.method === "GET") {
        const prior = await writer.query<VerifiedDeliveryReceipt>(
          `SELECT ${columns} ${where}`,
          fields,
        );
        response.end(JSON.stringify(prior.rows[0] ?? null));
        return;
      }

      const connection = await writer.connect();
      try {
        await connection.query("BEGIN");
        const prior =
          clock.now < expiry
            ? (
                await connection.query<VerifiedDeliveryReceipt>(
                  `SELECT ${columns} ${where}`,
                  fields,
                )
              ).rows[0]
            : undefined;
        const receipt =
          prior ??
          (
            await connection.query<VerifiedDeliveryReceipt>(
              `INSERT INTO ${table} (key,recipient,generation,attempt) VALUES ($1,$2,$3,$4) RETURNING ${columns}`,
              fields,
            )
          ).rows[0];
        await connection.query(url.searchParams.has("rollback") ? "ROLLBACK" : "COMMIT");
        if (url.searchParams.has("disconnect")) response.destroy();
        else response.end(JSON.stringify(receipt));
      } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
      } finally {
        connection.release();
      }
    } catch {
      response.writeHead(500).end();
    }
  });
  server.listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (address === null || typeof address === "string")
      throw new Error("Expected a local TCP listener");
    const port = address.port;

    async function exchange(
      method: "GET" | "POST",
      delivery: DeliveryIdentity,
      fault?: "disconnect" | "rollback",
    ): Promise<VerifiedDeliveryReceipt | null> {
      const url = new URL(`http://127.0.0.1:${port}/`);
      url.search = new URLSearchParams(delivery).toString();
      if (fault) url.searchParams.set("disconnect", "");
      if (fault === "rollback") url.searchParams.set("rollback", "");
      const response = await fetch(url, { method, signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`Receiver returned ${response.status}`);
      return response.json();
    }

    await work({
      recovery: {
        authorized: async () => true,
        lookup: (delivery) => exchange("GET", delivery),
        replay: (delivery) => exchange("POST", delivery),
      },
      effects: async () => {
        const result = await observer.query<VerifiedDeliveryReceipt>(
          `SELECT ${columns} FROM ${table} ORDER BY id`,
        );
        return result.rows;
      },
      requests,
      clock,
      acceptAndDisconnect: async (rollback) => {
        await expect(
          exchange("POST", identity, rollback ? "rollback" : "disconnect"),
        ).rejects.toThrow("fetch failed");
      },
    });
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await writer.query(`DROP TABLE ${table}`);
    await Promise.all([writer.end(), observer.end()]);
  }
}

describePostgres("delivery recovery with an independent receiver", () => {
  it("recovers the original receipt by lookup after the receiver committed and disconnected", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect();
      expect(await effects()).toEqual([original]);
      clock.now = expiry + 1;
      await expect(
        reconcileDelivery(capabilities(true, expiry), identity.key, () => clock.now, recovery),
      ).resolves.toEqual({
        kind: "receipt",
        receipt: original,
      });
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2", "GET d1/synthetic-u1/7/2"]);
      expect(await effects()).toEqual([original]);
    });
  });

  it("keeps a lost receipt unresolved if lookup fails and only queries after recovery", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect();
      clock.now = expiry - 1;
      const recover = (channel: DeliveryRecovery) =>
        reconcileDelivery(capabilities(true, expiry), identity.key, () => clock.now, channel);
      await expect(
        recover({
          ...recovery,
          lookup: async () => {
            throw new Error("destination lookup timed out");
          },
        }),
      ).resolves.toEqual(uncertain);
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2"]);
      await expect(recover(recovery)).resolves.toEqual({ kind: "receipt", receipt: original });
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2", "GET d1/synthetic-u1/7/2"]);
      expect(await effects()).toEqual([original]);
    });
  });

  it("replays only the original key while the receiver's deduplication window holds", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect();
      clock.now = expiry - 1;
      await expect(
        reconcileDelivery(capabilities(false, expiry), identity.key, () => clock.now, recovery),
      ).resolves.toEqual({
        kind: "receipt",
        receipt: original,
      });
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2", "POST d1/synthetic-u1/7/2"]);
      expect(await effects()).toEqual([original]);
    });
  });

  it("keeps unknown deliveries uncertain on ten wakeups at and beyond expiry", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect();
      const results = [];
      for (let wake = 0; wake < 10; wake++) {
        clock.now = expiry + wake;
        for (const dedupUntil of [expiry, null]) {
          results.push(
            await reconcileDelivery(
              capabilities(false, dedupUntil),
              identity.key,
              () => clock.now,
              recovery,
            ),
          );
        }
      }
      expect(await effects()).toEqual([original]);
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2"]);
      expect(results).toEqual(Array(20).fill(uncertain));
    });
  });

  it("queries before replay and rechecks time after a lookup miss", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect(true);
      expect(await effects()).toEqual([]);
      clock.now = expiry - 1;
      const slowLookup = {
        ...recovery,
        async lookup(delivery: DeliveryIdentity) {
          const receipt = await recovery.lookup(delivery);
          clock.now = expiry;
          return receipt;
        },
      };
      await expect(
        reconcileDelivery(capabilities(true, expiry), identity.key, () => clock.now, slowLookup),
      ).resolves.toEqual(uncertain);
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2", "GET d1/synthetic-u1/7/2"]);
      expect(await effects()).toEqual([]);
    });
  });

  it("keeps the original recovery assignment when permission is gone or a receipt comes from another recipient", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect();
      const recover = (channel: DeliveryRecovery) =>
        reconcileDelivery(capabilities(true, expiry), identity.key, () => clock.now, channel);
      await expect(recover({ ...recovery, authorized: async () => false })).resolves.toEqual(
        uncertain,
      );
      const mismatched = {
        ...recovery,
        async lookup(delivery: DeliveryIdentity) {
          const receipt = await recovery.lookup(delivery);
          return receipt ? { ...receipt, recipientKey: "synthetic-u2" } : null;
        },
      };
      await expect(recover(mismatched)).resolves.toEqual(uncertain);
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2", "GET d1/synthetic-u1/7/2"]);
      expect(await effects()).toEqual([original]);
    });
  });

  it("keeps lookup misses unresolved without a deduplication guarantee", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect(true);
      await expect(
        reconcileDelivery(capabilities(true, null), identity.key, () => clock.now, recovery),
      ).resolves.toEqual(uncertain);
      expect(requests).toEqual(["POST d1/synthetic-u1/7/2", "GET d1/synthetic-u1/7/2"]);
      expect(await effects()).toEqual([]);
    });
  });

  it("rejects late receipts from a different generation or attempt and rechecks the fence on return", async () => {
    await withReceiver(async ({ acceptAndDisconnect, clock, effects, recovery, requests }) => {
      await acceptAndDisconnect();
      const recover = (channel: DeliveryRecovery) =>
        reconcileDelivery(capabilities(true, expiry), identity.key, () => clock.now, channel);
      for (const stale of [{ generation: "6" }, { attempt: "1" }]) {
        await expect(
          recover({
            ...recovery,
            async lookup(delivery) {
              const receipt = await recovery.lookup(delivery);
              return receipt ? { ...receipt, ...stale, status: "confirmed" } : null;
            },
          }),
        ).resolves.toEqual(uncertain);
      }
      let current = true;
      await expect(
        recover({
          ...recovery,
          authorized: async () => current,
          async lookup(delivery) {
            const receipt = await recovery.lookup(delivery);
            current = false;
            return receipt;
          },
        }),
      ).resolves.toEqual(uncertain);
      expect(requests).toEqual([
        "POST d1/synthetic-u1/7/2",
        "GET d1/synthetic-u1/7/2",
        "GET d1/synthetic-u1/7/2",
        "GET d1/synthetic-u1/7/2",
      ]);
      expect(await effects()).toEqual([original]);
    });
  });
});
