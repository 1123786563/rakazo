import { inspect, types } from "node:util";
import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";

/** What a person checks before approving one goal action. The builder freezes it. */
export type ApprovalPreview = {
  /** The destination by its real id, under the name the person reads. */
  destination: { id: string; label: string };
  /**
   * Who the action reaches. A request that names recipients reaches each of them by its real
   * id, under the name the person reads. One that names none reaches its destination, a group,
   * shown by that name: the group is not a person, so nobody is listed for it.
   */
  impact:
    | { kind: "recipients"; recipients: ReadonlyArray<{ id: string; label: string }> }
    | { kind: "destination"; label: string };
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
  /**
   * Who the action reaches, when the request names them: each by its real id, under the name
   * the person reads. A request that names none reaches its destination.
   */
  recipients?: ReadonlyArray<{ id: string; label: string }>;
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

/** The scope the action reaches: the recipients the request names, or else its destination. */
function impactOf(
  value: unknown,
  destination: ApprovalPreview["destination"],
): ApprovalPreview["impact"] {
  if (value === undefined) return Object.freeze({ kind: "destination", label: destination.label });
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
  return Object.freeze({ kind: "recipients", recipients: Object.freeze(recipients) });
}

/** Freezes `value` and everything nested in it, shared references included, once each. */
function freezeDeep(value: object): void {
  const pending = [value];
  const seen = new Set<object>();
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (seen.has(node)) continue;
    seen.add(node);
    for (const nested of Object.values(node)) {
      if (typeof nested === "object" && nested !== null) pending.push(nested);
    }
  }
  for (const node of seen) Object.freeze(node);
}

const NOT_PLAIN = "An approval preview needs a frozen request of plain data";

/**
 * Built-in objects keep their state in internal slots JSON cannot see. Wearing a plain
 * prototype hides the slot and would preview and store them as `{}` instead of refusing.
 */
const BUILT_IN: ReadonlyArray<(value: unknown) => boolean> = [
  types.isArgumentsObject,
  types.isAnyArrayBuffer,
  types.isArrayBufferView,
  types.isBoxedPrimitive,
  types.isCryptoKey,
  types.isDate,
  types.isExternal,
  types.isGeneratorObject,
  types.isKeyObject,
  types.isMap,
  types.isMapIterator,
  types.isModuleNamespaceObject,
  types.isNativeError,
  types.isPromise,
  types.isRegExp,
  types.isSet,
  types.isSetIterator,
  types.isWeakMap,
  types.isWeakSet,
];

/**
 * WebIDL objects keep state in internal slots too, and their getters brand check without side
 * effects, so an AbortController is still recognized once its prototype is replaced.
 */
const signalGetter = Object.getOwnPropertyDescriptor(AbortController.prototype, "signal")?.get;
function isAbortController(value: object): boolean {
  if (signalGetter === undefined) return false;
  try {
    signalGetter.call(value);
    return true;
  } catch {
    return false;
  }
}

/**
 * PostgreSQL JSONB stores no U+0000 and no unpaired surrogate, so text carrying either could be
 * shown here yet never stored and read back by D14. A whole surrogate pair is one character.
 */
function storableText(value: string): string {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit === 0) throw new TypeError(NOT_PLAIN);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const low = value.charCodeAt(index + 1);
      if (!(low >= 0xdc00 && low <= 0xdfff)) throw new TypeError(NOT_PLAIN);
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) throw new TypeError(NOT_PLAIN);
  }
  return value;
}

/**
 * A fresh plain copy of `value`, each property read once. Only what JSON carries is accepted:
 * own enumerable data properties, ordinary objects, whole arrays, finite numbers and text JSONB
 * stores. A getter, a hidden property, a proxy or another built-in object wearing a plain
 * prototype could read, change or vanish otherwise than it digests, so each is refused.
 */
function plainCopyOf(value: unknown, ancestors: Set<object> = new Set()): unknown {
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") return storableText(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError(NOT_PLAIN);
    return value;
  }
  if (
    typeof value !== "object" ||
    types.isProxy(value) ||
    BUILT_IN.some((builtIn) => builtIn(value)) ||
    isAbortController(value)
  )
    throw new TypeError(NOT_PLAIN);
  const array = Array.isArray(value);
  const prototype = Object.getPrototypeOf(value);
  if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null)
    throw new TypeError(NOT_PLAIN);
  if (ancestors.has(value)) throw new TypeError(NOT_PLAIN);
  ancestors.add(value);
  try {
    const keys = Object.keys(value);
    // An array always owns a hidden `length`; it is the only property allowed to stay hidden.
    const hidden = Object.getOwnPropertyNames(value).length - keys.length;
    if (
      Object.getOwnPropertySymbols(value).length !== 0 ||
      hidden !== (array ? 1 : 0) ||
      (array && (keys.length !== value.length || keys.some((key, index) => key !== `${index}`)))
    )
      throw new TypeError(NOT_PLAIN);
    const copy: Record<string, unknown> = array ? [] : Object.create(null);
    for (const key of keys) {
      // The current JSON storage path drops this key from the request.
      if (key === "__proto__") throw new TypeError(NOT_PLAIN);
      storableText(key);
      const property = Object.getOwnPropertyDescriptor(value, key);
      if (property === undefined || !("value" in property)) throw new TypeError(NOT_PLAIN);
      copy[key] = plainCopyOf(property.value, ancestors);
    }
    if (!array) {
      // Node can still reveal a host object's original class after its prototype is removed.
      // Inspect only after validating the graph, and stop before formatting property values.
      const identity = inspect(value, { depth: -1, customInspect: false, getters: false });
      const ordinary =
        prototype === null
          ? identity === "[Object: null prototype]" || identity === "[Object: null prototype] {}"
          : identity === "[Object]" || identity === "{}";
      if (!ordinary) throw new TypeError(NOT_PLAIN);
    }
    return copy;
  } finally {
    ancestors.delete(value);
  }
}

/**
 * Projects the fields a person checks from a fresh plain-data snapshot. The preview, digest
 * and request D14 stores, checks and sends all come from that snapshot. The caller's input
 * is frozen only after validation and proof that the frozen snapshot survives a JSON
 * round trip with the same digest.
 *
 * The digest is the one D14 records for the whole frozen request, after the preview tag, so
 * an approval of this preview covers exactly that request: any change to it needs a new
 * approval.
 */
export function buildApprovalPreview(frozenRequest: FrozenApprovalRequest): {
  request: Readonly<Record<string, unknown>>;
  preview: ApprovalPreview;
  previewDigest: string;
} {
  const input = object(frozenRequest, "a frozen request");
  let snapshot: Record<string, unknown>;
  try {
    const read = plainCopyOf(input);
    // A built-in wearing a plain prototype clones as itself or refuses to clone.
    plainCopyOf(structuredClone(input));
    snapshot = JSON.parse(JSON.stringify(read)) as Record<string, unknown>;
  } catch (error) {
    if (error instanceof TypeError && error.message === NOT_PLAIN) throw error;
    throw new TypeError(NOT_PLAIN);
  }
  const destination = object(snapshot.destination, "a destination");
  const { reversible } = snapshot;
  if (typeof reversible !== "boolean") {
    throw new TypeError("An approval preview needs to know whether the action is reversible");
  }
  const shown: ApprovalPreview["destination"] = Object.freeze({
    id: text(destination.id, "a destination id"),
    label: text(destination.label, "a destination name"),
  });
  const preview: ApprovalPreview = Object.freeze({
    destination: shown,
    impact: impactOf(snapshot.recipients, shown),
    artifact: Object.freeze(artifactOf(snapshot.artifact)),
    amount: Object.freeze({
      micros: text(snapshot.amountMicros, "a price in whole micro-units", /^(0|[1-9]\d*)$/),
      currency: text(snapshot.currency, "a currency code", /^[A-Z]{3}$/),
    }),
    expiresAt: deadlineOf(snapshot.expiresAt),
    reversible,
  });
  let requestDigest: string;
  try {
    freezeDeep(snapshot);
    const stored = JSON.stringify(snapshot);
    const again = JSON.parse(stored) as Record<string, unknown>;
    requestDigest = goalActionRequestDigest(snapshot);
    if (requestDigest !== goalActionRequestDigest(again)) throw new TypeError(NOT_PLAIN);
  } catch {
    throw new TypeError(NOT_PLAIN);
  }
  const previewDigest = `${PREVIEW_TAG}:${requestDigest}`;
  freezeDeep(input);
  return Object.freeze({ request: snapshot, preview, previewDigest });
}
