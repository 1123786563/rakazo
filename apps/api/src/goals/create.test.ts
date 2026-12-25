import type { CreateGoalIntent, GoalCapability } from "@rakazo/contracts";
import type { ClientErrorKind } from "@rakazo/core";
import { ClientError } from "@rakazo/core";
import type { GoalSession } from "@rakazo/db";
import { IsolationError } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import type { CreateGoalCaller, CreateGoalPort } from "./create.js";
import { createGoalHandler } from "./create.js";

const COMMAND_ID = "451c1563-b4a7-4f4c-9ad5-a8b06c31144c";
const SOURCE_IDS = ["p1", "p2", "p3"];
const SESSION = { userId: "u1", spaceId: "s1" };
/** A value a forged identity field tries to claim. It must never come back in an answer. */
const CLAIMED = "claim-5d1e7a";

/** A three-source draft as a client sends it, with `fields` added or replaced. */
const draft = (fields: Record<string, unknown> = {}): Record<string, unknown> => ({
  commandId: COMMAND_ID,
  botId: "b1",
  threadId: "t1",
  instruction: "跟踪三份报价",
  sourceSelections: SOURCE_IDS,
  policySelection: { mode: "read" },
  budgetSelection: { capMicros: "10", currency: "USD" },
  schedule: { zone: "Asia/Shanghai", at: "09:00" },
  ...fields,
});

/** A draft that asks to send results outside the goal. */
const outboundDraft = () =>
  draft({ policySelection: { mode: "read", outbound: { recipients: ["p9"] } } });

/** The signed-in caller, frozen so that the handler cannot change the session it was given. */
const caller = (capabilities?: readonly GoalCapability[]): CreateGoalCaller =>
  Object.freeze({ ...SESSION, ...(capabilities && { capabilities }) });

interface Snapshot {
  readonly id: string;
  readonly revision: bigint;
  readonly phase: string;
  readonly sources: readonly string[];
}

interface Call {
  session: GoalSession;
  intent: CreateGoalIntent;
}

/** Shaped like the entry's idempotency conflict. `@rakazo/db` keeps that class off its package root. */
class RecordedCommandConflict extends ClientError {
  constructor() {
    super(
      "CONFLICT",
      "This command was already recorded with a different content.",
      "idempotency_conflict",
    );
    this.name = "RecordedCommandConflict";
  }
}

/** A transaction entry double: what it was asked, and the goal it created for each command key. */
interface FakeEntry {
  readonly port: CreateGoalPort<Snapshot>;
  readonly calls: Call[];
  readonly snapshots: Snapshot[];
  readonly recorded: Map<string, { content: string; snapshot: Snapshot }>;
  /** The users who are members of the Space right now. */
  readonly members: Set<string>;
}

/**
 * Stands in for the transaction entry. It refuses a member who left, or a chat that is not the
 * member's own with that bot, before it writes anything. It creates once per command key and
 * answers a key sent again with the first snapshot, or a conflict when the intent differs.
 * `failure` is thrown instead, after the call is recorded.
 */
function fakeEntry(failure?: unknown): FakeEntry {
  const ownChats = new Set(["u1/b1/t1"]);
  const fake: FakeEntry = {
    calls: [],
    snapshots: [],
    recorded: new Map(),
    members: new Set(["u1"]),
    port: async (session, intent) => {
      fake.calls.push({ session, intent });
      if (failure !== undefined) throw failure;
      const { userId } = session;
      if (
        !fake.members.has(userId) ||
        !ownChats.has(`${userId}/${intent.botId}/${intent.threadId}`)
      )
        throw new IsolationError();
      const key = `${session.spaceId}/${userId}/${intent.commandId}`;
      const content = JSON.stringify(intent);
      const earlier = fake.recorded.get(key);
      if (earlier) {
        if (earlier.content !== content) throw new RecordedCommandConflict();
        return earlier.snapshot;
      }
      const snapshot: Snapshot = Object.freeze({
        id: `g${fake.snapshots.length + 1}`,
        revision: 1n,
        phase: "idle",
        sources: [...intent.sourceSelections],
      });
      fake.recorded.set(key, { content, snapshot });
      fake.snapshots.push(snapshot);
      return snapshot;
    },
  };
  return fake;
}

/** What `promise` rejects with; `undefined` when it resolves. */
const rejection = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(undefined, (error: unknown) => error);

/** The refusal `promise` rejects with, checked to be a client error of `kind`. */
async function refusal(promise: Promise<unknown>, kind: ClientErrorKind): Promise<ClientError> {
  const error: unknown = await rejection(promise);
  expect(error).toBeInstanceOf(ClientError);
  expect(error).toMatchObject({ kind });
  return error as ClientError;
}

/** The request never reached the transaction entry: no call, so nothing written. */
function expectEntryUntouched(fake: FakeEntry): void {
  expect(fake.calls).toHaveLength(0);
  expect(fake.snapshots).toHaveLength(0);
}

describe("a goal create request", () => {
  describe("from no signed-in caller", () => {
    it.each<[string, unknown]>([
      ["no session", null],
      ["an absent session", undefined],
      ["an empty user id", { userId: "", spaceId: "s1" }],
      ["an empty space id", { userId: "u1", spaceId: "" }],
      ["a numeric user id", { userId: 1, spaceId: "s1" }],
      ["a numeric space id", { userId: "u1", spaceId: 1 }],
    ])("is refused as unauthorized for %s, before the body is read", async (_, session) => {
      const fake = fakeEntry();
      // Validated first, this body would be refused as invalid rather than unauthorized.
      const body = draft({
        ownerId: "u2",
        capabilities: ["outbound"],
        policySelection: { mode: "read", outbound: { recipients: ["p9"] } },
      });
      const error = await refusal(
        createGoalHandler(session as CreateGoalCaller | null | undefined, body, fake.port),
        "UNAUTHORIZED",
      );
      expect(error.code).toBe("UNAUTHORIZED");
      expectEntryUntouched(fake);
    });
  });

  describe("that claims an identity or a capability", () => {
    it.each<[string, Record<string, unknown>]>([
      ["an owner", { ownerId: CLAIMED }],
      ["the caller's own id as owner", { ownerId: "u1" }],
      ["a user", { userId: CLAIMED }],
      ["a member", { memberId: CLAIMED }],
      ["another space", { spaceId: CLAIMED }],
      ["the caller's own space", { spaceId: "s1" }],
    ])("is refused as invalid when it carries %s", async (_, fields) => {
      const fake = fakeEntry();
      const error = await refusal(
        createGoalHandler(caller(), draft(fields), fake.port),
        "BAD_REQUEST",
      );
      expect(error.code).toBe("BAD_REQUEST");
      // The answer may name the field, never the identity it tried to claim.
      const [field] = Object.keys(fields);
      expect(error.message).toContain(field);
      expect(error.message).not.toContain(CLAIMED);
      expect(error.cause).toBeInstanceOf(ZodError);
      expect(JSON.stringify(error.details ?? null)).not.toContain(CLAIMED);
      expectEntryUntouched(fake);
    });

    it("does not take the outbound capability from the body", async () => {
      const fake = fakeEntry();
      const body = { ...outboundDraft(), capabilities: ["outbound"] };
      const error = await refusal(createGoalHandler(caller(), body, fake.port), "BAD_REQUEST");
      expect(error.code).toBe("BAD_REQUEST");
      expectEntryUntouched(fake);
    });
  });

  describe("that asks to send results outside the goal", () => {
    it.each<[string, readonly GoalCapability[] | undefined]>([
      ["no capability granted", undefined],
      ["an empty capability list", []],
    ])("is refused as invalid while the caller has %s", async (_, capabilities) => {
      const fake = fakeEntry();
      const error = await refusal(
        createGoalHandler(caller(capabilities), outboundDraft(), fake.port),
        "BAD_REQUEST",
      );
      expect(error.code).toBe("BAD_REQUEST");
      expectEntryUntouched(fake);
    });

    it("is handed to the entry as sent once the caller holds the outbound capability", async () => {
      const fake = fakeEntry();
      await createGoalHandler(caller(["outbound"]), outboundDraft(), fake.port);
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]?.intent.policySelection).toEqual({
        mode: "read",
        outbound: { recipients: ["p9"] },
      });
      expect(fake.snapshots).toHaveLength(1);
    });
  });

  describe("with a malformed body", () => {
    it.each<[string, unknown]>([
      ["no body at all", null],
      ["an absent body", undefined],
      ["a list of bodies", [draft()]],
      [
        "no command id",
        Object.fromEntries(Object.entries(draft()).filter(([key]) => key !== "commandId")),
      ],
      ["a negative budget", draft({ budgetSelection: { capMicros: "-1", currency: "USD" } })],
      ["an impossible schedule", draft({ schedule: { zone: "Asia/Shanghai", at: "7:00" } })],
    ])("is refused as invalid with %s", async (_, input) => {
      const fake = fakeEntry();
      const error = await refusal(createGoalHandler(caller(), input, fake.port), "BAD_REQUEST");
      expect(error.code).toBe("BAD_REQUEST");
      expect(error.message).toMatch(/\S/);
      expect(error.cause).toBeInstanceOf(ZodError);
      expectEntryUntouched(fake);
    });

    it("hands back an error thrown while the body is read as it is", async () => {
      const failure = new Error("Body could not be read");
      const fake = fakeEntry();
      const body = {
        ...draft(),
        get instruction(): string {
          throw failure;
        },
      };
      const error = await rejection(createGoalHandler(caller(), body, fake.port));
      expect(error).toBe(failure);
      expectEntryUntouched(fake);
    });
  });

  describe("when the transaction entry refuses", () => {
    it.each<[string, (fake: FakeEntry) => unknown]>([
      ["a bot that is not the caller's", () => draft({ botId: "b2" })],
      ["a chat that is not the caller's", () => draft({ threadId: "t2" })],
      [
        "a membership that has ended",
        (fake) => {
          fake.members.clear();
          return draft();
        },
      ],
    ])("answers not found for %s and writes nothing", async (_, arrange) => {
      const fake = fakeEntry();
      const error = await refusal(
        createGoalHandler(caller(), arrange(fake), fake.port),
        "NOT_FOUND",
      );
      expect(error.code).toBe("NOT_FOUND");
      expect(error.cause).toBeInstanceOf(IsolationError);
      expect(fake.calls).toHaveLength(1);
      expect(fake.snapshots).toHaveLength(0);
    });

    it("answers not found again when the refused request is resent, still writing nothing", async () => {
      const fake = fakeEntry();
      const input = draft({ botId: "b2" });
      await refusal(createGoalHandler(caller(), input, fake.port), "NOT_FOUND");
      await refusal(createGoalHandler(caller(), input, fake.port), "NOT_FOUND");
      expect(fake.calls).toHaveLength(2);
      expect(fake.snapshots).toHaveLength(0);
      expect(fake.recorded.size).toBe(0);
    });

    it("keeps the entry's error as the cause of the not-found answer", async () => {
      const isolation = new IsolationError();
      const fake = fakeEntry(isolation);
      const error = await refusal(createGoalHandler(caller(), draft(), fake.port), "NOT_FOUND");
      expect(error.code).toBe("NOT_FOUND");
      expect(error.message).toMatch(/\S/);
      expect(error.cause).toBe(isolation);
      expect(fake.calls).toHaveLength(1);
      expect(fake.snapshots).toHaveLength(0);
    });

    it("answers with the message the entry refused under", async () => {
      const isolation = new IsolationError("The bot belongs to another member");
      const fake = fakeEntry(isolation);
      const error = await refusal(createGoalHandler(caller(), draft(), fake.port), "NOT_FOUND");
      expect(error.message).toBe("The bot belongs to another member");
      expect(error.cause).toBe(isolation);
    });

    it("answers not found in words when the entry's refusal has none", async () => {
      const fake = fakeEntry(new IsolationError(""));
      const error = await refusal(createGoalHandler(caller(), draft(), fake.port), "NOT_FOUND");
      expect(error.message).toBe("Resource not found");
    });

    it("passes on the conflict of a command key resent with another intent", async () => {
      const fake = fakeEntry();
      await createGoalHandler(caller(), draft(), fake.port);
      const error = await refusal(
        createGoalHandler(caller(), draft({ instruction: "跟踪两份报价" }), fake.port),
        "CONFLICT",
      );
      expect(error.code).toBe("idempotency_conflict");
      expect(fake.calls).toHaveLength(2);
      expect(fake.snapshots).toHaveLength(1);
    });
  });

  describe("when the transaction entry throws", () => {
    it.each<[string, () => unknown]>([
      ["a command key conflict", () => new RecordedCommandConflict()],
      [
        "a source conflict",
        () =>
          new ClientError(
            "CONFLICT",
            "The routine is already bound to another goal or another source",
          ),
      ],
      ["a not-found refusal of its own", () => new ClientError("NOT_FOUND", "Resource not found")],
      [
        "a refusal that carries details",
        () =>
          new ClientError("FORBIDDEN", "This source cannot be read", "source_forbidden", {
            details: { sourceId: "p1" },
          }),
      ],
      ["a connection failure", () => new Error("Connection terminated")],
      ["a programming fault", () => new TypeError("Cannot read properties of undefined")],
      [
        "a validation failure of its own",
        () => new ZodError([{ code: "custom", path: [], message: "Source binding refused" }]),
      ],
    ])("hands back %s as the same error, once", async (_, thrownByEntry) => {
      const thrown = thrownByEntry();
      const fake = fakeEntry(thrown);
      const error = await rejection(createGoalHandler(caller(), draft(), fake.port));
      expect(error).toBe(thrown);
      expect(fake.calls).toHaveLength(1);
      expect(fake.snapshots).toHaveLength(0);
    });
  });

  describe("that is accepted", () => {
    it("hands the entry only the user and the space of the session", async () => {
      const fake = fakeEntry();
      const session = Object.freeze({
        ...SESSION,
        memberId: "m1",
        email: "u1@example.test",
        capabilities: ["outbound"] as const,
      });
      await createGoalHandler(session, draft(), fake.port);
      expect(fake.calls).toHaveLength(1);
      expect(fake.calls[0]?.session).toStrictEqual(SESSION);
      expect(fake.calls[0]?.session).not.toBe(session);
    });

    it("returns the entry's snapshot as it is, from one call that leaves the body as sent", async () => {
      const fake = fakeEntry();
      const input = draft({
        instruction: "  跟踪三份报价  ",
        sourceSelections: ["p1", "p2", "p1", "p3"],
      });
      const sent = structuredClone(input);
      const goal = await createGoalHandler(caller(), input, fake.port);
      expect(goal).toBe(fake.snapshots[0]);
      expect(fake.calls).toHaveLength(1);
      // The entry gets the normalized intent, not the body it was sent in.
      const intent = fake.calls[0]?.intent;
      expect(intent).toEqual(draft({ instruction: "跟踪三份报价" }));
      expect(intent).not.toBe(input);
      expect(input).toEqual(sent);
    });

    it("passes the sources deduped in first-seen order and leaves the request as it came", async () => {
      const fake = fakeEntry();
      const input = draft({ sourceSelections: ["p3", "p1", "p3", "p2", "p1"] });
      const sent = structuredClone(input);

      await createGoalHandler(caller(), input, fake.port);

      const intent = fake.calls[0]?.intent;
      expect(intent?.sourceSelections).toEqual(["p3", "p1", "p2"]);
      expect(intent).not.toBe(input);
      expect(input).toEqual(sent);
    });

    it("hands the entry the same command id and sources when the request is resent", async () => {
      const fake = fakeEntry();
      const input = draft();
      const first = await createGoalHandler(caller(), input, fake.port);
      const second = await createGoalHandler(caller(), input, fake.port);
      expect(second).toBe(first);
      expect(fake.calls).toHaveLength(2);
      expect(fake.snapshots).toHaveLength(1);
      for (const { session, intent } of fake.calls) {
        expect(session).toEqual(SESSION);
        expect(intent.commandId).toBe(COMMAND_ID);
        expect(intent.sourceSelections).toEqual(SOURCE_IDS);
      }
    });
  });
});

describe("end to end: a goal create through the restricted entry", () => {
  it("walks from refusal to create to replay to conflict", async () => {
    const fake = fakeEntry();
    const input = draft();

    await refusal(createGoalHandler(null, draft({ ownerId: "u2" }), fake.port), "UNAUTHORIZED");
    await refusal(createGoalHandler(caller(), draft({ spaceId: "s2" }), fake.port), "BAD_REQUEST");
    expectEntryUntouched(fake);

    await refusal(createGoalHandler(caller(), draft({ botId: "b2" }), fake.port), "NOT_FOUND");
    expect(fake.calls).toHaveLength(1);
    expect(fake.snapshots).toHaveLength(0);

    const goal = await createGoalHandler(caller(), input, fake.port);
    expect(goal).toBe(fake.snapshots[0]);
    expect(fake.calls).toHaveLength(2);
    expect(fake.snapshots).toHaveLength(1);

    const replay = await createGoalHandler(caller(), input, fake.port);
    expect(replay).toBe(goal);
    expect(fake.calls).toHaveLength(3);
    expect(fake.snapshots).toHaveLength(1);

    await refusal(
      createGoalHandler(caller(), draft({ instruction: "跟踪两份报价" }), fake.port),
      "CONFLICT",
    );
    expect(fake.calls).toHaveLength(4);
    expect(fake.snapshots).toHaveLength(1);
  });

  it("keeps Spaces apart and refuses a member who cannot read the chat", async () => {
    const fake = fakeEntry();
    fake.members.add("u2");

    const inFirst = await createGoalHandler({ userId: "u1", spaceId: "s1" }, draft(), fake.port);
    const inSecond = await createGoalHandler({ userId: "u1", spaceId: "s2" }, draft(), fake.port);
    expect(inSecond).not.toBe(inFirst);
    expect(fake.snapshots).toHaveLength(2);
    expect(fake.calls.map(({ session }) => session.spaceId)).toEqual(["s1", "s2"]);

    await refusal(
      createGoalHandler({ userId: "u2", spaceId: "s1" }, draft(), fake.port),
      "NOT_FOUND",
    );
    expect(fake.calls).toHaveLength(3);
    expect(fake.snapshots).toHaveLength(2);
  });
});
