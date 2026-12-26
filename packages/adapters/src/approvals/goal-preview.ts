import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";

/** What a person checks before approving one goal action. The builder freezes it. */
export type ApprovalPreview = {
  /** The destination by its real id, under the name the person reads. */
  destination: { id: string; label: string };
  /** The scope the action reaches: every recipient by its real id, under the name the person reads. */
  impact: { recipients: ReadonlyArray<{ id: string; label: string }> };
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
 * carries, such as connection details or a credential, stays out of the preview.
 */
export type FrozenApprovalRequest = {
  destination: { id: string; label: string };
  /** Who the action reaches, each by its real id under the name the person reads. */
  recipients: ReadonlyArray<{ id: string; label: string }>;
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
 * Sets a preview digest apart from the request hash it carries. A later preview that binds
 * something else takes a new tag, so an approval of this preview covers nothing else.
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
    throw new TypeError("An approval preview needs name@version with a positive whole version");
  }
  return { name: revision.slice(0, at), version: Number(version) };
}

function deadlineOf(value: unknown): string {
  const instant = text(value, "a deadline in UTC", /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
  const parsed = new Date(instant);
  // Parsing can roll a nonexistent day into the next month.
  if (Number.isNaN(parsed.getTime()) || `${parsed.toISOString().slice(0, 19)}Z` !== instant) {
    throw new TypeError("An approval preview needs a deadline that exists");
  }
  return instant;
}

function impactOf(value: unknown): ApprovalPreview["impact"] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError("An approval preview needs the recipients the action reaches");
  }
  const recipients = value.map((recipient) => {
    const named = object(recipient, "a recipient");
    return Object.freeze({
      id: text(named.id, "a recipient id"),
      label: text(named.label, "a recipient name"),
    });
  });
  if (new Set(recipients.map((recipient) => recipient.id)).size !== recipients.length) {
    throw new TypeError("An approval preview needs each recipient once");
  }
  return Object.freeze({ recipients: Object.freeze(recipients) });
}

/** Freezes `value` and everything nested in it, shared references included, once each. */
function freezeDeep(value: unknown, seen: WeakSet<object> = new WeakSet()): void {
  if (typeof value !== "object" || value === null || seen.has(value)) return;
  seen.add(value);
  for (const nested of Object.values(value)) freezeDeep(nested, seen);
  Object.freeze(value);
}

/**
 * Projects the fields a person checks from a frozen request, and freezes the whole request,
 * nested arguments included, so nothing the preview was read from can change afterwards.
 *
 * The digest is the one D14 records for the whole frozen request, after the preview tag, so
 * an approval of this preview covers exactly that request: any change to it needs a new
 * approval.
 */
export function buildApprovalPreview(frozenRequest: FrozenApprovalRequest): {
  preview: ApprovalPreview;
  previewDigest: string;
} {
  const request = object(frozenRequest, "a frozen request");
  const destination = object(request.destination, "a destination");
  const { reversible } = request;
  if (typeof reversible !== "boolean") {
    throw new TypeError("An approval preview needs to know whether the action is reversible");
  }
  const preview: ApprovalPreview = Object.freeze({
    destination: Object.freeze({
      id: text(destination.id, "a destination id"),
      label: text(destination.label, "a destination name"),
    }),
    impact: impactOf(request.recipients),
    artifact: Object.freeze(artifactOf(request.artifact)),
    amount: Object.freeze({
      micros: text(request.amountMicros, "a price in whole micro-units", /^(0|[1-9]\d*)$/),
      currency: text(request.currency, "a currency code", /^[A-Z]{3}$/),
    }),
    expiresAt: deadlineOf(request.expiresAt),
    reversible,
  });
  freezeDeep(request);
  const previewDigest = `${PREVIEW_TAG}:${goalActionRequestDigest(request)}`;
  return Object.freeze({ preview, previewDigest });
}
