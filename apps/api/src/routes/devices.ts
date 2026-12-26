import { createHash } from "node:crypto";
import { deviceInvocationExpiryJobKey } from "@rakazo/adapter-kit";
import {
  claimDeviceWork,
  hashUserDeviceToken,
  pairedPhone,
  phoneState,
  setPhoneGrant,
  submitDeviceResult,
} from "@rakazo/adapters";
import { DeviceActionId, DeviceActions, PAIRED_DEVICE_KIND } from "@rakazo/contracts";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";
import { IsolationError, JsonObject, requireGoalScope, runAsSystem } from "@rakazo/db";
import type { RouterContext } from "./context.js";

type ResultSession = {
  actor: { userId: string; spaceId: string };
  sessionId?: string;
  deviceToken: string;
  deps: {
    prisma: RouterContext["deps"]["prisma"];
    jobs: Pick<RouterContext["deps"]["jobs"], "cancelIn">;
    events: Pick<RouterContext["deps"]["events"], "publishSpaceChange">;
  };
};

type DeviceProof = { invocationId: string; result: unknown };

/** The invocation ID names the server's claimed work and the device supplies its answer. */
export async function recordDeviceResult(
  session: ResultSession,
  deviceId: string,
  actionId: string,
  generation: bigint,
  proof: DeviceProof,
): Promise<"recorded" | "stale"> {
  const { actor, sessionId, deviceToken, deps } = session;
  if (!sessionId) return "stale";
  // A phone's report names its invocation and result only; it carries no grant or scope.
  if (
    !proof ||
    typeof proof.invocationId !== "string" ||
    Object.keys(proof).some((key) => key !== "invocationId" && key !== "result")
  )
    return "stale";
  const outcome = await runAsSystem("record a paired phone's goal receipt", () =>
    deps.prisma.$transaction(async (tx) => {
      const [binding] = await tx.$queryRaw<{ goalId: string }[]>`
        SELECT a."goalId" FROM goal_actions a
        JOIN device_invocations i ON i."effectId" = a."effectId"
        JOIN goals g ON g.id = a."goalId"
        WHERE i.id = ${proof.invocationId} AND a."actionId" = ${actionId}
          AND i."deviceId" = ${deviceId} AND i."userId" = ${actor.userId}
          AND g."ownerId" = ${actor.userId} AND g."spaceId" = ${actor.spaceId}
      `;
      if (!binding) return null;
      let scope: Awaited<ReturnType<typeof requireGoalScope>>;
      try {
        scope = await requireGoalScope(tx, actor, binding.goalId);
      } catch (error) {
        if (error instanceof IsolationError) return null;
        throw error;
      }
      const [goal] = await tx.$queryRaw<
        { phase: string; generation: bigint; grantEpoch: bigint }[]
      >`SELECT phase, generation, "grantEpoch" FROM goals
        WHERE id = ${binding.goalId} AND "ownerId" = ${actor.userId}
          AND "spaceId" = ${actor.spaceId} AND "membershipId" = ${scope.memberId}
          AND "threadId" = ${scope.threadId} AND "botId" = ${scope.botId} FOR UPDATE`;
      if (!goal) return null;
      const [action] = await tx.$queryRaw<
        {
          effectId: string;
          runId: string;
          state: string;
          batchState: string;
          grantEpoch: bigint;
          requestHash: string;
        }[]
      >`
        SELECT a."effectId", b."runId", a.state, b.state AS "batchState",
               a."grantEpoch", a."requestHash"
        FROM goal_actions a
        JOIN goal_batches b ON b."goalId" = a."goalId" AND b."batchId" = a."batchId"
        WHERE a."goalId" = ${binding.goalId} AND a."actionId" = ${actionId}
          AND a."effectId" IS NOT NULL AND b."runId" IS NOT NULL
          AND a.attempt > 0 AND a."receiptRef" IS NULL AND b.generation = ${generation}
        FOR UPDATE OF a FOR SHARE OF b
      `;
      if (!action) return null;
      const historical = goal.phase === "stopped";
      if (historical) {
        if (generation > goal.generation || !["sending", "uncertain"].includes(action.state))
          return null;
      } else if (
        !["running", "waiting_resource"].includes(goal.phase) ||
        goal.generation !== generation ||
        action.grantEpoch !== goal.grantEpoch ||
        action.batchState !== "open" ||
        action.state !== "sending"
      ) {
        return null;
      }

      const [invocation] = await tx.$queryRaw<
        { action: string; actionVersion: number; phase: string }[]
      >`
        SELECT i.action, i."actionVersion", i.phase
        FROM device_invocations i
        JOIN user_devices d ON d.id = i."deviceId" AND d."userId" = i."userId"
        JOIN "session" s ON s.id = d."sessionId" AND s."userId" = d."userId"
        WHERE i.id = ${proof.invocationId} AND i."effectId" = ${action.effectId}
          AND i."runId" = ${action.runId} AND i."spaceId" = ${actor.spaceId}
          AND i."deviceId" = ${deviceId} AND i."userId" = ${actor.userId}
          AND i.result IS NULL AND d."revokedAt" IS NULL
          AND d.kind = ${PAIRED_DEVICE_KIND.mobile} AND s.id = ${sessionId}
          AND d."tokenHash" = ${hashUserDeviceToken(deviceToken)}
        FOR UPDATE OF i FOR SHARE OF d, s
      `;
      if (
        !invocation ||
        (invocation.phase !== "claimed" && !(historical && invocation.phase === "uncertain"))
      ) {
        return null;
      }
      const kind = DeviceActionId.safeParse(invocation.action);
      if (!kind.success || invocation.actionVersion !== DeviceActions[kind.data].version)
        return null;
      const result = DeviceActions[kind.data].result.safeParse(proof.result);
      if (!result.success) return null;

      const [effect] = await tx.$queryRaw<{ status: string; request: unknown }[]>`
        SELECT status, request FROM external_effects
        WHERE id = ${action.effectId} AND "runId" = ${action.runId}
          AND "spaceId" = ${actor.spaceId} FOR UPDATE
      `;
      if (!effect || effect.status === "intended") return null;
      const request = JsonObject.safeParse(effect.request);
      if (!request.success) return null;
      // Use D13's shared digest once its entry point is available on this branch.
      const digest = createHash("sha256").update(stableJsonValue(request.data)).digest("hex");
      if (digest !== action.requestHash) return null;
      if (!historical) {
        if (effect.status !== "executing") return null;
        const [grant] = await tx.$queryRaw<{ action: string }[]>`
          SELECT action FROM device_grants
          WHERE "deviceId" = ${deviceId} AND action = ${kind.data} FOR SHARE
        `;
        if (!grant) return null;
      }
      const [live] = await tx.$queryRaw<{ valid: boolean }[]>`
        SELECT s."expiresAt" > clock.now AND (${historical} OR i.deadline > clock.now) AS valid
        FROM "session" s
        JOIN device_invocations i ON i.id = ${proof.invocationId}
        CROSS JOIN (SELECT clock_timestamp() AT TIME ZONE 'UTC' AS now) clock
        WHERE s.id = ${sessionId}
      `;
      if (!live?.valid) return null;

      const success = result.data.status === "ok";
      await tx.deviceInvocation.update({
        where: { id: proof.invocationId },
        data: {
          phase: historical ? invocation.phase : success ? "succeeded" : "failed",
          result: result.data,
        },
      });
      await tx.goalAction.update({
        where: { goalId_actionId: { goalId: binding.goalId, actionId } },
        data: {
          receiptRef: proof.invocationId,
          ...(historical ? {} : { state: success ? "confirmed" : "failed" }),
        },
      });
      if (!historical) {
        const settled = await tx.externalEffect.updateMany({
          where: { id: action.effectId, status: "executing" },
          data: { status: "completed", result: result.data },
        });
        if (settled.count !== 1) return null;
        await deps.jobs.cancelIn(tx, deviceInvocationExpiryJobKey(proof.invocationId));
      }
      return { historical };
    }),
  );
  if (!outcome) return "stale";
  if (!outcome.historical) {
    await deps.events.publishSpaceChange?.(`device-invocation:${proof.invocationId}`, "deviceWork");
  }
  return "recorded";
}

/** A paired phone proves itself with its credential, under the sign-in that paired it. */
export function devicesRoutes(ctx: RouterContext) {
  const { deps, authed } = ctx;
  const phone = (context: { actor: { userId: string }; sessionId?: string }, token: string) =>
    pairedPhone(deps.prisma, token, {
      userId: context.actor.userId,
      sessionId: context.sessionId,
    });
  return {
    devices: {
      phone: authed.devices.phone.handler(async ({ context, input }) =>
        phoneState(deps.prisma, await phone(context, input.deviceToken)),
      ),
      grant: authed.devices.grant.handler(async ({ context, input }) =>
        setPhoneGrant(
          deps.prisma,
          await phone(context, input.deviceToken),
          input.action,
          input.granted,
        ),
      ),
      claim: authed.devices.claim.handler(async ({ context, input }) => {
        const paired = await phone(context, input.deviceToken);
        return { work: paired ? await claimDeviceWork(deps.prisma, paired) : [] };
      }),
      result: authed.devices.result.handler(async ({ context, input }) => {
        const paired = await phone(context, input.deviceToken);
        if (!paired) return { accepted: false };
        const [work] = await runAsSystem(
          "find the goal of a paired phone invocation",
          () =>
            deps.prisma.$queryRaw<
              { goalId: string | null; actionId: string | null; generation: bigint | null }[]
            >`
              SELECT COALESCE(a."goalId", b."goalId") AS "goalId", a."actionId", b.generation
              FROM device_invocations i
              JOIN external_effects e ON e.id = i."effectId"
              LEFT JOIN goal_batches b ON b."runId" = e."runId"
              LEFT JOIN goal_actions a ON a."effectId" = i."effectId"
              WHERE i.id = ${input.invocationId} AND i."deviceId" = ${paired.id}
                AND i."userId" = ${paired.userId} AND i."runId" = e."runId"
            `,
        );
        if (!work) return { accepted: false };
        if (!work.goalId) {
          return {
            accepted: await submitDeviceResult(deps, paired, input.invocationId, input.result),
          };
        }
        if (work.actionId === null || work.generation === null) return { accepted: false };
        const status = await recordDeviceResult(
          { ...context, deviceToken: input.deviceToken, deps },
          paired.id,
          work.actionId,
          work.generation,
          { invocationId: input.invocationId, result: input.result },
        );
        return { accepted: status === "recorded" };
      }),
    },
  };
}
