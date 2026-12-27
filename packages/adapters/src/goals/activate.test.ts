import { expect, it, vi } from "vitest";
import { createGoalActivation } from "./activate.js";
import type { FollowUpWake } from "./timer.js";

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
