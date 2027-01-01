import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDb } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { prepareClaimStore } from "./claim.js";
import { prepareReceiptStore } from "./receipt.js";
import { resultKey } from "./result-key.js";
import { pilotTestDatabase } from "./trial-database.js";

const describePostgres = process.env.VERIFY_DATABASE === "1" ? describe : describe.skip;

// The card's task and plan revision, and the two reader receipts its round joins on.
const TASK = "report";
const REVISION = 1;
const parts: Record<string, string[]> = { a: ["A.json", "C.json"], b: ["B.json"] };
const keyOf = (step: string) => resultKey({ task: TASK, revision: REVISION, step });

const worker = fileURLToPath(new URL("./recovery-worker.ts", import.meta.url));
/** The line of a pilot process that carries its report; the application's own output goes past it. */
const marker = "@pilot-recovery ";

type Mode = "mount" | "claim";
type Report = {
  mode: Mode;
  ok: boolean;
  claim?: boolean;
  readers?: number;
  approval?: boolean;
  failures?: string[];
};
type Exit = [code: number | null, signal: string | null];
type PilotProcess = ChildProcess & {
  output(): string;
  errors(): string;
  exited: Promise<Exit>;
};

type Part = { key: string; part: string[]; xmin: string };
type Plan = { revision: number; joined: boolean };
type State = { parts: Part[]; plan?: Plan; grants: { task: string; revision: number }[] };

describePostgres("pilot recovery across a process crash (PostgreSQL)", () => {
  const connect = () => owner.pool.connect();
  let owner: ReturnType<typeof createDb>;
  /** Holds, on one session, the lock that a receipt past the gate's limit waits for. */
  let holder: Awaited<ReturnType<typeof connect>>;
  let holderPid = 0;
  let held = false;
  let released = 0;
  /** Every pilot process this test started and has not yet seen exit. */
  const running = new Set<PilotProcess>();

  beforeAll(async () => {
    const { ownerUrl, name } = pilotTestDatabase();
    owner = createDb(ownerUrl, { applicationName: "pilot-recovery-test" });
    const live = await owner.pool.query<{ name: string }>("SELECT current_database() AS name");
    if (live.rows[0]?.name !== name) throw new Error("Recovery database changed");
    await prepareReceiptStore(ownerUrl);
    await prepareClaimStore(ownerUrl);
    await owner.pool.query(`
      CREATE TABLE IF NOT EXISTS pilot_claim.grants (
        task text NOT NULL,
        revision integer NOT NULL
      );
      GRANT INSERT ON pilot_claim.grants TO rakazo_app;
      CREATE OR REPLACE FUNCTION pilot_claim.record_grant() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN INSERT INTO pilot_claim.grants VALUES (NEW.task, NEW.revision); RETURN NEW; END
      $$;
      DROP TRIGGER IF EXISTS record_grant ON pilot_claim.plan;
      CREATE TRIGGER record_grant AFTER UPDATE ON pilot_claim.plan
        FOR EACH ROW WHEN (NEW.joined) EXECUTE FUNCTION pilot_claim.record_grant();
      CREATE TABLE IF NOT EXISTS pilot_receipt.gate (
        id integer PRIMARY KEY,
        passed integer NOT NULL,
        released integer NOT NULL
      );
      GRANT SELECT, UPDATE ON pilot_receipt.gate TO rakazo_app;
      CREATE OR REPLACE FUNCTION pilot_receipt.hold_part() RETURNS trigger LANGUAGE plpgsql AS $$
        DECLARE reached integer;
        BEGIN
          PERFORM pg_advisory_xact_lock(72310501);
          UPDATE pilot_receipt.gate SET passed = passed + 1 WHERE id = 1
            RETURNING passed INTO reached;
          IF reached > (SELECT released FROM pilot_receipt.gate WHERE id = 1) THEN
            PERFORM pg_advisory_xact_lock(72310502);
          END IF;
          RETURN NEW;
        END
      $$;
      DROP TRIGGER IF EXISTS hold_part ON pilot_receipt.parts;
      CREATE TRIGGER hold_part BEFORE INSERT ON pilot_receipt.parts
        FOR EACH ROW EXECUTE FUNCTION pilot_receipt.hold_part();
    `);
    holder = await connect();
    holderPid = (await holder.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!
      .pid;
  });

  afterAll(async () => {
    // A test that failed or timed out may still have a pilot process on the database.
    for (const child of running) await end(child);
    if (held) await setLock(false);
    // The wrapper removes the private copy, including any partially prepared stores.
    if (!owner) return;
    holder?.release();
    await owner.prisma.$disconnect();
    await owner.pool.end();
  });

  async function setLock(on: boolean): Promise<void> {
    await holder.query(`SELECT pg_advisory_${on ? "" : "un"}lock(72310502)`);
    held = on;
  }

  /** Empties the round and lets `limit` receipts of the next saving transactions through. */
  async function arm(limit: number): Promise<void> {
    await setLock(false);
    await owner.pool.query(
      "DELETE FROM pilot_receipt.parts; DELETE FROM pilot_claim.plan; DELETE FROM pilot_claim.grants",
    );
    await owner.pool.query(
      `INSERT INTO pilot_receipt.gate (id, passed, released) VALUES (1, 0, $1)
       ON CONFLICT (id) DO UPDATE SET passed = 0, released = EXCLUDED.released`,
      [limit],
    );
    released = limit;
    await setLock(true);
  }

  /** The committed receipts and join right, read through a connection of this process. */
  async function read(): Promise<State> {
    const parts = await owner.pool.query<Part>(
      "SELECT key, part, xmin::text AS xmin FROM pilot_receipt.parts ORDER BY key",
    );
    const plan = await owner.pool.query<Plan>(
      "SELECT revision, joined FROM pilot_claim.plan WHERE task = $1",
      [TASK],
    );
    const grants = await owner.pool.query<{ task: string; revision: number }>(
      "SELECT task, revision FROM pilot_claim.grants ORDER BY revision",
    );
    return { parts: parts.rows, plan: plan.rows[0], grants: grants.rows };
  }

  /** Kills one pilot process and the connections it left on this database, then waits. */
  async function end(child: PilotProcess): Promise<Exit> {
    child.kill("SIGKILL");
    const exited = await child.exited;
    await owner.pool.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity
       WHERE datname = current_database() AND application_name = 'pilot-receipt'`,
    );
    return exited;
  }

  /** Starts one new pilot process on this test's database. */
  function start(mode: Mode): PilotProcess {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", worker, mode, TASK, String(REVISION)],
      {
        cwd: new URL("../..", import.meta.url),
        env: process.env,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let out = "";
    let errors = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (out += chunk));
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => (errors += chunk));
    const exited = new Promise<Exit>((resolve) =>
      child.once("close", (code, signal) => resolve([code, signal])),
    );
    const pilot = Object.assign(child, { output: () => out, errors: () => errors, exited });
    running.add(pilot);
    pilot.once("close", () => running.delete(pilot));
    return pilot;
  }

  /** Runs one pilot process to its end and returns its report. */
  async function run(mode: Mode): Promise<Report> {
    const child = start(mode);
    const [code] = await child.exited;
    const line = child
      .output()
      .split("\n")
      .find((entry) => entry.startsWith(marker));
    expect(line, `the ${mode} process reported nothing (exit ${code})`).toBeTypeOf("string");
    const report = JSON.parse(line!.slice(marker.length)) as Report;
    expect(code, JSON.stringify(report)).toBe(0);
    expect(report).toMatchObject({ mode, ok: true });
    return report;
  }

  /**
   * Boots the round in a new process, waits until one of its saving connections waits for this
   * test's lock, then kills that process with SIGKILL and returns how it exited. The pilot's own
   * connections of this database do not outlive it.
   */
  async function crash(): Promise<Exit> {
    const child = start("mount");
    const atBreakpoint = async () => {
      const seen = await owner.pool.query<{ receipts: number; held: number }>(
        `SELECT (SELECT count(*)::int FROM pilot_receipt.parts) AS receipts,
           (SELECT count(*)::int FROM pg_stat_activity
             WHERE datname = current_database() AND application_name = 'pilot-receipt'
               AND $1 = ANY(pg_blocking_pids(pid))) AS held`,
        [holderPid],
      );
      expect(seen.rows[0]).toEqual({ receipts: released, held: 1 });
    };
    try {
      await vi
        .waitFor(atBreakpoint, { timeout: 180_000, interval: 100 })
        .catch((error: unknown) => {
          throw new Error(
            `${String(error)} (child exited ${JSON.stringify([child.exitCode, child.signalCode])})\n` +
              `pilot process output:\n${child.output().slice(-2000)}\n${child.errors().slice(-6000)}`,
          );
        });
      return await end(child);
    } finally {
      if (child.exitCode === null && child.signalCode === null) await end(child);
    }
  }

  it("saves both receipts and joins once after the process dies behind the first receipt", async () => {
    await arm(1);
    expect(await crash()).toEqual([null, "SIGKILL"]);

    // The first receipt outlived its process, whichever reader saved it; the other never
    // committed and nothing was joined.
    const first = await read();
    expect(first).toEqual({
      parts: [{ key: expect.any(String), part: expect.any(Array), xmin: expect.any(String) }],
      plan: { revision: REVISION, joined: false },
      grants: [],
    });
    const saved = first.parts[0]!;
    expect(parts[keyOf("a") === saved.key ? "a" : "b"]).toEqual(saved.part);

    // A new process finds one receipt short and grants nothing.
    expect(await run("claim")).toMatchObject({ claim: false });
    expect(await read()).toEqual(first);

    await setLock(false);
    expect(await run("mount")).toMatchObject({ readers: 2, approval: true, failures: [] });

    // The saved receipt is read back, not saved again: the round joins exactly once.
    const done = await read();
    expect(done.parts.find((part) => part.key === saved.key)).toEqual(saved);
    expect(done).toEqual({
      parts: [
        expect.objectContaining({ key: keyOf("a"), part: parts.a }),
        expect.objectContaining({ key: keyOf("b"), part: parts.b }),
      ],
      plan: { revision: REVISION, joined: true },
      grants: [{ task: TASK, revision: REVISION }],
    });

    // Asking again after the join is refused and grants nothing more.
    expect(await run("claim")).toMatchObject({ claim: false });
    expect(await read()).toEqual(done);
  }, 300_000);

  it("joins nothing after the process dies before its first receipt commits", async () => {
    await arm(0);
    expect(await crash()).toEqual([null, "SIGKILL"]);
    const none: State = {
      parts: [],
      plan: { revision: REVISION, joined: false },
      grants: [],
    };
    expect(await read()).toEqual(none);

    expect(await run("claim")).toMatchObject({ claim: false });
    expect(await read()).toEqual(none);

    await setLock(false);
    expect(await run("mount")).toMatchObject({ readers: 2, approval: true, failures: [] });
    expect(await read()).toEqual({
      parts: [
        { key: keyOf("a"), part: parts.a, xmin: expect.any(String) },
        { key: keyOf("b"), part: parts.b, xmin: expect.any(String) },
      ],
      plan: { revision: REVISION, joined: true },
      grants: [{ task: TASK, revision: REVISION }],
    });
  }, 300_000);
});
