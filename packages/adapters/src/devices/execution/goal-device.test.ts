import { describe, expect, it } from "vitest";
import type {
  DeviceActionPlan,
  DeviceClaimState,
  DeviceWaitReason,
  GoalDevice,
  GoalDevicePolicy,
} from "./goal-device.js";
import { planDeviceAction } from "./goal-device.js";

// TASK-0029 §6: the goal is bound to d1; only d2 is available right now; nothing was claimed yet.
const at = (
  device: Partial<GoalDevice>,
  state: DeviceClaimState,
  changes: Partial<GoalDevicePolicy> = {},
): DeviceActionPlan =>
  planDeviceAction(
    { bound: "d1", available: ["d1"], grants: ["usage.read"], paired: true, ...device },
    state,
    { action: "usage.read", stopped: false, ...changes },
  );
const blocker = (plan: DeviceActionPlan): DeviceWaitReason | undefined =>
  plan.action === "wait" ? plan.reason : undefined;

describe("planDeviceAction", () => {
  it("waits for the bound device when it is offline and the work has not started", () => {
    const plan = at({ available: ["d2"] }, "not_started");

    expect(plan).toEqual({ action: "wait", device: "d1", reason: "device_offline" });
    expect(JSON.stringify(plan)).not.toContain("d2");
  });

  it("dispatches to the bound device only after it is back and still authorized", () => {
    expect(at({ available: ["d1", "d2"] }, "not_started")).toEqual({
      action: "dispatch",
      device: "d1",
    });
    expect(at({ available: ["d1"] }, "not_started")).toEqual({ action: "dispatch", device: "d1" });
    expect(at({ available: [] }, "not_started")).toEqual({
      action: "wait",
      device: "d1",
      reason: "device_offline",
    });
  });

  it("waits for the answer while the bound device that claimed the work is still connected", () => {
    expect(at({ available: ["d1", "d2"] }, "claimed")).toEqual({
      action: "wait",
      device: "d1",
      reason: "in_progress",
    });
  });

  it("marks claimed work as uncertain once its device lost contact and never resends it", () => {
    const uncertain = { action: "uncertain", device: "d1" };

    expect(at({ available: ["d2"] }, "claimed")).toEqual(uncertain);
    expect(at({ available: [] }, "claimed")).toEqual(uncertain);
    expect(at({ available: ["d2"] }, "claimed")).toEqual(at({ available: ["d2"] }, "claimed"));
  });

  it("marks claimed work as uncertain when the pairing or the account changed", () => {
    expect(at({ available: ["d1"], paired: false }, "claimed")).toEqual({
      action: "uncertain",
      device: "d1",
    });
  });

  it("does not dispatch after the goal stopped, even when the bound device is online", () => {
    expect(at({ available: ["d1", "d2"] }, "not_started", { stopped: true })).toEqual({
      action: "wait",
      device: "d1",
      reason: "goal_stopped",
    });
    expect(at({ available: ["d1"] }, "claimed", { stopped: true })).toEqual({
      action: "wait",
      device: "d1",
      reason: "in_progress",
    });
    expect(at({ available: [] }, "claimed", { stopped: true })).toEqual({
      action: "uncertain",
      device: "d1",
    });
  });

  it("waits when the bound device was unpaired or no longer grants the action", () => {
    expect(at({ paired: false }, "not_started")).toEqual({
      action: "wait",
      device: "d1",
      reason: "device_unpaired",
    });
    expect(at({ grants: ["files.write"] }, "not_started")).toEqual({
      action: "wait",
      device: "d1",
      reason: "permission_missing",
    });
    expect(at({ grants: [] }, "not_started")).toEqual({
      action: "wait",
      device: "d1",
      reason: "permission_missing",
    });
  });

  it("never hands the work to another device, however available or capable", () => {
    const other = { available: ["d2"], grants: ["usage.read"], paired: false };
    const plans = [
      at(other, "not_started"),
      at({ available: ["d2"], grants: ["files.write"] }, "not_started"),
      at({ available: ["d2"] }, "claimed"),
      at({ available: ["d1", "d2"] }, "not_started", { stopped: true }),
    ];

    for (const plan of plans) {
      expect(plan.device).toBe("d1");
      expect(JSON.stringify(plan)).not.toContain("d2");
      expect(plan.action).not.toBe("dispatch");
    }
  });

  it("names the blocker in a fixed order", () => {
    const blocked = { available: [] as string[], grants: [] as string[], paired: false };

    expect(at(blocked, "not_started", { stopped: true })).toEqual({
      action: "wait",
      device: "d1",
      reason: "goal_stopped",
    });
    expect(blocker(at(blocked, "not_started"))).toBe("device_unpaired");
    expect(blocker(at({ ...blocked, paired: true }, "not_started"))).toBe("permission_missing");
    expect(blocker(at({ ...blocked, paired: true, grants: ["usage.read"] }, "not_started"))).toBe(
      "device_offline",
    );
    expect(blocker(at({}, "not_started"))).toBeUndefined();
  });

  it("refuses a claim state it does not know", () => {
    expect(() => at({}, "expired" as never)).toThrow(TypeError);
    expect(() => at({ bound: "" }, "not_started")).toThrow(TypeError);
    expect(() => at({}, "not_started", { action: "" })).toThrow(TypeError);
  });

  it("dispatches exactly when the bound device is online, paired, granted and the goal runs", () => {
    let dispatched = 0;
    for (const online of [[], ["d2"], ["d1"], ["d1", "d2"]])
      for (const paired of [true, false])
        for (const granted of [true, false])
          for (const stopped of [true, false])
            for (const state of ["not_started", "claimed"] as const) {
              const plan = at(
                { available: online, paired, grants: granted ? ["usage.read"] : [] },
                state,
                { stopped },
              );
              const mayDispatch =
                state === "not_started" && !stopped && paired && granted && online.includes("d1");

              expect(plan.device).toBe("d1");
              expect(plan.action === "dispatch").toBe(mayDispatch);
              if (plan.action === "dispatch") dispatched += 1;
              if (state === "claimed" && !(online.includes("d1") && paired))
                expect(plan).toEqual({ action: "uncertain", device: "d1" });
            }
    expect(dispatched).toBe(2);
  });
});
