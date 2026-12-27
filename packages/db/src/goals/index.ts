import type { CreateGoalIntent } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import type { Prisma, PrismaClient } from "../database/client.js";
import { currentDbContext, runAsTenant } from "../database/row-security.js";
import { IsolationError } from "../database/scope.js";
import { THREAD_LOCK_TRANSACTION_OPTIONS } from "../database/transaction-retry.js";
import { contentEncryptionOf } from "../encryption/content-encryption.js";
import type { ControlGoalCommand, ControlResult } from "./control.js";
import { controlGoalIn } from "./control.js";
import type {
  DraftPermit,
  DraftPermitSelection,
  GoalView,
  OfflineActivationBudget,
} from "./create.js";
import { createGoalIn, readDraftPermitIn } from "./create.js";
import type { GoalHistoryCursor, GoalHistoryPage } from "./history.js";
import { readGoalHistory } from "./history.js";
import type { RecordedDecision } from "./journal.js";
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

/** A timer still armed after a goal control change. */
export interface GoalTimerWake {
  readonly goalId: string;
  readonly timerId: string;
  /** The zone the timer's due time was written in. */
  readonly zone: string;
  /** The timer's armed version as a decimal string. */
  readonly version: string;
  readonly scheduledFor: Date;
}

export type AppliedGoalChange =
  | {
      readonly kind: "command";
      readonly goalId: string;
      readonly commandId: string;
      readonly op: "pause" | "resume" | "stop";
      readonly receipt: RecordedDecision;
      readonly wake?: ControlResult["wake"];
      readonly review?: ControlResult["review"];
    }
  | {
      readonly kind: "revise";
      readonly goalId: string;
      readonly commandId: string;
      readonly revision: bigint;
      readonly changedSources: readonly string[];
    };

/** Server-bound continuation for first-applied goal changes. */
export interface GoalControlContinuation<T> {
  /** Runs before commit with the remaining armed timers, nearest due first. */
  afterControlIn(
    tx: Prisma.TransactionClient,
    change: AppliedGoalChange,
    activeTimers: readonly GoalTimerWake[],
  ): Promise<T>;
  /** Runs after a successful commit. An error reaches the caller after the change is durable. */
  refreshAfterCommit?(change: AppliedGoalChange, continued: T): Promise<void>;
}

async function mapGoalErrors<T>(delegate: () => Promise<T>): Promise<T> {
  try {
    return await delegate();
  } catch (error) {
    if (error instanceof IsolationError) {
      throw new ClientError("NOT_FOUND", "Goal not found.", "NOT_FOUND");
    }
    if (error instanceof TypeError) {
      throw new ClientError("BAD_REQUEST", error.message);
    }
    throw error;
  }
}

export type { DraftPermit, DraftPermitSelection } from "./create.js";

type GoalDb<C> = {
  readonly goals: {
    create(scope: GoalSession, input: CreateGoalIntent): Promise<GoalView>;
    /** Creates a goal in the caller's member tenant transaction. */
    createIn(
      tx: Prisma.TransactionClient,
      scope: GoalSession,
      input: CreateGoalIntent,
      activationBudget?: OfflineActivationBudget,
    ): Promise<GoalView>;
    get(scope: GoalSession, input: { goalId: string; knownRevision?: bigint }): Promise<GoalRead>;
    list(
      scope: GoalSession,
      input: { filter?: GoalListFilter; after?: string | null; limit: number },
    ): Promise<GoalListPage>;
    command(
      scope: GoalSession,
      input: ControlGoalCommand,
    ): Promise<ControlResult & { readonly continued?: C }>;
    revise(
      scope: GoalSession,
      input: ReviseGoalCommand,
    ): Promise<ReviseResult & { readonly continued?: C }>;
    history(
      scope: GoalSession,
      input: { goalId: string; after?: GoalHistoryCursor | null; limit: number },
    ): Promise<GoalHistoryPage>;
  };
};

type DraftPermitDb = {
  readonly goals: {
    readDraftPermit(
      scope: GoalSession,
      selection: DraftPermitSelection,
    ): Promise<DraftPermit | null>;
    createPermittedDraft(
      scope: GoalSession,
      input: CreateGoalIntent,
      permitVersion: string,
    ): Promise<GoalView>;
  };
};

export function createGoalDb(
  prisma: PrismaClient,
  continuation: undefined,
  purpose: "draft-permit",
): DraftPermitDb;
export function createGoalDb<C = never>(
  prisma: PrismaClient,
  continuation?: GoalControlContinuation<C>,
): GoalDb<C>;
export function createGoalDb<C = never>(
  prisma: PrismaClient,
  continuation?: GoalControlContinuation<C>,
  purpose?: "draft-permit",
): GoalDb<C> | DraftPermitDb {
  function inTenant<T>(
    { spaceId, userId }: GoalSession,
    delegate: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return runAsTenant({ spaceId, userId }, () =>
      prisma.$transaction(
        (tx) => mapGoalErrors(() => delegate(tx)),
        THREAD_LOCK_TRANSACTION_OPTIONS,
      ),
    );
  }

  function creationContext(scope: GoalSession, input: CreateGoalIntent) {
    const tenant = checkSession(scope);
    checkCreate(input);
    const encryption = contentEncryptionOf(prisma);
    if (!encryption) throw new Error("Goal creation needs content encryption.");
    return { ...tenant, encryption };
  }

  if (purpose === "draft-permit") {
    return {
      goals: {
        async readDraftPermit(scope, selection) {
          const tenant = checkSession(scope);
          if (
            !hasShape(selection, ["threadId", "botId"]) ||
            !isNonemptyString(selection.threadId) ||
            !isNonemptyString(selection.botId)
          )
            throw new IsolationError();
          return inTenant(tenant, (tx) => readDraftPermitIn(tx, tenant, selection));
        },
        async createPermittedDraft(scope, input, permitVersion) {
          const context = creationContext(scope, input);
          if (
            typeof permitVersion !== "string" ||
            !/^[1-9][0-9]{0,18}$/.test(permitVersion) ||
            BigInt(permitVersion) > 9223372036854775807n
          )
            throw new IsolationError();
          return inTenant(context, (tx) => createGoalIn(tx, context, input, BigInt(permitVersion)));
        },
      },
    };
  }

  async function applyControl<T extends object>(
    tenant: GoalSession,
    apply: (tx: Prisma.TransactionClient) => Promise<T>,
    appliedChange: (result: T) => AppliedGoalChange | undefined,
  ): Promise<T & { readonly continued?: C }> {
    const { result, applied } = await inTenant(tenant, async (tx) => {
      const result = await apply(tx);
      if (!continuation) return { result };
      const change = appliedChange(result);
      if (!change) return { result };

      const timers = await tx.goalTimer.findMany({
        where: { goalId: change.goalId, state: "armed" },
        orderBy: [{ dueAt: "asc" }, { timerId: "asc" }],
        select: { goalId: true, timerId: true, zone: true, version: true, dueAt: true },
      });
      const activeTimers = timers.map(({ dueAt, version, ...timer }) => ({
        ...timer,
        version: String(version),
        scheduledFor: dueAt,
      }));
      const continued = await continuation.afterControlIn(tx, change, activeTimers);
      return { result, applied: { change, continued } };
    });
    if (!applied) return result;
    await continuation?.refreshAfterCommit?.(applied.change, applied.continued);
    return { ...result, continued: applied.continued };
  }

  return {
    goals: {
      async create(scope, input) {
        const context = creationContext(scope, input);
        return inTenant(context, (tx) => createGoalIn(tx, context, input));
      },
      async createIn(tx, scope, input, activationBudget) {
        const context = creationContext(scope, input);
        return mapGoalErrors(() => {
          const caller = currentDbContext();
          if (
            caller?.kind !== "tenant" ||
            caller.spaceId !== context.spaceId ||
            caller.userId !== context.userId
          ) {
            throw new IsolationError();
          }
          return createGoalIn(tx, context, input, undefined, activationBudget);
        });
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
        return inTenant(tenant, (tx) =>
          readGoal(tx, tenant, goalId, knownRevision, contentEncryptionOf(prisma)),
        );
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
          listGoals(tx, tenant, filter ?? "all", after ?? null, limit, contentEncryptionOf(prisma)),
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
        return applyControl(
          tenant,
          (tx) => controlGoalIn(tx, tenant, { goalId, commandId, expectedRevision, op }),
          (result) =>
            result.receipt.code === "applied"
              ? { kind: "command", goalId, commandId, op, ...result }
              : undefined,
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
        const { goalId, commandId } = input;
        return applyControl(
          tenant,
          (tx) => reviseGoalIn(tx, tenant, input),
          ({ code, revision, changedSources }) =>
            code === "applied"
              ? { kind: "revise", goalId, commandId, revision, changedSources }
              : undefined,
        );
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
