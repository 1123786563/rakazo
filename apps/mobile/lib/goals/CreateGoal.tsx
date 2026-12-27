import type {
  CreateGoalConfirmation,
  CreateGoalGrants,
  CreateGoalSelection,
  CreateGoalSummary,
} from "@rakazo/core/goal-create-summary";
import { summarizeCreateIntent } from "@rakazo/core/goal-create-summary";

export type {
  CreateGoalConfirmation,
  CreateGoalGrants,
  CreateGoalSummary,
} from "@rakazo/core/goal-create-summary";

import type { CreateGoalInput, CreateGoalIntent } from "@rakazo/contracts";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { newClientId } from "@rakazo/core";
import { currentSessionAccountGeneration } from "../api/session";

/** Server, login and Space acting now: who a confirmed command belongs to. */
export type CreateGoalScope = readonly [server: string, login: string, space: string];

export type CreateGoalSummarize = typeof summarizeCreateIntent;

/** The goal as the native pickers hold it. */
export type CreateGoalDraft = {
  readonly botId: string;
  readonly threadId: string;
  readonly instruction: string;
  readonly sources: readonly string[];
  readonly capMicros: string;
  readonly audience: readonly string[];
  readonly schedule: CreateGoalInput["schedule"];
};

/** The draft and the system confirmation the host supplies for it. */
export type NativeGoalDraft = CreateGoalDraft & {
  /** Shows the frozen scope in a system confirmation; true only when the user confirms it. */
  readonly confirm: (confirmation: CreateGoalConfirmation) => Promise<boolean>;
};

/** Who is acting, what the server granted, and how the confirmed scope is summarised. */
export type CreateGoalSession = {
  readonly scope: CreateGoalScope;
  /** The account generation (currentSessionAccountGeneration) the grants were read under. */
  readonly account: number;
  readonly grants: CreateGoalGrants & { readonly version?: string };
  readonly summarize?: CreateGoalSummarize;
};

/** A confirmed create that still has no receipt: the same request keeps its command number. */
export type CreateGoalPending = {
  readonly scope: CreateGoalScope;
  readonly intent: CreateGoalIntent;
  readonly summary: CreateGoalSummary;
  readonly draftPermitVersion?: string;
};

export type CreateGoalResult = CreateGoalPending & {
  /** True when nothing new was confirmed: the pending command came back as it was. */
  readonly replay: boolean;
};

export type CreateGoalOptions = {
  /** The result of an earlier confirmation that still waits for its receipt. */
  readonly pending?: CreateGoalPending | null;
  /** Fresh command number for a new confirmation; newClientId unless the host injects one. */
  readonly newCommandId?: () => string;
};

function readDraft(
  source: NativeGoalDraft | null | (() => NativeGoalDraft | null),
): NativeGoalDraft | null {
  return typeof source === "function" ? source() : source;
}

function readSession(
  source: CreateGoalSession | null | (() => CreateGoalSession | null),
): CreateGoalSession | null {
  return typeof source === "function" ? source() : source;
}

/** The session while it still belongs to the signed-in account. */
function live(
  source: CreateGoalSession | null | (() => CreateGoalSession | null),
): CreateGoalSession | null {
  const current = readSession(source);
  return current !== null && current.account === currentSessionAccountGeneration() ? current : null;
}

function sameScope(a: CreateGoalScope, b: CreateGoalScope): boolean {
  return a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
}

/** A scope of this call's own, so a host that edits its session object in place cannot move it. */
function frozenScope(scope: CreateGoalScope): CreateGoalScope {
  return Object.freeze([scope[0], scope[1], scope[2]] as const);
}

function selection(draft: CreateGoalDraft, commandId: string): CreateGoalSelection {
  return {
    commandId,
    sources: draft.sources,
    capMicros: draft.capMicros,
    audience: draft.audience,
  };
}

function toRequest(
  draft: CreateGoalDraft,
  confirmation: CreateGoalConfirmation,
  grants: CreateGoalGrants,
  commandId: string,
): CreateGoalIntent {
  const recipients = confirmation.audience.filter((id) => id !== "self");
  const input: CreateGoalInput = {
    commandId,
    botId: draft.botId,
    threadId: draft.threadId,
    instruction: draft.instruction,
    sourceSelections: [...confirmation.sources],
    policySelection:
      recipients.length > 0 ? { mode: "read", outbound: { recipients } } : { mode: "read" },
    budgetSelection: { capMicros: confirmation.capMicros, currency: confirmation.currency },
    schedule: draft.schedule,
  };
  return normalizeCreateGoal(input, grants.capabilities ?? []);
}

function sameRequest(a: CreateGoalIntent, b: CreateGoalIntent): boolean {
  return (
    a.botId === b.botId &&
    a.threadId === b.threadId &&
    a.instruction === b.instruction &&
    a.schedule.zone === b.schedule.zone &&
    a.schedule.at === b.schedule.at
  );
}

/**
 * Asks the person to confirm the scope of one goal and returns the confirmed request, or null
 * when nothing may be sent. The live session and draft are read again after the confirmation, so
 * an account switch, a revoked grant or a changed draft voids what was shown.
 */
export async function CreateGoal(
  nativeDraft: NativeGoalDraft | null | (() => NativeGoalDraft | null),
  session: CreateGoalSession | null | (() => CreateGoalSession | null),
  options?: CreateGoalOptions,
): Promise<CreateGoalResult | null> {
  const s0 = live(session);
  if (!s0) return null;
  const d0 = readDraft(nativeDraft);
  if (!d0) return null;
  // A host may keep one session object and edit it in place: remember what this call started under.
  const scope0 = frozenScope(s0.scope);
  const account0 = s0.account;
  const { version: draftPermitVersion, ...grants } = s0.grants;
  const permit = draftPermitVersion === undefined ? {} : { draftPermitVersion };

  const pending = options?.pending ?? null;
  if (
    pending !== null &&
    (pending.draftPermitVersion === undefined) === (draftPermitVersion === undefined) &&
    sameScope(pending.scope, s0.scope)
  ) {
    // A pending command that still matches what the person would confirm keeps its number.
    const kept = (s0.summarize ?? summarizeCreateIntent)(
      selection(d0, pending.intent.commandId),
      grants,
    );
    const candidate = toRequest(d0, kept.confirmation, s0.grants, pending.intent.commandId);
    if (kept.identity === pending.summary.identity && sameRequest(candidate, pending.intent)) {
      return Object.freeze({
        scope: frozenScope(pending.scope),
        intent: pending.intent,
        summary: pending.summary,
        ...(pending.draftPermitVersion === undefined
          ? {}
          : { draftPermitVersion: pending.draftPermitVersion }),
        replay: true,
      });
    }
  }

  const commandId = (options?.newCommandId ?? newClientId)();
  const shown = (s0.summarize ?? summarizeCreateIntent)(selection(d0, commandId), grants);
  const intent = toRequest(d0, shown.confirmation, s0.grants, commandId);
  if ((await d0.confirm(shown.confirmation)) !== true) return null;

  const s1 = live(session);
  const d1 = readDraft(nativeDraft);
  if (!s1 || !d1 || s1.account !== account0 || !sameScope(s1.scope, scope0)) return null;
  const { version, ...currentGrants } = s1.grants;
  if (version !== draftPermitVersion) return null;
  const now = (s1.summarize ?? summarizeCreateIntent)(selection(d1, commandId), currentGrants);
  const after = toRequest(d1, now.confirmation, s1.grants, commandId);
  // The scope or the draft ceased to match what the person confirmed: it is void.
  if (now.identity !== shown.identity || !sameRequest(after, intent)) return null;
  return Object.freeze({
    scope: frozenScope(s1.scope),
    intent,
    summary: shown,
    ...permit,
    replay: false,
  });
}
