import { describe, expect, it } from "vitest";
import type { GoalJob, GoalJobPayload, GoalJobStage } from "./goal-job-key.js";
import { goalJobKey } from "./goal-job-key.js";

const timer = { stage: "timer", workId: "g1/t1", generation: "3" };

/** Builds a job that must be refused, and returns the refusal. */
function refusal(input: unknown): TypeError {
  try {
    goalJobKey(input);
  } catch (error) {
    if (error instanceof TypeError) return error;
    throw error;
  }
  throw new Error("The job was built");
}

describe("goalJobKey", () => {
  it("builds the stable key and an identifier-only payload for a timer due item", () => {
    const job: GoalJob = goalJobKey(timer);

    expect(job).toStrictEqual({
      key: 'goal.job:["timer","g1/t1","3"]',
      payload: { version: 1, stage: "timer", workId: "g1/t1", generation: "3" },
    });
  });

  it("rebuilds the same key for the same due item", () => {
    expect(goalJobKey({ ...timer })).toStrictEqual(goalJobKey(timer));
  });

  it("gives each stage and the next generation their own key", () => {
    const stages: GoalJobStage[] = ["timer", "attempt", "delivery"];
    const jobs = stages.map((stage) => goalJobKey({ ...timer, stage }));
    const next: GoalJobPayload = goalJobKey({ ...timer, generation: "4" }).payload;

    expect(jobs.map((job) => job.key)).toStrictEqual([
      'goal.job:["timer","g1/t1","3"]',
      'goal.job:["attempt","g1/t1","3"]',
      'goal.job:["delivery","g1/t1","3"]',
    ]);
    expect(jobs.map((job) => job.payload.stage)).toStrictEqual(stages);
    expect(next).toStrictEqual({ version: 1, stage: "timer", workId: "g1/t1", generation: "4" });
    expect(goalJobKey({ ...timer, generation: "4" }).key).toBe('goal.job:["timer","g1/t1","4"]');
  });

  it("keeps the tuple's boundaries when ids share characters", () => {
    const keys = [
      { stage: "timer", workId: "g1/t1", generation: "23" },
      { stage: "timer", workId: "g1/t12", generation: "3" },
      { stage: "timer", workId: "g1", generation: "123" },
      { stage: "attempt", workId: "g1/t1", generation: "23" },
    ].map((input) => goalJobKey(input).key);

    expect(new Set(keys).size).toBe(keys.length);
  });

  it("refuses an input without a generation", () => {
    expect(refusal({ stage: "timer", workId: "g1/t1" })).toBeInstanceOf(TypeError);
    expect(refusal({ ...timer, generation: undefined })).toBeInstanceOf(TypeError);
  });

  it("refuses a body, a queue name or any other field beside the three", () => {
    const extras = [
      "body",
      "queueName",
      "token",
      "authorization",
      "headers",
      "address",
      "url",
      "version",
      "route",
    ];

    for (const field of extras) {
      expect(refusal({ ...timer, [field]: "leak" }), field).toBeInstanceOf(TypeError);
    }
    expect(refusal({ ...timer, body: undefined })).toBeInstanceOf(TypeError);
  });

  it("refuses a stage the job table does not know", () => {
    for (const stage of ["expire", "", "Timer", 1, null]) {
      expect(refusal({ ...timer, stage }), String(stage)).toBeInstanceOf(TypeError);
    }
  });

  it("refuses a work id that is not a plain identifier", () => {
    const workIds = [
      "",
      "https://hooks.example.test/x",
      "g1/t1/t2",
      "g1/",
      "/t1",
      "g1 t1",
      "g1@example.test",
      "g1:secret",
      "g1?x=1",
      "g1#fragment",
      "g1%2Ft1",
      "g1.",
      ".",
      "-g1",
      "_g1",
      7,
      null,
    ];

    for (const workId of workIds) {
      expect(refusal({ ...timer, workId }), String(workId)).toBeInstanceOf(TypeError);
    }
  });

  it("keeps work ids within 192 characters", () => {
    const longest = "a".repeat(192);

    expect(goalJobKey({ ...timer, workId: longest }).payload.workId).toBe(longest);
    expect(refusal({ ...timer, workId: "a".repeat(193) })).toBeInstanceOf(TypeError);
  });

  it("accepts only a non-zero decimal generation within a signed 64-bit integer", () => {
    expect(goalJobKey({ ...timer, generation: "9223372036854775807" }).key).toBe(
      'goal.job:["timer","g1/t1","9223372036854775807"]',
    );
    expect(goalJobKey({ ...timer, generation: "1" }).payload.generation).toBe("1");

    for (const generation of [
      "0",
      "01",
      "9223372036854775808",
      "-1",
      "3.0",
      "3 ",
      " 3",
      "1e3",
      "three",
      "",
      3,
      true,
      null,
    ]) {
      expect(refusal({ ...timer, generation }), String(generation)).toBeInstanceOf(TypeError);
    }
  });

  it("takes the ids of runs, UUIDs and cuids", () => {
    const keys = [
      { stage: "attempt", workId: "r1", generation: "1" },
      { stage: "attempt", workId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c", generation: "2" },
      { stage: "delivery", workId: "d1", generation: "5" },
      { stage: "timer", workId: "clx9k2s3h0000qwer1t2y3u4i", generation: "3" },
    ].map((input) => goalJobKey(input).key);

    expect(keys).toStrictEqual([
      'goal.job:["attempt","r1","1"]',
      'goal.job:["attempt","451c1563-b4a7-4f4c-9ad5-a8b06c31144c","2"]',
      'goal.job:["delivery","d1","5"]',
      'goal.job:["timer","clx9k2s3h0000qwer1t2y3u4i","3"]',
    ]);
  });

  it("refuses an input that is not an object", () => {
    for (const input of [null, "timer", 42, true, ["timer", "g1/t1", "3"]]) {
      expect(refusal(input), String(input)).toBeInstanceOf(TypeError);
    }
  });
});
