import { afterEach, describe, expect, it } from "vitest";
import type { FollowUpResolution } from "./follow-up.js";
import { resolveFollowUp } from "./follow-up.js";

const originalTz = process.env.TZ;

afterEach(() => {
  if (originalTz === undefined) delete process.env.TZ;
  else process.env.TZ = originalTz;
});

describe("resolveFollowUp", () => {
  it("resolves the 09:00 follow-up to one instant under either host time zone", () => {
    const results: FollowUpResolution[] = [];
    for (const host of ["UTC", "Asia/Tokyo"]) {
      process.env.TZ = host;
      results.push(resolveFollowUp("2026-01-15T09:00:00", "Asia/Shanghai", "+08:00"));
    }
    expect(results).toEqual([
      {
        kind: "instant",
        zone: "Asia/Shanghai",
        offset: "+08:00",
        instant: "2026-01-15T01:00:00Z",
      },
      {
        kind: "instant",
        zone: "Asia/Shanghai",
        offset: "+08:00",
        instant: "2026-01-15T01:00:00Z",
      },
    ]);
    expect(resolveFollowUp("2026-01-15T09:00:00", "Asia/Shanghai")).toEqual(results[0]);
  });

  it("reports a time that New York skips as missing, with or without a chosen offset", () => {
    const expected = { kind: "missing", zone: "America/New_York", reason: "nonexistent" };
    expect(resolveFollowUp("2026-03-08T02:30:00", "America/New_York")).toEqual(expected);
    expect(resolveFollowUp("2026-03-08T02:30:00", "America/New_York", "-05:00")).toEqual(expected);
    expect(resolveFollowUp("2026-03-08T02:30:00", "America/New_York", "-04:00")).toEqual(expected);
  });

  it("leaves the repeated New York hour ambiguous until an offset picks one occurrence", () => {
    const local = "2026-11-01T01:30:00";
    const zone = "America/New_York";
    expect(resolveFollowUp(local, zone)).toEqual({
      kind: "ambiguous",
      zone,
      candidates: [
        { instant: "2026-11-01T05:30:00Z", offset: "-04:00" },
        { instant: "2026-11-01T06:30:00Z", offset: "-05:00" },
      ],
    });
    expect(resolveFollowUp(local, zone, "-04:00")).toEqual({
      kind: "instant",
      zone,
      offset: "-04:00",
      instant: "2026-11-01T05:30:00Z",
    });
    expect(resolveFollowUp(local, zone, "-05:00")).toEqual({
      kind: "instant",
      zone,
      offset: "-05:00",
      instant: "2026-11-01T06:30:00Z",
    });
    expect(resolveFollowUp(local, zone, "+00:00")).toEqual({
      kind: "missing",
      zone,
      reason: "offset-mismatch",
    });
  });

  it("handles half-hour zones, 30-minute clock changes and gaps at midnight", () => {
    expect(resolveFollowUp("2026-01-15T09:00:30.250", "Asia/Kolkata", "+05:30")).toEqual({
      kind: "instant",
      zone: "Asia/Kolkata",
      offset: "+05:30",
      instant: "2026-01-15T03:30:30.250Z",
    });
    expect(resolveFollowUp("2026-04-05T01:45:00", "Australia/Lord_Howe")).toEqual({
      kind: "ambiguous",
      zone: "Australia/Lord_Howe",
      candidates: [
        { instant: "2026-04-04T14:45:00Z", offset: "+11:00" },
        { instant: "2026-04-04T15:15:00Z", offset: "+10:30" },
      ],
    });
    expect(resolveFollowUp("2026-10-04T02:15:00", "Australia/Lord_Howe")).toEqual({
      kind: "missing",
      zone: "Australia/Lord_Howe",
      reason: "nonexistent",
    });
    expect(resolveFollowUp("2026-03-08T00:30:00", "America/Havana")).toEqual({
      kind: "missing",
      zone: "America/Havana",
      reason: "nonexistent",
    });
    expect(resolveFollowUp("2026-04-04T23:30:00", "America/Santiago", "-04:00")).toEqual({
      kind: "instant",
      zone: "America/Santiago",
      offset: "-04:00",
      instant: "2026-04-05T03:30:00Z",
    });
  });

  it("reports an offset that the zone never shows at that time", () => {
    expect(resolveFollowUp("2026-01-15T09:00:00", "Asia/Shanghai", "+09:00")).toEqual({
      kind: "missing",
      zone: "Asia/Shanghai",
      reason: "offset-mismatch",
    });
  });

  it("matches a chosen offset that the zone shows rounded to the minute", () => {
    const expected = {
      kind: "instant",
      zone: "Pacific/Apia",
      offset: "+12:33",
      instant: "1891-12-31T23:26:56Z",
    };
    expect(resolveFollowUp("1892-01-01T12:00:00", "Pacific/Apia", "+12:33")).toEqual(expected);
    expect(resolveFollowUp("1892-01-01T12:00:00", "Pacific/Apia")).toEqual(expected);
    expect(resolveFollowUp("1892-01-01T12:00:00", "Pacific/Apia", "+12:34")).toMatchObject({
      reason: "offset-mismatch",
    });
  });

  it("reports input it cannot read instead of guessing", () => {
    const zone = "Asia/Shanghai";
    for (const local of [
      "tomorrow",
      "2026-13-01T09:00:00",
      "2026-02-30T09:00:00",
      "2026-01-15T09:00:00Z",
      "2026-01-15T09:00:00+08:00",
      "2026-01-15T25:00:00",
      "",
    ]) {
      expect(resolveFollowUp(local, zone), local).toEqual({
        kind: "missing",
        zone,
        reason: "invalid-input",
      });
    }
    for (const offset of ["8", "+08:60", "++08:00", "+24:00", ""]) {
      expect(resolveFollowUp("2026-01-15T09:00:00", zone, offset), offset).toEqual({
        kind: "missing",
        zone,
        reason: "invalid-input",
      });
    }
    expect(resolveFollowUp("2026-01-15T09:00:00", "Mars/Olympus")).toEqual({
      kind: "missing",
      zone: "Mars/Olympus",
      reason: "invalid-zone",
    });
    expect(resolveFollowUp("2026-01-15T09:00:00", "")).toMatchObject({ reason: "invalid-zone" });
  });

  it("reads a day without a time as midnight in the zone", () => {
    expect(resolveFollowUp("2026-01-15", "Asia/Shanghai")).toEqual({
      kind: "instant",
      zone: "Asia/Shanghai",
      offset: "+08:00",
      instant: "2026-01-14T16:00:00Z",
    });
    expect(resolveFollowUp("2026-03-08", "America/Havana")).toMatchObject({
      reason: "nonexistent",
    });
  });
});
