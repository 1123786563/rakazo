import type { WatchBinding } from "@rakazo/contracts";
import { TRANSFERRED_WATCH_ROUTE } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import type { WatchObservation, WatchVerdict, WatchVersion } from "./routine-watch.js";
import { observeWatch, REBOUND_WATCH_ERROR } from "./routine-watch.js";
import { TRANSFERRED_WATCH_ERROR, watchRouteKey } from "./routine-watch-binding.js";

// The routing identity a binding pins, built by the same function the read path uses.
const routeKey = watchRouteKey({
  connectorId: "mcp",
  resourceId: "srv-1",
  connectionId: "conn-1",
  toolName: "inbox_list",
})!;
const otherRouteKey = watchRouteKey({
  connectorId: "mcp",
  resourceId: "srv-2",
  connectionId: "conn-1",
  toolName: "inbox_list",
})!;
const bound: WatchBinding = { routeKey };
const installed: WatchBinding = { installId: "inst-1", installName: "Personal server" };

/** A valid reading under one binding; the digest stands for the canonical summary of what was read. */
const read = (fingerprint: string, binding: WatchBinding = bound): WatchObservation => ({
  fingerprint,
  ...binding,
});

/** Holds the last valid version the way the trigger chain will: only an unavailable check leaves it alone. */
function watchThrough(observations: readonly WatchObservation[]): {
  verdicts: WatchVerdict[];
  lastValidVersion: WatchVersion | null;
} {
  let lastValidVersion: WatchVersion | null = null;
  const verdicts: WatchVerdict[] = [];
  for (const observation of observations) {
    const verdict = observeWatch(lastValidVersion, observation);
    verdicts.push(verdict);
    if (verdict.kind !== "unavailable") lastValidVersion = verdict.version;
  }
  return { verdicts, lastValidVersion };
}

const unchangedReads = (count: number, fingerprint = "h1", binding = bound) =>
  Array.from({ length: count }, () => read(fingerprint, binding));

describe("observeWatch", () => {
  it("offers no candidate for the baseline and 168 identical checks, then one for h2", () => {
    const h1 = read("h1");
    const h2 = read("h2");
    // Only a candidate verdict reaches the watch's recipient boundary: no candidate, no run, no notice.
    const steady = watchThrough([h1, ...unchangedReads(168)]);

    expect(steady.verdicts).toStrictEqual(Array(169).fill({ kind: "unchanged", version: h1 }));
    expect(steady.lastValidVersion).toStrictEqual(h1);

    const changed = watchThrough([h1, ...unchangedReads(168), h2, h2]);
    expect(changed.verdicts[168]).toStrictEqual({ kind: "unchanged", version: h1 });
    expect(changed.verdicts[169]).toStrictEqual({ kind: "candidate", version: h2 });
    expect(changed.verdicts[170]).toStrictEqual({ kind: "unchanged", version: h2 });
    expect(changed.verdicts.filter((verdict) => verdict.kind === "candidate")).toHaveLength(1);
    expect(changed.lastValidVersion).toStrictEqual(h2);

    // A reading from the read path also carries its detail and entries; the version keeps only the digest and binding.
    const full = { ...h1, detail: "The watched files changed.", entries: { "a.txt": "1:2" } };
    expect(observeWatch(null, full)).toStrictEqual({ kind: "unchanged", version: h1 });
  });

  it("tells a refusal and an unreadable source apart from content and keeps the last valid version", () => {
    const h1 = read("h1");
    const baseline = watchThrough([h1, ...unchangedReads(82)]);
    expect(baseline.verdicts).toHaveLength(83);

    // The 84th check is refused, then the same value comes back: no check may read as equal or as a change.
    const faulted = watchThrough([
      h1,
      ...unchangedReads(82),
      { fault: "forbidden" },
      { fault: "unreadable" },
      h1,
      h1,
    ]);
    expect(faulted.verdicts[83]).toStrictEqual({ kind: "unavailable", fault: "forbidden" });
    expect(faulted.verdicts[84]).toStrictEqual({ kind: "unavailable", fault: "unreadable" });
    expect(faulted.verdicts[85]).toStrictEqual({ kind: "unchanged", version: h1 });
    expect(faulted.verdicts[86]).toStrictEqual({ kind: "unchanged", version: h1 });
    expect(faulted.verdicts.some((verdict) => verdict.kind === "candidate")).toBe(false);
    expect(faulted.lastValidVersion).toStrictEqual(h1);

    // The retained h1 is still the baseline a later change is judged against.
    expect(observeWatch(baseline.lastValidVersion, read("h2"))).toStrictEqual({
      kind: "candidate",
      version: read("h2"),
    });
    // A fault before any baseline records nothing; the first reading after it only sets the baseline.
    expect(observeWatch(null, { fault: "forbidden" })).toStrictEqual({
      kind: "unavailable",
      fault: "forbidden",
    });
    expect(observeWatch(null, h1)).toStrictEqual({ kind: "unchanged", version: h1 });
    // A fault beside a changed digest is still a fault: failure is told apart from content first.
    expect(
      observeWatch(baseline.lastValidVersion, {
        ...h1,
        fingerprint: "h2",
        fault: "forbidden",
      } as unknown as WatchObservation),
    ).toStrictEqual({ kind: "unavailable", fault: "forbidden" });
  });

  it("keeps a reading through another binding or a transferred route unavailable until re-authorized", () => {
    const h1: WatchVersion = { fingerprint: "h1", ...bound };
    const moved: WatchVersion = { fingerprint: "h2", routeKey: otherRouteKey };

    // A rebound route neither reads as unchanged nor offers a candidate against the old baseline.
    expect(observeWatch(h1, moved)).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(h1, read("h1", { routeKey: otherRouteKey }))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(h1, read("h1", installed))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    // Once the owner re-authorizes and clears the baseline, the first reading through the new route is a baseline.
    expect(observeWatch(null, moved)).toStrictEqual({ kind: "unchanged", version: moved });
    expect(observeWatch(moved, read("h2", { routeKey: otherRouteKey }))).toStrictEqual({
      kind: "unchanged",
      version: read("h2", { routeKey: otherRouteKey }),
    });
    expect(observeWatch(moved, read("h3", { routeKey: otherRouteKey }))).toStrictEqual({
      kind: "candidate",
      version: read("h3", { routeKey: otherRouteKey }),
    });

    // An installation keeps its identity when only the display name changes, and a reinstall is another binding.
    const first: WatchVersion = { fingerprint: "h1", ...installed };
    const renamed = read("h1", { installId: "inst-1", installName: "Renamed server" });
    expect(observeWatch(first, renamed)).toStrictEqual({ kind: "unchanged", version: renamed });
    expect(
      observeWatch(first, read("h2", { installId: "inst-2", installName: "Personal server" })),
    ).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });

    // A route transferred to a new owner never reads, with or without a baseline to compare against.
    const transferred = read("h1", { routeKey: TRANSFERRED_WATCH_ROUTE });
    expect(observeWatch(null, transferred)).toStrictEqual({
      kind: "unavailable",
      fault: TRANSFERRED_WATCH_ERROR,
    });
    expect(observeWatch(h1, transferred)).toStrictEqual({
      kind: "unavailable",
      fault: TRANSFERRED_WATCH_ERROR,
    });

    // A watch with no route (files, http) compares digests with no binding; gaining or losing an
    // identity is a different binding either way.
    const unbound: WatchVersion = { fingerprint: "h1" };
    expect(observeWatch(unbound, { fingerprint: "h1" })).toStrictEqual({
      kind: "unchanged",
      version: unbound,
    });
    expect(observeWatch(unbound, { fingerprint: "h2" })).toStrictEqual({
      kind: "candidate",
      version: { fingerprint: "h2" },
    });
    expect(observeWatch(unbound, read("h1", bound))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(unbound, read("h1", installed))).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });
    expect(observeWatch(h1, { fingerprint: "h1" })).toStrictEqual({
      kind: "unavailable",
      fault: REBOUND_WATCH_ERROR,
    });

    // The tool read path returns a pinned route beside installId: undefined; the version keeps only what is set.
    const toolReading = { ...h1, installId: undefined };
    expect(observeWatch(null, toolReading)).toStrictEqual({ kind: "unchanged", version: h1 });
  });

  it("refuses a version, binding or fault that is not a digest string or a named fault", () => {
    const h1 = read("h1");

    expect(() => observeWatch(null, { fingerprint: "" })).toThrow(TypeError);
    expect(() => observeWatch(null, { fingerprint: 7 } as unknown as WatchObservation)).toThrow(
      TypeError,
    );
    expect(() => observeWatch(null, {} as WatchObservation)).toThrow(TypeError);
    expect(() => observeWatch(null, null as unknown as WatchObservation)).toThrow(TypeError);
    expect(() => observeWatch(null, [] as unknown as WatchObservation)).toThrow(TypeError);
    expect(() => observeWatch(null, { fault: "" })).toThrow(TypeError);
    expect(() => observeWatch(null, { fault: 5 } as unknown as WatchObservation)).toThrow(
      TypeError,
    );
    expect(() =>
      observeWatch(null, { ...h1, fault: undefined } as unknown as WatchObservation),
    ).toThrow(TypeError);
    expect(() =>
      observeWatch({ fingerprint: "h1", routeKey: 7 } as unknown as WatchVersion, h1),
    ).toThrow(TypeError);
    expect(() => observeWatch({ fingerprint: "" } as WatchVersion, h1)).toThrow(TypeError);
    expect(() => observeWatch(undefined as unknown as WatchVersion | null, h1)).toThrow(TypeError);
    expect(() =>
      observeWatch(undefined as unknown as WatchVersion | null, { fault: "forbidden" }),
    ).toThrow(TypeError);
  });
});
