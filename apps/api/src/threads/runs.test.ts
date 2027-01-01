import type { Actor } from "@rakazo/contracts";
import { RUN_TRIGGERS, RunsListOutputSchema } from "@rakazo/contracts";
import { activitySections } from "@rakazo/core";
import type { PrismaClient } from "@rakazo/db";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { activityAlertsEnabled, activityPreview, listSpaceRuns } from "./runs.js";

describe("run activity copy", () => {
  it.each([
    [
      "request",
      "Maya",
      "Please check the release workflow.",
      "Maya asked: Please check the release workflow.",
      "request",
    ],
    ["result", "Maya", "Ready", "Update from Maya: Ready", "update"],
    ["status", "Maya", "Ready", "Update from Maya: Ready", "update"],
    ["fyi", "Maya", "Ready", "Update from Maya: Ready", "update"],
    ["request", "  ", " first\n second ", "Another agent asked: first second", "request"],
    ["result", "  ", " first\n second ", "Update from Another agent: first second", "update"],
    ["request", " Maya ", " \n ", "Maya asked", "request"],
    ["result", " Maya ", "", "Update from Maya", "update"],
    ["request", "", "", "Another agent asked", "request"],
    ["result", "", "", "Update from Another agent", "update"],
  ])(
    "preserves the legacy label for %s from '%s' with text '%s'",
    (intent, fromBotName, text, legacy, kind) => {
      expect(
        activityPreview({
          trigger: "bot_message",
          prompt: "[bot] private internal routing envelope",
          sourceBlocks: [
            { kind: "bot_message_received", fromBotId: "peer", fromBotName, text, intent },
          ],
        }),
      ).toEqual({
        promptSnippet: legacy,
        agentMessage: {
          fromBotName: fromBotName.trim(),
          kind,
          text: text.replace(/\s+/g, " ").trim(),
        },
      });
    },
  );

  it.each(["created", "call_end"])("shows no prompt for a %s run", (trigger) => {
    expect(
      activityPreview({ trigger, prompt: "You were just created. Call ask_user right away." }),
    ).toEqual({ promptSnippet: "", agentMessage: null });
  });

  it("caps the whole legacy label and the structured text independently", () => {
    expect(activityPreview({ trigger: "user", prompt: " hello\n world " })).toEqual({
      promptSnippet: "hello world",
      agentMessage: null,
    });
    const preview = activityPreview({
      trigger: "bot_message",
      prompt: "internal",
      sourceBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "peer",
          fromBotName: "Peer",
          intent: "request",
          text: "x".repeat(130),
        },
      ],
    });
    expect(preview).toEqual({
      promptSnippet: `Peer asked: ${"x".repeat(107)}…`,
      agentMessage: { fromBotName: "Peer", kind: "request", text: `${"x".repeat(119)}…` },
    });
    expect(activityPreview({ trigger: "user", prompt: "x".repeat(130) }).promptSnippet).toBe(
      `${"x".repeat(119)}…`,
    );
  });

  it("keeps surrogate pairs intact at the activity preview boundary", () => {
    const emoji = "\u{1f600}";
    const preview = (prompt: string) => activityPreview({ trigger: "user", prompt }).promptSnippet;
    expect(preview("a".repeat(118) + emoji)).toBe("a".repeat(118) + emoji);
    expect(preview("a".repeat(118) + emoji + "x")).toBe("a".repeat(118) + "\u2026");
    expect(preview("a".repeat(117) + emoji + "xx")).toBe("a".repeat(117) + emoji + "\u2026");
  });

  it("keeps structured agent message text intact at the same boundary", () => {
    const text = "a".repeat(118) + "\u{1f600}x";
    const preview = activityPreview({
      trigger: "bot_message",
      prompt: "internal",
      sourceBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "peer",
          fromBotName: "Peer",
          text,
          intent: "request",
        },
      ],
    });
    expect(preview.agentMessage).toEqual({
      fromBotName: "Peer",
      kind: "request",
      text: "a".repeat(118) + "\u2026",
    });
  });

  it("previews a peer bot's Markdown as one plain line", () => {
    expect(
      activityPreview({
        trigger: "bot_message",
        prompt: "internal",
        sourceBlocks: [
          {
            kind: "bot_message_received",
            fromBotId: "peer",
            fromBotName: "Peer",
            text: "**Done:** shipped `v1`.\n- Checked the build\n- Tagged the release",
            intent: "result",
          },
        ],
      }),
    ).toEqual({
      promptSnippet: "Update from Peer: Done: shipped v1. Checked the build Tagged the release",
      agentMessage: {
        fromBotName: "Peer",
        kind: "update",
        text: "Done: shipped v1. Checked the build Tagged the release",
      },
    });
  });

  it("keeps a person's own prompt as they wrote it", () => {
    expect(activityPreview({ trigger: "user", prompt: "**Bold** and `code`" }).promptSnippet).toBe(
      "**Bold** and `code`",
    );
  });

  it.each([
    [undefined],
    [null],
    [[]],
    [[{ kind: "invalid" }]],
    [[{ kind: "text", text: "not a peer message" }]],
  ])("fails closed when an agent message has no valid structured source: %j", (sourceBlocks) => {
    expect(
      activityPreview({
        trigger: "bot_message",
        prompt: "[bot] private internal routing envelope",
        sourceBlocks,
      }),
    ).toEqual({ promptSnippet: "Message from another agent", agentMessage: { kind: "unknown" } });
  });
});

describe("run activity notification preference", () => {
  const off = { notifyOnFinish: false, thread: null };
  const on = { notifyOnFinish: true, thread: null };
  const row = (input: {
    userId?: string;
    status?: string;
    groupId?: string | null;
    externalConversationId?: string | null;
    reads?: Array<{ muted: boolean | null }>;
    botReads?: Array<{ muted: boolean | null }>;
    bot?: {
      notifyOnFinish: boolean;
      thread: { reads: Array<{ muted: boolean | null }> } | null;
      conversationMode?: string;
      memberThreads?: Array<{ reads: Array<{ muted: boolean | null }> }>;
    };
    routine?: { notify: boolean } | null;
  }) => ({
    userId: input.userId ?? "user-1",
    status: input.status ?? "completed",
    thread: {
      groupId: input.groupId ?? null,
      externalConversationId: input.externalConversationId ?? null,
      reads: input.reads ?? [],
    },
    bot: input.bot
      ? { conversationMode: "shared", memberThreads: [], ...input.bot }
      : {
          notifyOnFinish: true,
          conversationMode: "shared",
          thread: { reads: input.botReads ?? [] },
          memberThreads: [],
        },
    routine: input.routine ?? null,
  });

  it("follows a bot's own switch until the viewer mutes or unmutes it", () => {
    expect(activityAlertsEnabled(row({ bot: off }), "user-1")).toBe(false);
    expect(activityAlertsEnabled(row({ bot: off, groupId: "group-1" }), "user-1")).toBe(true);
    expect(activityAlertsEnabled(row({ bot: off, reads: [{ muted: false }] }), "user-1")).toBe(
      true,
    );
    expect(activityAlertsEnabled(row({ reads: [{ muted: true }] }), "user-1")).toBe(false);
  });

  it("lets the viewer's own waiting or failed run through a muted chat", () => {
    for (const status of ["failed", "waiting_input", "waiting_takeover"])
      expect(activityAlertsEnabled(row({ status, reads: [{ muted: true }] }), "user-1")).toBe(true);
    // A bot silent by its own switch stays silent until the viewer chooses, as its push does.
    expect(activityAlertsEnabled(row({ status: "failed", bot: off }), "user-1")).toBe(false);
  });

  it("keeps another member's run quiet and a routine's opt-out in force", () => {
    expect(activityAlertsEnabled(row({ status: "failed", userId: "user-2" }), "user-1")).toBe(
      false,
    );
    expect(
      activityAlertsEnabled(
        row({ status: "failed", routine: { notify: false }, reads: [{ muted: true }] }),
        "user-1",
      ),
    ).toBe(false);
    // A completion is not a routine's failure, so its switch does not silence it.
    expect(
      activityAlertsEnabled(row({ status: "completed", routine: { notify: false } }), "user-1"),
    ).toBe(true);
    // Opted in, a routine's failure speaks even on a bot that is silent by default.
    expect(
      activityAlertsEnabled(
        row({ status: "failed", routine: { notify: true }, bot: off }),
        "user-1",
      ),
    ).toBe(true);
    // Its switch decides failures alone: a question still reaches the owner.
    expect(
      activityAlertsEnabled(row({ status: "waiting_input", routine: { notify: false } }), "user-1"),
    ).toBe(true);
  });

  it("inherits the bot chat's mute for a connected conversation only", () => {
    expect(
      activityAlertsEnabled(
        row({ externalConversationId: "conv-1", botReads: [{ muted: true }] }),
        "user-1",
      ),
    ).toBe(false);
    expect(
      activityAlertsEnabled(row({ groupId: "group-1", botReads: [{ muted: true }] }), "user-1"),
    ).toBe(true);
  });
});

it("hides opaque sender names in Activity previews", () => {
  expect(
    activityPreview({
      trigger: "bot_message",
      prompt: "internal",
      sourceBlocks: [
        {
          kind: "bot_message_received",
          fromBotId: "peer",
          fromBotName: "__TestTok1__",
          text: "Ready",
          intent: "result",
        },
      ],
    }),
  ).toEqual({
    promptSnippet: "Update from Another agent: Ready",
    agentMessage: { fromBotName: "", kind: "update", text: "Ready" },
  });
});

describe("legacy run activity", () => {
  type Condition = Record<string, unknown>;
  type Row = Record<string, unknown>;

  // A client built before the goal trigger still parses what the activity returns.
  const legacyList = RunsListOutputSchema.extend({
    runs: z.array(
      RunsListOutputSchema.shape.runs.element.extend({
        trigger: z.enum(RUN_TRIGGERS.filter((trigger) => trigger !== "goal")),
      }),
    ),
  });

  /** Whether a row satisfies the conditions the activity queries use. */
  function admits(row: Row, where: Condition): boolean {
    return Object.entries(where).every(([key, condition]) => {
      if (key === "AND") return (condition as Condition[]).every((part) => admits(row, part));
      if (key === "OR") return (condition as Condition[]).some((part) => admits(row, part));
      const value = row[key];
      if (condition !== null && typeof condition === "object") {
        const operators = condition as Condition;
        if ("in" in operators) return (operators.in as unknown[]).includes(value);
        if ("notIn" in operators) return !(operators.notIn as unknown[]).includes(value);
        if ("not" in operators) return value !== operators.not;
        if ("some" in operators)
          return (value as Row[]).some((entry) => admits(entry, operators.some as Condition));
        return admits(value as Row, operators);
      }
      return value === condition;
    });
  }

  /** Rows in the order a query asks for, by the fields it names. */
  function inOrder<T>(rows: T[], orderBy: Condition | Condition[]): T[] {
    const keys = Array.isArray(orderBy) ? orderBy : [orderBy];
    return [...rows].sort((left, right) => {
      for (const key of keys) {
        for (const [field, direction] of Object.entries(key)) {
          const first = (left as Row)[field];
          const second = (right as Row)[field];
          if (first === second) continue;
          const ascending =
            first instanceof Date && second instanceof Date
              ? first.getTime() - second.getTime()
              : String(first) < String(second)
                ? -1
                : 1;
          return direction === "asc" ? ascending : -ascending;
        }
      }
      return 0;
    });
  }

  /** A tagged query as the client sends it: text with `?` placeholders and their values. */
  function rendered(strings: readonly string[], values: unknown[]) {
    const params: unknown[] = [];
    let text = "";
    strings.forEach((piece, index) => {
      text += piece;
      const value = values[index];
      if (value && typeof value === "object" && "strings" in value) {
        const sql = value as { strings: readonly string[]; values: unknown[] };
        const inner = rendered(sql.strings, sql.values);
        text += inner.text;
        params.push(...inner.params);
      } else if (index < values.length) {
        text += "?";
        params.push(value);
      }
    });
    return { text, params };
  }

  /**
   * The activity queries' database boundary, answered from synthetic rows. A row comes back only
   * when the query itself admits it; which chats a viewer may see stays the database's own rule.
   */
  function activityDatabase(runs: Row[], messages: Row[] = []) {
    const listed: Condition[] = [];
    const picks: string[][] = [];
    const table = (rows: Row[]) => ({
      findMany: async (args: { where: Condition; orderBy: Condition | Condition[] }) =>
        inOrder(
          rows.filter((row) => admits(row, args.where)),
          args.orderBy,
        ),
    });
    const prisma = {
      run: {
        findMany: async (args: { where: Condition; orderBy: Condition | Condition[] }) => {
          listed.push(args.where);
          return table(runs).findMany(args);
        },
      },
      message: table(messages),
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        const query = rendered(strings, values);
        const [runIds] = query.params;
        if (query.text.includes("FROM unnest("))
          return messages
            .filter((message) => (runIds as string[]).includes(message.runId as string))
            .map(({ id }) => ({ id }));
        // The latest finished run of each chat, picked the way the per-chat query picks it.
        const bound = (clause: RegExp) => {
          const match = clause.exec(query.text);
          if (!match) throw new Error(`The query no longer carries ${clause}`);
          const [, list = ""] = match;
          const first = query.text.slice(0, match.index).split("?").length - 1;
          return query.params.slice(first, first + list.split("?").length - 1) as string[];
        };
        const hidden = bound(/r\.trigger NOT IN \(([^)]*)\)/);
        const statuses = bound(/r\.status IN \(([^)]*)\)/);
        const [bots = [], groups = []] = query.params.filter(Array.isArray) as string[][];
        const scoped = query.text.includes("::text[]");
        picks.push(hidden);
        const latest = new Map<string, Row>();
        for (const row of inOrder(
          runs.filter((row) => {
            if (hidden.includes(row.trigger as string) || !statuses.includes(row.status as string))
              return false;
            const groupId = (row.thread as Row).groupId as string | null;
            return (
              !scoped || (groupId ? groups.includes(groupId) : bots.includes(row.botId as string))
            );
          }),
          [{ completedAt: "desc" }, { updatedAt: "desc" }, { id: "desc" }],
        )) {
          const key = (row.thread as Row).groupId ?? row.botId;
          if (!latest.has(key as string)) latest.set(key as string, row);
        }
        return [...latest.values()]
          .slice(0, query.params.at(-1) as number)
          .map(({ id }) => ({ id }));
      },
    };
    return { prisma: prisma as unknown as PrismaClient, listed, picks };
  }

  // A second member of the Space: neither the Space owner nor the one who set the goals.
  const viewer = {
    userId: "u2",
    spaceId: "s1",
    email: "u2@example.test",
    isDeploymentOwner: false,
  } satisfies Actor;
  const sharedBot = {
    name: "Atlas",
    archivedAt: null,
    notifyOnFinish: true,
    conversationMode: "shared",
    access: "space",
    members: [],
    thread: { reads: [] },
    memberThreads: [],
  };
  const unread = [{ lastReadSeq: 1, unread: true, muted: null }];
  const chats = {
    shared: {
      botId: "bot-shared",
      bot: sharedBot,
      threadId: "thread-shared",
      thread: {
        externalConversationId: null,
        groupId: null,
        group: null,
        memberUserId: null,
        reads: unread,
      },
    },
    // The viewer's own private chat with a private bot.
    own: {
      botId: "bot-private",
      bot: { ...sharedBot, name: "Diary", conversationMode: "private", thread: null },
      threadId: "thread-own",
      thread: {
        externalConversationId: null,
        groupId: null,
        group: null,
        memberUserId: viewer.userId,
        reads: unread,
      },
    },
  };

  /** Ordinary activity, plus the delegated goals another member set when `goals` is set. */
  function sample(goals: boolean) {
    const run = (
      id: string,
      chat: (typeof chats)[keyof typeof chats],
      trigger: string,
      status: string,
      prompt: string,
      minutesAgo: number,
      userId = viewer.userId,
    ) => {
      const at = new Date(Date.UTC(2026, 11, 24, 12, 60 - minutesAgo));
      return {
        id,
        spaceId: viewer.spaceId,
        userId,
        botId: chat.botId,
        threadId: chat.threadId,
        trigger,
        status,
        updatedAt: at,
        completedAt: status === "completed" ? at : null,
        browserEgressRoute: null,
        task: { prompt },
        bot: chat.bot,
        thread: chat.thread,
        sourceMessage: null,
        routine: null,
      };
    };
    const ask = (id: string, runId: string, text: string) => ({
      id,
      seq: 2,
      runId,
      blocks: [{ kind: "ask", text, status: "pending" }],
    });
    return activityDatabase(
      [
        run("run-ordinary", chats.shared, "user", "running", "Draft the release notes", 10),
        run("run-ask", chats.shared, "user", "waiting_input", "Pick a launch date", 20),
        run("run-finished", chats.shared, "user", "completed", "Summarize the week", 50),
        ...(goals
          ? [
              run(
                "run-goal",
                chats.shared,
                "goal",
                "running",
                "PRIVATE: compare the acquisition targets",
                3,
                "u1",
              ),
              // The viewer's own goal, asking in the viewer's own private chat.
              run(
                "run-goal-ask",
                chats.own,
                "goal",
                "waiting_input",
                "PRIVATE: choose the buyer",
                5,
              ),
              run(
                "run-goal-finished",
                chats.shared,
                "goal",
                "completed",
                "PRIVATE: sign the deal",
                8,
                "u1",
              ),
            ]
          : []),
      ],
      [
        ask("message-ask", "run-ask", "Which day do we launch?"),
        ask("message-goal-ask", "run-goal-ask", "PRIVATE: which buyer?"),
      ],
    );
  }

  it("leaves another member's activity, its order and its counts unchanged by a goal", async () => {
    const runs = await listSpaceRuns(sample(true).prisma, viewer, "active");

    // Two ordinary items, one of them a question, and no goal title or preview.
    // Newest first, as before the goals joined the Space.
    expect(runs.map((run) => [run.runId, run.promptSnippet])).toEqual([
      ["run-ordinary", "Draft the release notes"],
      ["run-ask", "Pick a launch date"],
    ]);
    expect(runs.filter((run) => run.waitingMessageId)).toHaveLength(1);
    expect(legacyList.parse({ runs })).toEqual({ runs });
    const now = Date.UTC(2026, 11, 24, 13, 0);
    expect(
      activitySections({ active: runs, recent: [], bots: [], groups: [], now }).attention,
    ).toMatchObject([{ runId: "run-ask" }]);
    expect(runs).toEqual(await listSpaceRuns(sample(false).prisma, viewer, "active"));
  });

  it("lets a finished goal neither show under recent nor take its chat's place", async () => {
    const db = sample(true);

    const runs = await listSpaceRuns(db.prisma, viewer, "recent");

    expect(runs.map((run) => run.runId)).toEqual(["run-finished"]);
    // The per-chat pick and the list that reads it exclude the same runs.
    const list = db.listed[0];
    if (!list) throw new Error("the list query was not sent");
    expect(db.picks[0]).toContain("goal");
    expect(db.picks[0]).toEqual((list.trigger as { notIn: string[] }).notIn);
  });

  it("shows nothing of a goal to a viewer who names the chat it runs in", async () => {
    const prisma = sample(true).prisma;

    expect(
      await listSpaceRuns(prisma, viewer, "active", undefined, {
        bots: ["bot-private"],
        groups: [],
      }),
    ).toEqual([]);
    expect(
      await listSpaceRuns(prisma, viewer, "recent", undefined, {
        bots: ["bot-private"],
        groups: [],
      }),
    ).toEqual([]);
    const shared = { bots: ["bot-shared"], groups: [] };
    expect(
      (await listSpaceRuns(prisma, viewer, "active", undefined, shared)).map((run) => run.runId),
    ).toEqual(["run-ordinary", "run-ask"]);
  });
});
