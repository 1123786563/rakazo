import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import * as root from "../index.js";
import type {
  GoalCommand,
  GoalControlCommand,
  GoalRevisionCommand,
  GoalRevisionPatch,
} from "./commands.js";
import { toGoalCommand } from "./commands.js";

const pauseIntent = {
  goalId: "41d65634-4d33-40d6-882b-e658beac56ec",
  commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  expectedRevision: "1",
  op: "pause",
};

const reviseIntent = (changes: Record<string, unknown>) => ({
  ...pauseIntent,
  op: "revise",
  commandId: "6a2d6f72-9f3e-4c1a-8d5b-2e4f7a1c9b03",
  ...changes,
});

function revise(intent: unknown): GoalRevisionPatch {
  const command = toGoalCommand(intent) as GoalRevisionCommand;
  return command.patch;
}

function control(intent: unknown): GoalControlCommand {
  const command: GoalCommand = toGoalCommand(intent);
  if (command.op === "revise") throw new Error("expected a control command");
  return command;
}

describe("turning an intent into a goal command", () => {
  it("gives the same pause the same command identity every time", () => {
    const first = control(pauseIntent);
    expect(control(structuredClone(pauseIntent))).toEqual(first);
    expect(first).toEqual(pauseIntent);
    expect(Object.keys(first).sort()).toEqual(["commandId", "expectedRevision", "goalId", "op"]);

    expect(control({ ...pauseIntent, op: "resume" }).op).toBe("resume");
    expect(control({ ...pauseIntent, op: "stop" }).op).toBe("stop");
    expect(control({ ...pauseIntent, op: "stop" })).toEqual({
      goalId: pauseIntent.goalId,
      commandId: pauseIntent.commandId,
      expectedRevision: "1",
      op: "stop",
    });
  });

  it("keeps an omitted schedule apart from one the user clears", () => {
    const kept = revise(reviseIntent({ instruction: "跟踪四份报价" }));
    expect(Object.keys(kept)).toEqual(["instruction"]);

    const cleared = revise(reviseIntent({ instruction: "跟踪四份报价", schedule: null }));
    expect(Object.keys(cleared).sort()).toEqual(["instruction", "schedule"]);
    expect(cleared.schedule).toBeNull();

    const moved = revise(
      reviseIntent({
        instruction: "跟踪四份报价",
        schedule: { zone: "Asia/Shanghai", at: "08:30" },
      }),
    );
    expect(moved.schedule).toEqual({ zone: "Asia/Shanghai", at: "08:30" });

    const keptOnWire = JSON.parse(JSON.stringify(kept)) as GoalRevisionPatch;
    const clearedOnWire = JSON.parse(JSON.stringify(cleared)) as GoalRevisionPatch;
    expect([keptOnWire, clearedOnWire]).toEqual([kept, cleared]);
    expect("schedule" in keptOnWire).toBe(false);
    expect("schedule" in clearedOnWire).toBe(true);
    expect(revise(reviseIntent({ instruction: "跟踪四份报价", schedule: null }))).toEqual(cleared);
  });

  it("refuses revisions outside 1 to 9223372036854775807", () => {
    const outOfRange = [
      "0",
      "9223372036854775808",
      "-1",
      "01",
      "1.0",
      "1e3",
      " 1",
      "",
      "+1",
      "\u0661\u0662",
      "0x1",
      "92233720368547758070000",
      1,
      null,
      {},
    ];
    for (const expectedRevision of outOfRange) {
      expect(() => control({ ...pauseIntent, expectedRevision }), String(expectedRevision)).toThrow(
        ZodError,
      );
      expect(() => revise(reviseIntent({ instruction: "x", expectedRevision }))).toThrow(ZodError);
    }
    for (const expectedRevision of ["1", "9007199254740993", "9223372036854775807"]) {
      expect(control({ ...pauseIntent, expectedRevision }).expectedRevision).toBe(expectedRevision);
    }
  });

  it("refuses a client that reports what the goal did", () => {
    const forged = [
      { phase: "paused" },
      { status: "completed" },
      { result: { ok: true } },
      { revision: "2" },
      { generation: 2 },
      { grantEpoch: 2 },
      { applied: true },
      { runId: "r1" },
    ];
    for (const extra of forged) {
      expect(() => control({ ...pauseIntent, ...extra })).toThrow(ZodError);
      expect(() => revise(reviseIntent({ instruction: "x", ...extra }))).toThrow(ZodError);
    }
    for (const op of ["complete", "execute", "finish", "review", "answer", "Pause", ""]) {
      expect(() => toGoalCommand({ ...pauseIntent, op }), op).toThrow(ZodError);
    }
  });

  it("refuses resume options riding on a stop or any change riding on a control command", () => {
    const riding = [
      { resume: true },
      { resumeAt: "2026-01-01T00:00:00Z" },
      { schedule: { zone: "Asia/Shanghai", at: "09:00" } },
      { instruction: "继续" },
      { patch: { instruction: "继续" } },
      { op2: "resume" },
    ];
    for (const extra of riding) {
      for (const op of ["stop", "pause", "resume"]) {
        expect(() => control({ ...pauseIntent, op, ...extra })).toThrow(ZodError);
      }
    }
  });

  it("refuses a revise that changes nothing or names a field the user cannot change", () => {
    expect(() => revise(reviseIntent({}))).toThrow(ZodError);
    expect(() => revise(reviseIntent({ schedule: undefined }))).toThrow(ZodError);
    for (const extra of [
      { ownerId: "u2" },
      { spaceId: "s2" },
      { botId: "b2" },
      { threadId: "t2" },
      { policySelection: { mode: "read" } },
    ]) {
      expect(() => revise(reviseIntent({ instruction: "x", ...extra }))).toThrow(ZodError);
    }
  });

  it("checks changed values as strictly as a new goal and never clears a required one", () => {
    const invalid = [
      { instruction: "   " },
      { instruction: null },
      { sourceSelections: [""] },
      { sourceSelections: ["p\u0000q"] },
      { budgetSelection: { capMicros: "-1", currency: "USD" } },
      { budgetSelection: { capMicros: "10", currency: "usd" } },
      { budgetSelection: null },
      { schedule: { zone: "Mars/Olympus", at: "09:00" } },
      { schedule: { zone: "Asia/Shanghai", at: "24:00" } },
    ];
    for (const changes of invalid) {
      expect(() => revise(reviseIntent(changes))).toThrow(ZodError);
    }
    expect(
      revise(
        reviseIntent({ budgetSelection: { capMicros: "9223372036854775807", currency: "USD" } }),
      ),
    ).toEqual({ budgetSelection: { capMicros: "9223372036854775807", currency: "USD" } });
  });

  it("leaves the intent as the caller wrote it and names the goal and the command by uuid", () => {
    const intent = reviseIntent({ sourceSelections: ["p2", "p1", "p2"], schedule: null });
    const before = structuredClone(intent);
    const command: GoalCommand = toGoalCommand(intent);

    expect(intent).toEqual(before);
    expect(command).toEqual({
      goalId: pauseIntent.goalId,
      commandId: "6a2d6f72-9f3e-4c1a-8d5b-2e4f7a1c9b03",
      expectedRevision: "1",
      op: "revise",
      patch: { sourceSelections: ["p2", "p1"], schedule: null },
    });
    expect(() => control({ ...pauseIntent, goalId: "goal-1" })).toThrow(ZodError);
    expect(() => control({ ...pauseIntent, commandId: "cmd-1" })).toThrow(ZodError);
    for (const notAnIntent of [null, undefined, "pause", 1, [], {}]) {
      expect(() => toGoalCommand(notAnIntent)).toThrow(ZodError);
    }
  });

  it("offers the converter at the package root", () => {
    expect(Object.keys(root)).toContain("toGoalCommand");
    expect(root.toGoalCommand(pauseIntent)).toEqual(pauseIntent);
  });
});
