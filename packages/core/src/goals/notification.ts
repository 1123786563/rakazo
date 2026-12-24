import { DAY_MS, instantOfWallTime, offsetDateTime, wallTime } from "../primitives/time.js";

const CLOCK = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const READ_VERSION = /^(?:0|[1-9][0-9]{0,18})$/;
const RESULT_VERSION = /^[1-9][0-9]{0,18}$/;
const MAX_VERSION = 9223372036854775807n;
// A stated offset is required: without one, engines read the time in the host's zone.
const RFC3339 =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[Tt]([01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/;
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export type NoticeSubscription = {
  subscribed: boolean;
};

/**
 * A grant with `expiresAt` (RFC 3339 date-time with its offset) ends at that instant; without
 * it, only a revocation ends it.
 */
export type NoticeGrant = {
  granted: boolean;
  expiresAt?: string | null;
};

/** Local wall times `HH:MM` in `zone`; `start > end` describes a window across midnight. */
export type QuietHours = {
  start: string;
  end: string;
  zone: string;
};

/** A model's suggestion: `score` may only rank candidates this policy lets through. */
export type NoticeChange = {
  resultVersion: string;
  changed: boolean;
  score?: number;
};

export type NoticeDecision =
  | { kind: "send" }
  | { kind: "defer"; until: string }
  | { kind: "suppress"; reason: "unauthorized" | "unsubscribed" | "unchanged" | "read" };

function versionOf(value: string, allowZero: boolean): bigint {
  const pattern = allowZero ? READ_VERSION : RESULT_VERSION;
  if (typeof value !== "string" || !pattern.test(value) || BigInt(value) > MAX_VERSION) {
    throw new TypeError("A version is a decimal string within a signed 64-bit integer");
  }
  return BigInt(value);
}

function minutesOf(clock: string): number {
  if (typeof clock !== "string" || !CLOCK.test(clock)) {
    throw new TypeError("Quiet hours use HH:MM local times");
  }
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

function expiryOf(value: string | null | undefined): number {
  if (value == null) return Infinity;
  const parts = typeof value === "string" ? RFC3339.exec(value) : null;
  if (!parts) throw new TypeError("A grant expiry is an RFC 3339 time with its offset, or null");
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = month === 2 && leap ? 29 : DAYS_IN_MONTH[month - 1]!;
  if (Number(parts[3]) > days) {
    throw new TypeError("A grant expiry names a day its month has");
  }
  const at = Date.parse(value.replace("t", "T").replace(/z$/, "Z"));
  if (Number.isNaN(at)) throw new TypeError("A grant expiry is an RFC 3339 time with its offset");
  return at;
}

function zoneOf(zone: string): string {
  if (typeof zone !== "string") throw new TypeError("Quiet hours need a known IANA timezone");
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    throw new TypeError("Quiet hours need a known IANA timezone");
  }
}

/** The minute of the local day of a wall-clock time, as `wallTime` states it. */
function minuteOfDay(wall: number): number {
  const local = new Date(wall);
  return local.getUTCHours() * 60 + local.getUTCMinutes();
}

/** Whether a minute of the local day falls in the window; `start > end` is a window across midnight. */
function insideWindow(window: { start: number; end: number }, minute: number): boolean {
  const { start, end } = window;
  return start < end
    ? minute >= start && minute < end
    : start > end
      ? minute >= start || minute < end
      : false;
}

/**
 * The instant a deferral names, as text that reads back as that same instant. The primitive states
 * a zone's offset in whole minutes, so where the offset has seconds (Monrovia until 1972) its text
 * lands that fraction of a minute away from the instant. The printed reading then moves by that
 * much on its own: the shifted instant read in the zone again could lie across a change of offset
 * inside that fraction, and be printed with the other side's offset.
 */
function deferredTime(until: number, zone: string): string {
  const text = offsetDateTime(new Date(until), zone);
  const drift = until - Date.parse(text);
  if (drift === 0) return text;
  const reading = new Date(wallTime(until, zone) + drift).toISOString();
  return `${reading.slice(0, 19)}${text.slice(-6)}`;
}

/**
 * What to do with one proposed notice: send it now, defer it to the end of quiet hours in the
 * audience's zone, or suppress it. `suppress` is the "silent" outcome other modules persist.
 * The caller re-runs this decision at `until` with the read position, grant and result version
 * of that moment, so a deferred notice can still be suppressed then. Suppressions win over any
 * model `score`, in the order unauthorized, unsubscribed, unchanged, read. `now` is the instant
 * decided for; pass it to make a decision repeatable.
 */
export function decideNotice(
  subscription: NoticeSubscription,
  grant: NoticeGrant,
  readVersion: string,
  quiet: QuietHours | null,
  change: NoticeChange,
  now: Date = new Date(),
): NoticeDecision {
  if (!(now instanceof Date) || Number.isNaN(now.getTime())) {
    throw new TypeError("now must be a valid Date");
  }
  const expiresAt = expiryOf(grant.expiresAt);
  const read = versionOf(readVersion, true);
  const result = versionOf(change.resultVersion, false);
  const hours = quiet
    ? { start: minutesOf(quiet.start), end: minutesOf(quiet.end), zone: zoneOf(quiet.zone) }
    : null;

  if (grant.granted !== true || expiresAt <= now.getTime()) {
    return { kind: "suppress", reason: "unauthorized" };
  }
  if (subscription.subscribed !== true) return { kind: "suppress", reason: "unsubscribed" };
  if (change.changed !== true) return { kind: "suppress", reason: "unchanged" };
  if (read >= result) return { kind: "suppress", reason: "read" };
  if (!hours) return { kind: "send" };

  const { start, end, zone } = hours;
  const window = { start, end };
  const localWall = wallTime(now.getTime(), zone);
  const minute = minuteOfDay(localWall);
  if (!insideWindow(window, minute)) return { kind: "send" };

  const localDay = new Date(localWall);
  const midnight = Date.UTC(
    localDay.getUTCFullYear(),
    localDay.getUTCMonth(),
    localDay.getUTCDate(),
  );
  const targetWall = midnight + (minute < end ? 0 : DAY_MS) + end * 60_000;
  // Clocks going back repeat the end reading: the offset in force now selects the occurrence
  // still ahead. Clocks going forward skip it, and the primitive then returns the end of the gap.
  const current = targetWall - (wallTime(now.getTime(), zone) - now.getTime());
  let until =
    wallTime(current, zone) === targetWall ? current : instantOfWallTime(targetWall, zone);
  // A skipped end reading can land still inside the window. The notice then waits for the end
  // reading of the next day, and of each further day a clock change skips the same way.
  let wall = targetWall;
  while (insideWindow(window, minuteOfDay(wallTime(until, zone)))) {
    wall += DAY_MS;
    until = instantOfWallTime(wall, zone);
  }
  return { kind: "defer", until: deferredTime(until, zone) };
}
