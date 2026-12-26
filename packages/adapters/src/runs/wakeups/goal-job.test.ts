import type { BackgroundJob, GoalJobHandlers, GoalJobPayload } from "@rakazo/adapter-kit";
import {
  dispatchGoalJob,
  goalJobKey,
  jobDeferral,
  parseBackgroundJob,
  RetryJobLaterError,
} from "@rakazo/adapter-kit";
import { describe, expect, it, vi } from "vitest";
import { createBackgroundJobHandlers } from "./background-job-handlers.js";

type HandlerDeps = Parameters<typeof createBackgroundJobHandlers>[0];

const timerPayload = (): GoalJobPayload => ({
  version: 1,
  stage: "timer",
  workId: "g1/t1",
  generation: "3",
});

const timerJob = (): BackgroundJob => parseBackgroundJob("goal.recover", timerPayload());

const handlersWith = (goalJobHandlers?: GoalJobHandlers) =>
  createBackgroundJobHandlers({ goalJobHandlers } as unknown as HandlerDeps);

/** A payload a queue should never hold; typed as a job only to get past the compiler. */
const jobHolding = (payload: unknown): BackgroundJob =>
  ({ name: "goal.recover", payload }) as unknown as BackgroundJob;

describe("goal.recover", () => {
  it("hands a valid timer recovery job to its stage reader once with the original identifiers", async () => {
    const timer = vi.fn(async () => undefined);
    const attempt = vi.fn(async () => undefined);
    const job = timerJob();

    expect(job).toStrictEqual({ name: "goal.recover", payload: timerPayload() });
    expect(await dispatchGoalJob(job, { timer, attempt })).toBe("handled");
    expect(timer).toHaveBeenCalledTimes(1);
    expect(timer).toHaveBeenCalledWith(timerPayload());
    expect(attempt).not.toHaveBeenCalled();
  });

  it("takes the payload goalJobKey builds as the one the registry reads", () => {
    const built = goalJobKey({ stage: "timer", workId: "g1/t1", generation: "3" });

    expect(built.payload).toStrictEqual(timerPayload());
    expect(parseBackgroundJob("goal.recover", built.payload)).toStrictEqual({
      name: "goal.recover",
      payload: timerPayload(),
    });
  });

  it("hands each stage to the reader wired for that stage", async () => {
    const readers = {
      timer: vi.fn(async () => undefined),
      attempt: vi.fn(async () => undefined),
      delivery: vi.fn(async () => undefined),
    };

    for (const stage of ["timer", "attempt", "delivery"] as const) {
      const job = parseBackgroundJob("goal.recover", { ...timerPayload(), stage });
      expect(await dispatchGoalJob(job, readers), stage).toBe("handled");
      expect(readers[stage], stage).toHaveBeenCalledTimes(1);
    }
  });

  it("runs no reader for a job it cannot read", async () => {
    const timer = vi.fn(async () => undefined);
    const all = { timer, attempt: timer, delivery: timer };
    const routine = parseBackgroundJob("routine.wakeup", {
      routineId: "r1",
      scheduledFor: "2026-01-15T07:00:00+08:00",
    });
    // A recovery payload under another job's name is still that other job.
    const mislabelled = {
      name: "routine.wakeup",
      payload: timerPayload(),
    } as unknown as BackgroundJob;
    const unreadable = [
      jobHolding({ ...timerPayload(), version: 2 }),
      jobHolding({ ...timerPayload(), stage: "hourly" }),
      jobHolding({ ...timerPayload(), workId: "g1 t1" }),
      jobHolding({ ...timerPayload(), generation: "0" }),
      jobHolding({ ...timerPayload(), body: "run anything" }),
      routine,
      mislabelled,
    ];

    for (const job of unreadable) {
      expect(await dispatchGoalJob(job, all), JSON.stringify(job.payload)).toBe("retry");
    }
    expect(timer).not.toHaveBeenCalled();
  });

  it("refuses at the registry everything goalJobKey refuses", () => {
    const invalid = [
      { ...timerPayload(), version: 2 },
      { ...timerPayload(), stage: "hourly" },
      { ...timerPayload(), workId: "" },
      { ...timerPayload(), workId: "g1 t1" },
      { ...timerPayload(), workId: "g1/t1/t2" },
      { ...timerPayload(), workId: "a".repeat(193) },
      { ...timerPayload(), generation: "" },
      { ...timerPayload(), generation: "0" },
      { ...timerPayload(), generation: "01" },
      { ...timerPayload(), generation: "abc" },
      { ...timerPayload(), generation: "9223372036854775808" },
      { ...timerPayload(), body: "run anything" },
    ];

    for (const payload of invalid) {
      expect(() => parseBackgroundJob("goal.recover", payload), JSON.stringify(payload)).toThrow();
    }
  });

  it("returns retry without a callback when the job's stage has no reader", async () => {
    const attempt = vi.fn(async () => undefined);

    expect(await dispatchGoalJob(timerJob(), {})).toBe("retry");
    expect(await dispatchGoalJob(timerJob(), { attempt })).toBe("retry");
    expect(attempt).not.toHaveBeenCalled();
  });

  it("lets a reader's failure fail the job instead of reporting it handled", async () => {
    const timer = vi.fn(async () => {
      throw new Error("re-read failed");
    });

    await expect(dispatchGoalJob(timerJob(), { timer })).rejects.toThrow("re-read failed");
  });

  it("holds the queued job for a minute when no reader is wired for its stage", async () => {
    const attempt = vi.fn(async () => undefined);
    const tables = [handlersWith(), handlersWith({ attempt })];

    for (const handlers of tables) {
      let error: unknown;
      expect(Object.keys(handlers)).toContain("goal.recover");
      await handlers["goal.recover"]?.(timerPayload()).catch((caught: unknown) => {
        error = caught;
      });

      expect(error).toBeInstanceOf(RetryJobLaterError);
      expect(error).toMatchObject({ delayMs: 60_000 });
      expect(jobDeferral(error)).toBe("held");
    }
    expect(attempt).not.toHaveBeenCalled();
  });

  it("runs the wired stage reader once from the job table and resolves the job", async () => {
    const timer = vi.fn(async () => undefined);
    const attempt = vi.fn(async () => undefined);

    await handlersWith({ timer, attempt })["goal.recover"]?.(timerPayload());

    expect(timer).toHaveBeenCalledTimes(1);
    expect(timer).toHaveBeenCalledWith(timerPayload());
    expect(attempt).not.toHaveBeenCalled();
  });
});
