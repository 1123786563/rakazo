import { describe, expect, it } from "vitest";
import type { CallCostBound, CallLimits, Payer, PriceVersion, UnitPrice } from "./cost-bound.js";
import { maxCallCost } from "./cost-bound.js";

// TASK-0014 §6: three components of at most 2, 3 and 4 units at one micro per unit, payer has 9.
const perUnit = (micros: bigint): UnitPrice => ({ micros, perUnits: 1n });
const third = (): UnitPrice => ({ micros: 1n, perUnits: 3n });
const priceList = (prices: PriceVersion["prices"], currency = "USD"): PriceVersion => ({
  id: "v1",
  currency,
  prices,
});
const payer = (remainingMicros: bigint | null = 9n, currency = "USD"): Payer => ({
  id: "payer1",
  currency,
  remainingMicros,
});
const limits: CallLimits = { input: 2n, review: 3n, output: 4n };
const v1 = priceList({ input: perUnit(1n), review: perUnit(1n), output: perUnit(1n) });

const cost = (prices: PriceVersion["prices"], call: CallLimits, who = payer()): CallCostBound =>
  maxCallCost(priceList(prices), call, who);

describe("maxCallCost", () => {
  it("bounds one call at 9 micros, which a payer with 9 left can reserve once", () => {
    expect(maxCallCost(v1, limits, payer())).toEqual({
      decision: "bounded",
      upperMicros: 9n,
      fits: true,
    });
    expect(maxCallCost(v1, { output: 4n, input: 2n, review: 3n }, payer())).toEqual(
      maxCallCost(v1, limits, payer()),
    );
  });

  it("rounds every component up to a whole micro by itself", () => {
    const thirds = { input: third(), review: third(), output: third() };

    expect(cost(thirds, limits)).toEqual({ decision: "bounded", upperMicros: 4n, fits: true });
    expect(cost({ input: third() }, { input: 2n })).toEqual({
      decision: "bounded",
      upperMicros: 1n,
      fits: true,
    });
    expect(cost({ review: third() }, { review: 3n })).toEqual({
      decision: "bounded",
      upperMicros: 1n,
      fits: true,
    });
    expect(cost({ output: third() }, { output: 4n })).toEqual({
      decision: "bounded",
      upperMicros: 2n,
      fits: true,
    });
  });

  it("prices a real tariff without losing the fraction of a micro", () => {
    const perMillion = { micros: 3_000_000n, perUnits: 1_000_000n };

    expect(cost({ input: perMillion }, { input: 1n })).toEqual({
      decision: "bounded",
      upperMicros: 3n,
      fits: true,
    });
    expect(cost({ input: perMillion }, { input: 333_333n })).toEqual({
      decision: "bounded",
      upperMicros: 999_999n,
      fits: false,
    });
  });

  it("blocks the call when a price is missing instead of treating it as zero", () => {
    expect(cost({ input: perUnit(1n), output: perUnit(1n) }, limits)).toEqual({
      decision: "blocked",
      reasons: [{ component: "review", reason: "unpriced" }],
    });
    expect(cost({}, limits)).toEqual({
      decision: "blocked",
      reasons: [
        { component: "input", reason: "unpriced" },
        { component: "output", reason: "unpriced" },
        { component: "review", reason: "unpriced" },
      ],
    });
  });

  it("blocks the call when a priced component has no limit", () => {
    expect(
      cost(
        { input: perUnit(1n), review: perUnit(1n), output: perUnit(1n) },
        { ...limits, output: null },
      ),
    ).toEqual({ decision: "blocked", reasons: [{ component: "output", reason: "unbounded" }] });
  });

  it("blocks a priced component that the limits leave out", () => {
    const priced = { input: perUnit(1n), review: perUnit(1n), output: perUnit(1n) };

    expect(cost(priced, { input: 2n, review: 3n })).toEqual({
      decision: "blocked",
      reasons: [{ component: "output", reason: "unbounded" }],
    });
    expect(cost(priced, {})).toEqual({
      decision: "blocked",
      reasons: [
        { component: "input", reason: "unbounded" },
        { component: "output", reason: "unbounded" },
        { component: "review", reason: "unbounded" },
      ],
    });
    expect(cost({ output: perUnit(1n) }, { input: 2n })).toEqual({
      decision: "blocked",
      reasons: [
        { component: "input", reason: "unpriced" },
        { component: "output", reason: "unbounded" },
      ],
    });
  });

  it("leaves out a component the price list does not meter", () => {
    expect(cost({ input: perUnit(1n) }, { input: 2n })).toEqual({
      decision: "bounded",
      upperMicros: 2n,
      fits: true,
    });
    // A declared zero price needs no limit even when the limits leave it out.
    expect(
      cost(
        { input: perUnit(0n), review: perUnit(1n), output: perUnit(1n) },
        { review: 3n, output: 4n },
      ),
    ).toEqual({ decision: "bounded", upperMicros: 7n, fits: true });
    expect(cost({}, {}, payer(0n))).toEqual({ decision: "bounded", upperMicros: 0n, fits: true });
  });

  it("lists each unknown on its own", () => {
    expect(
      cost({ input: perUnit(1n), output: perUnit(1n) }, { ...limits, review: 3n, output: null }),
    ).toEqual({
      decision: "blocked",
      reasons: [
        { component: "output", reason: "unbounded" },
        { component: "review", reason: "unpriced" },
      ],
    });
  });

  it("blocks a price list in another currency", () => {
    expect(maxCallCost(priceList(v1.prices, "EUR"), limits, payer())).toEqual({
      decision: "blocked",
      reasons: [{ reason: "currency_mismatch" }],
    });
    expect(maxCallCost(v1, limits, payer(9n, "EUR"))).toEqual({
      decision: "blocked",
      reasons: [{ reason: "currency_mismatch" }],
    });
  });

  it("tells a declared zero price from a missing one", () => {
    const free = { input: perUnit(0n), review: perUnit(0n), output: perUnit(0n) };

    expect(cost(free, limits, payer(0n))).toEqual({
      decision: "bounded",
      upperMicros: 0n,
      fits: true,
    });
    // Nothing of it can be consumed, so its price is not needed.
    expect(cost({ review: perUnit(1n), output: perUnit(1n) }, { ...limits, input: 0n })).toEqual({
      decision: "bounded",
      upperMicros: 7n,
      fits: true,
    });
    // A zero price is provable without a limit; a positive one is not.
    expect(
      cost(
        { input: perUnit(0n), review: perUnit(1n), output: perUnit(1n) },
        { ...limits, input: null },
      ),
    ).toEqual({
      decision: "bounded",
      upperMicros: 7n,
      fits: true,
    });
    expect(cost({ input: perUnit(0n) }, { input: 5n }, payer(null))).toEqual({
      decision: "bounded",
      upperMicros: 0n,
      fits: true,
    });
  });

  it("does not offer the call when the payer cannot cover the bound", () => {
    expect(maxCallCost(v1, limits, payer(8n))).toEqual({
      decision: "bounded",
      upperMicros: 9n,
      fits: false,
    });
    expect(maxCallCost(v1, limits, payer(null))).toEqual({
      decision: "bounded",
      upperMicros: 9n,
      fits: false,
    });
  });

  it("does not find a price in a name that only the object prototype carries", () => {
    expect(cost({}, { constructor: 2n, toString: 2n })).toEqual({
      decision: "blocked",
      reasons: [
        { component: "constructor", reason: "unpriced" },
        { component: "toString", reason: "unpriced" },
      ],
    });
  });

  it("refuses amounts that are not whole and non-negative", () => {
    const show = (value: unknown) =>
      JSON.stringify(value, (_, item) => (typeof item === "bigint" ? `${item}n` : item));
    const malformed: PriceVersion["prices"][] = [
      { input: { micros: 1.5, perUnits: 1n } } as never,
      { input: { micros: 1n, perUnits: 0n } },
      { input: { micros: -1n, perUnits: 1n } },
      { input: { micros: 1n } } as never,
    ];
    for (const prices of malformed) {
      expect(() => cost(prices, limits), show(prices)).toThrow(TypeError);
    }

    const bad: unknown[] = [
      [v1, { input: -1n }, payer()],
      [v1, { input: 2 }, payer()],
      [v1, limits, { ...payer(), remainingMicros: -1n }],
      [v1, limits, { ...payer(), remainingMicros: 9 }],
      [priceList(v1.prices, ""), limits, payer()],
      [priceList(v1.prices), limits, { ...payer(), currency: "" }],
      [priceList(v1.prices), limits, { ...payer(), id: "" }],
      [{ ...v1, id: "" }, limits, payer()],
    ];
    for (const args of bad) {
      expect(() => maxCallCost(...(args as [PriceVersion, CallLimits, Payer])), show(args)).toThrow(
        TypeError,
      );
    }
  });

  it("always covers what a call can cost within its limits", () => {
    let seed = 20261224;
    const next = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % max;
    };
    const names = ["input", "review", "output", "tool", "device"];
    const denominators = [1n, 3n, 7n];

    let bounded = 0;
    for (let i = 0; i < 3000; i += 1) {
      let picked = names.filter(() => next(2) === 1);
      while (picked.length === 0) picked = names.filter(() => next(2) === 1);
      const call: Record<string, bigint> = {};
      const prices: Record<string, UnitPrice> = {};
      for (const name of picked) {
        call[name] = BigInt(next(50));
        prices[name] = { micros: BigInt(next(20)), perUnits: denominators[next(3)]! };
      }

      const bound = cost(prices, call, payer(null));
      expect(bound.decision).toBe("bounded");
      if (bound.decision !== "bounded") continue;

      const exact = picked.reduce(
        (sum, name) =>
          sum +
          (Number(call[name]) * Number(prices[name]?.micros)) / Number(prices[name]?.perUnits),
        0,
      );
      // Never below the exact cost, and never a whole micro per component above it.
      expect(Number(bound.upperMicros)).toBeGreaterThanOrEqual(exact - 1e-9);
      expect(Number(bound.upperMicros)).toBeLessThan(exact + picked.length);

      for (let sample = 0; sample < 5; sample += 1) {
        const used: Record<string, bigint> = {};
        let billed = 0n;
        for (const name of picked) {
          used[name] = BigInt(next(Number(call[name]) + 1));
          const { micros, perUnits } = prices[name]!;
          billed += (used[name] * micros + perUnits - 1n) / perUnits;
        }
        expect(billed).toBeLessThanOrEqual(bound.upperMicros);
        expect(cost(prices, used, payer(null))).toEqual({
          decision: "bounded",
          upperMicros: billed,
          fits: billed === 0n,
        });
      }
      bounded += 1;
    }
    expect(bounded).toBe(3000);
  });
});
