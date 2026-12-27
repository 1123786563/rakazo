import type { CreateGoalInput, CreateGoalIntent, GoalCapability } from "@rakazo/contracts";
import { normalizeCreateGoal } from "@rakazo/contracts";
import { ClientError } from "@rakazo/core";
import { deferred } from "@rakazo/core/test-async";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import type {
  CreateGoalConfirmation,
  CreateGoalDraft,
  CreateGoalGrants,
  CreateGoalOptions,
  CreateGoalPending,
  CreateGoalResult,
  CreateGoalScope,
  CreateGoalSession,
  CreateGoalSummarize,
  CreateGoalSummary,
  NativeGoalDraft,
} from "./CreateGoal";
import { CreateGoal } from "./CreateGoal";

// The session store imports react-native and expo-secure-store, which cannot load under Vitest; the
// account generation is all this module asks of it. E02's contract and the host confirmation run for
// real, and the E30 summary is the test's own stand-in. CreateGoal has no sender to call: it only
// returns the confirmed request or null, so nothing is sent and there is no network to mock.
const signedIn = vi.hoisted(() => {
  const state = { generation: 7 };
  return { state, current: () => state.generation };
});
vi.mock("../api/session", () => ({ currentSessionAccountGeneration: signedIn.current }));

const scope: CreateGoalScope = ["server1", "u1", "s1"];
const freshScope = (): CreateGoalScope => ["server1", "u1", "s1"];
const grants: CreateGoalGrants = {
  sources: ["p1", "p2", "p3", "p4"],
  capMicros: "100",
  currency: "USD",
  endsAt: "2026-02-01T00:00:00Z",
};
const schedule = { zone: "Asia/Shanghai", at: "09:00" };
const instruction = "Watch the three quotes";
const firstId = "451c1563-b4a7-4f4c-9ad5-a8b06c31144c";
const secondId = "0d9f4a62-1c3b-4e8d-9a70-5b2c8f1e6a31";

/** E02's wire shape for the fixture draft, as its own tests write it. */
const wire: CreateGoalInput = {
  commandId: firstId,
  botId: "b1",
  threadId: "t1",
  instruction,
  sourceSelections: ["p1", "p2", "p3"],
  policySelection: { mode: "read" },
  budgetSelection: { capMicros: "10", currency: "USD" },
  schedule,
};

/** The request E02's real contract gives for the fixture draft confirmed as one command. */
function confirmedAs(
  commandId: string,
  changes: Partial<CreateGoalInput> = {},
  capabilities: readonly GoalCapability[] = [],
): CreateGoalIntent {
  return normalizeCreateGoal({ ...wire, commandId, ...changes }, capabilities);
}

/** The frozen scope the person confirms for the fixture draft under the default summary stand-in. */
const frozenScope: CreateGoalConfirmation = {
  commandId: firstId,
  sources: ["p1", "p2", "p3"],
  capMicros: "10",
  currency: "USD",
  audience: ["self"],
  endsAt: "2026-02-01T00:00:00Z",
};

/** The draft as the native pickers hold it, with the host's system confirmation. */
function nativeDraft(
  confirm: NativeGoalDraft["confirm"],
  changes: Partial<CreateGoalDraft> = {},
): NativeGoalDraft {
  return {
    botId: "b1",
    threadId: "t1",
    instruction,
    sources: ["p1", "p2", "p3"],
    capMicros: "10",
    audience: ["self"],
    schedule: { zone: "Asia/Shanghai", at: "09:00" },
    confirm,
    ...changes,
  };
}

/** The live session as the host reads it; copies keep one test's writes out of another. */
function liveSession(
  summarize: CreateGoalSummarize,
  changes: Partial<CreateGoalSession> = {},
): CreateGoalSession {
  return {
    scope: freshScope(),
    account: 7,
    grants: { ...grants, sources: [...grants.sources] },
    summarize,
    ...changes,
  };
}

/** The session as a host may hold it: one object whose fields it edits in place. */
type EditableSession = { -readonly [K in keyof CreateGoalSession]: CreateGoalSession[K] };

/** What the summary stand-in does instead of the default: answer with an override or refuse. */
type SummaryScript = {
  override?: CreateGoalSummary;
  refuse?: ClientError;
};

/**
 * Records summary calls and builds the
 * default confirmation from the selection's sources and audience as sorted sets and the grant's
 * currency and deadline; the identity is that confirmation as JSON.
 */
function summaryStandIn(script: SummaryScript = {}) {
  const answers: CreateGoalSummary[] = [];
  const summarize = vi.fn<CreateGoalSummarize>((selection, received) => {
    if (script.refuse) throw script.refuse;
    if (script.override) {
      answers.push(script.override);
      return script.override;
    }
    const confirmation: CreateGoalConfirmation = {
      ...(selection.commandId === undefined ? {} : { commandId: selection.commandId }),
      sources: [...new Set(selection.sources)].sort(),
      capMicros: selection.capMicros,
      currency: received.currency,
      audience: [...new Set(selection.audience)].sort(),
      endsAt: received.endsAt,
    };
    const summary: CreateGoalSummary = { confirmation, identity: JSON.stringify(confirmation) };
    answers.push(summary);
    return summary;
  });
  return { summarize, answers };
}

/** A command-number stub that hands out the fixture UUIDs in order and fails loudly when asked for more. */
function commandIds(...ids: string[]) {
  const queue = [...ids];
  return vi.fn(() => {
    const next = queue.shift();
    if (next === undefined) throw new Error("the command-number stub ran out of UUIDs");
    return next;
  });
}

/** A confirmed request; a test that expects one fails loudly when the call returns null instead. */
function confirmed(result: CreateGoalResult | null): CreateGoalResult {
  if (result === null) throw new Error("expected a confirmed request, got null");
  return result;
}

/** One confirmation the test holds open: `asked` reports the question, `step` waits for `answer`. */
function held<T>() {
  const asked = deferred<void>();
  const answer = deferred<T>();
  return {
    asked: asked.promise,
    answer: answer.resolve,
    step: () => {
      asked.resolve();
      return answer.promise;
    },
  };
}

/**
 * Waits for the system confirmation to be shown while `run` is still open. A call that ends before
 * it asks settles here with that outcome instead of leaving the test waiting.
 */
function untilShown(asked: Promise<void>, run: Promise<unknown>): Promise<void> {
  return Promise.race([asked, run]).then(() => undefined);
}

/** The plain data the caller handed in; functions are not data and drop out. */
const snapshot = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown;

describe("CreateGoal", () => {
  beforeEach(() => {
    signedIn.state.generation = 7;
  });

  it("shows the system confirmation once with the frozen scope the summary returned", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);

    await CreateGoal(nativeDraft(confirm), live, { newCommandId: commandIds(firstId) });

    const shown = summary.answers[0]?.confirmation;
    expect(shown).toEqual(frozenScope);
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm).toHaveBeenCalledWith(shown);
    expect(summary.summarize).toHaveBeenNthCalledWith(
      1,
      { commandId: firstId, sources: ["p1", "p2", "p3"], capMicros: "10", audience: ["self"] },
      grants,
    );
  });

  it("returns the confirmed request, the shown summary and the scope as a frozen result", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);

    const result = confirmed(
      await CreateGoal(nativeDraft(confirm), live, { newCommandId: commandIds(firstId) }),
    );

    expect(result).toEqual({
      scope,
      intent: confirmedAs(firstId),
      summary: summary.answers[0],
      replay: false,
    });
    expect(result.summary).toBe(summary.answers[0]);
    expect(Object.isFrozen(result)).toBe(true);
    // The result owns its scope: a host that later edits its session cannot move a confirmed command.
    expect(result.scope).not.toBe(live.scope);
    expect(Object.isFrozen(result.scope)).toBe(true);
  });

  it("leaves the caller's draft, session and options unchanged", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const draft = nativeDraft(confirm);
    const live = liveSession(summary.summarize);
    const options: CreateGoalOptions = { newCommandId: commandIds(firstId), pending: null };
    const before = snapshot({ draft, live, options });

    confirmed(await CreateGoal(draft, live, options));

    expect(snapshot({ draft, live, options })).toEqual(before);
  });

  it("gives each confirmation a fresh UUID the contract accepts when no generator is injected", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);
    const draft = nativeDraft(confirm);

    const first = confirmed(await CreateGoal(draft, live));
    const second = confirmed(await CreateGoal(draft, live));

    expect(first.intent.commandId).not.toBe(second.intent.commandId);
    // E02's contract accepts only a UUID as the command number, so a request it gives back proves it.
    expect(first.intent).toEqual(confirmedAs(first.intent.commandId));
    expect(second.intent).toEqual(confirmedAs(second.intent.commandId));
  });

  it("sends to an external recipient only when the outbound capability is granted", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize, {
      grants: { ...grants, capabilities: ["outbound"] },
    });
    const draft = nativeDraft(confirm, { audience: ["self", "u2"] });

    const result = confirmed(await CreateGoal(draft, live, { newCommandId: commandIds(firstId) }));

    expect(result.intent.policySelection).toEqual({
      mode: "read",
      outbound: { recipients: ["u2"] },
    });
    expect(result.intent).toEqual(
      confirmedAs(
        firstId,
        { policySelection: { mode: "read", outbound: { recipients: ["u2"] } } },
        ["outbound"],
      ),
    );
  });

  it("replays a pending command without showing the confirmation or generating another number", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);
    const newCommandId = commandIds(firstId);
    const draft = nativeDraft(confirm);

    // A confirmed result is what the host hands back as the pending command.
    const pending: CreateGoalPending = confirmed(await CreateGoal(draft, live, { newCommandId }));
    const replay = confirmed(await CreateGoal(draft, live, { pending, newCommandId }));

    expect(replay).toEqual({
      scope,
      intent: pending.intent,
      summary: pending.summary,
      replay: true,
    });
    // The replay result owns its scope too, so the pending marker's tuple cannot move it.
    expect(replay.scope).not.toBe(pending.scope);
    expect(Object.isFrozen(replay.scope)).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it.each<{
    change: string;
    changeDraft: Partial<CreateGoalDraft>;
    liveGrants: CreateGoalGrants;
    changeWire: Partial<CreateGoalInput>;
  }>([
    {
      change: "the budget cap rises",
      changeDraft: { capMicros: "20" },
      liveGrants: grants,
      changeWire: { budgetSelection: { capMicros: "20", currency: "USD" } },
    },
    {
      change: "a source is replaced",
      changeDraft: { sources: ["p1", "p2", "p4"] },
      liveGrants: grants,
      changeWire: { sourceSelections: ["p1", "p2", "p4"] },
    },
    {
      change: "an external recipient is added",
      changeDraft: { audience: ["self", "u2"] },
      liveGrants: { ...grants, capabilities: ["outbound"] },
      changeWire: { policySelection: { mode: "read", outbound: { recipients: ["u2"] } } },
    },
  ])(
    "asks again with a new command number when $change under a pending command",
    async ({ changeDraft, liveGrants, changeWire }) => {
      const summary = summaryStandIn();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
      const live = liveSession(summary.summarize, { grants: liveGrants });
      const newCommandId = commandIds(firstId, secondId);

      const pending = confirmed(await CreateGoal(nativeDraft(confirm), live, { newCommandId }));
      const result = confirmed(
        await CreateGoal(nativeDraft(confirm, changeDraft), live, { pending, newCommandId }),
      );

      expect(result.replay).toBe(false);
      expect(result.intent).toEqual(
        confirmedAs(secondId, changeWire, liveGrants.capabilities ?? []),
      );
      expect(result.intent).not.toEqual(pending.intent);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1]?.[0]?.commandId).toBe(secondId);
      expect(newCommandId).toHaveBeenCalledTimes(2);
    },
  );

  it("treats reordered or repeated sources as the same confirmation and replays the pending command", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);
    const newCommandId = commandIds(firstId);

    const pending = confirmed(await CreateGoal(nativeDraft(confirm), live, { newCommandId }));
    // E30's summary compares sources as a set, so order and repeats leave the confirmation equal.
    const reordered = nativeDraft(confirm, { sources: ["p3", "p1", "p2", "p1"] });
    const result = confirmed(await CreateGoal(reordered, live, { pending, newCommandId }));

    expect(result).toEqual({
      scope,
      intent: pending.intent,
      summary: pending.summary,
      replay: true,
    });
    expect(result.intent.sourceSelections).toEqual(["p1", "p2", "p3"]);
    expect(confirm).toHaveBeenCalledOnce();
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it("sends the sources the summary confirmed, in its order, not the draft's", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);
    const draft = nativeDraft(confirm, { sources: ["p3", "p1", "p2", "p1"] });

    const result = confirmed(await CreateGoal(draft, live, { newCommandId: commandIds(firstId) }));

    expect(result.intent).toEqual(confirmedAs(firstId));
  });

  it.each<{
    change: string;
    changeDraft: Partial<CreateGoalDraft>;
    changeWire: Partial<CreateGoalInput>;
  }>([
    {
      change: "the instruction",
      changeDraft: { instruction: "Watch the four quotes" },
      changeWire: { instruction: "Watch the four quotes" },
    },
    {
      change: "the scheduled time",
      changeDraft: { schedule: { zone: "Asia/Shanghai", at: "10:00" } },
      changeWire: { schedule: { zone: "Asia/Shanghai", at: "10:00" } },
    },
    {
      change: "the schedule's time zone",
      changeDraft: { schedule: { zone: "UTC", at: "09:00" } },
      changeWire: { schedule: { zone: "UTC", at: "09:00" } },
    },
  ])(
    "asks again with a new command number when $change changes under a pending command",
    async ({ changeDraft, changeWire }) => {
      const summary = summaryStandIn();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
      const live = liveSession(summary.summarize);
      const newCommandId = commandIds(firstId, secondId);

      // The summary does not see the instruction or schedule, so the replay check sees the same
      // identity and only the confirmed request voids the pending command.
      const pending = confirmed(await CreateGoal(nativeDraft(confirm), live, { newCommandId }));
      const result = confirmed(
        await CreateGoal(nativeDraft(confirm, changeDraft), live, { pending, newCommandId }),
      );

      expect(result.replay).toBe(false);
      expect(result.intent).toEqual(confirmedAs(secondId, changeWire));
      expect(result.intent.commandId).toBe(secondId);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(newCommandId).toHaveBeenCalledTimes(2);
    },
  );

  it.each<{ part: string; elsewhere: CreateGoalScope }>([
    { part: "server", elsewhere: ["server2", "u1", "s1"] },
    { part: "login", elsewhere: ["server1", "u2", "s1"] },
    { part: "Space", elsewhere: ["server1", "u1", "s2"] },
  ])(
    "never replays a pending command from another $part and binds the result to the live scope",
    async ({ elsewhere }) => {
      const summary = summaryStandIn();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
      const draft = nativeDraft(confirm);
      const newCommandId = commandIds(firstId, secondId);
      let live = liveSession(summary.summarize, { scope: elsewhere });

      const pending = confirmed(await CreateGoal(draft, () => live, { newCommandId }));
      expect(pending.scope).toEqual(elsewhere);

      live = liveSession(summary.summarize, { scope });
      const result = confirmed(await CreateGoal(draft, () => live, { pending, newCommandId }));

      expect(result.replay).toBe(false);
      expect(result.scope).toEqual(scope);
      expect(result.intent).toEqual(confirmedAs(secondId));
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(newCommandId).toHaveBeenCalledTimes(2);
    },
  );

  // Every cancel and switch below resolves to null rather than throwing. Nothing is sent because
  // CreateGoal has no sender to call; it only returns the confirmed request or null.
  it.each<{ ending: string; reply: NativeGoalDraft["confirm"] }>([
    { ending: "in false", reply: async () => false },
    // A system gesture can dismiss a confirmation with no answer at all; only an explicit true confirms.
    {
      ending: "with no answer",
      reply: (async () => undefined) as unknown as NativeGoalDraft["confirm"],
    },
  ])("returns null and does nothing more when the confirmation ends $ending", async ({ reply }) => {
    const summary = summaryStandIn();
    const draft = nativeDraft(reply);
    const live = liveSession(summary.summarize);
    const readDraft = vi.fn(() => draft);
    const readSession = vi.fn(() => live);
    const newCommandId = commandIds(firstId);

    const result = await CreateGoal(readDraft, readSession, { newCommandId });

    expect(result).toBeNull();
    expect(readDraft).toHaveBeenCalledOnce();
    expect(readSession).toHaveBeenCalledOnce();
    expect(summary.summarize).toHaveBeenCalledOnce();
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it.each<{ change: string; changeDraft: Partial<CreateGoalDraft> }>([
    { change: "the budget cap", changeDraft: { capMicros: "20" } },
    // E30's summary does not see the instruction, so only the confirmed request shows this change.
    { change: "the instruction", changeDraft: { instruction: "Watch the four quotes" } },
  ])(
    "returns null when $change changes in the draft while the confirmation is open",
    async ({ changeDraft }) => {
      const summary = summaryStandIn();
      const answer = held<boolean>();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(answer.step);
      const live = liveSession(summary.summarize);
      const newCommandId = commandIds(firstId);
      let current = nativeDraft(confirm);
      const readDraft = vi.fn(() => current);

      const run = CreateGoal(readDraft, live, { newCommandId });
      await untilShown(answer.asked, run);
      current = nativeDraft(confirm, changeDraft);
      answer.answer(true);

      expect(await run).toBeNull();
      expect(readDraft).toHaveBeenCalledTimes(2);
      expect(confirm).toHaveBeenCalledOnce();
      expect(newCommandId).toHaveBeenCalledOnce();
    },
  );

  it("returns null when another account signs in while the confirmation is open", async () => {
    const summary = summaryStandIn();
    const answer = held<boolean>();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(answer.step);
    const live = liveSession(summary.summarize);
    const newCommandId = commandIds(firstId);

    const run = CreateGoal(nativeDraft(confirm), live, { newCommandId });
    await untilShown(answer.asked, run);
    signedIn.state.generation = 8;
    answer.answer(true);

    expect(await run).toBeNull();
    expect(confirm).toHaveBeenCalledOnce();
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it.each<{ part: string; elsewhere: CreateGoalScope }>([
    { part: "server", elsewhere: ["server2", "u1", "s1"] },
    { part: "login", elsewhere: ["server1", "u2", "s1"] },
    { part: "Space", elsewhere: ["server1", "u1", "s2"] },
  ])(
    "returns null when the live $part changes while the confirmation is open",
    async ({ elsewhere }) => {
      const summary = summaryStandIn();
      const answer = held<boolean>();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(answer.step);
      const newCommandId = commandIds(firstId);
      let live = liveSession(summary.summarize);

      const run = CreateGoal(nativeDraft(confirm), () => live, { newCommandId });
      await untilShown(answer.asked, run);
      live = liveSession(summary.summarize, { scope: elsewhere });
      answer.answer(true);

      expect(await run).toBeNull();
      expect(confirm).toHaveBeenCalledOnce();
      expect(newCommandId).toHaveBeenCalledOnce();
    },
  );

  it.each<{ part: string; edit: (session: EditableSession) => void }>([
    {
      part: "Space",
      edit: (session) => {
        session.scope = ["server1", "u1", "s2"];
      },
    },
    {
      part: "account",
      edit: (session) => {
        signedIn.state.generation = 9;
        session.account = 9;
      },
    },
  ])(
    "returns null when the host edits its one session object in place while the confirmation is open (the $part)",
    async ({ edit }) => {
      const summary = summaryStandIn();
      const answer = held<boolean>();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(answer.step);
      const newCommandId = commandIds(firstId);
      // One object for the whole call: reading the session again gives the edited fields.
      const session: EditableSession = { ...liveSession(summary.summarize) };

      const run = CreateGoal(nativeDraft(confirm), () => session, { newCommandId });
      await untilShown(answer.asked, run);
      edit(session);
      answer.answer(true);

      expect(await run).toBeNull();
      expect(confirm).toHaveBeenCalledOnce();
      expect(newCommandId).toHaveBeenCalledOnce();
    },
  );

  it.each(["session", "draft"] as const)(
    "returns null when the %s is gone after the person confirmed",
    async (gone) => {
      const summary = summaryStandIn();
      const answer = held<boolean>();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(answer.step);
      const newCommandId = commandIds(firstId);
      let currentDraft: NativeGoalDraft | null = nativeDraft(confirm);
      let currentSession: CreateGoalSession | null = liveSession(summary.summarize);

      const run = CreateGoal(
        () => currentDraft,
        () => currentSession,
        { newCommandId },
      );
      await untilShown(answer.asked, run);
      if (gone === "session") currentSession = null;
      else currentDraft = null;
      answer.answer(true);

      expect(await run).toBeNull();
      expect(confirm).toHaveBeenCalledOnce();
      expect(newCommandId).toHaveBeenCalledOnce();
    },
  );

  it("returns null and asks nothing when another account is signed in before the call", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);
    const newCommandId = commandIds(firstId);
    signedIn.state.generation = 8;

    expect(await CreateGoal(nativeDraft(confirm), live, { newCommandId })).toBeNull();
    expect(summary.summarize).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("returns null and asks nothing when another account is signed in before a pending command could replay", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);
    const newCommandId = commandIds(firstId);
    const pending: CreateGoalPending = confirmed(
      await CreateGoal(nativeDraft(confirm), live, { newCommandId }),
    );
    const asked = summary.summarize.mock.calls.length;
    // The same server, login and Space after signing in again, but another account.
    signedIn.state.generation = 8;

    expect(await CreateGoal(nativeDraft(confirm), () => live, { pending })).toBeNull();
    expect(summary.summarize).toHaveBeenCalledTimes(asked);
    expect(confirm).toHaveBeenCalledOnce();
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it("returns null and asks nothing when there is no draft", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);
    const newCommandId = commandIds(firstId);

    expect(await CreateGoal(null, live, { newCommandId })).toBeNull();
    expect(await CreateGoal(() => null, live, { newCommandId })).toBeNull();
    expect(summary.summarize).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("returns null and asks nothing when there is no session", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const draft = nativeDraft(confirm);
    const newCommandId = commandIds(firstId);

    expect(await CreateGoal(draft, null, { newCommandId })).toBeNull();
    expect(await CreateGoal(draft, () => null, { newCommandId })).toBeNull();
    expect(summary.summarize).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(newCommandId).not.toHaveBeenCalled();
  });

  it("rejects with ZodError before showing the confirmation when an external recipient lacks outbound", async () => {
    // E30's real summary refuses this selection before the contract sees it. The stand-in hands the
    // outbound scope over anyway, so what refuses here is the contract's own capability check.
    const summary = summaryStandIn({
      override: {
        confirmation: { ...frozenScope, audience: ["self", "u2"] },
        identity: "create:outbound-without-grant",
      },
    });
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);

    await expect(
      CreateGoal(nativeDraft(confirm), live, { newCommandId: commandIds(firstId) }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(confirm).not.toHaveBeenCalled();
  });

  it("propagates the summary's refusal with its kind and code before showing the confirmation", async () => {
    const refusal = new ClientError(
      "FORBIDDEN",
      "A selected source is not authorized for this goal.",
      "CREATE_SOURCE_NOT_GRANTED",
    );
    const summary = summaryStandIn({ refuse: refusal });
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const live = liveSession(summary.summarize);

    const failure = await CreateGoal(nativeDraft(confirm), live, {
      newCommandId: commandIds(firstId),
    }).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(ClientError);
    expect(failure).toMatchObject({ kind: "FORBIDDEN", code: "CREATE_SOURCE_NOT_GRANTED" });
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each<{ problem: string; changeDraft: Partial<CreateGoalDraft> }>([
    { problem: "a blank instruction", changeDraft: { instruction: "   " } },
    {
      problem: "an unknown time zone",
      changeDraft: { schedule: { zone: "Mars/Olympus", at: "09:00" } },
    },
  ])(
    "rejects with ZodError before showing the confirmation for $problem",
    async ({ changeDraft }) => {
      const summary = summaryStandIn();
      const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
      const live = liveSession(summary.summarize);

      await expect(
        CreateGoal(nativeDraft(confirm, changeDraft), live, {
          newCommandId: commandIds(firstId),
        }),
      ).rejects.toBeInstanceOf(ZodError);
      expect(confirm).not.toHaveBeenCalled();
    },
  );

  it("returns null when the server deadline changes while the confirmation is open", async () => {
    const summary = summaryStandIn();
    const answer = held<boolean>();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(answer.step);
    const newCommandId = commandIds(firstId);
    let live = liveSession(summary.summarize);

    const run = CreateGoal(nativeDraft(confirm), () => live, { newCommandId });
    await untilShown(answer.asked, run);
    // Same server, login and Space, but the grant's deadline moved: a different confirmation.
    live = liveSession(summary.summarize, {
      grants: { ...grants, endsAt: "2026-03-01T00:00:00Z" },
    });
    answer.answer(true);

    expect(await run).toBeNull();
    expect(confirm).toHaveBeenCalledOnce();
    expect(newCommandId).toHaveBeenCalledOnce();
  });

  it("lets the summary's refusal propagate when a source is withdrawn while the confirmation is open", async () => {
    const answer = held<boolean>();
    const script: SummaryScript = {};
    const summary = summaryStandIn(script);
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(answer.step);
    const newCommandId = commandIds(firstId);
    let live = liveSession(summary.summarize);

    const run = CreateGoal(nativeDraft(confirm), () => live, { newCommandId });
    await untilShown(answer.asked, run);
    // The grant loses p3 while the confirmation is open; the live summary refuses the withdrawn source.
    live = liveSession(summary.summarize, { grants: { ...grants, sources: ["p1", "p2"] } });
    script.refuse = new ClientError(
      "FORBIDDEN",
      "A selected source is not authorized for this goal.",
      "CREATE_SOURCE_NOT_GRANTED",
    );
    answer.answer(true);

    const failure = await run.then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ClientError);
    expect(failure).toMatchObject({ kind: "FORBIDDEN", code: "CREATE_SOURCE_NOT_GRANTED" });
  });

  it("still returns the confirmed request when the session and draft are read again as equal copies", async () => {
    const summary = summaryStandIn();
    const confirm = vi.fn<NativeGoalDraft["confirm"]>(async () => true);
    const newCommandId = commandIds(firstId);
    // A host re-reading its state after the foreground hands over fresh objects with the same values.
    const readDraft = vi.fn(() => nativeDraft(confirm));
    const readSession = vi.fn(() => liveSession(summary.summarize));

    const result = confirmed(await CreateGoal(readDraft, readSession, { newCommandId }));

    expect(readDraft).toHaveBeenCalledTimes(2);
    expect(readSession).toHaveBeenCalledTimes(2);
    expect(result.scope).toEqual(scope);
    expect(result.intent).toEqual(confirmedAs(firstId));
    expect(result.replay).toBe(false);
  });
});

it("uses the shared summary to bind a private draft retry to its grant deadline", async () => {
  signedIn.state.generation = 7;
  const session = { scope, account: 7, grants: { ...grants, capMicros: "0" } };
  const confirm = vi.fn(async () => true);
  const draft = nativeDraft(confirm, { capMicros: "0" });
  const first = await CreateGoal(draft, session, { newCommandId: () => firstId });
  expect(first?.intent.commandId).toBe(firstId);
  const retry = await CreateGoal(draft, session, { pending: first });
  expect(retry?.replay).toBe(true);
  expect(confirm).toHaveBeenCalledTimes(1);
  session.grants.endsAt = "2026-02-02T00:00:00Z";
  const next = await CreateGoal(draft, session, { pending: first, newCommandId: () => secondId });
  expect(next?.intent.commandId).toBe(secondId);
  expect(confirm).toHaveBeenCalledTimes(2);
});

it("binds a permit version across confirmation and replay even if the scope stays unchanged", async () => {
  signedIn.state.generation = 7;
  const session = { scope, account: 7, grants: { ...grants, capMicros: "0", version: "2" } };
  const draft = nativeDraft(async () => true, { capMicros: "0" });
  const first = await CreateGoal(draft, session, { newCommandId: () => firstId });
  expect(first?.draftPermitVersion).toBe("2");
  session.grants.version = "3";
  const next = await CreateGoal(draft, session, { pending: first, newCommandId: () => secondId });
  expect(next?.intent.commandId).toBe(secondId);
  expect(next?.draftPermitVersion).toBe("3");
  const revoked = await CreateGoal(
    {
      ...draft,
      confirm: async () => {
        session.grants.version = "4";
        return true;
      },
    },
    session,
    { newCommandId: () => firstId },
  );
  expect(revoked).toBeNull();
});
