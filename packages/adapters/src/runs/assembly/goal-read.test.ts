import { createHash } from "node:crypto";
import type { GoalActionScope } from "@rakazo/core";
import { describe, expect, it } from "vitest";
import type {
  ReadOnlyClaim,
  ReadOnlyContext,
  ReadOnlyDraftRef,
  ReadOnlyGoalResult,
  ReadOnlyPrevious,
  ReadOnlyReceipt,
  ReadOnlyUsage,
  ReadOnlyWaitReason,
} from "./goal-read.js";
import {
  executeReadOnlyGoal,
  READ_ONLY_CAPABILITY,
  readOnlyPreviousFromDraft,
} from "./goal-read.js";
import type { ReadOnlyGoalRuntime, ReadOnlyQuoteSelection } from "./run-assembly.js";
import {
  assembleReadOnlyGoal,
  assembleReadOnlyGoalQuote,
  assembleRunTurn,
} from "./run-assembly.js";

const MAX_VERSION = 9223372036854775807n;
const GOAL_ID = "g1";
const ZERO_USAGE: ReadOnlyUsage = { modelCalls: 0, outboundSends: 0 };
const EMPTY_SCOPE: GoalActionScope = { goal: [], member: [], connection: [], tool: [] };
const READ_SCOPE: GoalActionScope = {
  goal: [READ_ONLY_CAPABILITY],
  member: [READ_ONLY_CAPABILITY],
  connection: [READ_ONLY_CAPABILITY],
  tool: [READ_ONLY_CAPABILITY],
};

function digestFor(goalId: string, stepKey: string, quoteMicros: string): string {
  return createHash("sha256")
    .update(JSON.stringify([goalId, stepKey, quoteMicros]))
    .digest("hex");
}

function freshReference(goalId: string, stepKey: string, quoteMicros: string): ReadOnlyDraftRef {
  const digest = digestFor(goalId, stepKey, quoteMicros);
  return { artifactRef: `goal-draft:${digest}`, digest };
}

function previous(quoteMicros: string, stepKey = "p1@1"): ReadOnlyPrevious {
  return { stepKey, quoteMicros };
}

function proofFor(snapshot: ReadOnlyPrevious, goalId = GOAL_ID): ReadOnlyReceipt {
  const { stepKey, quoteMicros } = snapshot;
  return { stepKey, ...freshReference(goalId, stepKey, quoteMicros) };
}

function waitsWith(reason: ReadOnlyWaitReason): ReadOnlyGoalResult {
  return { kind: "wait", reason, usage: ZERO_USAGE };
}

function baseClaim(overrides: Partial<ReadOnlyClaim> = {}): ReadOnlyClaim {
  return { goalId: GOAL_ID, batchId: "b1", runId: "r1", generation: 1n, ...overrides };
}

function baseContext(overrides: Partial<ReadOnlyContext> = {}): ReadOnlyContext {
  const { previous: snapshot = previous("140") } = overrides;
  return {
    account: { userId: "u1", spaceId: "s1" },
    goal: { ownerId: "u1", spaceId: "s1", threadId: "t1", botId: "bot1" },
    chat: { id: "t1", spaceId: "s1", memberUserId: "u1", memberBotId: "bot1" },
    generation: 1n,
    scope: READ_SCOPE,
    capabilities: { model: false, writeTools: false },
    source: { stepKey: "p1@2", quoteMicros: "150" },
    previous: snapshot,
    receipts: snapshot ? [proofFor(snapshot)] : [],
    ...overrides,
  };
}

function expectInvalid(claim: unknown, context: unknown): void {
  expect(() => executeReadOnlyGoal(claim as ReadOnlyClaim, context as ReadOnlyContext)).toThrow(
    TypeError,
  );
}

describe("read-only assembly", () => {
  const hold = {
    run: { id: "r1", trigger: "goal", userId: "u1", spaceId: "s1", threadId: "t1", botId: "bot1" },
    lease: { valid: true },
    workerId: "worker",
    fence: 1,
  };

  it("routes a held read-only goal before ordinary history and model setup, refusing a stale delegation", async () => {
    const settled: ReadOnlyGoalResult[] = [];
    const reader: ReadOnlyGoalRuntime = {
      spaceId: "s1",
      select: async () => ({
        claim: baseClaim(),
        seq: 2n,
        memberId: "m1",
        grantEpoch: 1n,
        checkpointVersion: 0n,
        context: baseContext({ generation: 2n }),
      }),
      async settle(attempt, result) {
        expect(attempt).toMatchObject({
          runId: "r1",
          workerId: "worker",
          fence: 1,
          attemptId: "a1",
        });
        settled.push(result);
      },
    };
    const held = {
      ...hold,
      lease: { ...hold.lease },
      runId: hold.run.id,
      attempt: { id: "a1" },
      deps: { readOnlyGoal: reader },
    } as unknown as Parameters<typeof assembleRunTurn>[1];
    expect(
      await assembleRunTurn({} as Parameters<typeof assembleRunTurn>[0], held),
    ).toBeUndefined();
    expect(settled).toEqual([waitsWith("stale_generation")]);
    const expired = { ...held, lease: { ...held.lease, valid: false } };
    await assembleRunTurn({} as Parameters<typeof assembleRunTurn>[0], expired);
    expect(settled).toHaveLength(1);
  });

  it("accepts only the canonical original draft bytes bound to the anchor", () => {
    const anchor = previous("140");
    const receipt = proofFor(anchor);
    const original = JSON.stringify([GOAL_ID, anchor.stepKey, anchor.quoteMicros]);
    expect(readOnlyPreviousFromDraft(GOAL_ID, receipt, original)).toEqual(anchor);
    for (const content of [
      ` ${original}`,
      JSON.stringify([GOAL_ID, anchor.stepKey, "150"]),
      JSON.stringify(["different-goal", anchor.stepKey, "140"]),
      JSON.stringify([GOAL_ID, "different-step", "140"]),
      JSON.stringify([GOAL_ID, anchor.stepKey, "0140"]),
      JSON.stringify([GOAL_ID, anchor.stepKey, "140", "extra"]),
      "{",
    ]) {
      expect(readOnlyPreviousFromDraft(GOAL_ID, receipt, content)).toBeUndefined();
    }
  });

  it("keeps an unproven or stale goal out of ordinary assembly", () => {
    expect(assembleReadOnlyGoal(hold, null)).toEqual(waitsWith("missing_checkpoint"));
    expect(assembleReadOnlyGoal({ ...hold, lease: { valid: false } }, null)).toEqual(
      waitsWith("stale_generation"),
    );
    expect(
      assembleReadOnlyGoal(hold, {
        claim: baseClaim({ runId: "foreign" }),
        context: baseContext(),
      }),
    ).toEqual(waitsWith("unauthorized"));
    expect(
      assembleReadOnlyGoal({ ...hold, run: { ...hold.run, trigger: "user" } }, null),
    ).toBeUndefined();
  });

  it("refuses an unproven quote or denied source before loading keys or opening a transaction", async () => {
    const database = new Proxy(
      {},
      {
        get() {
          throw new Error("Assembly reached the database without authorized evidence");
        },
      },
    ) as Parameters<typeof assembleReadOnlyGoalQuote>[0];
    const {
      scope,
      source: _quote,
      previous: _previous,
      receipts: _receipts,
      ...context
    } = baseContext();
    const selection: ReadOnlyQuoteSelection = {
      claim: baseClaim(),
      seq: 2n,
      context: { ...context, scope: { ...scope, connection: [] } },
    };
    expect(
      assembleReadOnlyGoal(hold, {
        claim: selection.claim,
        context: baseContext({ scope: selection.context.scope }),
      }),
    ).toEqual(waitsWith("unauthorized"));
    expect(await assembleReadOnlyGoalQuote(database, hold, selection)).toEqual(
      waitsWith("missing_checkpoint"),
    );
    expect(
      await assembleReadOnlyGoalQuote(database, { ...hold, lease: { valid: false } }, selection),
    ).toEqual(waitsWith("stale_generation"));
    expect(
      await assembleReadOnlyGoalQuote(
        database,
        { ...hold, run: { ...hold.run, trigger: "user" } },
        selection,
      ),
    ).toBeUndefined();
  });

  it("uses the held goal to make the deterministic decision with zero model and send usage", () => {
    const claim = baseClaim();
    const context = baseContext({ source: { stepKey: "p1@2", quoteMicros: "140" } });
    expect(assembleReadOnlyGoal(hold, { claim, context })).toEqual({
      kind: "unchanged",
      stepKey: "p1@2",
      quoteMicros: "140",
      usage: ZERO_USAGE,
    });
  });
});

describe("draft on a changed snapshot", () => {
  it("returns a fresh draft with a deterministic reference and zero usage", () => {
    const result: ReadOnlyGoalResult = executeReadOnlyGoal(baseClaim(), baseContext());
    expect(result).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: freshReference(GOAL_ID, "p1@2", "150"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("does not draft over an action that still needs reconciliation", () => {
    expect(executeReadOnlyGoal(baseClaim(), baseContext({ unresolvedAction: "a1" }))).toEqual(
      waitsWith("pending_action"),
    );
  });

  it("returns equal results for the same inputs on repeated calls", () => {
    const first = executeReadOnlyGoal(baseClaim(), baseContext());
    const second = executeReadOnlyGoal(baseClaim(), baseContext());
    expect(first).toEqual(second);
  });
});

describe("unchanged snapshot", () => {
  it("returns unchanged when the confirmed previous quote equals this quote", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "150" },
      previous: previous("150"),
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "unchanged",
      stepKey: "p1@2",
      quoteMicros: "150",
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });
});

describe("re-entry into a confirmed step", () => {
  it("reuses the stored reference when the confirmed digest matches", () => {
    const digest = digestFor(GOAL_ID, "p1@2", "150");
    const confirmed: ReadOnlyReceipt = { stepKey: "p1@2", artifactRef: "f-confirmed", digest };
    const context = baseContext({
      previous: previous("150"),
      receipts: [proofFor(previous("150")), confirmed],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: { artifactRef: "f-confirmed", digest },
      reused: true,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("waits with checkpoint_conflict when the confirmed digest differs", () => {
    const context = baseContext({
      receipts: [
        proofFor(previous("140")),
        { stepKey: "p1@2", artifactRef: "f-old", digest: "d-old" },
      ],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("checkpoint_conflict"));
  });

  it("uses the first matching receipt for the current step when several exist", () => {
    const digest = digestFor(GOAL_ID, "p1@2", "150");
    const context = baseContext({
      previous: null,
      receipts: [
        proofFor(previous("140")),
        { stepKey: "p1@2", artifactRef: "f-first", digest },
        { stepKey: "p1@2", artifactRef: "f-second", digest },
      ],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: { artifactRef: "f-first", digest },
      reused: true,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("reports a conflict from the first matching receipt even when a later one matches", () => {
    const digest = digestFor(GOAL_ID, "p1@2", "150");
    const context = baseContext({
      receipts: [
        proofFor(previous("140")),
        { stepKey: "p1@2", artifactRef: "f-conflict", digest: "d-other" },
        { stepKey: "p1@2", artifactRef: "f-match", digest },
      ],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("checkpoint_conflict"));
  });

  it("does not treat an unrelated receipt as confirmation for the current step", () => {
    const digest = digestFor(GOAL_ID, "p1@2", "150");
    const context = baseContext({
      previous: null,
      receipts: [{ stepKey: "p9@1", artifactRef: "f-unrelated", digest }],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: freshReference(GOAL_ID, "p1@2", "150"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });
});

describe("previous quote proof", () => {
  function nextRead(previousQuote: string, quoteMicros: string) {
    const claim = baseClaim();
    const first = executeReadOnlyGoal(
      claim,
      baseContext({ source: { stepKey: "q@18", quoteMicros: "140" }, previous: null }),
    );
    if (first.kind !== "draft") throw new Error("Expected a draft for q@18");
    return executeReadOnlyGoal(
      claim,
      baseContext({
        source: { stepKey: "q@19", quoteMicros },
        previous: previous(previousQuote, first.stepKey),
        receipts: [{ stepKey: first.stepKey, ...first.reference }],
      }),
    );
  }

  it.each(["150", "140"])(
    "waits on a conflicting previous quote when the current quote is %s",
    (quoteMicros) => {
      expect(nextRead("150", quoteMicros)).toEqual(waitsWith("checkpoint_conflict"));
    },
  );

  it("returns unchanged when the current quote matches the proven quote", () => {
    expect(nextRead("140", "140")).toEqual({
      kind: "unchanged",
      stepKey: "q@19",
      quoteMicros: "140",
      usage: ZERO_USAGE,
    });
  });

  it("drafts a new reference when the current quote differs from the proven quote", () => {
    expect(nextRead("140", "150")).toEqual({
      kind: "draft",
      stepKey: "q@19",
      reference: freshReference(GOAL_ID, "q@19", "150"),
      reused: false,
      usage: ZERO_USAGE,
    });
  });
});

describe("missing checkpoint proof", () => {
  it("waits with missing_checkpoint when previous is set and receipts are empty", () => {
    const context = baseContext({ receipts: [] });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("missing_checkpoint"));
  });

  it("waits with missing_checkpoint instead of unchanged when the equal quote lacks proof", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "150" },
      previous: previous("150"),
      receipts: [],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("missing_checkpoint"));
  });

  it("ignores a receipt for another step as proof for the previous step", () => {
    const context = baseContext({
      receipts: [{ stepKey: "p9@1", artifactRef: "f-x", digest: "d-x" }],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("missing_checkpoint"));
  });
});

describe("first read", () => {
  it("returns a fresh draft when previous is null and receipts are empty", () => {
    const context = baseContext({ previous: null, receipts: [] });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: freshReference(GOAL_ID, "p1@2", "150"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("accepts step keys and receipt tokens at their upper length bounds", () => {
    const stepKey = "x".repeat(256);
    const receipt: ReadOnlyReceipt = {
      stepKey: "p".repeat(256),
      artifactRef: "a".repeat(512),
      digest: "d".repeat(128),
    };
    const context = baseContext({
      previous: null,
      source: { stepKey, quoteMicros: "150" },
      receipts: [receipt],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey,
      reference: freshReference(GOAL_ID, stepKey, "150"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });
});

describe("authorization", () => {
  it("waits with stale_generation when claim and context generations differ", () => {
    const staleClaim = executeReadOnlyGoal(
      baseClaim({ generation: 2n }),
      baseContext({ generation: 1n }),
    );
    const staleContext = executeReadOnlyGoal(
      baseClaim({ generation: 1n }),
      baseContext({ generation: 2n }),
    );
    const expected: ReadOnlyGoalResult = waitsWith("stale_generation");
    expect(staleClaim).toEqual(expected);
    expect(staleContext).toEqual(expected);
  });

  const bindingMismatches: [string, (context: ReadOnlyContext) => ReadOnlyContext][] = [
    ["goal.ownerId", (context) => ({ ...context, goal: { ...context.goal, ownerId: "u2" } })],
    [
      "account.spaceId",
      (context) => ({ ...context, account: { ...context.account, spaceId: "s2" } }),
    ],
    ["chat.id", (context) => ({ ...context, chat: { ...context.chat, id: "t2" } })],
    ["chat.spaceId", (context) => ({ ...context, chat: { ...context.chat, spaceId: "s2" } })],
    [
      "chat.memberUserId",
      (context) => ({ ...context, chat: { ...context.chat, memberUserId: "u2" } }),
    ],
    [
      "chat.memberBotId",
      (context) => ({ ...context, chat: { ...context.chat, memberBotId: "bot2" } }),
    ],
  ];

  it.each(bindingMismatches)(
    "waits with unauthorized when the binding breaks on %s",
    (_label, breakBinding) => {
      expect(executeReadOnlyGoal(baseClaim(), breakBinding(baseContext()))).toEqual(
        waitsWith("unauthorized"),
      );
    },
  );

  const scopeRefusals: [string, GoalActionScope][] = [
    ["goal", { ...READ_SCOPE, goal: ["write"] }],
    ["member", { ...READ_SCOPE, member: ["write"] }],
    ["connection", { ...READ_SCOPE, connection: [] }],
    ["tool", { ...READ_SCOPE, tool: ["write"] }],
  ];

  it.each(scopeRefusals)(
    "waits with unauthorized when the %s scope set lacks read",
    (_label, scope) => {
      expect(executeReadOnlyGoal(baseClaim(), baseContext({ scope }))).toEqual(
        waitsWith("unauthorized"),
      );
    },
  );

  it.each([
    ["model", { model: true, writeTools: false }],
    ["writeTools", { model: false, writeTools: true }],
  ] as [string, ReadOnlyContext["capabilities"]][])(
    "waits with not_read_only when %s is enabled",
    (_label, capabilities) => {
      expect(executeReadOnlyGoal(baseClaim(), baseContext({ capabilities }))).toEqual(
        waitsWith("not_read_only"),
      );
    },
  );

  it("reports stale_generation before binding, scope and capability checks", () => {
    const context = baseContext({
      generation: 1n,
      chat: { id: "t2", spaceId: "s1", memberUserId: "u1", memberBotId: "bot1" },
      scope: EMPTY_SCOPE,
      capabilities: { model: true, writeTools: true },
    });
    expect(executeReadOnlyGoal(baseClaim({ generation: 2n }), context)).toEqual(
      waitsWith("stale_generation"),
    );
  });

  it("reports unauthorized for a binding mismatch even when the snapshot is unchanged", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "150" },
      previous: previous("150"),
      chat: { id: "t2", spaceId: "s1", memberUserId: "u1", memberBotId: "bot1" },
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("unauthorized"));
  });

  it("reports unauthorized for a missing capability even when the snapshot is unchanged", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "150" },
      previous: previous("150"),
      scope: { ...READ_SCOPE, tool: ["write"] },
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("unauthorized"));
  });

  it("reports unauthorized before not_read_only", () => {
    const context = baseContext({
      scope: { ...READ_SCOPE, tool: ["write"] },
      capabilities: { model: true, writeTools: true },
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("unauthorized"));
  });

  it("reports not_read_only even when the snapshot is unchanged", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "150" },
      previous: previous("150"),
      capabilities: { model: true, writeTools: false },
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual(waitsWith("not_read_only"));
  });
});

describe("business value comparison", () => {
  it("accepts zero and returns unchanged for equal zero quotes", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "0" },
      previous: previous("0"),
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "unchanged",
      stepKey: "p1@2",
      quoteMicros: "0",
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("accepts zero for a fresh draft", () => {
    const context = baseContext({
      previous: null,
      source: { stepKey: "p1@2", quoteMicros: "0" },
      receipts: [],
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: freshReference(GOAL_ID, "p1@2", "0"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("returns a draft when quotes differ at the int64 maximum", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "9223372036854775807" },
      previous: previous("9223372036854775806"),
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: freshReference(GOAL_ID, "p1@2", "9223372036854775807"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("returns unchanged when quotes are equal at the int64 maximum", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "9223372036854775807" },
      previous: previous("9223372036854775807"),
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "unchanged",
      stepKey: "p1@2",
      quoteMicros: "9223372036854775807",
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("compares quotes beyond 2^53 exactly instead of as JavaScript numbers", () => {
    const context = baseContext({
      source: { stepKey: "p1@2", quoteMicros: "9007199254740993" },
      previous: previous("9007199254740992"),
    });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: freshReference(GOAL_ID, "p1@2", "9007199254740993"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("derives a different digest and reference when the quote changes", () => {
    const context = baseContext({ source: { stepKey: "p1@2", quoteMicros: "151" } });
    const reference = freshReference(GOAL_ID, "p1@2", "151");
    expect(reference.digest).not.toBe(digestFor(GOAL_ID, "p1@2", "150"));
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference,
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("derives a different digest when the goal id changes", () => {
    const context = baseContext({ receipts: [proofFor(previous("140"), "g2")] });
    expect(executeReadOnlyGoal(baseClaim({ goalId: "g2" }), context)).toEqual({
      kind: "draft",
      stepKey: "p1@2",
      reference: freshReference("g2", "p1@2", "150"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });

  it("derives a different digest when the source step key changes", () => {
    const context = baseContext({ source: { stepKey: "p1@3", quoteMicros: "150" } });
    expect(executeReadOnlyGoal(baseClaim(), context)).toEqual({
      kind: "draft",
      stepKey: "p1@3",
      reference: freshReference(GOAL_ID, "p1@3", "150"),
      reused: false,
      usage: { modelCalls: 0, outboundSends: 0 },
    });
  });
});

describe("input validation", () => {
  it.each([
    ["goalId", baseClaim({ goalId: "" })],
    ["batchId", baseClaim({ batchId: "" })],
    ["runId", baseClaim({ runId: "" })],
  ] as [string, ReadOnlyClaim][])("throws TypeError when claim %s is empty", (_label, claim) => {
    expectInvalid(claim, baseContext());
  });

  it.each([
    ["zero", 0n],
    ["negative", -1n],
    ["above int64 max", MAX_VERSION + 1n],
    ["number", 1],
    ["string", "1"],
  ] as [string, unknown][])("throws TypeError when a generation is %s", (_label, generation) => {
    expectInvalid({ ...baseClaim(), generation }, baseContext());
    expectInvalid(baseClaim(), { ...baseContext(), generation });
  });

  it.each(["1.5", "-1", "01", "", " 1", "1e3", "9223372036854775808"])(
    "throws TypeError when source quoteMicros is %j",
    (quoteMicros) => {
      expectInvalid(baseClaim(), {
        ...baseContext(),
        source: { stepKey: "p1@2", quoteMicros },
      });
    },
  );

  it.each([
    ["empty", ""],
    ["whitespace", "p1 @2"],
    ["control character", "p1\u0007@2"],
    ["longer than 256 characters", "x".repeat(257)],
  ] as [string, string][])("throws TypeError when source stepKey is %s", (_label, stepKey) => {
    expectInvalid(baseClaim(), {
      ...baseContext(),
      source: { stepKey, quoteMicros: "150" },
    });
  });

  it.each([
    ["malformed quoteMicros", { stepKey: "p1@1", quoteMicros: "1.5" }],
    ["malformed stepKey", { stepKey: "p1 1", quoteMicros: "140" }],
  ] as [string, unknown][])("throws TypeError when previous has %s", (_label, previous) => {
    expectInvalid(baseClaim(), { ...baseContext(), previous });
  });

  const badReceiptEntries: [string, unknown][] = [
    ["missing digest", { stepKey: "p1@1", artifactRef: "f-proof" }],
    ["whitespace in artifactRef", { stepKey: "p1@1", artifactRef: "f proof", digest: "d" }],
    [
      "control character in artifactRef",
      { stepKey: "p1@1", artifactRef: "f\u0000proof", digest: "d" },
    ],
    ["empty digest", { stepKey: "p1@1", artifactRef: "f-proof", digest: "" }],
    [
      "digest over 128 characters",
      { stepKey: "p1@1", artifactRef: "f-proof", digest: "d".repeat(129) },
    ],
    ["stepKey with whitespace", { stepKey: "p1 1", artifactRef: "f-proof", digest: "d" }],
    [
      "artifactRef over 512 characters",
      { stepKey: "p1@1", artifactRef: "f".repeat(513), digest: "d" },
    ],
  ];

  it.each(badReceiptEntries)("throws TypeError when a receipt has %s", (_label, receipt) => {
    expectInvalid(baseClaim(), { ...baseContext(), receipts: [receipt] });
  });

  it("throws TypeError when receipts is not an array", () => {
    expectInvalid(baseClaim(), { ...baseContext(), receipts: null });
  });

  it.each([
    ["model is a string", { model: "false", writeTools: false }],
    ["writeTools is a number", { model: false, writeTools: 0 }],
    ["writeTools is missing", { model: false }],
  ] as [string, unknown][])("throws TypeError when capabilities %s", (_label, capabilities) => {
    expectInvalid(baseClaim(), { ...baseContext(), capabilities });
  });

  it.each([
    ["tool set is missing", { goal: ["read"], member: ["read"], connection: ["read"] }],
    ["goal set is not an array", { ...READ_SCOPE, goal: "read" }],
    ["member set holds a non-string", { ...READ_SCOPE, member: [1] }],
    ["tool set is null", { ...READ_SCOPE, tool: null }],
  ] as [string, unknown][])("throws TypeError when scope %s", (_label, scope) => {
    expectInvalid(baseClaim(), { ...baseContext(), scope });
  });

  it.each([
    ["account.userId", { ...baseContext(), account: { userId: "", spaceId: "s1" } }],
    [
      "goal.spaceId",
      { ...baseContext(), goal: { ownerId: "u1", spaceId: "", threadId: "t1", botId: "bot1" } },
    ],
    [
      "chat.memberBotId",
      {
        ...baseContext(),
        chat: { id: "t1", spaceId: "s1", memberUserId: "u1", memberBotId: "" },
      },
    ],
    [
      "goal.botId",
      { ...baseContext(), goal: { ownerId: "u1", spaceId: "s1", threadId: "t1", botId: "" } },
    ],
  ] as [string, unknown][])("throws TypeError when %s is empty", (_label, context) => {
    expectInvalid(baseClaim(), context);
  });

  it("throws TypeError before reporting authorization failures", () => {
    const staleWithCapabilities = {
      ...baseContext(),
      generation: 2n,
      capabilities: { model: true, writeTools: true },
    };
    expectInvalid(baseClaim({ goalId: "" }), staleWithCapabilities);
  });
});

describe("usage accounting", () => {
  it("reports zero model calls and outbound sends on draft, unchanged and wait results", () => {
    const draft = executeReadOnlyGoal(baseClaim(), baseContext());
    const unchanged = executeReadOnlyGoal(
      baseClaim(),
      baseContext({
        source: { stepKey: "p1@2", quoteMicros: "150" },
        previous: previous("150"),
      }),
    );
    const waitResult = executeReadOnlyGoal(
      baseClaim({ generation: 2n }),
      baseContext({ generation: 1n }),
    );
    expect(draft.usage).toEqual({ modelCalls: 0, outboundSends: 0 });
    expect(unchanged.usage).toEqual({ modelCalls: 0, outboundSends: 0 });
    expect(waitResult.usage).toEqual({ modelCalls: 0, outboundSends: 0 });
  });
});
