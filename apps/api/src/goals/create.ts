import type { CreateGoalIntent, GoalCapability } from "@rakazo/contracts";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { createGoalDb, GoalSession, Prisma } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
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

interface ValidatedActivationDraft {
  readonly scope: GoalSession;
  readonly intent: CreateGoalIntent;
  readonly firstAt: Date;
  readonly grantRef: string;
}

interface FollowUpWake {
  readonly goalId: string;
  readonly timerId: string;
  readonly version: string;
  readonly scheduledFor: Date;
}

interface Activation {
  readonly goal: GoalView;
  readonly wake: FollowUpWake | null;
}

interface GoalActivationPorts {
  // The create port serializes by command id and validates normalized intent on replay.
  createIn(
    tx: Prisma.TransactionClient,
    scope: GoalSession,
    intent: CreateGoalIntent,
  ): Promise<
    | { readonly goal: GoalView; readonly created: true }
    | {
        readonly goal: GoalView;
        readonly created: false;
        readonly registration: {
          readonly firstAt: Date;
          readonly grantRef: string;
          // Only the original generation, if still armed and authorized for this session.
          readonly wake: FollowUpWake | null;
        };
      }
  >;
  recordGrantIn(
    tx: Prisma.TransactionClient,
    draft: ValidatedActivationDraft,
    goal: GoalView,
  ): Promise<void>;
  armInitialGoalIn(
    tx: Prisma.TransactionClient,
    timer: { goalId: string; timerId: string; zone: string },
    firstAt: Date,
  ): Promise<FollowUpWake>;
}

export function createActivateGoal(ports: GoalActivationPorts) {
  return async function activateGoalIn(
    tx: Prisma.TransactionClient,
    validatedDraft: ValidatedActivationDraft,
    enabledCapabilities: readonly GoalCapabilityKind[],
  ): Promise<Activation> {
    const { scope, intent, firstAt, grantRef } = validatedDraft;
    if (!isSignedIn(scope)) throw new ClientError("UNAUTHORIZED", "Sign in to create a goal");
    if (
      !enabledCapabilities.includes("read") ||
      intent.policySelection.outbound !== undefined ||
      BigInt(intent.budgetSelection.capMicros) !== 0n ||
      grantRef.trim() === ""
    ) {
      throw new ClientError("FORBIDDEN", "Goal activation is disabled", "goal_activation_disabled");
    }
    if (!Number.isFinite(firstAt.getTime())) {
      throw new ClientError("BAD_REQUEST", "The first scheduled time is invalid");
    }

    const result = await ports.createIn(tx, scope, intent);
    const { goal } = result;
    if (!result.created) {
      const { registration } = result;
      if (
        registration.grantRef !== grantRef ||
        registration.firstAt.getTime() !== firstAt.getTime()
      ) {
        throw new ClientError("CONFLICT", "This command already has a different activation");
      }
      return { goal, wake: registration.wake };
    }

    const timerId = goal.sources
      .filter((source) => source.routineId === null && source.enabled)
      .map((source) => source.sourceId)
      .sort()[0];
    if (timerId === undefined) {
      throw new ClientError("CONFLICT", "The first scheduled time needs a one-off goal source");
    }
    await ports.recordGrantIn(tx, validatedDraft, goal);
    const wake = await ports.armInitialGoalIn(
      tx,
      { goalId: goal.id, timerId, zone: intent.schedule.zone },
      firstAt,
    );
    return { goal, wake };
  };
}
