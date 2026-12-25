import { describe, expect, it } from "vitest";
import * as z from "zod";
import * as root from "../index.js";
import { ProductEventType } from "../threads/events.js";
import type { GoalNotFound, GoalRecord, GoalView, GoalViewer, GoalWait } from "./view.js";
import { projectGoalView } from "./view.js";

const goalId = "41d65634-4d33-40d6-882b-e658beac56ec";
const question: GoalWait = {
  kind: "clarify",
  runId: "run-1",
  messageId: "m-1",
  question: "含税吗？",
};
const owner: GoalViewer = { accountId: "u1", entries: [{ kind: "private", id: "chat-1" }] };
const member: GoalViewer = { accountId: "u1", entries: [{ kind: "space", id: "space-1" }] };

function goal(changes: Record<string, unknown> = {}): GoalRecord {
  return {
    id: goalId,
    revision: "2",
    ownerId: "u1",
    audience: "private",
    entryId: "chat-1",
    phase: "waiting_input",
    title: "报价比较",
    lastProgress: { summary: "已收集三份报价", at: "2026-12-24T10:00:00.000Z" },
    upcoming: { at: "2026-12-25T09:00", timezone: "Asia/Shanghai" },
    waiting: [question],
    latestResult: null,
    delivery: null,
    deliveryReceipt: null,
    budget: { unit: "USD", cap: "5000000", held: "0", spent: "1200000", unknownCalls: 0 },
    allowedCommands: ["answer"],
    ...changes,
  };
}

function viewOf(answer: GoalView | GoalNotFound): GoalView {
  if ("code" in answer) throw new Error("expected a visible goal");
  return answer;
}

describe("projecting a goal for a viewer", () => {
  it("shows an authorized viewer only the safe title, to-do, allowed actions and restricted references", () => {
    const stored = goal({
      internal: { trace: "fixture-trace", secret: "fixture-private" },
      credential: "tmp-credential-1",
      lease: { table: "goals_internal", holder: "worker-7" },
      history: [{ at: "2026-12-24T09:00:00.000Z", trace: "fixture-trace" }],
    });
    const before = structuredClone(stored);

    const view = projectGoalView(stored, owner);

    expect(view).toEqual({
      id: goalId,
      revision: "2",
      title: "报价比较",
      phase: "waiting_input",
      lastProgress: { summary: "已收集三份报价", at: "2026-12-24T10:00:00.000Z" },
      upcoming: { at: "2026-12-25T09:00", timezone: "Asia/Shanghai" },
      waiting: [question],
      latestResult: null,
      delivery: null,
      budget: { unit: "USD", cap: "5000000", held: "0", spent: "1200000", unknownCalls: 0 },
      allowedCommands: ["answer"],
    });
    const wire = JSON.stringify(view);
    for (const hidden of [
      "fixture-trace",
      "fixture-private",
      "tmp-credential-1",
      "goals_internal",
      "worker-7",
      "history",
      "ownerId",
      "entryId",
    ]) {
      expect(wire).not.toContain(hidden);
    }
    expect(stored).toEqual(before);
    expect(root.projectGoalView).toBe(projectGoalView);
  });

  it("keeps silent, awaiting answer, resource wait, stored result and unknown delivery apart", () => {
    const views = [
      goal({
        phase: "idle",
        delivery: "silent",
        waiting: [],
        latestResult: { version: "1", title: "日报", artifactId: "artifact-1" },
      }),
      goal({
        waiting: [
          {
            kind: "approval",
            actionId: "a1",
            runId: "run-1",
            messageId: "m-1",
            approvalVersion: "2",
            previewDigest: "h1",
            expiresAt: "2026-12-24T12:00:00.000Z",
            preview: "发送到 #报价",
          },
        ],
      }),
      goal({
        phase: "waiting_resource",
        waiting: [{ kind: "device", detail: "手机离线", retryAt: "2026-12-25T09:00:00.000Z" }],
      }),
      goal({
        phase: "review",
        delivery: "pending",
        latestResult: { version: "3", title: "对比表", artifactId: null },
        waiting: [{ kind: "uncertain", actionId: "a2", lastEvidence: "receipt-1" }],
      }),
      goal({ phase: "running", delivery: "uncertain", waiting: [] }),
    ].map((stored) => viewOf(projectGoalView(stored, owner)));

    expect(views.map((view) => view.phase)).toEqual([
      "idle",
      "waiting_input",
      "waiting_resource",
      "review",
      "running",
    ]);
    expect(views.map((view) => view.delivery)).toEqual([
      "silent",
      null,
      null,
      "pending",
      "uncertain",
    ]);
    expect(views.map((view) => view.waiting.map((item) => item.kind))).toEqual([
      [],
      ["approval"],
      ["device"],
      ["uncertain"],
      [],
    ]);
    expect(views.map((view) => view.latestResult)).toEqual([
      { version: "1", title: "日报", artifactRef: "artifact-1" },
      null,
      null,
      { version: "3", title: "对比表", artifactRef: null },
      null,
    ]);
    expect(
      new Set(
        views.map((view) =>
          JSON.stringify([view.phase, view.delivery, view.latestResult, view.waiting]),
        ),
      ).size,
    ).toBe(5);
  });

  it("never shows a delivery as accepted or confirmed without the recipient's receipt for that result", () => {
    const result = { version: "2", title: "对比表", artifactId: "artifact-1" };
    const cases: Array<[unknown, GoalView["delivery"], GoalView["delivery"]]> = [
      [{ version: "2", status: "confirmed" }, "confirmed", "confirmed"],
      [{ version: "2", status: "accepted" }, "confirmed", "accepted"],
      [null, "confirmed", "uncertain"],
      [{ version: "1", status: "confirmed" }, "confirmed", "uncertain"],
      [{ version: "2", status: "confirmed" }, "accepted", "accepted"],
      [null, "accepted", "uncertain"],
      [{ version: "2", status: "confirmed" }, "sending", "sending"],
    ];
    for (const [receipt, state, expected] of cases) {
      const answer = projectGoalView(
        goal({ latestResult: result, deliveryReceipt: receipt, delivery: state }),
        owner,
      );
      expect(answer, `${state} with ${JSON.stringify(receipt)}`).toMatchObject({
        delivery: expected,
      });
    }

    const faked = viewOf(
      projectGoalView(
        goal({
          latestResult: { ...result, delivered: true },
          delivery: "sending",
          delivered: true,
          success: true,
          confirmed: true,
          internal: { success: true },
        }),
        owner,
      ),
    );
    expect(faked.delivery).toBe("sending");
    expect(projectGoalView(goal({ delivery: "confirmed" }), owner)).toMatchObject({
      delivery: "uncertain",
    });
    expect(faked.latestResult).toEqual({
      version: "2",
      title: "对比表",
      artifactRef: "artifact-1",
    });
    expect(JSON.stringify(faked)).not.toMatch(/delivered|success|confirmed/);
  });

  it("answers a stranger, a removed entry and a missing goal with the same not_found and no summary", () => {
    const stranger: GoalViewer = { accountId: "u2", entries: [{ kind: "private", id: "chat-1" }] };
    const stillInTheSharedSpace: GoalViewer = {
      accountId: "u1",
      entries: [{ kind: "space", id: "space-1" }],
    };
    const anotherChat: GoalViewer = {
      accountId: "u1",
      entries: [{ kind: "private", id: "chat-2" }],
    };
    const noEntry: GoalViewer = { accountId: "u1", entries: [] };
    const spaceEntryWithTheChatId: GoalViewer = {
      accountId: "u1",
      entries: [{ kind: "space", id: "chat-1" }],
    };

    const answers = [
      stranger,
      stillInTheSharedSpace,
      anotherChat,
      noEntry,
      spaceEntryWithTheChatId,
    ].map((who) => projectGoalView(goal({ title: "机密报价", delivered: true }), who));
    answers.push(projectGoalView(null, owner));

    for (const answer of answers) {
      expect(answer).toEqual({ code: "not_found" });
      expect(JSON.stringify(answer)).toBe('{"code":"not_found"}');
      expect(Object.isFrozen(answer)).toBe(true);
    }

    const shared = goal({ audience: "space", entryId: "space-1" });
    expect(viewOf(projectGoalView(shared, member)).title).toBe("报价比较");
    const anotherMember: GoalViewer = {
      accountId: "u3",
      entries: [{ kind: "space", id: "space-1" }],
    };
    expect(viewOf(projectGoalView(shared, anotherMember)).allowedCommands).toEqual(["answer"]);
    expect(projectGoalView(shared, owner)).toEqual({ code: "not_found" });
    expect(
      projectGoalView(shared, { accountId: "u1", entries: [{ kind: "private", id: "space-1" }] }),
    ).toEqual({ code: "not_found" });
  });

  it("takes the owner and the allowed actions from the record, never from the viewer", () => {
    const forged = {
      ...owner,
      accountId: "u2",
      ownerId: "u1",
      spaceId: "chat-1",
      allowedCommands: ["stop"],
      lease: "worker-7",
    };
    expect(projectGoalView(goal(), forged)).toEqual({ code: "not_found" });
    const allowed = goal({ allowedCommands: ["answer", "revise"] });
    const extra = { ...owner, allowedCommands: ["stop"], ownerId: "u2", lease: "worker-7" };
    expect(viewOf(projectGoalView(allowed, extra)).allowedCommands).toEqual(["answer", "revise"]);
  });

  it("shows an older reader only the states it can interpret", () => {
    const stored = goal({
      waiting: [
        { kind: "handoff", actionId: "a1", secret: "fixture-private" },
        question,
        { kind: "approval", actionId: "a1" },
      ],
      allowedCommands: ["answer", "teleport", "answer", "revise"],
    });

    const view = viewOf(projectGoalView(stored, owner));

    expect(view.phase).toBe("waiting_input");
    expect(view.waiting).toEqual([question]);
    expect(view.allowedCommands).toEqual(["answer", "revise"]);
    expect(JSON.stringify(view)).not.toContain("fixture-private");
  });

  it("keeps private material out under odd keys and inside listed objects", () => {
    const stored = JSON.parse(`{
      "id": "${goalId}",
      "revision": "2",
      "ownerId": "u1",
      "audience": "private",
      "entryId": "chat-1",
      "phase": "waiting_input",
      "title": "报价比较",
      "lastProgress": { "summary": "已收集三份报价", "at": "2026-12-24T10:00:00.000Z", "trace": "fixture-trace" },
      "upcoming": null,
      "waiting": [],
      "latestResult": {
        "version": "2",
        "title": "对比表",
        "artifactId": "artifact-1",
        "signedUrl": "tmp-signed-access"
      },
      "delivery": "pending",
      "deliveryReceipt": { "version": "2", "status": "accepted", "device": "device-9" },
      "budget": { "unit": "USD", "cap": "5000000", "held": "0", "spent": "1200000", "unknownCalls": 0, "internalHeld": "9" },
      "allowedCommands": ["answer"],
      "internal": { "secret": "fixture-private" },
      "__proto__": { "polluted": true },
      "constructor": { "prototype": { "polluted": true } }
    }`);

    const view = viewOf(projectGoalView(stored, owner));

    expect(Object.keys(view).sort()).toEqual(
      [
        "allowedCommands",
        "budget",
        "delivery",
        "id",
        "lastProgress",
        "latestResult",
        "phase",
        "revision",
        "title",
        "upcoming",
        "waiting",
      ].sort(),
    );
    expect(Object.getPrototypeOf(view)).toBe(Object.prototype);
    expect(Object.hasOwn(view, "__proto__")).toBe(false);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(view.lastProgress).toEqual({
      summary: "已收集三份报价",
      at: "2026-12-24T10:00:00.000Z",
    });
    expect(view.latestResult).toEqual({ version: "2", title: "对比表", artifactRef: "artifact-1" });
    expect(view.budget).toEqual({
      unit: "USD",
      cap: "5000000",
      held: "0",
      spent: "1200000",
      unknownCalls: 0,
    });
    expect(view.delivery).toBe("pending");
    expect(JSON.stringify(view)).not.toMatch(/fixture-|signed|internalHeld|polluted|device-9/);
  });

  it("adds no personal goal body to the public thread events", () => {
    expect(ProductEventType.options.filter((type) => type.includes("goal"))).toEqual([]);
  });

  it("rejects malformed stored goals and viewers", () => {
    const badGoals: unknown[] = [
      goal({ revision: "0" }),
      goal({ revision: "9223372036854775808" }),
      goal({ revision: "01" }),
      goal({ revision: "1.0" }),
      goal({ revision: 2 }),
      goal({ title: "" }),
      goal({ phase: "archived" }),
      goal({ delivery: "delivered" }),
      goal({ audience: "public" }),
      goal({ deliveryReceipt: { version: "2", status: "delivered" } }),
      goal({ latestResult: { version: "x", title: "对比表", artifactId: null } }),
      goal({ upcoming: { at: "2026-12-25T09:00", timezone: "Mars/Olympus" } }),
      goal({ budget: { unit: "USD", cap: "1", held: "0", spent: "0", unknownCalls: -1 } }),
      goal({ budget: { unit: "USD", cap: "1", held: "0", spent: "0", unknownCalls: NaN } }),
    ];
    for (const stored of badGoals) {
      expect(() => projectGoalView(stored, owner), JSON.stringify(stored)).toThrow(z.ZodError);
    }

    const badViewers: unknown[] = [
      { accountId: "u1" },
      { entries: [] },
      { accountId: "", entries: [] },
      { accountId: "u1", entries: [{ kind: "member", id: "chat-1" }] },
      { accountId: "u1", entries: [{ kind: "private", id: "chat\u00001" }] },
      null,
    ];
    for (const who of badViewers) {
      expect(() => projectGoalView(goal(), who), JSON.stringify(who)).toThrow(z.ZodError);
    }
  });
});
