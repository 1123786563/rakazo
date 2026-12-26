import { createHash } from "node:crypto";
import { stableJsonValue } from "./approval-effect-key.js";

const digestOf = (value: string) => createHash("sha256").update(value).digest("hex");

function requireName(value: string, field: string): string {
  if (value.length === 0) throw new TypeError(`A goal action needs a ${field}`);
  return value;
}

/**
 * Stable number of one business action a goal performs: its goal, the user's intent, the object
 * it works on and which scheduled occurrence it is. Run, attempt and model-call ids are left out,
 * so a retry keeps the number, and a deliberate resend takes a new intent to get a new one.
 * `subject` holds stable ids and versions only. A display name or an address that can change or
 * that must stay private belongs to the request the approval froze, not here.
 */
export function goalActionKey(
  goal: string,
  intent: string,
  subject: Record<string, unknown>,
  occurrence: string,
): string {
  const identity = stableJsonValue({
    goal: requireName(goal, "goal"),
    intent: requireName(intent, "intent"),
    subject,
    occurrence: requireName(occurrence, "occurrence"),
  });
  return `ga1:${digestOf(identity)}`;
}

/**
 * Digest of the exact request an approval covers. Store it with the approval and compare it
 * before the request is sent or an earlier approval is reused: the same action number with
 * another digest is a different request, which the first approval does not cover.
 */
export function goalActionRequestDigest(request: Record<string, unknown>): string {
  return digestOf(stableJsonValue(request));
}
