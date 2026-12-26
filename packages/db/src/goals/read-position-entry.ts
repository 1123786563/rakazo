/**
 * Marks a goal result read for its owner. Version refusals are ClientErrors with code
 * `invalid_result_version` or `future_result`. Goals the caller may not see or change
 * raise IsolationError.
 */
export { markResultReadIn, type ReadScope } from "./read-position.js";
export { type GoalMembership, publishGoalChangeIn } from "./signal.js";
