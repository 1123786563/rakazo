import { DAY_MS, instantOfWallTime, offsetDateTime, wallTime } from "../primitives/time.js";

type Occurrence = { instant: string; offset: string };
type MissingReason = "nonexistent" | "offset-mismatch" | "invalid-zone" | "invalid-input";

export type FollowUpResolution =
  | { kind: "instant"; zone: string; instant: string; offset: string }
  | { kind: "ambiguous"; zone: string; candidates: Occurrence[] }
  | { kind: "missing"; zone: string; reason: MissingReason };

const WALL = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;
const CHOSEN_OFFSET = /^([+-])(\d{2}):?(\d{2})?$/;

function wallTimeOf(local: string): number | null {
  const match = WALL.exec(local);
  if (!match) return null;
  const field = (index: number) => Number(match[index] ?? 0);
  const ms = Math.round(Number(`0.${match[7] ?? ""}`) * 1000);
  const wall = Date.UTC(field(1), field(2) - 1, field(3), field(4), field(5), field(6), ms);
  const check = new Date(wall);
  const real =
    check.getUTCFullYear() === field(1) &&
    check.getUTCMonth() === field(2) - 1 &&
    check.getUTCDate() === field(3) &&
    check.getUTCHours() === field(4) &&
    check.getUTCMinutes() === field(5) &&
    check.getUTCSeconds() === field(6);
  return real ? wall : null;
}

function chosenOffsetMinutes(offset: string): number | null {
  const match = CHOSEN_OFFSET.exec(offset);
  if (!match) return null;
  const hours = Number(match[2]);
  const minutes = Number(match[3] ?? 0);
  if (hours > 23 || minutes > 59) return null;
  return (match[1] === "-" ? -1 : 1) * (hours * 60 + minutes);
}

function knownZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

function utc(instant: number): string {
  return new Date(instant).toISOString().replace(".000Z", "Z");
}

/**
 * The instant a follow-up wall reading names in `zone`. A reading the zone repeats is `ambiguous`
 * unless `offset` picks one occurrence; one the zone skips is `missing`, as is an offset it never
 * shows then. The zone is kept in every result.
 */
export function resolveFollowUp(local: string, zone: string, offset?: string): FollowUpResolution {
  const missing = (reason: MissingReason): FollowUpResolution => ({
    kind: "missing",
    zone,
    reason,
  });
  const wall = wallTimeOf(local);
  const minutes = offset === undefined ? undefined : chosenOffsetMinutes(offset);
  if (wall === null || minutes === null) return missing("invalid-input");
  if (!knownZone(zone)) return missing("invalid-zone");

  // A clock change moves a reading by at most a day, so the zone offsets a day either side of the
  // reading cover both sides of a change.
  const zoneOffsetAt = (at: number): number => wallTime(at, zone) - at;
  const near = instantOfWallTime(wall, zone);
  const occurrences = [...new Set([-DAY_MS, 0, DAY_MS].map((shift) => zoneOffsetAt(near + shift)))]
    .map((zoneOffset) => ({ at: wall - zoneOffset, zoneOffset }))
    .filter((candidate) => wallTime(candidate.at, zone) === wall)
    .toSorted((left, right) => left.at - right.at);
  const render = ({ at }: { at: number }): Occurrence => ({
    instant: utc(at),
    offset: offsetDateTime(new Date(at), zone).slice(-6),
  });
  if (occurrences.length === 0) return missing("nonexistent");
  const matching =
    minutes === undefined
      ? occurrences
      : occurrences.filter((entry) => Math.round(entry.zoneOffset / 60_000) === minutes);
  const [only, ...others] = matching;
  if (!only) return missing("offset-mismatch");
  if (others.length > 0) return { kind: "ambiguous", zone, candidates: matching.map(render) };
  return { kind: "instant", zone, ...render(only) };
}
