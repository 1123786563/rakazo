import type { CreateGoalIntent, GoalCapability } from "@rakazo/contracts";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { GoalSession } from "@rakazo/db";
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
