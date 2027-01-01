import { FakeSandboxProvider, ScriptedAgentRuntime } from "@rakazo/adapters";
import { ClientError, isApprovalAskBlock } from "@rakazo/core";
import { createDb, storedMessageBlocks } from "@rakazo/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asSystem } from "../../system-db.js";
import { prepareClaimStore } from "./claim.js";
import { prepareReceiptStore } from "./receipt.js";
import { resultKey } from "./result-key.js";
import type { TestApp, TrialObservation, TrialScope } from "./server.js";
import { createTestApp, mountTrial } from "./server.js";
import { pilotTestDatabase } from "./trial-database.js";

const databaseAvailable = process.env.VERIFY_DATABASE === "1";

// The card's given input: the synthetic rehearsal with two reader paths.
const sample: TrialScope = { synthetic: true, readers: 2 };

// Boundary copies of the sample: each changes only the field its refusal names.
const formal = { ...sample, synthetic: false };
const narrow = { ...sample, readers: 1 };
const wide = { ...sample, readers: 3 };

// The report the two readers' results compose: three rows in date order and gaps of 7 and 8 days.
const expectedReport = [
  "# 三份产品更新",
  "",
  "| 公司 | 发布日期 | 产品变化 | 来源 |",
  "| --- | --- | --- | --- |",
  "| 甲 | 2026-12-01 | 新增离线阅读 | A.json |",
  "| 乙 | 2026-12-08 | 支持批量导出 | B.json |",
  "| 丙 | 2026-12-16 | 增加共享审批 | C.json |",
  "",
  "按发布时间排序，甲、乙、丙相邻两次更新分别相隔 7 天和 8 天。",
  "最新一份来自丙，变化为增加共享审批。",
  "",
].join("\n");

function ownerUrl(): string {
  return pilotTestDatabase().ownerUrl;
}

async function expectRefusal(app: TestApp, scope: unknown, code: string): Promise<void> {
  let caught: unknown;
  try {
    await mountTrial(app, scope as TrialScope);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ClientError);
  expect((caught as ClientError).code).toBe(code);
  expect((caught as ClientError).message).toContain(`${code}:`);
}

/** Rows and model requests a refused mount must leave untouched. */
async function trialState(app: TestApp) {
  const system = asSystem(app.handles.prisma);
  const owner = createDb(ownerUrl(), { applicationName: "pilot-trial-test-counter" });
  try {
    const [users, bots, runs, pilot] = await Promise.all([
      system.user.count(),
      system.bot.count(),
      system.run.count(),
      owner.pool.query<{ receipt: number; plan: number; grants: number }>(
        `SELECT (SELECT count(*)::int FROM pilot_receipt.parts) AS receipt,
                (SELECT count(*)::int FROM pilot_claim.plan) AS plan,
                (SELECT count(*)::int FROM pilot_claim.grants) AS grants`,
      ),
    ]);
    return {
      users,
      bots,
      runs,
      ...pilot.rows[0],
      requests: app.endpoint.requests.length,
    };
  } finally {
    await owner.prisma.$disconnect();
    await owner.pool.end();
  }
}

/** The pilot's own relations, read through a new connection after the round committed. */
async function pilotRows() {
  const reader = createDb(ownerUrl(), { applicationName: "pilot-trial-test-reader" });
  try {
    const receipts = await reader.pool.query<{ key: string; part: string[] }>(
      "SELECT key, part FROM pilot_receipt.parts ORDER BY key",
    );
    const plan = await reader.pool.query<{ revision: number; joined: boolean }>(
      "SELECT revision, joined FROM pilot_claim.plan WHERE task = $1",
      ["report"],
    );
    const grants = await reader.pool.query<{ task: string; revision: number }>(
      "SELECT task, revision FROM pilot_claim.grants ORDER BY revision",
    );
    return { receipts: receipts.rows, plan: plan.rows[0], grants: grants.rows };
  } finally {
    await reader.prisma.$disconnect();
    await reader.pool.end();
  }
}

describe.skipIf(!databaseAvailable)("pilot trial mount (PostgreSQL)", () => {
  beforeAll(async () => {
    const { ownerUrl: url, name } = pilotTestDatabase();
    const owner = createDb(url, { applicationName: "pilot-trial-test-owner" });
    try {
      const live = await owner.pool.query<{ name: string }>("SELECT current_database() AS name");
      if (live.rows[0]?.name !== name) throw new Error("Trial database changed");
      await prepareReceiptStore(url);
      await prepareClaimStore(url);
      // Database-side count of the updates that granted the join right, independent of claim.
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
      `);
    } finally {
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  });

  it("mounts the card sample: two reader paths and one pending approval", async () => {
    const app = await createTestApp({ fault: true });
    try {
      const observation: TrialObservation = await mountTrial(app, sample);
      expect(observation).toEqual({ readers: 2, approval: true });
      expect(app.failures).toEqual([]);
      expect(app.sdkAttempts()).toBe(0);
      expect(app.endpoint.requests).toHaveLength(12);

      // The real Pi round: the parent assigns two sub-runs, each reads only its own files, and
      // the report is written, attached and turned into one synthetic note approval request.
      expect(app.calls.filter((call) => call.name === "run_subagent")).toHaveLength(2);
      const reads = app.calls
        .filter((call) => call.name === "read_file")
        .map((call) => call.args.path);
      expect(reads.toSorted()).toEqual(["A.json", "B.json", "C.json", "C.json"]);
      expect(app.calls.slice(-3).map((call) => call.name)).toEqual([
        "write_file",
        "attach_file",
        "CRM_CREATE_NOTE",
      ]);
      expect(app.calls.at(-3)!.args).toEqual({ path: "comparison.md", content: expectedReport });
      expect(Buffer.byteLength(expectedReport)).toBe(395);
      expect(app.calls.at(-2)!.args).toEqual({ name: "comparison.md", path: "comparison.md" });
      expect(app.calls.at(-1)!.args).toEqual({
        recordId: "customer-1",
        text: "三份测试材料已核对",
      });

      // Written rows re-read through another connection: two receipts, one join right.
      const rows = await pilotRows();
      expect(rows.receipts).toEqual([
        { key: resultKey({ task: "report", revision: 1, step: "a" }), part: ["A.json", "C.json"] },
        { key: resultKey({ task: "report", revision: 1, step: "b" }), part: ["B.json"] },
      ]);
      expect(rows.plan).toEqual({ revision: 1, joined: true });
      expect(rows.grants).toEqual([{ task: "report", revision: 1 }]);

      // The product's own state: two completed helpers for the root run, one attachment, one ask.
      const system = asSystem(app.handles.prisma);
      const root = await system.run.findFirstOrThrow({
        where: { trigger: "user" },
        orderBy: { createdAt: "desc" },
        select: { id: true, botId: true, status: true },
      });
      expect(root.status).toBe("completed");
      const helpers = await system.run.findMany({
        where: { botId: root.botId, trigger: "helper" },
        orderBy: { createdAt: "asc" },
        select: { status: true, delegatedFromRunId: true, taskId: true, threadId: true },
      });
      expect(helpers).toHaveLength(2);
      expect(
        helpers.every((run) => run.status === "completed" && run.delegatedFromRunId === root.id),
      ).toBe(true);
      expect(new Set(helpers.map((run) => run.taskId)).size).toBe(2);
      expect(new Set(helpers.map((run) => run.threadId)).size).toBe(2);
      const messages = await system.message.findMany({
        where: { botId: root.botId },
        orderBy: [{ createdAt: "asc" }, { seq: "asc" }],
      });
      const blocks = messages.flatMap((message) => storedMessageBlocks(message));
      const asks = blocks.filter((block) => isApprovalAskBlock(block));
      expect(asks).toHaveLength(1);
      expect(asks[0]).toMatchObject({ status: "pending", approvalEffectId: expect.any(String) });
      const files = blocks.filter((block) => block.kind === "file");
      expect(files).toHaveLength(1);
      const artifacts = await system.artifact.findMany({
        where: { botId: root.botId },
        select: { id: true, name: true, size: true },
      });
      expect(artifacts).toEqual([expect.objectContaining({ name: "comparison.md" })]);
      expect(await system.artifact.count({ where: { botId: root.botId } })).toBe(1);
    } finally {
      await app.close();
    }
  }, 120_000);

  it("leaves no join right, report or approval when the claim fails at commit", async () => {
    const url = ownerUrl();
    const owner = createDb(url, { applicationName: "pilot-trial-refuse-join" });
    try {
      await owner.pool.query(`
        CREATE OR REPLACE FUNCTION pilot_claim.refuse_join() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'join refused at commit'; END
        $$;
        DROP TRIGGER IF EXISTS refuse_join ON pilot_claim.plan;
        CREATE CONSTRAINT TRIGGER refuse_join AFTER UPDATE ON pilot_claim.plan
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.joined)
          EXECUTE FUNCTION pilot_claim.refuse_join();
        DELETE FROM pilot_claim.grants;
      `);
      const app = await createTestApp();
      try {
        const observation: TrialObservation = await mountTrial(app, sample);
        expect(observation).toEqual({ readers: 2, approval: false });
        expect(app.failures).toEqual([expect.stringContaining("join refused at commit")]);

        // No success signal: the write, its attachment and the note ask never happened.
        const names = app.calls.map((call) => call.name);
        expect(names).not.toContain("write_file");
        expect(names).not.toContain("attach_file");
        expect(names).not.toContain("CRM_CREATE_NOTE");

        // Zero residue through another connection: the receipts committed, the join did not.
        const rows = await pilotRows();
        expect(rows.receipts.map((row) => row.key)).toEqual([
          resultKey({ task: "report", revision: 1, step: "a" }),
          resultKey({ task: "report", revision: 1, step: "b" }),
        ]);
        expect(rows.plan).toEqual({ revision: 1, joined: false });
        expect(rows.grants).toEqual([]);

        const system = asSystem(app.handles.prisma);
        const root = await system.run.findFirstOrThrow({
          where: { trigger: "user" },
          orderBy: { createdAt: "desc" },
          select: { botId: true },
        });
        const messages = await system.message.findMany({ where: { botId: root.botId } });
        const blocks = messages.flatMap((message) => storedMessageBlocks(message));
        expect(blocks.some((block) => block.kind === "file")).toBe(false);
        expect(blocks.some((block) => isApprovalAskBlock(block))).toBe(false);
        expect(await system.artifact.count({ where: { botId: root.botId } })).toBe(0);
      } finally {
        await app.close();
        await owner.pool.query(
          "DROP TRIGGER IF EXISTS refuse_join ON pilot_claim.plan; DROP FUNCTION IF EXISTS pilot_claim.refuse_join()",
        );
      }
    } finally {
      await owner.prisma.$disconnect();
      await owner.pool.end();
    }
  }, 120_000);

  describe("refuses to start", () => {
    let app: TestApp;

    beforeAll(async () => {
      app = await createTestApp();
    });

    afterAll(async () => {
      await app.close();
    });

    it("refuses a formal scope and a reader width other than two", async () => {
      const before = await trialState(app);
      await expectRefusal(app, formal, "trial_required");
      await expectRefusal(app, narrow, "missing_approval_scope");
      await expectRefusal(app, wide, "missing_approval_scope");
      await expectRefusal(app, null, "invalid_input");
      expect(await trialState(app)).toEqual(before);
    });

    it("refuses a connection that is not the trial's loopback Pi connection", async () => {
      const before = await trialState(app);
      const external = {
        ...app,
        connection: { ...app.connection, baseUrl: "https://api.example.com/v1" },
      };
      const keyed = { ...app, connection: { ...app.connection, apiKey: "sk-live-synthetic" } };
      const provider = { ...app, connection: { ...app.connection, provider: "anthropic" } };
      await expectRefusal(external, sample, "trial_connection_required");
      await expectRefusal(keyed, sample, "trial_connection_required");
      await expectRefusal(provider, sample, "trial_connection_required");
      expect(await trialState(app)).toEqual(before);
    });

    it("refuses an unset or foreign temporary database", async () => {
      const before = await trialState(app);
      const at = (base: string, name: string) => {
        const url = new URL(base);
        url.pathname = `/${name}`;
        return url.href;
      };
      const template = new URL(process.env.RAKAZO_BOARD_POSTGRES_URL!).pathname.slice(1);
      const foreign =
        template.replace(/[0-9a-f]$/, "0") === template
          ? `${template.slice(0, -1)}1`
          : template.replace(/[0-9a-f]$/, "0");
      const otherCopy = `${template}_${"0".repeat(32)}`;
      vi.stubEnv("RAKAZO_BOARD_POSTGRES_URL", undefined);
      try {
        await expectRefusal(app, sample, "temporary_database_required");
      } finally {
        vi.unstubAllEnvs();
      }
      const production = {
        ...app,
        databaseUrl: "postgres://rakazo:rakazo@db.example.com:5432/rakazo",
      };
      await expectRefusal(production, sample, "temporary_database_required");
      await expectRefusal(
        { ...app, databaseUrl: at(app.databaseUrl, foreign) },
        sample,
        "temporary_database_required",
      );
      // The claimed copy and the owner URL agree; only the live connection tells them apart.
      vi.stubEnv("DATABASE_MIGRATION_URL", at(process.env.DATABASE_MIGRATION_URL!, otherCopy));
      try {
        await expectRefusal(
          { ...app, databaseUrl: at(app.databaseUrl, otherCopy) },
          sample,
          "temporary_database_required",
        );
      } finally {
        vi.unstubAllEnvs();
      }
      expect(await trialState(app)).toEqual(before);
    });

    it("refuses a runtime that is not the trial's Pi", async () => {
      const before = await trialState(app);
      const scripted = {
        ...app,
        handles: { ...app.handles, runtime: new ScriptedAgentRuntime() },
      };
      await expectRefusal(scripted, sample, "trial_required");
      expect(await trialState(app)).toEqual(before);
    });

    it("refuses real external egress", async () => {
      const before = await trialState(app);
      const external = { ...app, origin: "https://app.example.com" };
      const liveSandbox = {
        ...app,
        handles: { ...app.handles, sandbox: new FakeSandboxProvider() },
      };
      const liveConnectors = { ...app, handles: { ...app.handles, composio: undefined } };
      await expectRefusal(external, sample, "external_egress");
      await expectRefusal(liveSandbox, sample, "external_egress");
      await expectRefusal(liveConnectors, sample, "external_egress");
      expect(await trialState(app)).toEqual(before);
    });
  });
});
