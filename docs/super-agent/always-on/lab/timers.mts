import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const testkit = createRequire(
  new URL("../../../../packages/testkit/package.json", import.meta.url),
);
const { zonedDateTime, nextRoutineRunDateAcross, ONCE_ROUTINE_CRON, resolveRoutineNextRunAt } =
  await import(pathToFileURL(testkit.resolve("@rakazo/core")).href);

const timezone = "America/New_York";

function compare<T>(baseline: () => T, candidate: () => T, expected: T) {
  const trials: Record<string, T> = {};
  for (let trial = 1; trial <= 5; trial++) {
    for (const arm of trial % 2 ? ["A", "B"] : ["B", "A"]) {
      const observed = arm === "A" ? baseline() : candidate();
      trials[arm + trial] = observed;
      if (arm === "B") assert.deepEqual(observed, expected);
    }
  }
  return { expected, trials };
}

function daily(cron: string, anchor: string, expected: string, now = anchor) {
  const input = { cron, anchor, now, timezone };
  const result = compare(
    () => new Date(Date.parse(anchor) + 86_400_000).toISOString(),
    () =>
      nextRoutineRunDateAcross([cron], new Date(anchor), new Date(now), timezone)?.toISOString(),
    expected,
  );
  return { input, ...result };
}

function once(local: string, expected: string) {
  const resolve = (zone: string) => {
    const initial = zonedDateTime(local, zone);
    return resolveRoutineNextRunAt(ONCE_ROUTINE_CRON, new Date(0), zone, initial)?.toISOString();
  };
  const result = compare(
    () => resolve("UTC"),
    () => resolve(timezone),
    expected,
  );
  return { input: { local, timezone }, ...result };
}

type Delivery = {
  cron: typeof ONCE_ROUTINE_CRON | "*/15 * * * *";
  scheduledFor: string;
  now: string;
  active: boolean;
  version: number;
  deliveredVersions: number[];
};

function deliver(input: Delivery, guarded: boolean) {
  const now = new Date(input.now);
  const scheduled = new Date(input.scheduledFor);
  let next: Date | null = input.active ? scheduled : null;
  let accepted = 0;
  let firstVersion: number | null = null;
  for (const version of input.deliveredVersions) {
    if (scheduled > now) continue;
    if (guarded && (version !== input.version || next?.getTime() !== scheduled.getTime())) continue;
    let slot: Date | null = scheduled;
    while (slot && slot <= now) {
      firstVersion ??= version;
      accepted++;
      slot = nextRoutineRunDateAcross([input.cron], slot, guarded ? now : slot, "UTC");
    }
    next = slot;
  }
  return { accepted, firstVersion, next: next?.toISOString() ?? null };
}

function replay(input: Delivery, expected: ReturnType<typeof deliver>) {
  return {
    input,
    ...compare(
      () => deliver(input, false),
      () => deliver(input, true),
      expected,
    ),
  };
}

const scheduledFor = "2026-04-01T10:00:00.000Z";
const base: Delivery = {
  cron: ONCE_ROUTINE_CRON,
  scheduledFor,
  now: scheduledFor,
  active: true,
  version: 1,
  deliveredVersions: [1],
};
const fired = { accepted: 1, firstVersion: 1, next: null };
const ignored = { accepted: 0, firstVersion: null, next: null };
const result = {
  runtime: { node: process.version, icu: process.versions.icu, tz: process.versions.tz },
  daily: {
    normal: daily("30 2 * * *", "2026-03-06T07:30Z", "2026-03-07T07:30:00.000Z"),
    gap: daily("30 2 * * *", "2026-03-07T07:30Z", "2026-03-08T07:00:00.000Z"),
    afterGap: daily("30 2 * * *", "2026-03-08T07:00Z", "2026-03-09T06:30:00.000Z"),
    fold: daily("30 1 * * *", "2026-10-31T05:30Z", "2026-11-01T05:30:00.000Z"),
    secondPass: daily(
      "30 1 * * *",
      "2026-11-01T05:30Z",
      "2026-11-02T06:30:00.000Z",
      "2026-11-01T06:00Z",
    ),
  },
  oneShotParsing: {
    gap: once("2026-03-08T02:30:00", "2026-03-08T07:30:00.000Z"),
    fold: once("2026-11-01T01:30:00", "2026-11-01T05:30:00.000Z"),
    offset: once("2026-11-01T01:30:00-05:00", "2026-11-01T06:30:00.000Z"),
  },
  delivery: {
    onTime: replay(base, fired),
    early: replay({ ...base, now: "2026-04-01T09:59:59.999Z" }, { ...ignored, next: scheduledFor }),
    duplicate: replay({ ...base, deliveredVersions: [1, 1] }, fired),
    catchUp: replay(
      { ...base, cron: "*/15 * * * *", now: "2026-04-01T10:54:00.000Z" },
      { ...fired, next: "2026-04-01T11:00:00.000Z" },
    ),
    cancelled: replay({ ...base, active: false }, ignored),
    rearmed: replay(
      { ...base, version: 2, deliveredVersions: [1, 2] },
      { ...fired, firstVersion: 2 },
    ),
  },
};
console.log(JSON.stringify(result, null, 2));
