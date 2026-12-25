import type { GoalCapability } from "@rakazo/contracts";
import { describe, expect, it } from "vitest";
import { ClientError } from "../primitives/client-error.js";
import type {
  CreateGoalConfirmation,
  CreateGoalGrants,
  CreateGoalSelection,
  CreateGoalSummary,
} from "./create-summary.js";
import { summarizeCreateIntent } from "./create-summary.js";

const baseSelection: CreateGoalSelection = {
  commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
  sources: ["p1", "p2", "p3"],
  capMicros: "10",
  audience: ["self"],
};

const baseGrants: CreateGoalGrants = {
  sources: ["p1", "p2", "p3", "p4"],
  capMicros: "100",
  currency: "USD",
  endsAt: "2026-02-01T00:00:00Z",
  capabilities: [],
};

const outboundGrants: CreateGoalGrants = { ...baseGrants, capabilities: ["outbound"] };

const baseline: CreateGoalSummary = summarizeCreateIntent(baseSelection, baseGrants);

const nul = String.fromCharCode(0);

function expectRefusal(run: () => unknown, kind: ClientError["kind"], code: string = kind): void {
  let error: unknown;
  try {
    run();
  } catch (thrown) {
    error = thrown;
  }
  expect(error).toBeInstanceOf(ClientError);
  expect((error as ClientError).kind).toBe(kind);
  expect((error as ClientError).code).toBe(code);
}

function without(field: string): Record<string, unknown> {
  const value: Record<string, unknown> = { ...baseSelection };
  delete value[field];
  return value;
}

const malformed: { label: string; cases: (() => unknown)[] }[] = [
  {
    label: "a budget cap that is not whole micros",
    cases: [
      ...["-5", "1.5", "010", "", "abc", "9223372036854775808"].map(
        (capMicros) => () => summarizeCreateIntent({ ...baseSelection, capMicros }, baseGrants),
      ),
      () => summarizeCreateIntent(baseSelection, { ...baseGrants, capMicros: "010" }),
    ],
  },
  {
    label: "a currency that is not three capital letters",
    cases: ["usd", "US"].map(
      (currency) => () => summarizeCreateIntent(baseSelection, { ...baseGrants, currency }),
    ),
  },
  {
    label: "a deadline that is not an RFC 3339 instant",
    cases: ["2026-02-01", "2026-02-30T00:00:00Z", "2026-02-01T00:00:00+25:00"].map(
      (endsAt) => () => summarizeCreateIntent(baseSelection, { ...baseGrants, endsAt }),
    ),
  },
  {
    label: "a command number that is not a UUID",
    cases: ["cmd-1", "", "451c1563-b4a7-4f4c-9ad5-a8b06c31144"].map(
      (commandId) => () => summarizeCreateIntent({ ...baseSelection, commandId }, baseGrants),
    ),
  },
  {
    label: "a source or recipient list that is not a list of ids",
    cases: [
      () => summarizeCreateIntent({ ...baseSelection, sources: [""] }, baseGrants),
      () => summarizeCreateIntent({ ...baseSelection, sources: [`p${nul}1`] }, baseGrants),
      () => summarizeCreateIntent({ ...baseSelection, audience: [""] }, baseGrants),
      () =>
        summarizeCreateIntent(
          { ...baseSelection, sources: "p1" as unknown as readonly string[] },
          baseGrants,
        ),
    ],
  },
  {
    label: "an input that is not the declared record",
    cases: [
      () => summarizeCreateIntent(baseSelection, null as unknown as CreateGoalGrants),
      () => summarizeCreateIntent(baseSelection, undefined as unknown as CreateGoalGrants),
      () =>
        summarizeCreateIntent(baseSelection, {
          ...baseGrants,
          capabilities: "outbound" as unknown as GoalCapability[],
        }),
      () => summarizeCreateIntent("p1" as unknown as CreateGoalSelection, baseGrants),
      () => summarizeCreateIntent([] as unknown as CreateGoalSelection, baseGrants),
    ],
  },
];

describe("summarizeCreateIntent", () => {
  describe("the scope a person confirms before a goal is created", () => {
    it("lists the three sources, the budget cap and the deadline as one confirmation", () => {
      const summary = summarizeCreateIntent(baseSelection, baseGrants);
      // One UTC spelling, so two offsets of one instant compare equal later.
      const expected: CreateGoalConfirmation = {
        commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
        sources: ["p1", "p2", "p3"],
        capMicros: "10",
        currency: "USD",
        audience: ["self"],
        endsAt: "2026-02-01T00:00:00Z",
      };

      expect(summary.confirmation).toEqual(expected);
      expect(summary.confirmation.sources).toEqual(["p1", "p2", "p3"]);
      expect(typeof summary.identity).toBe("string");
      expect(summary.identity.length).toBeGreaterThan(0);
    });

    it("keeps the same confirmation when the sources are reordered or repeated", () => {
      for (const sources of [
        ["p3", "p1", "p2"],
        ["p1", "p2", "p1", "p3"],
      ]) {
        const summary = summarizeCreateIntent({ ...baseSelection, sources }, baseGrants);
        expect(summary).toEqual(baseline);
        expect(summary.identity).toBe(baseline.identity);
        expect(summary.confirmation.commandId).toBe("451c1563-b4a7-4f4c-9ad5-a8b06c31144c");
        expect(summary.confirmation.sources).toEqual(["p1", "p2", "p3"]);
      }

      // Code unit order, not the device locale: every end spells one scope the same way.
      const mixedCase = summarizeCreateIntent(
        { ...baseSelection, sources: ["p2", "P1"] },
        { ...baseGrants, sources: ["p2", "P1", "p1"] },
      );
      expect(mixedCase.confirmation.sources).toEqual(["P1", "p2"]);
    });

    it("keeps the same confirmation when the recipients are reordered or repeated", () => {
      const reference = summarizeCreateIntent(
        { ...baseSelection, audience: ["self", "u2"] },
        outboundGrants,
      );
      for (const audience of [
        ["self", "u2"],
        ["u2", "self"],
        ["self", "u2", "self"],
      ]) {
        const summary = summarizeCreateIntent({ ...baseSelection, audience }, outboundGrants);
        expect(summary).toEqual(reference);
        expect(summary.identity).toBe(reference.identity);
        expect(summary.confirmation.audience).toEqual(["self", "u2"]);
      }
      expect(reference.identity).not.toBe(baseline.identity);
    });

    it("keeps the identity when the selection and grants keys arrive in another order", () => {
      const reshuffledSelection: CreateGoalSelection = {
        audience: ["self"],
        capMicros: "10",
        sources: ["p1", "p2", "p3"],
        commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
      };
      const reshuffledGrants: CreateGoalGrants = {
        capabilities: [],
        endsAt: "2026-02-01T00:00:00Z",
        currency: "USD",
        capMicros: "100",
        sources: ["p1", "p2", "p3", "p4"],
      };

      const summary = summarizeCreateIntent(reshuffledSelection, reshuffledGrants);
      expect(summary).toEqual(baseline);
      expect(summary.identity).toBe(baseline.identity);
    });

    it("reaches the same confirmation on the web and desktop ends from equal inputs", () => {
      const web: CreateGoalSelection = {
        commandId: "451c1563-b4a7-4f4c-9ad5-a8b06c31144c",
        sources: ["p1", "p2", "p3"],
        capMicros: "10",
        audience: ["self"],
      };
      const desktop: CreateGoalSelection = structuredClone(baseSelection);

      const webSummary = summarizeCreateIntent(web, { ...baseGrants });
      const desktopSummary = summarizeCreateIntent(desktop, structuredClone(baseGrants));
      expect(webSummary).toEqual(desktopSummary);
      expect(webSummary.identity).toBe(desktopSummary.identity);
      // The key's text is fixed, so a pending marker from another end or build still compares equal.
      expect(webSummary.identity).toBe(
        'create:["451c1563-b4a7-4f4c-9ad5-a8b06c31144c",["p1","p2","p3"],"10","USD",["self"],"2026-02-01T00:00:00Z"]',
      );
    });
  });

  describe("a changed scope voids the old confirmation", () => {
    it("gives a new confirmation when the budget cap rises within the grant or falls", () => {
      const raised = summarizeCreateIntent({ ...baseSelection, capMicros: "20" }, baseGrants);
      expect(raised.identity).not.toBe(baseline.identity);
      expect(raised.confirmation).not.toEqual(baseline.confirmation);
      expect(raised.confirmation.capMicros).toBe("20");

      const lowered = summarizeCreateIntent({ ...baseSelection, capMicros: "5" }, baseGrants);
      expect(lowered.identity).not.toBe(baseline.identity);
      expect(lowered.confirmation).not.toEqual(baseline.confirmation);
      expect(lowered.confirmation.capMicros).toBe("5");
    });

    it("voids the confirmation for an external recipient and restores it when removed", () => {
      const widened = summarizeCreateIntent(
        { ...baseSelection, audience: ["self", "u2"] },
        outboundGrants,
      );
      expect(widened.identity).not.toBe(baseline.identity);
      expect(widened.confirmation).not.toEqual(baseline.confirmation);
      expect(widened.confirmation.audience).toEqual(["self", "u2"]);

      const narrowed = summarizeCreateIntent(
        { ...baseSelection, audience: ["self"] },
        outboundGrants,
      );
      expect(narrowed.identity).toBe(baseline.identity);
      expect(narrowed).toEqual(baseline);
    });

    it("gives a new confirmation when a source is replaced or dropped", () => {
      const replaced = summarizeCreateIntent(
        { ...baseSelection, sources: ["p1", "p2", "p4"] },
        baseGrants,
      );
      expect(replaced.identity).not.toBe(baseline.identity);
      expect(replaced.confirmation).not.toEqual(baseline.confirmation);
      expect(replaced.confirmation.sources).toEqual(["p1", "p2", "p4"]);

      const dropped = summarizeCreateIntent(
        { ...baseSelection, sources: ["p1", "p2"] },
        baseGrants,
      );
      expect(dropped.identity).not.toBe(baseline.identity);
      expect(dropped.confirmation).not.toEqual(baseline.confirmation);
      expect(dropped.confirmation.sources).toEqual(["p1", "p2"]);
    });

    it("gives a new confirmation when the server deadline or cost unit changes", () => {
      const laterDeadline = summarizeCreateIntent(baseSelection, {
        ...baseGrants,
        endsAt: "2026-03-01T00:00:00Z",
      });
      expect(laterDeadline.identity).not.toBe(baseline.identity);
      expect(laterDeadline.confirmation).not.toEqual(baseline.confirmation);
      expect(laterDeadline.confirmation.endsAt).toBe("2026-03-01T00:00:00Z");

      const otherCurrency = summarizeCreateIntent(baseSelection, {
        ...baseGrants,
        currency: "EUR",
      });
      expect(otherCurrency.identity).not.toBe(baseline.identity);
      expect(otherCurrency.confirmation).not.toEqual(baseline.confirmation);
      expect(otherCurrency.confirmation.currency).toBe("EUR");
    });

    it("confirms the same deadline in two offsets as one UTC instant", () => {
      const utc = summarizeCreateIntent(baseSelection, baseGrants);
      const shifted = summarizeCreateIntent(baseSelection, {
        ...baseGrants,
        endsAt: "2026-02-01T08:00:00+08:00",
      });

      expect(shifted.identity).toBe(utc.identity);
      expect(shifted).toEqual(utc);
      expect(utc.confirmation.endsAt).toBe("2026-02-01T00:00:00Z");
      expect(shifted.confirmation.endsAt).toBe("2026-02-01T00:00:00Z");
    });

    it("binds the command number so another command voids the old confirmation", () => {
      const other = summarizeCreateIntent(
        { ...baseSelection, commandId: "0d9f4a62-1c3b-4e8d-9a70-5b2c8f1e6a31" },
        baseGrants,
      );
      expect(other.identity).not.toBe(baseline.identity);
      expect(other.confirmation).not.toEqual(baseline.confirmation);
      expect(other.confirmation.sources).toEqual(baseline.confirmation.sources);
      expect(other.confirmation.capMicros).toBe(baseline.confirmation.capMicros);
      expect(other.confirmation.currency).toBe(baseline.confirmation.currency);
      expect(other.confirmation.audience).toEqual(baseline.confirmation.audience);
      expect(other.confirmation.endsAt).toBe(baseline.confirmation.endsAt);

      const upper = summarizeCreateIntent(
        { ...baseSelection, commandId: "451C1563-B4A7-4F4C-9AD5-A8B06C31144C" },
        baseGrants,
      );
      expect(upper.confirmation.commandId).toBe("451C1563-B4A7-4F4C-9AD5-A8B06C31144C");
      expect(upper.identity).not.toBe(baseline.identity);
    });

    it("leaves the command unbound when the selection names none, with nothing defaulted", () => {
      const { commandId: _bound, ...unbound } = baseSelection;
      const summary = summarizeCreateIntent(unbound, baseGrants);

      expect(summary.confirmation).not.toHaveProperty("commandId");
      expect(summary.confirmation).toEqual({
        sources: ["p1", "p2", "p3"],
        capMicros: "10",
        currency: "USD",
        audience: ["self"],
        endsAt: "2026-02-01T00:00:00Z",
      });
      // No command is bound, so the identity says so instead of borrowing another command number.
      expect(summary.identity).toBe(
        'create:[null,["p1","p2","p3"],"10","USD",["self"],"2026-02-01T00:00:00Z"]',
      );
      expect(summary.identity).not.toBe(baseline.identity);
    });

    it("keeps the identity when unshown grant ceilings or unrequested capabilities change", () => {
      const moreBudget = summarizeCreateIntent(baseSelection, { ...baseGrants, capMicros: "500" });
      expect(moreBudget.identity).toBe(baseline.identity);
      expect(moreBudget.confirmation).toEqual(baseline.confirmation);

      const outbound = summarizeCreateIntent(baseSelection, outboundGrants);
      expect(outbound.identity).toBe(baseline.identity);
      expect(outbound.confirmation).toEqual(baseline.confirmation);
    });
  });

  describe("a selection the server does not grant or does not declare is refused", () => {
    it("refuses a source the account was not granted", () => {
      expectRefusal(
        () => summarizeCreateIntent({ ...baseSelection, sources: ["p9"] }, baseGrants),
        "FORBIDDEN",
        "CREATE_SOURCE_NOT_GRANTED",
      );
      expectRefusal(
        () => summarizeCreateIntent({ ...baseSelection, sources: ["p1", "p9"] }, baseGrants),
        "FORBIDDEN",
        "CREATE_SOURCE_NOT_GRANTED",
      );
      expectRefusal(
        () => summarizeCreateIntent(baseSelection, { ...baseGrants, sources: [] }),
        "FORBIDDEN",
        "CREATE_SOURCE_NOT_GRANTED",
      );
    });

    it("compares the budget cap as a number against the grant ceiling", () => {
      expectRefusal(
        () => summarizeCreateIntent({ ...baseSelection, capMicros: "101" }, baseGrants),
        "FORBIDDEN",
        "CREATE_CAP_ABOVE_GRANT",
      );
      const within = summarizeCreateIntent(
        { ...baseSelection, capMicros: "9" },
        { ...baseGrants, capMicros: "10" },
      );
      expect(within.confirmation.capMicros).toBe("9");
      expectRefusal(
        () =>
          summarizeCreateIntent(
            { ...baseSelection, capMicros: "100" },
            { ...baseGrants, capMicros: "10" },
          ),
        "FORBIDDEN",
        "CREATE_CAP_ABOVE_GRANT",
      );
      const atCeiling = summarizeCreateIntent({ ...baseSelection, capMicros: "100" }, baseGrants);
      expect(atCeiling.confirmation.capMicros).toBe("100");
    });

    it("refuses an external recipient without outbound and accepts it with outbound", () => {
      const widened: CreateGoalSelection = { ...baseSelection, audience: ["self", "u2"] };
      expectRefusal(
        () => summarizeCreateIntent(widened, baseGrants),
        "FORBIDDEN",
        "CREATE_OUTBOUND_NOT_GRANTED",
      );
      expectRefusal(
        () =>
          summarizeCreateIntent(widened, {
            ...baseGrants,
            capabilities: ["send"] as unknown as GoalCapability[],
          }),
        "FORBIDDEN",
        "CREATE_OUTBOUND_NOT_GRANTED",
      );

      const granted = summarizeCreateIntent(widened, outboundGrants);
      expect(granted.confirmation.audience).toEqual(["self", "u2"]);
    });

    it("treats grants without a capabilities list as closed for external recipients", () => {
      const { capabilities: _none, ...closedGrants } = baseGrants;

      expect(summarizeCreateIntent(baseSelection, closedGrants)).toEqual(baseline);
      expectRefusal(
        () => summarizeCreateIntent({ ...baseSelection, audience: ["self", "u2"] }, closedGrants),
        "FORBIDDEN",
        "CREATE_OUTBOUND_NOT_GRANTED",
      );
    });

    it("reports the first ceiling the selection breaks, in a fixed order", () => {
      const everything: CreateGoalSelection = {
        ...baseSelection,
        capMicros: "101",
        sources: ["p9"],
        audience: ["self", "u2"],
      };
      expectRefusal(
        () => summarizeCreateIntent(everything, baseGrants),
        "FORBIDDEN",
        "CREATE_CAP_ABOVE_GRANT",
      );
      expectRefusal(
        () => summarizeCreateIntent({ ...everything, capMicros: "10" }, baseGrants),
        "FORBIDDEN",
        "CREATE_SOURCE_NOT_GRANTED",
      );
      expectRefusal(
        () =>
          summarizeCreateIntent({ ...everything, capMicros: "10", sources: ["p1"] }, baseGrants),
        "FORBIDDEN",
        "CREATE_OUTBOUND_NOT_GRANTED",
      );
      // A malformed value is a bad request before any ceiling is read.
      expectRefusal(
        () => summarizeCreateIntent({ ...everything, capMicros: "-5" }, baseGrants),
        "BAD_REQUEST",
      );
    });

    it("never turns ordinary chat or a partial selection into a delegation", () => {
      for (const chat of [undefined, null, {}, { instruction: "跟踪三份报价" }]) {
        expectRefusal(
          () => summarizeCreateIntent(chat as unknown as CreateGoalSelection, baseGrants),
          "BAD_REQUEST",
        );
      }
      expectRefusal(
        () => summarizeCreateIntent({ ...baseSelection, sources: [] }, baseGrants),
        "BAD_REQUEST",
      );
      expectRefusal(
        () =>
          summarizeCreateIntent(
            { ...baseSelection, sources: undefined } as unknown as CreateGoalSelection,
            baseGrants,
          ),
        "BAD_REQUEST",
      );
      expectRefusal(
        () => summarizeCreateIntent({ ...baseSelection, audience: [] }, baseGrants),
        "BAD_REQUEST",
      );
      expectRefusal(
        () =>
          summarizeCreateIntent(
            { ...baseSelection, audience: undefined } as unknown as CreateGoalSelection,
            baseGrants,
          ),
        "BAD_REQUEST",
      );
      for (const field of ["sources", "capMicros", "audience"]) {
        expectRefusal(
          () => summarizeCreateIntent(without(field) as unknown as CreateGoalSelection, baseGrants),
          "BAD_REQUEST",
        );
      }
    });

    it("refuses hidden or undeclared fields instead of dropping them", () => {
      const selectionExtras: Record<string, unknown>[] = [
        { ownerId: "u9" },
        { spaceId: "s2" },
        { capabilities: ["outbound"] },
        { approved: true },
        { instruction: "x" },
      ];
      for (const extra of selectionExtras) {
        expectRefusal(
          () =>
            summarizeCreateIntent(
              { ...baseSelection, ...extra } as unknown as CreateGoalSelection,
              baseGrants,
            ),
          "BAD_REQUEST",
        );
      }
      const grantsExtras: Record<string, unknown>[] = [
        { audience: ["u2"] },
        { recipients: ["u2"] },
        { trial: true },
      ];
      for (const extra of grantsExtras) {
        expectRefusal(
          () =>
            summarizeCreateIntent(baseSelection, {
              ...baseGrants,
              ...extra,
            } as unknown as CreateGoalGrants),
          "BAD_REQUEST",
        );
      }
    });

    it.each(malformed)("refuses $label with BAD_REQUEST", ({ cases }) => {
      for (const run of cases) expectRefusal(run, "BAD_REQUEST");
    });
  });

  describe("the confirmation stays a closed, frozen record", () => {
    it("freezes the six scope fields and grants no permission for later actions", () => {
      const summary = summarizeCreateIntent(baseSelection, outboundGrants);
      expect(Object.isFrozen(summary)).toBe(true);
      expect(Object.isFrozen(summary.confirmation)).toBe(true);
      expect(Object.isFrozen(summary.confirmation.sources)).toBe(true);
      expect(Object.isFrozen(summary.confirmation.audience)).toBe(true);
      expect(Object.keys(summary).sort()).toEqual(["confirmation", "identity"]);
      expect(Object.keys(summary.confirmation).sort()).toEqual([
        "audience",
        "capMicros",
        "commandId",
        "currency",
        "endsAt",
        "sources",
      ]);
      for (const field of ["capabilities", "approved", "outbound", "permissions"]) {
        expect(summary.confirmation).not.toHaveProperty(field);
        expect(summary).not.toHaveProperty(field);
      }
      expect(JSON.stringify(summary)).not.toContain("outbound");
    });

    it("never mutates or aliases the caller's selection and grants", () => {
      const selection = {
        ...baseSelection,
        sources: ["p3", "p1", "p2"],
        audience: ["u2", "self"],
      };
      const grants = { ...outboundGrants, sources: ["p4", "p2", "p1", "p3"] };
      const selectionBefore = structuredClone(selection);
      const grantsBefore = structuredClone(grants);

      const summary = summarizeCreateIntent(selection, grants);
      expect(selection).toEqual(selectionBefore);
      expect(grants).toEqual(grantsBefore);
      expect(summary.confirmation.sources).not.toBe(selection.sources);
      expect(summary.confirmation.audience).not.toBe(selection.audience);
      expect(summary.confirmation.sources).toEqual(["p1", "p2", "p3"]);
      expect(summary.confirmation.audience).toEqual(["self", "u2"]);

      const summaryBefore = structuredClone(summary);
      selection.sources.push("p9");
      selection.audience.reverse();
      selection.capMicros = "20";
      grants.sources.push("p9");
      grants.capMicros = "500";
      expect(summary).toEqual(summaryBefore);
      expect(summary.identity).toBe(summaryBefore.identity);
    });
  });
});
