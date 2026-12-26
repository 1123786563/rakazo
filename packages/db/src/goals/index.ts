import type { CreateGoalIntent } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "../database/transaction-retry.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";
import type { ControlGoalCommand, ControlResult } from "./control.js";
import { controlGoalIn } from "./control.js";
import type { GoalView } from "./create.js";
import { createGoalIn } from "./create.js";
import type { GoalHistoryCursor, GoalHistoryPage } from "./history.js";
import { readGoalHistory } from "./history.js";
import type { GoalListFilter, GoalListPage } from "./list.js";
import { listGoals } from "./list.js";
import type { GoalRead } from "./read.js";
import { readGoal } from "./read.js";
import type { ReviseGoalCommand, ReviseResult } from "./revise.js";
import { reviseGoalIn } from "./revise.js";
import type { GoalSession } from "./scope.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasOnlyKeys(value: object, keys: readonly string[]): boolean {
  return Reflect.ownKeys(value).every((key) => typeof key === "string" && keys.includes(key));
}

function hasShape(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isPlainObject(value) && hasOnlyKeys(value, keys);
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function isRevision(value: unknown): boolean {
  return typeof value === "bigint" && value > 0n;
}

function checkSession(scope: unknown): GoalSession {
  if (
    !isPlainObject(scope) ||
    !Object.hasOwn(scope, "userId") ||
    !Object.hasOwn(scope, "spaceId")
  ) {
    throw new ClientError("UNAUTHORIZED", "A goal call needs a signed-in member.");
  }
  const { userId, spaceId } = scope;
  if (!isNonemptyString(userId) || !isNonemptyString(spaceId)) {
    throw new ClientError("UNAUTHORIZED", "A goal call needs a signed-in member.");
  }
  if (!hasOnlyKeys(scope, ["userId", "spaceId"])) {
    throw new ClientError("BAD_REQUEST", "A goal scope names only the member and the Space.");
  }
  return { userId, spaceId };
}

function isArrayOf(value: unknown, check: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && Array.from(value).every(check);
}

function isString(value: unknown): boolean {
  return typeof value === "string";
}

function checkCreate(input: unknown): void {
  const fields = [
    "commandId",
    "botId",
    "threadId",
    "instruction",
    "sourceSelections",
    "policySelection",
    "budgetSelection",
    "schedule",
  ];
  if (!hasShape(input, fields) || !fields.every((field) => Object.hasOwn(input, field))) {
    throw new ClientError("BAD_REQUEST", "Invalid goal creation input.");
  }
  const { policySelection, budgetSelection, schedule } = input;
  if (
    !isNonemptyString(input.commandId) ||
    !isNonemptyString(input.botId) ||
    !isNonemptyString(input.threadId) ||
    !isNonemptyString(input.instruction) ||
    !isArrayOf(input.sourceSelections, isString) ||
    !hasShape(policySelection, ["mode", "outbound"]) ||
    policySelection.mode !== "read" ||
    (policySelection.outbound !== undefined &&
      (!hasShape(policySelection.outbound, ["recipients"]) ||
        !isArrayOf(policySelection.outbound.recipients, isString))) ||
    !hasShape(budgetSelection, ["capMicros", "currency"]) ||
    !isString(budgetSelection.capMicros) ||
    !isString(budgetSelection.currency) ||
    !hasShape(schedule, ["zone", "at"]) ||
    !isString(schedule.zone) ||
    !isString(schedule.at)
  ) {
    throw new ClientError("BAD_REQUEST", "Invalid goal creation input.");
  }
}

function hasCommandFields(input: Record<string, unknown>): boolean {
  return (
    isNonemptyString(input.goalId) &&
    isNonemptyString(input.commandId) &&
    isRevision(input.expectedRevision)
  );
}

function isSourceSelection(value: unknown): boolean {
  return (
    typeof value === "string" ||
    (hasShape(value, ["ref", "mode", "connection"]) &&
      isString(value.ref) &&
      isString(value.mode) &&
      (value.connection === undefined || isString(value.connection)))
  );
}

function isRevisePatch(patch: unknown): boolean {
  if (!hasShape(patch, ["sourceSelections", "schedule", "display"])) return false;
  const { sourceSelections, schedule, display } = patch;
  return (
    (sourceSelections === undefined || isArrayOf(sourceSelections, isSourceSelection)) &&
    (schedule === undefined || schedule === null) &&
    (display === undefined ||
      (hasShape(display, ["title"]) &&
        (display.title === undefined || display.title === null || isString(display.title))))
  );
}

export function createGoalDb(prisma: PrismaClient): {
  readonly goals: {
    create(scope: GoalSession, input: CreateGoalIntent): Promise<GoalView>;
    get(scope: GoalSession, input: { goalId: string; knownRevision?: bigint }): Promise<GoalRead>;
    list(
      scope: GoalSession,
      input: { filter?: GoalListFilter; after?: string | null; limit: number },
    ): Promise<GoalListPage>;
    command(scope: GoalSession, input: ControlGoalCommand): Promise<ControlResult>;
    revise(scope: GoalSession, input: ReviseGoalCommand): Promise<ReviseResult>;
    history(
      scope: GoalSession,
      input: { goalId: string; after?: GoalHistoryCursor | null; limit: number },
    ): Promise<GoalHistoryPage>;
  };
} {
  function inTenant<T>(
    { spaceId, userId }: GoalSession,
    delegate: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return runAsTenant({ spaceId, userId }, () =>
      prisma.$transaction(async (tx) => {
        try {
          return await delegate(tx);
        } catch (error) {
          if (error instanceof IsolationError) {
            throw new ClientError("NOT_FOUND", "Goal not found.", "NOT_FOUND");
          }
          if (error instanceof TypeError) {
            throw new ClientError("BAD_REQUEST", error.message);
          }
          throw error;
        }
      }, THREAD_LOCK_TRANSACTION_OPTIONS),
    );
  }

  return {
    goals: {
      async create(scope, input) {
        const tenant = checkSession(scope);
        checkCreate(input);
        const encryption = contentEncryptionOf(prisma);
        if (!encryption) throw new Error("Goal creation needs content encryption.");
        return inTenant(tenant, (tx) => createGoalIn(tx, { ...tenant, encryption }, input));
      },
      async get(scope, input) {
        const tenant = checkSession(scope);
        if (
          !hasShape(input, ["goalId", "knownRevision"]) ||
          !isNonemptyString(input.goalId) ||
          (input.knownRevision !== undefined && !isRevision(input.knownRevision))
        ) {
          throw new ClientError("BAD_REQUEST", "Invalid goal read input.");
        }
        const { goalId, knownRevision } = input;
        return inTenant(tenant, (tx) => readGoal(tx, tenant, goalId, knownRevision));
      },
      async list(scope, input) {
        const tenant = checkSession(scope);
        if (!hasShape(input, ["filter", "after", "limit"])) {
          throw new ClientError("BAD_REQUEST", "Invalid goal list input.");
        }
        const { filter, after, limit } = input;
        if (filter !== undefined && filter !== "all") {
          throw new ClientError("BAD_REQUEST", "Unknown goal filter.", "invalid_filter");
        }
        if ((after != null && typeof after !== "string") || typeof limit !== "number") {
          throw new ClientError("BAD_REQUEST", "Invalid goal list input.");
        }
        return inTenant(tenant, (tx) =>
          listGoals(tx, tenant, filter ?? "all", after ?? null, limit),
        );
      },
      async command(scope, input) {
        const tenant = checkSession(scope);
        if (
          !hasShape(input, ["goalId", "commandId", "expectedRevision", "op"]) ||
          !hasCommandFields(input) ||
          (input.op !== "pause" && input.op !== "resume" && input.op !== "stop")
        ) {
          throw new ClientError("BAD_REQUEST", "Invalid goal command.");
        }
        const { goalId, commandId, expectedRevision, op } = input;
        return inTenant(tenant, (tx) =>
          controlGoalIn(tx, tenant, { goalId, commandId, expectedRevision, op }),
        );
      },
      async revise(scope, input) {
        const tenant = checkSession(scope);
        if (
          !hasShape(input, ["goalId", "commandId", "expectedRevision", "patch"]) ||
          !hasCommandFields(input) ||
          !isRevisePatch(input.patch)
        ) {
          throw new ClientError("BAD_REQUEST", "Invalid goal revision input.");
        }
        return inTenant(tenant, (tx) => reviseGoalIn(tx, tenant, input));
      },
      async history(scope, input) {
        const tenant = checkSession(scope);
        if (
          !hasShape(input, ["goalId", "after", "limit"]) ||
          !isNonemptyString(input.goalId) ||
          typeof input.limit !== "number"
        ) {
          throw new ClientError("BAD_REQUEST", "Invalid goal history input.");
        }
        const { goalId, after, limit } = input;
        if (
          after != null &&
          (!hasShape(after, ["revision", "commandKey"]) ||
            !isRevision(after.revision) ||
            !isNonemptyString(after.commandKey))
        ) {
          throw new ClientError("BAD_REQUEST", "Invalid goal history cursor.");
        }
        return inTenant(tenant, (tx) => readGoalHistory(tx, tenant, goalId, after ?? null, limit));
      },
    },
  };
}
