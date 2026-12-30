import assert from "node:assert/strict";
import { asSystem, createDb } from "@rakazo/db";
import { withClientApi } from "../cli/client-api.js";

type Scenario = "ordinary" | "pilot" | "missing-worker";
type Trial = {
  start: (scenario: Scenario, spaceId?: string) => Promise<void>;
  receipts: { scenario: Scenario; status: number; authorized: boolean }[];
  lists: { scenario: Scenario; status: number; canCreateDraft: boolean }[];
  goalCount: () => Promise<number>;
};

/** Restart the real API with the same data and different compatibility reports.
 * No activation, source grant or delivery provider is installed in this fixture. */
export async function withGoalTrial(dataDir: string, run: (trial: Trial) => Promise<void>) {
  await withClientApi(dataDir, "scripted", async (start, owner) => {
    const receipts: Trial["receipts"] = [];
    const lists: Trial["lists"] = [];
    await run({
      receipts,
      lists,
      async start(scenario, spaceId) {
        const version = { supported: [1] };
        const goalTrial =
          scenario === "ordinary"
            ? undefined
            : {
                spaceId: spaceId ?? "",
                required: 1,
                producers: [version],
                consumers: {
                  api: [version],
                  worker: scenario === "missing-worker" ? [] : [version],
                },
              };
        if (goalTrial) assert.ok(goalTrial.spaceId);
        await start(goalTrial, async (path, response) => {
          if (path === "/rpc/goals/list") {
            const result = (await response.clone().json()) as {
              json?: { canCreateDraft?: boolean };
            };
            lists.push({
              scenario,
              status: response.status,
              canCreateDraft: result.json?.canCreateDraft === true,
            });
          }
          if (path === "/rpc/goals/draftPermit") {
            const result = (await response.clone().json()) as { json?: unknown };
            receipts.push({ scenario, status: response.status, authorized: result.json !== null });
          }
        });
      },
      async goalCount() {
        const admin = createDb(owner);
        try {
          const rows = asSystem(admin.prisma, "verify the isolated goal trial");
          assert.equal(
            await rows.bot.count(),
            1,
            "The trial database must contain the signed-in user's bot",
          );
          return await rows.goal.count();
        } finally {
          await admin.prisma.$disconnect();
          await admin.pool.end();
        }
      },
    });
  });
}
