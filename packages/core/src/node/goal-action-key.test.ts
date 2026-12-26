import { describe, expect, it } from "vitest";
import { goalActionKey, goalActionRequestDigest } from "./goal-action-key.js";

// TASK-0009 §6: one report to one group with one attachment version on one scheduled day.
type Identity = {
  goal: string;
  intent: string;
  subject: Record<string, unknown>;
  occurrence: string;
};

const report: Identity = {
  goal: "g1",
  intent: "report",
  subject: { recipientId: "group1", attachment: "quote@1" },
  occurrence: "2026-01-15",
};

const keyOf = (changes: Partial<Identity> = {}) =>
  goalActionKey(
    changes.goal ?? report.goal,
    changes.intent ?? report.intent,
    changes.subject ?? report.subject,
    changes.occurrence ?? report.occurrence,
  );

const send = (body = "Report ready", recipientId = "group1", attachment = "quote@1") => ({
  tool: "messages.send",
  args: { body, recipientId, attachment },
});

describe("goalActionKey", () => {
  it("gives r1 and r2 the same key for one recipient and draft", () => {
    const r1 = keyOf();
    const r2 = keyOf({ subject: { attachment: "quote@1", recipientId: "group1" } });

    expect(r1).toMatch(/^ga1:[a-f0-9]{64}$/);
    expect(r2).toBe(r1);
  });

  it("is an opaque number that carries no id or address in clear", () => {
    const key = goalActionKey(
      "g1",
      "report",
      { recipientId: "cafebabe", address: "ops@example.com", attachment: "quote@1" },
      "2026-01-15",
    );

    expect(key).toMatch(/^ga1:[a-f0-9]{64}$/);
    expect(key).not.toContain("cafebabe");
    expect(key).not.toContain("ops@example.com");
    expect(key).not.toContain("quote@1");
  });

  it("moves to a new key for another recipient, even one with the same display name", () => {
    const groups = [
      { recipientId: "group1", name: "Ops" },
      { recipientId: "group2", name: "Ops" },
      { recipientId: "group3", name: "Sales" },
    ];

    const keys = groups.map((group) =>
      keyOf({ subject: { recipientId: group.recipientId, attachment: "quote@1" } }),
    );

    expect(new Set(keys).size).toBe(groups.length);
  });

  it("moves to a new key for another attachment version", () => {
    expect(keyOf({ subject: { recipientId: "group1", attachment: "quote@2" } })).not.toBe(keyOf());
    expect(keyOf({ subject: { recipientId: "group1", attachment: "quote@2" } })).toBe(
      keyOf({ subject: { attachment: "quote@2", recipientId: "group1" } }),
    );
  });

  it("gives a deliberate resend its own key, by a new intent or a new occurrence", () => {
    expect(keyOf({ intent: "resend" })).not.toBe(keyOf());
    expect(keyOf({ occurrence: "2026-01-15#2" })).not.toBe(keyOf());
    expect(keyOf({ occurrence: "2026-01-15#2" })).not.toBe(keyOf({ intent: "resend" }));
  });

  it("changes with the goal, the intent, the recipient, the attachment version and the occurrence", () => {
    const keys = new Set<string>();
    for (const goal of ["g1", "g2"])
      for (const intent of ["report", "resend"])
        for (const recipientId of ["group1", "group2"])
          for (const attachment of ["quote@1", "quote@2"])
            for (const occurrence of ["2026-01-15", "2026-01-16"]) {
              keys.add(goalActionKey(goal, intent, { recipientId, attachment }, occurrence));
            }

    expect(keys.size).toBe(32);
  });

  it("keeps each part inside its own field", () => {
    const { subject, occurrence } = report;

    expect(goalActionKey("g1:report", "x", subject, occurrence)).not.toBe(
      goalActionKey("g1", "report:x", subject, occurrence),
    );
    expect(goalActionKey("g1", `report:${occurrence}`, subject, "x")).not.toBe(
      goalActionKey("g1", "report", subject, `${occurrence}:x`),
    );
    expect(keyOf({ subject: { recipientId: "group1:quote@1", attachment: "" } })).not.toBe(keyOf());
    expect(keyOf({ subject: { intent: "report" } })).not.toBe(keyOf({ subject: {} }));
  });

  it("depends on the subject's content, not on how it was built", () => {
    const key = keyOf();

    expect(keyOf({ subject: Object.assign(Object.create(null), report.subject) })).toBe(key);
    expect(
      keyOf({ subject: { recipientId: "group1", attachment: { id: "quote", version: 1 } } }),
    ).toBe(keyOf({ subject: { attachment: { version: 1, id: "quote" }, recipientId: "group1" } }));
    expect(keyOf({ subject: { recipientId: "group1", tags: ["a", "b"] } })).not.toBe(
      keyOf({ subject: { recipientId: "group1", tags: ["b", "a"] } }),
    );
    expect(keyOf({ subject: { recipientId: "group1", size: 1 } })).not.toBe(
      keyOf({ subject: { recipientId: "group1", size: "1" } }),
    );
  });

  it("refuses an identity it cannot freeze", () => {
    const empty = [
      [{ goal: "" }, "goal"],
      [{ intent: "" }, "intent"],
      [{ occurrence: "" }, "occurrence"],
    ] as const;
    for (const [changes, field] of empty) {
      expect(() => keyOf(changes), field).toThrow(TypeError);
    }

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    for (const subject of [
      { attachment: undefined },
      { attachment: Number.NaN },
      { attachment: () => "quote@1" },
      { attachment: new Date(0) },
      cyclic,
    ]) {
      expect(() => keyOf({ subject })).toThrow(TypeError);
    }
  });
});

describe("goalActionRequestDigest", () => {
  it("freezes one request the same way in every run and follows any change", () => {
    const digest = goalActionRequestDigest(send());

    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(digest).not.toContain("Report ready");
    expect(goalActionRequestDigest(send())).toBe(digest);
    expect(
      goalActionRequestDigest({
        args: { attachment: "quote@1", recipientId: "group1", body: "Report ready" },
        tool: "messages.send",
      }),
    ).toBe(digest);
    expect(goalActionRequestDigest(send("Revised"))).not.toBe(digest);
    expect(goalActionRequestDigest(send(undefined, "group2"))).not.toBe(digest);
    expect(goalActionRequestDigest(send(undefined, undefined, "quote@2"))).not.toBe(digest);
  });

  it("lets an approval cover only the exact request it was given", () => {
    const approved = new Map([[keyOf(), goalActionRequestDigest(send())]]);
    const covers = (key: string, request: Record<string, unknown>) => {
      const digest = approved.get(key);
      if (digest === undefined) return "unapproved";
      return digest === goalActionRequestDigest(request) ? "approved" : "conflict";
    };

    expect(covers(keyOf(), send())).toBe("approved");
    expect(covers(keyOf(), send("Revised"))).toBe("conflict");
    expect(covers(keyOf(), send(undefined, "group2"))).toBe("conflict");
    expect(
      covers(keyOf({ subject: { recipientId: "group2", attachment: "quote@1" } }), send()),
    ).toBe("unapproved");
    expect(
      covers(keyOf({ subject: { recipientId: "group1", attachment: "quote@2" } }), send()),
    ).toBe("unapproved");
    expect(covers(keyOf({ intent: "resend" }), send())).toBe("unapproved");
  });
});
