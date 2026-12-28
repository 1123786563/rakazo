import type { FollowUpWake } from "@rakazo/adapters";
import { createGoalActivation, createGoalReschedule } from "@rakazo/adapters";
import type { CreateGoalIntent, GoalCapability } from "@rakazo/contracts";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { GoalSession, Prisma, PrismaClient } from "@rakazo/db";
import {
  createGoalDb,
  IsolationError,
  runAsSystemInTransaction,
  runAsTenant,
  THREAD_LOCK_TRANSACTION_OPTIONS,
} from "@rakazo/db";
import { ZodError } from "zod";

/** The signed-in caller a create is performed for. Identity comes from here, never from the request. */
export interface CreateGoalCaller extends GoalSession {
  /** What the server lets this caller grant a goal. Nothing is open unless listed; omitted = none. */
  readonly capabilities?: readonly GoalCapability[];
}

/** The restricted transaction entry: creates once per command id in the caller's Space and returns
 * a restricted goal snapshot (whatever view the entry returns is handed back unchanged). */
export type CreateGoalPort<T> = (session: GoalSession, intent: CreateGoalIntent) => Promise<T>;

/** Whether a caller is a signed-in person in a Space. */
function isSignedIn(caller: CreateGoalCaller | null | undefined): caller is CreateGoalCaller {
  const has = (id: unknown) => typeof id === "string" && id !== "";
  return caller !== null && caller !== undefined && has(caller.userId) && has(caller.spaceId);
}

/**
 * Creates a goal for the signed-in caller from what they chose, or refuses the request as an
 * error the caller can act on. It starts nothing: no run, schedule or timer.
 */
export async function createGoalHandler<T>(
  signedIn: CreateGoalCaller | null | undefined,
  input: unknown,
  createPort: CreateGoalPort<T>,
): Promise<T> {
  if (!isSignedIn(signedIn)) throw new ClientError("UNAUTHORIZED", "Sign in to create a goal");

  let intent: CreateGoalIntent;
  try {
    intent = normalizeCreateGoal(input, signedIn.capabilities ?? []);
  } catch (error) {
    if (error instanceof ZodError) {
      throw new ClientError(
        "BAD_REQUEST",
        error.issues[0]?.message ?? "Invalid goal request",
        "BAD_REQUEST",
        { cause: error },
      );
    }
    throw error;
  }

  const scope: GoalSession = { userId: signedIn.userId, spaceId: signedIn.spaceId };
  try {
    return await createPort(scope, intent);
  } catch (error) {
    if (error instanceof IsolationError) {
      throw new ClientError("NOT_FOUND", error.message || "Resource not found", "NOT_FOUND", {
        cause: error,
      });
    }
    throw error;
  }
}

type GoalView = Awaited<ReturnType<ReturnType<typeof createGoalDb>["goals"]["create"]>>;
type GoalCapabilityKind = "read" | "paid" | "wait" | "outbound";

type OfflineActivationBudget = NonNullable<
  Parameters<ReturnType<typeof createGoalDb>["goals"]["createIn"]>[3]
>;

interface ValidatedActivationDraft {
  readonly scope: GoalSession;
  readonly intent: CreateGoalIntent;
  readonly firstAt: Date;
  readonly grantRef: string;
  readonly budget?: OfflineActivationBudget;
}

interface Activation {
  readonly goal: GoalView;
  readonly wake: FollowUpWake | null;
}

export function createActivateGoal(
  goals: Pick<ReturnType<typeof createGoalDb>["goals"], "createIn">,
  timers: Pick<ReturnType<typeof createGoalActivation>, "armInitialGoalIn">,
) {
  return async function activateGoalIn(
    tx: Prisma.TransactionClient,
    validatedDraft: ValidatedActivationDraft,
    enabledCapabilities: readonly GoalCapabilityKind[],
  ): Promise<Activation> {
    const { scope, intent, firstAt, grantRef, budget } = validatedDraft;
    if (!isSignedIn(scope)) throw new ClientError("UNAUTHORIZED", "Sign in to create a goal");
    if (
      !enabledCapabilities.includes("read") ||
      intent.policySelection.outbound !== undefined ||
      (BigInt(intent.budgetSelection.capMicros) !== 0n) !== (budget !== undefined) ||
      grantRef.trim() === ""
    ) {
      throw new ClientError("FORBIDDEN", "Goal activation is disabled", "goal_activation_disabled");
    }
    if (!Number.isFinite(firstAt.getTime())) {
      throw new ClientError("BAD_REQUEST", "The first scheduled time is invalid");
    }

    const goal = budget
      ? await goals.createIn(tx, scope, intent, budget)
      : await goals.createIn(tx, scope, intent);
    const authorizationRef = budget
      ? JSON.stringify([
          grantRef,
          budget.mode,
          budget.permitVersion.toString(),
          budget.payerRef,
          ...(budget.quoteSources
            ? [
                budget.quoteSources
                  .map(({ routineId, connectionId }) => [routineId, connectionId])
                  .sort(),
              ]
            : []),
        ])
      : grantRef;
    // The create entry holds the goal and its caller scope through commit.
    return runAsSystemInTransaction(tx, "activate a validated goal", async () => {
      const commandKey = `activate:${intent.commandId}`;
      const receipt = await tx.goalJournal.findUnique({
        where: { goalId_commandKey: { goalId: goal.id, commandKey } },
      });
      const registration = firstAt.toISOString();
      const timerSource = goal.sources
        .filter((source) => source.routineId === null && source.enabled)
        .sort((left, right) => left.sourceId.localeCompare(right.sourceId))[0];
      const timerId = timerSource?.sourceId;
      if (receipt) {
        if (receipt.subjectRef !== authorizationRef || receipt.reason !== registration) {
          throw new ClientError("CONFLICT", "This command already has a different activation");
        }
        const timer = timerId
          ? await tx.goalTimer.findUnique({
              where: { goalId_timerId: { goalId: goal.id, timerId } },
            })
          : null;
        const current = await tx.goal.findUniqueOrThrow({
          where: { id: goal.id },
          select: { grantEpoch: true },
        });
        const wake =
          timer?.state === "armed" &&
          timer.version === 1n &&
          timer.snapshotVersion === timer.version &&
          timer.bindingRef === timerSource?.bindingRef &&
          timer.sourceEpoch === timerSource?.epoch &&
          timer.grantEpoch === current.grantEpoch &&
          timer.dueAt.getTime() === firstAt.getTime() &&
          current.grantEpoch === 1n
            ? { goalId: goal.id, timerId: timer.timerId, version: "1", scheduledFor: timer.dueAt }
            : null;
        return { goal, wake };
      }
      if (
        goal.revision !== 1n ||
        goal.phase !== "idle" ||
        (timerId === undefined && !budget?.quoteSources)
      ) {
        throw new ClientError("CONFLICT", "The draft cannot be activated in its current state");
      }
      const creation = await tx.goalJournal.findUniqueOrThrow({
        where: { goalId_commandKey: { goalId: goal.id, commandKey: intent.commandId } },
        select: { inputHash: true },
      });
      await tx.goalJournal.create({
        data: {
          goalId: goal.id,
          commandKey,
          revision: goal.revision,
          inputHash: creation.inputHash,
          actorKind: "member",
          disposition: "applied",
          subjectRef: authorizationRef,
          reason: registration,
        },
      });
      if (timerId === undefined) return { goal, wake: null };
      const wake = await timers.armInitialGoalIn(
        tx,
        { goalId: goal.id, timerId, zone: intent.schedule.zone },
        firstAt,
      );
      return { goal, wake };
    });
  };
}

/** Trial authorization and the first instant come from the server, never the request. */
export interface TrialActivation {
  authorize(
    scope: GoalSession,
    intent: CreateGoalIntent,
  ): Promise<{
    grantRef: string;
    firstAt: Date;
    budget?: OfflineActivationBudget;
  } | null>;
  register(wake: FollowUpWake): void;
}

function registerWake(
  prisma: PrismaClient,
  timers: ReturnType<typeof createGoalActivation>,
  scope: GoalSession,
  wake: FollowUpWake,
) {
  return timers.registerGoalActivation(wake, async ({ goalId, timerId }) => {
    const [registration] = await prisma.$queryRaw<FollowUpWake[]>`
      SELECT t."goalId",t."timerId",t.version::text, t."dueAt" AT TIME ZONE 'UTC' AS "scheduledFor"
        FROM goal_timers t JOIN goal_sources s ON s."goalId"=t."goalId" AND s."sourceId"=t."timerId"
        JOIN goals g ON g.id=s."goalId"
       WHERE g.id=${goalId} AND t."timerId"=${timerId} AND g."spaceId"=${scope.spaceId}
         AND g."ownerId"=${scope.userId} AND g.phase='idle' AND t.state='armed' AND s.enabled
         AND t."grantEpoch"=g."grantEpoch" AND t."sourceEpoch"=s.epoch
         AND t."bindingRef"=s."bindingRef" AND t."snapshotVersion"=t.version
         AND (g."endsAt" IS NULL OR g."endsAt">(GREATEST(clock_timestamp(),t."dueAt") AT TIME ZONE 'UTC'))
    `;
    return registration;
  });
}

export function trialControlPort(
  prisma: PrismaClient,
  jobs: Parameters<typeof createGoalActivation>[0],
  activation: TrialActivation | undefined,
  refresh: () => Promise<void> = async () => {},
) {
  const timers = activation && createGoalActivation(jobs, activation);
  const schedule = createGoalReschedule(jobs, refresh);
  return createGoalDb(prisma, {
    async afterControlIn(tx, change, activeTimers) {
      // A trial activation owns its original appointment, including its pause/resume proof.
      const [activated] = await tx.$queryRaw<{ id: string }[]>`
        SELECT g.id FROM goals g JOIN goal_journal j
          ON j."goalId" = g.id AND j."commandKey" = 'activate:' || g."creationKey"
        WHERE g.id = ${change.goalId}`;
      if (activated) return timers?.afterControlIn(tx, change);
      await schedule.rescheduleIn(tx, change, activeTimers);
      return undefined;
    },
    async refreshAfterCommit(_change, registration) {
      if (registration && timers) {
        const { scope, wake } = registration;
        await runAsTenant(scope, () => registerWake(prisma, timers, scope, wake));
      }
      await schedule.refreshAfterCommit();
    },
  }).goals;
}

export function trialCreatePort(
  prisma: PrismaClient,
  jobs: Parameters<typeof createGoalActivation>[0],
  activation: TrialActivation | undefined,
): CreateGoalPort<GoalView> {
  const { goals } = createGoalDb(prisma);
  if (!activation) return goals.create;
  const timers = createGoalActivation(jobs, activation);
  const activate = createActivateGoal(goals, timers);
  return async (scope, intent) => {
    const grant = await activation.authorize(scope, intent);
    if (!grant) throw new ClientError("FORBIDDEN", "Goal activation is disabled");
    return runAsTenant(scope, async () => {
      const { goal, wake } = await prisma.$transaction(
        (tx) =>
          activate(
            tx,
            {
              scope,
              intent,
              firstAt: grant.firstAt,
              grantRef: grant.grantRef,
              budget: grant.budget,
            },
            ["read"],
          ),
        THREAD_LOCK_TRANSACTION_OPTIONS,
      );
      if (wake) await registerWake(prisma, timers, scope, wake);
      return goal;
    });
  };
}
