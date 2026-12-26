import { createHash } from "node:crypto";
import { stableJsonValue } from "@rakazo/core/node/approval-effect-key";

/** What a person checks before approving one goal action. The builder freezes it. */
export type ApprovalPreview = {
  /** The destination by its real id, under the name the person reads. */
  destination: { id: string; label: string };
  /** The attachment revision shown, as its name and whole version. */
  artifact: { name: string; version: number };
  /** The price and its unit stay together, so no screen shows one without the other. */
  amount: { micros: string; currency: string };
  /** The instant after which the action is no longer covered. */
  expiresAt: string;
  reversible: boolean;
};

/**
 * The declared fields of the frozen request a person may check. Anything else the request
 * carries, such as connection details or a credential, stays out of the preview and its digest.
 */
export type FrozenApprovalRequest = {
  destination: { id: string; label: string };
  /** The attachment revision as `name@version`. */
  artifact: string;
  /** Whole micro-units of `currency`, as digits. */
  amountMicros: string;
  currency: string;
  /** A UTC instant as `2026-01-15T12:00:00Z`. */
  expiresAt: string;
  reversible: boolean;
};

/**
 * Names the fields and shape a digest covers. A later preview that shows or binds different
 * fields takes a new tag, so an approval of this preview covers nothing it did not show.
 */
const PREVIEW_TAG = "ap1";

function object(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`An approval preview needs ${what}`);
  }
  return value as Record<string, unknown>;
}

function text(value: unknown, what: string, shape?: RegExp): string {
  if (typeof value !== "string" || value.length === 0 || (shape && !shape.test(value))) {
    throw new TypeError(`An approval preview needs ${what}`);
  }
  return value;
}

function artifactOf(value: unknown): ApprovalPreview["artifact"] {
  const revision = text(value, "an artifact revision");
  const at = revision.lastIndexOf("@");
  const version = at > 0 ? revision.slice(at + 1) : "";
  if (!/^[1-9]\d*$/.test(version) || !Number.isSafeInteger(Number(version))) {
    throw new TypeError("An artifact revision is name@version with a positive whole version");
  }
  return { name: revision.slice(0, at), version: Number(version) };
}

function deadlineOf(value: unknown): string {
  const instant = text(value, "a deadline in UTC", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  // A day the calendar does not have rolls over when parsed; only an exact round trip is an instant.
  if (`${new Date(instant).toISOString().slice(0, 19)}Z` !== instant) {
    throw new TypeError("An approval preview needs a deadline that exists");
  }
  return instant;
}

/**
 * Projects the fields a person checks from a frozen request, and digests exactly that projection
 * together with the destination's real id and the revision it shows. The same frozen request
 * always gives the same preview and digest; a change to the group, the revision shown, the price
 * or the deadline gives another one, so an earlier approval no longer covers it.
 */
export function buildApprovalPreview(frozenRequest: FrozenApprovalRequest): {
  preview: ApprovalPreview;
  previewDigest: string;
} {
  const request = object(frozenRequest, "a frozen request");
  const destination = object(request.destination, "a destination");
  if (typeof request.reversible !== "boolean") {
    throw new TypeError("An approval preview needs to know whether the action is reversible");
  }
  const preview: ApprovalPreview = Object.freeze({
    destination: Object.freeze({
      id: text(destination.id, "a destination id"),
      label: text(destination.label, "a destination name"),
    }),
    artifact: Object.freeze(artifactOf(request.artifact)),
    amount: Object.freeze({
      micros: text(request.amountMicros, "a price in whole micro-units", /^(0|[1-9]\d*)$/),
      currency: text(request.currency, "a currency code", /^[A-Z]{3}$/),
    }),
    expiresAt: deadlineOf(request.expiresAt),
    reversible: request.reversible,
  });
  const digest = createHash("sha256").update(stableJsonValue(preview)).digest("hex");
  return Object.freeze({ preview, previewDigest: `${PREVIEW_TAG}:${digest}` });
}
