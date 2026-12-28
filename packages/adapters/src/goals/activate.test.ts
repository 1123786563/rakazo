import { expect, it, vi } from "vitest";
import { createGoalActivation } from "./activate.js";
import type { FollowUpWake } from "./timer.js";
import { FollowUpWakes } from "./timer.js";

const wake: FollowUpWake = {
  goalId: "goal",
  timerId: "source",
  version: "1",
  scheduledFor: new Date("2026-01-16T09:00:00.123Z"),
};

it.each([
  { goalId: "other" },
  { timerId: "other" },
  { version: "2" },
  { scheduledFor: new Date(wake.scheduledFor.getTime() + 1) },
])("refuses a stale appointment before and after registration when %o changes", async (change) => {
  const register = vi.fn();
  const activation = createGoalActivation({ enqueueIn: vi.fn(), cancelIn: vi.fn() }, { register });
  const changed = { ...wake, ...change };
  expect(await activation.registerGoalActivation(wake, async () => changed)).toBeUndefined();
  expect(register).not.toHaveBeenCalled();

  const read = async () => (register.mock.calls.length ? changed : wake);
  expect(await activation.registerGoalActivation(wake, read)).toBeUndefined();
  expect(register).toHaveBeenCalledExactlyOnceWith(wake);
});

function registration() {
  const due = vi.fn();
  const setTimer = vi.fn<(fire: () => void, delay: number) => ReturnType<typeof setTimeout>>();
  const clearTimer = vi.fn<typeof clearTimeout>();
  const wakes = new FollowUpWakes({ due, setTimer, clearTimer, now: () => wake.scheduledFor });
  const activation = createGoalActivation({ enqueueIn: vi.fn(), cancelIn: vi.fn() }, wakes);
  return { activation, setTimer, due };
}

it("registers between two matching reads and returns the fresh result", async () => {
  const { activation, setTimer } = registration();
  const fresh = { ...wake, scheduledFor: new Date(wake.scheduledFor) };
  const read = vi
    .fn<() => Promise<typeof wake>>()
    .mockImplementationOnce(async () => {
      expect(setTimer).not.toHaveBeenCalled();
      return { ...wake };
    })
    .mockImplementationOnce(async () => {
      expect(setTimer).toHaveBeenCalledOnce();
      return fresh;
    });
  expect(await activation.registerGoalActivation(wake, read)).toBe(fresh);
  expect(read.mock.calls).toEqual([[wake], [wake]]);
});

it("returns no registration but leaves the pending callback if the second read differs", async () => {
  const { activation, setTimer, due } = registration();
  const read = vi
    .fn<() => Promise<typeof wake>>()
    .mockResolvedValueOnce(wake)
    .mockResolvedValueOnce({ ...wake, version: "2" });
  expect(await activation.registerGoalActivation(wake, read)).toBeUndefined();
  expect(read).toHaveBeenCalledTimes(2);
  expect(setTimer).toHaveBeenCalledOnce();
  const callback = setTimer.mock.calls[0]![0];
  callback();
  expect(due).toHaveBeenCalledExactlyOnceWith(
    { goalId: wake.goalId, timerId: wake.timerId },
    wake.version,
    wake.scheduledFor,
  );
});
