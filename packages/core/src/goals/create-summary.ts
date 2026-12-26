import type { GoalCapability } from "@rakazo/contracts";
import { Id, IsoDate } from "@rakazo/contracts";
import { ClientError } from "../primitives/client-error.js";

/** What a person explicitly chose for one goal, with the command that carries the intent. */
export type CreateGoalSelection = {
  /** The command number kept for a retry. Omitted when nothing is bound to a command yet. */
  readonly commandId?: string;
  readonly sources: readonly string[];
  readonly capMicros: string;
  readonly audience: readonly string[];
};

/** What the server verified this account may grant. A capability nobody listed stays closed. */
export type CreateGoalGrants = {
  readonly sources: readonly string[];
  /** Highest budget cap allowed, in whole micros of `currency`. */
  readonly capMicros: string;
  readonly currency: string;
  readonly endsAt: string;
  /** Optional capabilities the server granted; absent means none. */
  readonly capabilities?: readonly GoalCapability[];
};

/** The record a person confirms: the command it binds and the scope it shows. */
export type CreateGoalConfirmation = {
  readonly commandId?: string;
  readonly sources: readonly string[];
  readonly capMicros: string;
  readonly currency: string;
  readonly audience: readonly string[];
  readonly endsAt: string;
};

export type CreateGoalSummary = {
  readonly confirmation: CreateGoalConfirmation;
  /** Local comparison key only. Never show it on a surface and never put it in a request. */
  readonly identity: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CURRENCY = /^[A-Z]{3}$/;
const WHOLE_MICROS = /^(0|[1-9][0-9]{0,18})$/;
const MAX_MICROS = 9223372036854775807n;
const SELF = "self";
const SELECTION_KEYS = ["commandId", "sources", "capMicros", "audience"];
const GRANT_KEYS = ["sources", "capMicros", "currency", "endsAt", "capabilities"];

function refuse(message: string): never {
  throw new ClientError("BAD_REQUEST", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(
  value: Record<string, unknown>,
  declared: readonly string[],
  subject: string,
): void {
  for (const key of Object.keys(value)) {
    if (!declared.includes(key)) refuse(`A goal ${subject} cannot carry "${key}".`);
  }
}

function wholeMicros(value: unknown, field: string): string {
  if (typeof value !== "string" || !WHOLE_MICROS.test(value) || BigInt(value) > MAX_MICROS)
    refuse(`"${field}" must be whole micros from 0 to 9223372036854775807.`);
  return value;
}

function idList(value: unknown, field: string): string[] {
  if (!Array.isArray(value) || value.length === 0) refuse(`"${field}" must list at least one id.`);
  return value.map((item) => {
    const parsed = Id.safeParse(item);
    if (!parsed.success) refuse(`"${field}" holds an invalid id.`);
    return parsed.data;
  });
}

/** The same ids in one spelling, so order and repeats never change what a person confirmed. */
function setOf(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/**
 * Freezes the scope a person confirms before a goal is created, bound to the command that carries
 * it. Whatever the grants do not allow is refused, never narrowed. An equal `identity` is the same
 * confirmation of the same command; any other one voids the earlier confirmation.
 */
export function summarizeCreateIntent(
  selection: CreateGoalSelection,
  grants: CreateGoalGrants,
): CreateGoalSummary {
  const chosen: unknown = selection;
  const allowed: unknown = grants;
  if (!isRecord(chosen)) refuse("A goal selection must be an object.");
  if (!isRecord(allowed)) refuse("The server's grants must be an object.");
  onlyKeys(chosen, SELECTION_KEYS, "selection");
  onlyKeys(allowed, GRANT_KEYS, "grants");

  const commandId: unknown = chosen.commandId;
  if (commandId !== undefined && (typeof commandId !== "string" || !UUID.test(commandId)))
    refuse('"commandId" must be a UUID.');
  const sources = idList(chosen.sources, "sources");
  const capMicros = wholeMicros(chosen.capMicros, "capMicros");
  const audience = idList(chosen.audience, "audience");

  const grantedSources: unknown = allowed.sources;
  if (!Array.isArray(grantedSources) || !grantedSources.every((id) => Id.safeParse(id).success))
    refuse('"grants.sources" must be a list of ids.');
  const ceiling = wholeMicros(allowed.capMicros, "grants.capMicros");
  const currency: unknown = allowed.currency;
  if (typeof currency !== "string" || !CURRENCY.test(currency))
    refuse('"grants.currency" must be a three-letter uppercase code.');
  const deadline = IsoDate.safeParse(allowed.endsAt);
  if (!deadline.success) refuse('"grants.endsAt" must be an RFC 3339 date-time with an offset.');
  const capabilities: unknown = allowed.capabilities;
  if (
    capabilities !== undefined &&
    (!Array.isArray(capabilities) || !capabilities.every((item) => typeof item === "string"))
  )
    refuse('"grants.capabilities" must be a list of capability names.');
  const outbound = Array.isArray(capabilities) && capabilities.includes("outbound");

  if (BigInt(capMicros) > BigInt(ceiling))
    throw new ClientError(
      "FORBIDDEN",
      "The budget cap is above what this account is granted.",
      "CREATE_CAP_ABOVE_GRANT",
    );
  // Sources compare as sets: what was selected matters, not the order or the repeats.
  const granted = new Set(grantedSources);
  if (sources.some((source) => !granted.has(source)))
    throw new ClientError(
      "FORBIDDEN",
      "A selected source is not authorized for this goal.",
      "CREATE_SOURCE_NOT_GRANTED",
    );
  if (audience.some((recipient) => recipient !== SELF) && !outbound)
    throw new ClientError(
      "FORBIDDEN",
      "Sending to people outside the goal needs the outbound capability.",
      "CREATE_OUTBOUND_NOT_GRANTED",
    );

  // Grants-only facts, such as the ceiling and the capability list, are not shown, so they stay
  // out of the confirmation.
  const confirmation: CreateGoalConfirmation = Object.freeze({
    ...(commandId === undefined ? {} : { commandId }),
    sources: Object.freeze(setOf(sources)),
    capMicros,
    currency,
    audience: Object.freeze(setOf(audience)),
    // One UTC spelling without a zero fraction, so two offsets of one instant compare equal.
    endsAt: new Date(deadline.data).toISOString().replace(".000Z", "Z"),
  });
  // The identity is a local comparison key only: plain text, because core has no hash primitive.
  const identity =
    "create:" +
    JSON.stringify([
      confirmation.commandId ?? null,
      confirmation.sources,
      confirmation.capMicros,
      confirmation.currency,
      confirmation.audience,
      confirmation.endsAt,
    ]);
  return Object.freeze({ confirmation, identity });
}
