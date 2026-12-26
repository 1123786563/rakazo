import * as coreRoot from "@rakazo/core";
import {
  goalActionRequestDigest as digestViaEntry,
  goalActionKey as keyViaEntry,
} from "@rakazo/core/node/goal-action-key";
import { describe, expect, it } from "vitest";
import {
  goalActionRequestDigest as digestImplementation,
  goalActionKey as keyImplementation,
} from "./goal-action-key.js";

// TASK-0009 §6: one report to one group with one attachment version on one scheduled day.
const report = {
  goal: "g1",
  intent: "report",
  subject: { recipientId: "group1", attachment: "quote@1" },
  occurrence: "2026-01-15",
};

const request = {
  tool: "messages.send",
  args: { body: "Report ready", recipientId: "group1", attachment: "quote@1" },
};

// Two function types are the same only when each can stand in for the other everywhere.
type Same<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

describe("@rakazo/core/node/goal-action-key", () => {
  it("reaches D13's goalActionKey and goalActionRequestDigest themselves, not copies", () => {
    expect(keyViaEntry).toBe(keyImplementation);
    expect(digestViaEntry).toBe(digestImplementation);
  });

  it("exposes exactly what D13's module exports", async () => {
    const entry = await import("@rakazo/core/node/goal-action-key");
    const direct = await import("./goal-action-key.js");

    expect(Object.keys(entry).sort()).toEqual(Object.keys(direct).sort());
  });

  it("carries the real function types a consumer compiles against", () => {
    const sameKey: Same<typeof keyViaEntry, typeof keyImplementation> = true;
    const sameDigest: Same<typeof digestViaEntry, typeof digestImplementation> = true;

    expect(sameKey).toBe(true);
    expect(sameDigest).toBe(true);
    expect(keyViaEntry(report.goal, report.intent, report.subject, report.occurrence)).toBe(
      keyImplementation(report.goal, report.intent, report.subject, report.occurrence),
    );
    expect(digestViaEntry(request)).toBe(digestImplementation(request));
  });

  it("numbers a goal action through the public entry: a reordered subject keeps the key, a new intent or occurrence does not", () => {
    const key = keyViaEntry(report.goal, report.intent, report.subject, report.occurrence);

    expect(key).toBe(
      keyImplementation(report.goal, report.intent, report.subject, report.occurrence),
    );
    expect(key).toMatch(/^ga1:[a-f0-9]{64}$/);
    expect(
      keyViaEntry(
        report.goal,
        report.intent,
        { attachment: "quote@1", recipientId: "group1" },
        report.occurrence,
      ),
    ).toBe(key);
    expect(keyViaEntry(report.goal, "resend", report.subject, report.occurrence)).not.toBe(key);
    expect(keyViaEntry(report.goal, report.intent, report.subject, "2026-01-16")).not.toBe(key);
  });

  it("digests an approval request through the public entry: the same request keeps one digest, any change moves it", () => {
    const digest = digestViaEntry(request);

    expect(digest).toBe(digestImplementation(request));
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(
      digestViaEntry({
        args: { attachment: "quote@1", body: "Report ready", recipientId: "group1" },
        tool: "messages.send",
      }),
    ).toBe(digest);
    expect(digestViaEntry({ ...request, args: { ...request.args, body: "Edited" } })).not.toBe(
      digest,
    );
  });

  it("refuses an identity it cannot freeze through the public entry", () => {
    expect(() => keyViaEntry("", report.intent, report.subject, report.occurrence)).toThrow(
      TypeError,
    );
    expect(() => keyViaEntry(report.goal, "", report.subject, report.occurrence)).toThrow(
      TypeError,
    );
    expect(() => keyViaEntry(report.goal, report.intent, report.subject, "")).toThrow(TypeError);
  });

  it("keeps the Node-only functions out of the cross-platform root entry", () => {
    for (const name of ["goalActionKey", "goalActionRequestDigest"]) {
      expect(name in coreRoot).toBe(false);
    }
  });
});
