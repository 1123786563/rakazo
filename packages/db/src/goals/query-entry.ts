/**
 * The goal queries other packages may call. Each one still proves the session's scope before it
 * reads, so a reader never sees another member's or tenant's goals.
 */

export { readGoalHistory } from "./history.js";
export { listGoals } from "./list.js";
export { hasPendingGoalApproval, readGoal } from "./read.js";
