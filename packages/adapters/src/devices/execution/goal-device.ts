/** The device side of a goal's computer work. */
export type GoalDevice = {
  /** The device the user bound the goal to. No other device ever receives the work. */
  readonly bound: string;
  /** Devices that are online and paired right now. */
  readonly available: readonly string[];
  /** Actions the bound device still grants the account. */
  readonly grants: readonly string[];
  /** True while the bound device is still paired to the account and session the goal authorized. */
  readonly paired: boolean;
};

/** What the step asks for and whether the goal still runs. */
export type GoalDevicePolicy = {
  /** The action the step asks the bound device to run. */
  readonly action: string;
  /** True once the goal stopped or paused: nothing is dispatched to any device. */
  readonly stopped: boolean;
};

/** What the native device invocation says about this attempt. */
export type DeviceClaimState = "not_started" | "claimed";

/** Why a plan holds instead of dispatching. Each names a restricted way to recover. */
export type DeviceWaitReason =
  | "goal_stopped"
  | "device_unpaired"
  | "permission_missing"
  | "device_offline"
  | "in_progress";

/**
 * `dispatch` sends to the bound device now. `wait` holds for the named reason and never reroutes:
 * only the bound device, back online as the same paired device that grants the action, can
 * receive the work. `uncertain` means the device claimed the work and then lost contact or its
 * pairing changed: it may have run on the device side, so reconcile and never resend or switch.
 * A device substitution is the user's explicit choice and rebinds the goal; the plan never
 * routes to another available device, and a stopped goal dispatches nothing.
 */
export type DeviceActionPlan =
  | { readonly action: "dispatch"; readonly device: string }
  | { readonly action: "wait"; readonly device: string; readonly reason: DeviceWaitReason }
  | { readonly action: "uncertain"; readonly device: string };

function requireName(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0)
    throw new TypeError(`A device plan needs a ${field}`);
  return value;
}

export function planDeviceAction(
  device: GoalDevice,
  claimState: DeviceClaimState,
  policy: GoalDevicePolicy,
): DeviceActionPlan {
  const bound = requireName(device.bound, "bound device");
  const action = requireName(policy.action, "device action");
  if (claimState !== "not_started" && claimState !== "claimed")
    throw new TypeError("Unknown device claim state");
  const online = device.available.includes(bound);

  if (claimState === "claimed") {
    // The device took the work. While it is here as the same paired device, wait for its answer.
    if (online && device.paired) return { action: "wait", device: bound, reason: "in_progress" };
    return { action: "uncertain", device: bound };
  }
  if (policy.stopped) return { action: "wait", device: bound, reason: "goal_stopped" };
  if (!device.paired) return { action: "wait", device: bound, reason: "device_unpaired" };
  if (!device.grants.includes(action))
    return { action: "wait", device: bound, reason: "permission_missing" };
  if (!online) return { action: "wait", device: bound, reason: "device_offline" };
  return { action: "dispatch", device: bound };
}
