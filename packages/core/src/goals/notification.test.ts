import { afterEach, describe, expect, it } from "vitest";
import type {
  NoticeChange,
  NoticeDecision,
  NoticeGrant,
  NoticeSubscription,
  QuietHours,
} from "./notification.js";
import { decideNotice } from "./notification.js";

const subscribed: NoticeSubscription = { subscribed: true };
const granted: NoticeGrant = { granted: true, expiresAt: null };
const changed: NoticeChange = { resultVersion: "2", changed: true };
const night: QuietHours = { start: "22:00", end: "07:00", zone: "Asia/Shanghai" };

/** A wall time in January 2026 in Shanghai, which stays eight hours ahead of UTC. */
const shanghai = (day: number, hour: number, minute = 0, second = 0) =>
  new Date(Date.UTC(2026, 0, day, hour - 8, minute, second));

/** 22:30 in Shanghai: the card's scene, a new unread result inside quiet hours. */
const scene = () => decideNotice(subscribed, granted, "1", night, changed, shanghai(15, 22, 30));

/** Runs a decision that must be refused as malformed, and returns the refusal. */
function refusal(run: () => unknown): TypeError {
  try {
    run();
  } catch (error) {
    if (error instanceof TypeError) return error;
    throw error;
  }
  throw new Error("The decision was made");
}

/** The time a deferred decision names, failing the test when the notice was not deferred. */
function deferredUntil(decision: NoticeDecision): string {
  if (decision.kind !== "defer") throw new Error(`Not deferred: ${decision.kind}`);
  return decision.until;
}

afterEach(() => {
  delete process.env.TZ;
});

describe("decideNotice", () => {
  it("defers a new result that arrives in quiet hours to the next local morning", () => {
    const decision: NoticeDecision = scene();

    expect(decision).toStrictEqual({ kind: "defer", until: "2026-01-16T07:00:00+08:00" });
  });

  it("sends a subscribed new result that arrives in the daytime", () => {
    expect(decideNotice(subscribed, granted, "1", night, changed, shanghai(15, 10))).toStrictEqual({
      kind: "send",
    });
  });

  it("suppresses a result the reader has already seen, at the same version or a later one", () => {
    const seen = (readVersion: string) =>
      decideNotice(subscribed, granted, readVersion, null, changed, shanghai(15, 10));

    expect(seen("2")).toStrictEqual({ kind: "suppress", reason: "read" });
    expect(seen("3")).toStrictEqual({ kind: "suppress", reason: "read" });
    expect(seen("0")).toStrictEqual({ kind: "send" });
  });

  it("compares versions as numbers, not as text", () => {
    const at = (readVersion: string, resultVersion: string) =>
      decideNotice(
        subscribed,
        granted,
        readVersion,
        null,
        { ...changed, resultVersion },
        shanghai(15, 10),
      ).kind;

    expect(at("9", "10")).toBe("send");
    expect(at("10", "9")).toBe("suppress");
    // Beyond 2^53 the two versions are the same double but not the same number.
    expect(at("9007199254740992", "9007199254740993")).toBe("send");
    expect(at("9007199254740993", "9007199254740992")).toBe("suppress");
  });

  it("lets no model score override the four suppressions or quiet hours", () => {
    const noon = shanghai(15, 12);
    const topScore = { ...changed, score: Number.MAX_SAFE_INTEGER };

    expect(decideNotice({ subscribed: false }, granted, "1", null, topScore, noon)).toStrictEqual({
      kind: "suppress",
      reason: "unsubscribed",
    });
    expect(
      decideNotice(subscribed, { ...granted, granted: false }, "1", null, topScore, noon),
    ).toStrictEqual({ kind: "suppress", reason: "unauthorized" });
    expect(
      decideNotice(
        subscribed,
        { ...granted, expiresAt: "2026-01-15T03:59:59Z" },
        "1",
        null,
        topScore,
        noon,
      ),
    ).toStrictEqual({ kind: "suppress", reason: "unauthorized" });
    expect(
      decideNotice(subscribed, granted, "1", null, { ...topScore, changed: false }, noon),
    ).toStrictEqual({ kind: "suppress", reason: "unchanged" });
    expect(decideNotice(subscribed, granted, "2", null, topScore, noon)).toStrictEqual({
      kind: "suppress",
      reason: "read",
    });
    expect(decideNotice(subscribed, granted, "1", null, topScore, noon)).toStrictEqual({
      kind: "send",
    });
    expect(
      decideNotice(subscribed, granted, "1", night, topScore, shanghai(15, 22, 30)),
    ).toStrictEqual({ kind: "defer", until: "2026-01-16T07:00:00+08:00" });
  });

  it("keeps a grant that names no expiry until it is revoked", () => {
    expect(
      decideNotice(subscribed, { granted: true }, "1", night, changed, shanghai(15, 22, 30)),
    ).toStrictEqual({ kind: "defer", until: "2026-01-16T07:00:00+08:00" });
  });

  it("expires a grant exactly at its expiry time", () => {
    const noon = shanghai(15, 12).toISOString();

    expect(
      decideNotice(
        subscribed,
        { ...granted, expiresAt: noon },
        "1",
        null,
        changed,
        shanghai(15, 12),
      ),
    ).toStrictEqual({ kind: "suppress", reason: "unauthorized" });
    expect(
      decideNotice(
        subscribed,
        { ...granted, expiresAt: new Date(shanghai(15, 12).getTime() + 1).toISOString() },
        "1",
        null,
        changed,
        shanghai(15, 12),
      ),
    ).toStrictEqual({ kind: "send" });
  });

  it("reports the first reason in the card's order when several apply", () => {
    const noon = shanghai(15, 12);
    const decide = (
      subscription: NoticeSubscription,
      grant: NoticeGrant,
      readVersion: string,
      change: NoticeChange,
    ) => decideNotice(subscription, grant, readVersion, null, change, noon);

    expect(
      decide({ subscribed: false }, { ...granted, granted: false }, "3", {
        ...changed,
        changed: false,
      }),
    ).toStrictEqual({ kind: "suppress", reason: "unauthorized" });
    expect(
      decide({ subscribed: false }, granted, "3", { ...changed, changed: false }),
    ).toStrictEqual({
      kind: "suppress",
      reason: "unsubscribed",
    });
    expect(decide(subscribed, granted, "3", { ...changed, changed: false })).toStrictEqual({
      kind: "suppress",
      reason: "unchanged",
    });
  });

  it("starts quiet hours at their start and ends them at their end", () => {
    const until = { kind: "defer", until: "2026-01-16T07:00:00+08:00" };

    expect(
      decideNotice(subscribed, granted, "1", night, changed, shanghai(15, 21, 59, 59)),
    ).toStrictEqual({
      kind: "send",
    });
    expect(decideNotice(subscribed, granted, "1", night, changed, shanghai(15, 22))).toStrictEqual(
      until,
    );
    expect(
      decideNotice(subscribed, granted, "1", night, changed, shanghai(16, 6, 59, 59)),
    ).toStrictEqual(until);
    expect(decideNotice(subscribed, granted, "1", night, changed, shanghai(16, 7))).toStrictEqual({
      kind: "send",
    });
  });

  it("sends at night when the policy has no quiet hours", () => {
    expect(
      decideNotice(subscribed, granted, "1", null, changed, shanghai(15, 22, 30)),
    ).toStrictEqual({
      kind: "send",
    });
  });

  it("defers a same-day window to its own end and treats an empty window as no quiet hours", () => {
    const siesta: QuietHours = { start: "13:00", end: "15:00", zone: "Asia/Shanghai" };

    expect(
      decideNotice(subscribed, granted, "1", siesta, changed, shanghai(15, 12, 59, 59)),
    ).toStrictEqual({ kind: "send" });
    expect(decideNotice(subscribed, granted, "1", siesta, changed, shanghai(15, 13))).toStrictEqual(
      {
        kind: "defer",
        until: "2026-01-15T15:00:00+08:00",
      },
    );
    expect(decideNotice(subscribed, granted, "1", siesta, changed, shanghai(15, 14))).toStrictEqual(
      {
        kind: "defer",
        until: "2026-01-15T15:00:00+08:00",
      },
    );
    expect(
      decideNotice(subscribed, granted, "1", siesta, changed, shanghai(15, 14, 59, 59)),
    ).toStrictEqual({ kind: "defer", until: "2026-01-15T15:00:00+08:00" });
    expect(decideNotice(subscribed, granted, "1", siesta, changed, shanghai(15, 15))).toStrictEqual(
      {
        kind: "send",
      },
    );
    expect(
      decideNotice(
        subscribed,
        granted,
        "1",
        { start: "09:00", end: "09:00", zone: "Asia/Shanghai" },
        changed,
        shanghai(15, 9),
      ),
    ).toStrictEqual({ kind: "send" });
  });

  it("resolves the deferred time in the audience's zone across clock changes", () => {
    const newYork: QuietHours = { start: "22:00", end: "02:30", zone: "America/New_York" };
    const lateAutumn: QuietHours = { start: "22:00", end: "01:30", zone: "America/New_York" };

    // 01:00 Eastern on the morning the clocks jump from 02:00 to 03:00.
    expect(
      decideNotice(subscribed, granted, "1", newYork, changed, new Date("2026-03-08T06:00:00Z")),
    ).toStrictEqual({
      kind: "defer",
      until: "2026-03-08T03:00:00-04:00",
    });
    // 00:30 Eastern Daylight on the morning the clocks fall back over 01:00 to 02:00.
    expect(
      decideNotice(subscribed, granted, "1", lateAutumn, changed, new Date("2026-11-01T04:30:00Z")),
    ).toStrictEqual({
      kind: "defer",
      until: "2026-11-01T01:30:00-04:00",
    });
    // 01:00 Eastern Standard, later that morning, after 01:30 has already come round once.
    expect(
      decideNotice(subscribed, granted, "1", lateAutumn, changed, new Date("2026-11-01T06:00:00Z")),
    ).toStrictEqual({
      kind: "defer",
      until: "2026-11-01T01:30:00-05:00",
    });
  });

  it("waits for the next end reading outside the window when a clock change skips that reading", () => {
    const skipped = [
      // 01:30 in Berlin on the morning the clocks jump from 02:00 to 03:00, so 02:15 never comes.
      {
        quiet: { start: "02:45", end: "02:15", zone: "Europe/Berlin" },
        at: "2026-03-29T00:30:00Z",
        until: "2026-03-30T02:15:00+02:00",
      },
      // 23:30 in Apia on 29 December 2011: the islands cross the date line, so 30 December
      // never comes.
      {
        quiet: { start: "22:00", end: "07:00", zone: "Pacific/Apia" },
        at: "2011-12-30T09:30:00Z",
        until: "2011-12-31T07:00:00+14:00",
      },
    ];
    for (const { quiet, at, until: text } of skipped) {
      const now = new Date(at);
      const decision = decideNotice(subscribed, granted, "1", quiet, changed, now);

      expect(decision, quiet.zone).toStrictEqual({ kind: "defer", until: text });
      const until = new Date(text);
      expect(until.getTime(), quiet.zone).toBeGreaterThan(now.getTime());
      // The first deferral already leaves the window: a second decision at that instant sends.
      expect(
        decideNotice(subscribed, granted, "1", quiet, changed, until),
        quiet.zone,
      ).toStrictEqual({ kind: "send" });
    }
  });

  it("keeps a window whose end reading exists on the day the clocks change on that same day", () => {
    const berlin: QuietHours = { start: "22:00", end: "07:00", zone: "Europe/Berlin" };
    const now = new Date("2026-03-29T00:30:00Z");
    const decision = decideNotice(subscribed, granted, "1", berlin, changed, now);

    expect(decision).toStrictEqual({ kind: "defer", until: "2026-03-29T07:00:00+02:00" });
    expect(
      decideNotice(subscribed, granted, "1", berlin, changed, new Date(deferredUntil(decision))),
    ).toStrictEqual({ kind: "send" });
  });

  it("reads a deferred time back as the instant the window ends where a zone's offset has seconds", () => {
    // Monrovia kept UTC-00:44:30 until 1972, Dublin UTC-00:25:21 until 1916 and Calcutta
    // UTC+05:21:10 until 1906: the minute offset the text carries rounds either way.
    const night = (zone: string): QuietHours => ({ start: "22:00", end: "07:00", zone });
    const cases: Array<{ quiet: QuietHours; at: string; end: string }> = [
      { quiet: night("Africa/Monrovia"), at: "1971-12-01T02:30:00Z", end: "1971-12-01T07:44:30Z" },
      { quiet: night("Europe/Dublin"), at: "1910-06-01T02:30:00Z", end: "1910-06-01T07:25:21Z" },
      { quiet: night("Asia/Kolkata"), at: "1890-05-31T20:30:00Z", end: "1890-06-01T01:38:50Z" },
      // Each of these moved its clocks around local midnight, so the end of a window that
      // closes at midnight comes seconds after a change from one offset in seconds to another.
      {
        quiet: { start: "22:00", end: "00:00", zone: "America/Caracas" },
        at: "1890-01-01T04:26:44Z",
        end: "1890-01-01T04:27:44Z",
      },
      {
        quiet: { start: "22:00", end: "00:00", zone: "America/Havana" },
        at: "1890-01-01T05:28:30Z",
        end: "1890-01-01T05:29:36Z",
      },
      {
        quiet: { start: "22:00", end: "00:00", zone: "America/Paramaribo" },
        at: "1935-01-01T03:40:51.999Z",
        end: "1935-01-01T03:40:52Z",
      },
    ];
    for (const { quiet, at, end } of cases) {
      const now = new Date(at);
      const until = new Date(
        deferredUntil(decideNotice(subscribed, granted, "1", quiet, changed, now)),
      );

      expect(until.getTime(), quiet.zone).toBe(Date.parse(end));
      expect(until.getTime(), quiet.zone).toBeGreaterThan(now.getTime());
      expect(
        decideNotice(subscribed, granted, "1", quiet, changed, until),
        quiet.zone,
      ).toStrictEqual({
        kind: "send",
      });
    }
  });

  it("reads the clock in the audience's zone, not the host's", () => {
    for (const host of ["UTC", "Asia/Tokyo", "America/Los_Angeles"]) {
      process.env.TZ = host;
      expect(scene(), host).toStrictEqual({ kind: "defer", until: "2026-01-16T07:00:00+08:00" });
    }
  });

  it("reads a grant expiry as the instant its stated offset names, on any host", () => {
    const now = new Date("2026-01-15T05:00:00.000Z");
    const expiry = (expiresAt: unknown) =>
      decideNotice(subscribed, { ...granted, expiresAt } as NoticeGrant, "1", null, changed, now);

    for (const host of ["UTC", "America/Los_Angeles", "Asia/Shanghai"]) {
      process.env.TZ = host;
      expect(expiry("2026-01-15T05:00:00Z"), host).toStrictEqual({
        kind: "suppress",
        reason: "unauthorized",
      });
      expect(expiry("2026-01-15T06:30:00+01:30"), host).toStrictEqual({
        kind: "suppress",
        reason: "unauthorized",
      });
      expect(expiry("2026-01-15T03:30:00-01:30"), host).toStrictEqual({
        kind: "suppress",
        reason: "unauthorized",
      });
      expect(expiry("2026-01-15T05:00:00.001Z"), host).toStrictEqual({ kind: "send" });
      expect(expiry("2026-01-15T04:59:59.999Z"), host).toStrictEqual({
        kind: "suppress",
        reason: "unauthorized",
      });
      expect(expiry("2026-01-15T05:00:00-00:00"), host).toStrictEqual({
        kind: "suppress",
        reason: "unauthorized",
      });
      expect(expiry("2026-01-15t13:30:00.250+08:30"), host).toStrictEqual({ kind: "send" });
      expect(expiry("2028-02-29T00:00:00Z"), host).toStrictEqual({ kind: "send" });
    }
  });

  it("refuses a grant expiry that is not an RFC 3339 time with its offset on any host", () => {
    const now = new Date("2026-01-15T05:00:00.000Z");
    const malformed = [
      "2026-01-15T04:00:00",
      "2026-01-15 04:00:00Z",
      "2026-01-15",
      "2026-01-15T04:00Z",
      "2026-01-15T04:00:00+0400",
      "2026-01-15T04:00:00+04",
      "2026-01-15T04:00:00+24:00",
      "2026-01-15T04:00:00+05:60",
      "2026-01-15T24:00:00Z",
      "2026-01-15T23:60:00Z",
      "2026-01-15T23:59:60Z",
      "2026-02-30T04:00:00Z",
      "2026-04-31T04:00:00Z",
      "2025-02-29T04:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-00-10T00:00:00Z",
      " 2026-01-15T04:00:00Z",
      "",
      2,
      true,
    ];
    for (const host of ["UTC", "America/Los_Angeles", "Asia/Shanghai"]) {
      process.env.TZ = host;
      for (const expiresAt of malformed) {
        expect(
          refusal(() =>
            decideNotice(
              subscribed,
              { ...granted, expiresAt } as NoticeGrant,
              "1",
              null,
              changed,
              now,
            ),
          ),
          `${host}: ${String(expiresAt)}`,
        ).toBeInstanceOf(TypeError);
      }
    }
  });

  it("refuses a quiet-hours zone that is not a known IANA name on any host", () => {
    const noon = shanghai(15, 12);
    for (const host of ["UTC", "America/Los_Angeles", "Asia/Shanghai"]) {
      process.env.TZ = host;
      for (const zone of [undefined, null, 8, "", "Mars/Olympus", {}]) {
        expect(
          refusal(() =>
            decideNotice(
              subscribed,
              granted,
              "1",
              { ...night, zone } as unknown as QuietHours,
              changed,
              noon,
            ),
          ),
          `${host}: ${String(zone)}`,
        ).toBeInstanceOf(TypeError);
      }
    }
  });

  it("refuses a policy input it cannot read", () => {
    const noon = shanghai(15, 12);
    const quiet = (hours: Partial<QuietHours>) => ({ ...night, ...hours });

    expect(
      refusal(() =>
        decideNotice(subscribed, granted, "1", quiet({ zone: "Mars/Olympus" }), changed, noon),
      ),
    ).toBeInstanceOf(TypeError);
    for (const clock of ["7:00", "24:00", "22:60", "2200", ""]) {
      expect(
        refusal(() =>
          decideNotice(subscribed, granted, "1", quiet({ start: clock }), changed, noon),
        ),
        clock,
      ).toBeInstanceOf(TypeError);
      expect(
        refusal(() => decideNotice(subscribed, granted, "1", quiet({ end: clock }), changed, noon)),
        clock,
      ).toBeInstanceOf(TypeError);
    }
    expect(
      refusal(() => decideNotice(subscribed, granted, "x", null, changed, noon)),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() => decideNotice(subscribed, granted, 2 as unknown as string, null, changed, noon)),
    ).toBeInstanceOf(TypeError);
    // Inputs are read before any decision, so a suppressed notice cannot hide a broken policy.
    expect(
      refusal(() => decideNotice({ subscribed: false }, granted, "x", null, changed, noon)),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() =>
        decideNotice(
          { subscribed: false },
          granted,
          "1",
          quiet({ zone: "Mars/Olympus" }),
          changed,
          noon,
        ),
      ),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() => decideNotice(subscribed, granted, "01", null, changed, noon)),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() =>
        decideNotice(subscribed, granted, "1", null, { ...changed, resultVersion: "0" }, noon),
      ),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() => decideNotice(subscribed, granted, "9223372036854775808", null, changed, noon)),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() =>
        decideNotice(
          subscribed,
          granted,
          "1",
          null,
          { ...changed, resultVersion: "9223372036854775808" },
          noon,
        ),
      ),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() =>
        decideNotice(subscribed, { ...granted, expiresAt: "soon" }, "1", null, changed, noon),
      ),
    ).toBeInstanceOf(TypeError);
    expect(
      refusal(() => decideNotice(subscribed, granted, "1", null, changed, new Date("nope"))),
    ).toBeInstanceOf(TypeError);
  });
});
