import { goalActionRequestDigest } from "@rakazo/core/node/goal-action-key";
import { describe, expect, it } from "vitest";
import type { ApprovalPreview, FrozenApprovalRequest } from "./goal-preview.js";
import { buildApprovalPreview } from "./goal-preview.js";

// TASK-0058 §6: one quote version, one group, one price and one deadline. It names no recipients.
const frozen = (changes: Record<string, unknown> = {}) =>
  ({
    destination: { id: "group1", label: "甲组" },
    artifact: "报价@1",
    amountMicros: "10",
    currency: "USD",
    expiresAt: "2026-01-15T12:00:00Z",
    reversible: false,
    ...changes,
  }) as FrozenApprovalRequest;

// The same request when it names who it reaches.
const named = (changes: Record<string, unknown> = {}) =>
  frozen({ recipients: [{ id: "u1", label: "甲" }], ...changes });

const shown: ApprovalPreview = {
  destination: { id: "group1", label: "甲组" },
  impact: { kind: "destination", label: "甲组" },
  artifact: { name: "报价", version: 1 },
  amount: { micros: "10", currency: "USD" },
  expiresAt: "2026-01-15T12:00:00Z",
  reversible: false,
};

const digestOf = (changes: Record<string, unknown> = {}) =>
  buildApprovalPreview(frozen(changes)).previewDigest;

function deepRequest(
  depth: number,
  changes: Record<string, unknown> = {},
  leaf: unknown = { ok: true },
) {
  let deep = leaf;
  for (let level = 0; level < depth; level += 1) deep = [deep];
  return { ...frozen(changes), args: { deep } };
}

function* requestNodes(root: object) {
  const pending = [root];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    yield node;
    for (const nested of Object.values(node)) {
      if (typeof nested === "object" && nested !== null) pending.push(nested);
    }
  }
}

describe("buildApprovalPreview", () => {
  it("shows the group it reaches, the artifact revision, the price with its unit, the deadline and whether it can be undone", () => {
    const { preview } = buildApprovalPreview(frozen());

    expect(preview).toEqual(shown);
  });

  it("builds the preview the task book describes from the request it declares", () => {
    // TASK-0058 §6 as written: it names no recipients, so the group is who the action reaches.
    const declared: FrozenApprovalRequest = {
      destination: { id: "group1", label: "甲组" },
      artifact: "报价@1",
      amountMicros: "10",
      currency: "USD",
      expiresAt: "2026-01-15T12:00:00Z",
      reversible: false,
    };
    const { preview, previewDigest } = buildApprovalPreview(declared);
    const stored = JSON.parse(JSON.stringify(declared)) as FrozenApprovalRequest;

    expect(preview).toEqual(shown);
    expect(buildApprovalPreview(declared).previewDigest).toBe(previewDigest);
    // D14 digests the request it stored; the approval covers exactly that.
    expect(goalActionRequestDigest(stored)).toBe(previewDigest.slice("ap1:".length));
  });

  it.each([
    ["args", (field: object) => named({ args: field })],
    ["destination", (field: object) => named({ destination: { ...shown.destination, ...field } })],
    ["recipients", (field: object) => named({ recipients: [{ id: "u1", label: "甲", ...field }] })],
    ["the request root", (field: object) => named({ ...field })],
  ] as const)("rejects an own __proto__ key in %s before freezing", (_location, requestWith) => {
    const field = JSON.parse('{"__proto__":{"flag":true}}') as object;
    const request = requestWith(field);

    expect(() => buildApprovalPreview(request)).toThrow(
      new TypeError("An approval preview needs a frozen request of plain data"),
    );
    for (const node of requestNodes(request)) expect(Object.isFrozen(node)).toBe(false);
  });

  it("preserves ordinary property names and the __proto__ string value through JSON", () => {
    const request = frozen({
      args: { constructor: 1, prototype: 2, toString: 3, valueOf: "__proto__" },
    });
    const { previewDigest } = buildApprovalPreview(request);
    const stored = JSON.parse(JSON.stringify(request)) as FrozenApprovalRequest;

    expect(stored).toEqual(request);
    expect(buildApprovalPreview(stored).previewDigest).toBe(previewDigest);
    expect(`ap1:${goalActionRequestDigest(stored)}`).toBe(previewDigest);
  });

  it("shows an action that can be undone as reversible", () => {
    const { preview } = buildApprovalPreview(frozen({ reversible: true }));

    expect(preview).toEqual({ ...shown, reversible: true });
  });

  it("shows every recipient as the scope a person checks", () => {
    const recipients = [
      { id: "u1", label: "甲" },
      { id: "u2", label: "乙" },
    ];
    const { preview } = buildApprovalPreview(frozen({ recipients }));

    expect(preview).toEqual({ ...shown, impact: { kind: "recipients", recipients } });
  });

  it("keeps what a recipient carries beyond its id and name out of the preview", () => {
    const marker = "test-only-recipient-detail";
    const { preview, previewDigest } = buildApprovalPreview(
      frozen({ recipients: [{ id: "u1", label: "甲", address: marker }] }),
    );

    expect(preview.impact).toEqual({ kind: "recipients", recipients: [{ id: "u1", label: "甲" }] });
    expect(JSON.stringify(preview)).not.toContain(marker);
    expect(previewDigest).not.toBe(buildApprovalPreview(named()).previewDigest);
  });

  it("gives the same digest each time the same frozen request is read", () => {
    const first = buildApprovalPreview(frozen()).previewDigest;
    const reordered: FrozenApprovalRequest = {
      reversible: false,
      expiresAt: "2026-01-15T12:00:00Z",
      currency: "USD",
      amountMicros: "10",
      artifact: "报价@1",
      destination: { label: "甲组", id: "group1" },
    };

    expect(first).toMatch(/^ap1:[a-f0-9]{64}$/);
    expect(buildApprovalPreview(frozen()).previewDigest).toBe(first);
    expect(buildApprovalPreview(reordered).previewDigest).toBe(first);
  });

  it("digests the frozen request with the digest D14 records for it", () => {
    const { previewDigest } = buildApprovalPreview(frozen());

    expect(previewDigest).toBe(`ap1:${goalActionRequestDigest(frozen())}`);
  });

  it("keeps the group id and the shown words out of the digest in clear", () => {
    const { previewDigest } = buildApprovalPreview(frozen());

    expect(previewDigest).not.toContain("group1");
    expect(previewDigest).not.toContain("甲组");
    expect(previewDigest).not.toContain("报价");
  });

  it("moves to another digest for another group, even one shown under the same name", () => {
    const base = digestOf();

    expect(digestOf({ destination: { id: "group2", label: "甲组" } })).not.toBe(base);
    expect(digestOf({ destination: { id: "group1", label: "乙组" } })).not.toBe(base);
  });

  it("moves the preview and digest when the recipients it reaches change", () => {
    const base = buildApprovalPreview(named());
    const changes: FrozenApprovalRequest[] = [
      frozen(),
      frozen({ recipients: [{ id: "u1", label: "乙" }] }),
      frozen({ recipients: [{ id: "u2", label: "甲" }] }),
      frozen({ recipients: [{ id: "u2", label: "乙" }] }),
      frozen({
        recipients: [
          { id: "u1", label: "甲" },
          { id: "u2", label: "乙" },
        ],
      }),
    ];

    for (const change of changes) {
      const other = buildApprovalPreview(change);
      expect(other.preview, JSON.stringify(change)).not.toEqual(base.preview);
      expect(other.previewDigest, JSON.stringify(change)).not.toBe(base.previewDigest);
    }
  });

  it("moves to another digest when the artifact revision, the price, the currency or the deadline changes", () => {
    const base = digestOf();
    const changes = [
      { artifact: "报价@2" },
      { artifact: "报价单@1" },
      { amountMicros: "11" },
      { currency: "EUR" },
      { expiresAt: "2026-01-15T12:00:01Z" },
      { expiresAt: "2026-01-16T12:00:00Z" },
      { reversible: true },
    ];

    const digests = changes.map((change) => digestOf(change));

    expect(digests).not.toContain(base);
    expect(new Set(digests).size).toBe(changes.length);
  });

  it("changes both the request and preview digests when a checkable field changes", () => {
    const base = frozen();
    const requestDigest = goalActionRequestDigest(base);
    const { previewDigest } = buildApprovalPreview(base);
    const changes = [
      { destination: { id: "group2", label: "甲组" } },
      { destination: { id: "group1", label: "乙组" } },
      { recipients: [{ id: "u2", label: "甲" }] },
      {
        recipients: [
          { id: "u1", label: "甲" },
          { id: "u2", label: "乙" },
        ],
      },
      { artifact: "报价@2" },
      { artifact: "报价单@1" },
      { amountMicros: "11" },
      { currency: "EUR" },
      { expiresAt: "2026-01-15T12:00:01Z" },
      { reversible: true },
    ];

    for (const change of changes) {
      const request = frozen(change);
      expect(goalActionRequestDigest(request)).not.toBe(requestDigest);
      expect(buildApprovalPreview(request).previewDigest).not.toBe(previewDigest);
    }
  });

  it("moves the digest for a request that differs only where the person cannot look, as D14 does", () => {
    const clean = frozen();
    const withCredentials = frozen({
      credential: "test-only-credential",
      connection: { id: "conn1", address: "https://hooks.example.test/send" },
    });

    expect(goalActionRequestDigest(withCredentials)).not.toBe(goalActionRequestDigest(clean));
    const { previewDigest } = buildApprovalPreview(withCredentials);
    expect(previewDigest).not.toBe(buildApprovalPreview(clean).previewDigest);
    expect(previewDigest).toBe(`ap1:${goalActionRequestDigest(withCredentials)}`);
  });

  it("keeps plaintext credentials and connection details out of the preview and its digest", () => {
    const marker = "test-only-credential-3f9c2a";
    const clean = buildApprovalPreview(frozen());
    const withCredentials = {
      ...frozen(),
      credential: marker,
      connection: { id: "conn1", token: marker, address: `https://hooks.example.test/${marker}` },
      args: { apiKey: marker, body: "Report ready" },
      destination: {
        id: "group1",
        label: "甲组",
        address: `https://chat.example.test/hook/${marker}`,
      },
    };

    const { preview, previewDigest } = buildApprovalPreview(withCredentials);

    expect(JSON.stringify(preview)).not.toContain(marker);
    expect(preview).toEqual(shown);
    expect(previewDigest).toMatch(/^ap1:[a-f0-9]{64}$/);
    expect(previewDigest).not.toContain(marker);
    expect(previewDigest).not.toBe(clean.previewDigest);
  });

  it("covers only the frozen request it was built from", () => {
    const approval = buildApprovalPreview(frozen()).previewDigest;
    const approvalHash = approval.slice("ap1:".length);
    const alternatives = [
      frozen({ destination: { id: "group2", label: "甲组" } }),
      frozen({
        recipients: [
          { id: "u1", label: "甲" },
          { id: "u2", label: "乙" },
        ],
      }),
      frozen({ artifact: "报价@2" }),
      frozen({ amountMicros: "11" }),
      frozen({ credential: "test-only-credential" }),
    ];

    for (const other of alternatives) {
      expect(goalActionRequestDigest(other)).not.toBe(approvalHash);
      expect(buildApprovalPreview(other).previewDigest).not.toBe(approval);
    }
  });

  it("reads a request back as D14 stored it", () => {
    const request = frozen();
    const restored = JSON.parse(JSON.stringify(request)) as FrozenApprovalRequest;

    expect(goalActionRequestDigest(restored)).toBe(goalActionRequestDigest(request));
    expect(buildApprovalPreview(restored).previewDigest).toBe(
      buildApprovalPreview(request).previewDigest,
    );
  });

  it("refuses a frozen request whose checkable fields are missing or unclear", () => {
    const invalid: Array<[string, unknown]> = [
      ["no destination", frozen({ destination: undefined })],
      ["no destination id", frozen({ destination: { label: "甲组" } })],
      ["empty destination id", frozen({ destination: { id: "", label: "甲组" } })],
      ["empty group name", frozen({ destination: { id: "group1", label: "" } })],
      ["recipients as null", frozen({ recipients: null })],
      ["no recipient", frozen({ recipients: [] })],
      ["recipients as text", frozen({ recipients: "甲" })],
      ["a recipient as text", frozen({ recipients: ["甲"] })],
      ["a recipient without an id", frozen({ recipients: [{ label: "甲" }] })],
      ["a recipient without a name", frozen({ recipients: [{ id: "u1" }] })],
      ["an empty recipient id", frozen({ recipients: [{ id: "", label: "甲" }] })],
      ["an empty recipient name", frozen({ recipients: [{ id: "u1", label: "" }] })],
      [
        "the same recipient twice",
        frozen({
          recipients: [
            { id: "u1", label: "甲" },
            { id: "u1", label: "乙" },
          ],
        }),
      ],
      ["artifact without a version", frozen({ artifact: "报价" })],
      ["artifact at version zero", frozen({ artifact: "报价@0" })],
      ["artifact with a padded version", frozen({ artifact: "报价@01" })],
      ["artifact with an empty name", frozen({ artifact: "@1" })],
      ["cost as a number", frozen({ amountMicros: 10 })],
      ["negative cost", frozen({ amountMicros: "-10" })],
      ["cost with a fraction", frozen({ amountMicros: "1.5" })],
      ["lowercase currency", frozen({ currency: "usd" })],
      ["deadline without a zone", frozen({ expiresAt: "2026-01-15T12:00:00" })],
      ["deadline on a day that does not exist", frozen({ expiresAt: "2026-02-30T12:00:00Z" })],
      ["deadline not an instant", frozen({ expiresAt: "next week" })],
      ["missing reversibility", frozen({ reversible: undefined })],
      ["reversibility as text", frozen({ reversible: "no" })],
    ];

    for (const [name, request] of invalid) {
      expect(() => buildApprovalPreview(request as FrozenApprovalRequest), name).toThrow(TypeError);
    }
  });

  it("accepts the largest safe artifact version and refuses the next one", () => {
    const { preview } = buildApprovalPreview(frozen({ artifact: "报价@9007199254740991" }));

    expect(preview.artifact.version).toBe(9007199254740991);
    expect(() => buildApprovalPreview(frozen({ artifact: "报价@9007199254740992" }))).toThrow(
      TypeError,
    );
  });

  it("refuses a deadline with a date or time component out of range", () => {
    const deadlines = [
      "2026-13-01T12:00:00Z",
      "2026-01-00T12:00:00Z",
      "2026-01-32T12:00:00Z",
      "2026-01-15T25:00:00Z",
      "2026-01-15T12:60:00Z",
      "2026-01-15T12:00:60Z",
      "2026-00-10T12:00:00Z",
    ];

    for (const expiresAt of deadlines) {
      expect.soft(() => buildApprovalPreview(frozen({ expiresAt })), expiresAt).toThrow(TypeError);
    }
  });

  it("refuses a request whose nested arguments cannot be digested", () => {
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic.self = cyclic;

    expect(() => buildApprovalPreview(frozen({ args: { count: Number.NaN } }))).toThrow(TypeError);
    expect(() => buildApprovalPreview(frozen({ args: cyclic }))).toThrow(TypeError);
  });

  it("refuses text PostgreSQL JSONB could not store, and keeps text it can", () => {
    const high = "\ud800";
    const low = "\udc00";
    const refused = [
      frozen({ args: { body: "前\u0000后" } }),
      frozen({ args: { body: high } }),
      frozen({ args: { body: `配对${low}在前` } }),
      frozen({ args: { body: `${high}${low}${high}` } }),
      frozen({ args: { "键\u0000": "值" } }),
      frozen({ args: { [`键${low}`]: "值" } }),
      frozen({ destination: { id: "group1", label: "甲\u0000组" } }),
    ];
    const kept = [
      frozen({ args: { body: "配对 \ud83d\ude00 与中文" } }),
      frozen({ args: { body: String.raw`反斜杠 \u0000 照常` } }),
      frozen({ args: { "键\ud83d\ude00": "值" } }),
    ];

    for (const request of refused) expect(() => buildApprovalPreview(request)).toThrow(TypeError);
    for (const request of kept) expect(buildApprovalPreview(request).preview).toEqual(shown);
  });

  it("refuses a request whose shown fields are read through accessors", () => {
    let reads = 0;
    const destination = {
      label: "甲组",
      get id() {
        reads += 1;
        return reads === 1 ? "group1" : "group2";
      },
    };

    expect(() => buildApprovalPreview(frozen({ destination }))).toThrow(TypeError);
    expect(reads).toBe(0);
  });

  it("refuses a request that hides a field the digest would not cover", () => {
    const args: Record<string, unknown> = { visible: "ok" };
    Object.defineProperty(args, "credential", { value: "test-only-hidden", enumerable: false });
    const destination: Record<string, unknown> = { label: "甲组" };
    Object.defineProperty(destination, "id", { value: "group1", enumerable: false });

    expect(() => buildApprovalPreview(frozen({ args }))).toThrow(TypeError);
    expect(() => buildApprovalPreview(frozen({ destination }))).toThrow(TypeError);
  });

  it("refuses values a digest of stored JSON could not carry", () => {
    class Box {
      readonly id = "group1";
    }
    const sparse: unknown[] = new Array(2);
    sparse[0] = "甲";
    const list = Object.assign(["甲"], { name: "list" });
    const invalid: Array<[string, unknown]> = [
      ["undefined", { note: undefined }],
      ["a bigint", { units: 10n }],
      ["a symbol key", { [Symbol("key")]: "value" }],
      ["a class instance", new Box()],
      ["a sparse array", sparse],
      ["a function", { run: () => true }],
      ["an array with a name", list],
    ];

    for (const [name, extra] of invalid) {
      expect.soft(() => buildApprovalPreview(frozen({ args: extra })), name).toThrow(TypeError);
    }
  });

  it("refuses a proxy standing in for the request or a part of it", () => {
    const target = { id: "alpha", label: "Alpha" };
    const duringFreeze = new Proxy(target, {
      preventExtensions(object) {
        object.id = "beta";
        return Reflect.preventExtensions(object);
      },
    });

    expect(() => buildApprovalPreview(frozen({ destination: duringFreeze }))).toThrow(TypeError);
    expect(() => buildApprovalPreview(new Proxy(frozen(), {}) as FrozenApprovalRequest)).toThrow(
      TypeError,
    );
    expect(target).toEqual({ id: "alpha", label: "Alpha" });
    expect(Object.isFrozen(target)).toBe(false);
  });

  it("refuses a proxy without reading through its traps", () => {
    let reads = 0;
    const trap = new Proxy(
      { id: "group1", label: "甲组" },
      {
        get(target, key, receiver) {
          reads += 1;
          return Reflect.get(target, key, receiver);
        },
        getOwnPropertyDescriptor(target, key) {
          reads += 1;
          return Reflect.getOwnPropertyDescriptor(target, key);
        },
        getPrototypeOf(target) {
          reads += 1;
          return Reflect.getPrototypeOf(target);
        },
        ownKeys(target) {
          reads += 1;
          return Reflect.ownKeys(target);
        },
        preventExtensions(target) {
          reads += 1;
          return Reflect.preventExtensions(target);
        },
      },
    );

    expect(() => buildApprovalPreview(frozen({ args: { trap } }))).toThrow(TypeError);
    expect(() => buildApprovalPreview(frozen({ destination: trap }))).toThrow(TypeError);
    expect(reads).toBe(0);
  });

  it("refuses a boxed primitive that carries plain properties", () => {
    const boxedBoolean = Object.assign(Object.setPrototypeOf(Object(false), Object.prototype), {
      id: "group1",
      label: "甲组",
    });
    const boxedNumber = Object.setPrototypeOf(Object(1), Object.prototype);
    const boxedText = Object.setPrototypeOf(Object("甲"), Object.prototype);

    // JSON stores a boxed primitive as the value it wraps, not as its properties.
    expect(() => buildApprovalPreview(frozen({ destination: boxedBoolean }))).toThrow(TypeError);
    expect(Object.isFrozen(boxedBoolean)).toBe(false);
    expect(() => buildApprovalPreview(frozen({ args: { count: boxedNumber } }))).toThrow(TypeError);
    expect(() => buildApprovalPreview(frozen({ args: { name: boxedText } }))).toThrow(TypeError);
  });

  it("refuses built-in objects wearing a plain prototype, nested as well as shown", () => {
    const plainPrototype = <T extends object>(
      value: T,
      prototype: object | null = Object.prototype,
    ) => Object.setPrototypeOf(value, prototype);
    const namedSymbol = Object.assign(plainPrototype(Object(Symbol("synthetic"))), {
      id: "group1",
      label: "甲组",
    });
    const builtIns: Array<[string, object]> = [
      ["boxed Symbol", plainPrototype(Object(Symbol("synthetic")))],
      ["boxed Symbol without a prototype", plainPrototype(Object(Symbol("synthetic")), null)],
      ["boxed Symbol with plain properties", namedSymbol],
      ["boxed BigInt", plainPrototype(Object(1n))],
      ["boxed Boolean", plainPrototype(Object(false))],
      ["boxed Number", plainPrototype(Object(1))],
      ["boxed String", plainPrototype(Object("甲"))],
      ["Map", plainPrototype(new Map([["a", 1]]))],
      ["Set", plainPrototype(new Set([1]))],
      ["Date", plainPrototype(new Date(0))],
      ["RegExp", plainPrototype(/a/)],
      ["Error", plainPrototype(new TypeError("x"))],
      ["Promise", plainPrototype(Promise.resolve(1))],
      ["WeakMap", plainPrototype(new WeakMap())],
      ["WeakSet", plainPrototype(new WeakSet())],
      ["typed array", plainPrototype(new Uint8Array([1]))],
      ["ArrayBuffer", plainPrototype(new ArrayBuffer(4))],
      ["array iterator", plainPrototype([1][Symbol.iterator]())],
      [
        "generator",
        plainPrototype(
          (function* () {
            yield 1;
          })(),
        ),
      ],
      ["Intl formatter", plainPrototype(new Intl.DateTimeFormat("en"))],
      ["Blob", plainPrototype(new Blob(["x"]))],
      ["AbortController", plainPrototype(new AbortController())],
      [
        "AbortController with a plain prototype",
        plainPrototype(new AbortController(), Object.prototype),
      ],
      ["array with a plain prototype", Object.setPrototypeOf([1, 2], Object.prototype)],
      ["array without a prototype", Object.setPrototypeOf([1, 2], null)],
    ];

    for (const [name, value] of builtIns) {
      expect.soft(() => buildApprovalPreview(frozen({ args: { value } })), name).toThrow(TypeError);
      expect
        .soft(() => buildApprovalPreview(frozen({ args: { deep: [{ value }] } })), name)
        .toThrow(TypeError);
      expect
        .soft(() => buildApprovalPreview(frozen({ destination: value })), name)
        .toThrow(TypeError);
    }
    expect(Object.isFrozen(namedSymbol)).toBe(false);

    const plain = Object.assign(Object.create(null) as Record<string, unknown>, {
      list: [1, { ok: true }],
    });
    expect(buildApprovalPreview(frozen({ args: plain })).preview).toEqual(shown);
    expect(buildApprovalPreview(frozen({ args: { deep: [{ ok: true }] } })).preview).toEqual(shown);
  });

  it("refuses an AbortController wearing a plain prototype and leaves it untouched", () => {
    for (const prototype of [null, Object.prototype]) {
      const controller = new AbortController();
      const signal = controller.signal;
      Object.setPrototypeOf(controller, prototype);

      expect(() => buildApprovalPreview(frozen({ args: { controller } }))).toThrow(TypeError);
      expect(signal.aborted).toBe(false);
      expect(Object.isFrozen(controller)).toBe(false);
    }
  });

  it.each([0, 1200])(
    "refuses a compression stream behind %i arrays without freezing input",
    (depth) => {
      const stream = new CompressionStream("gzip");
      const readable = stream.readable;
      const read = Object.getOwnPropertyDescriptor(CompressionStream.prototype, "readable")?.get;
      Object.setPrototypeOf(stream, null);
      const input = deepRequest(depth, {}, stream);

      expect(read?.call(stream)).toBe(readable);
      expect(() => buildApprovalPreview(input)).toThrow(
        new TypeError("An approval preview needs a frozen request of plain data"),
      );
      for (const node of requestNodes(input)) expect(Object.isFrozen(node)).toBe(false);
    },
  );

  it.each([
    ["DecompressionStream", () => new DecompressionStream("gzip")],
    ["TextEncoder", () => new TextEncoder()],
    ["TextDecoder", () => new TextDecoder()],
    ["Blob", () => new Blob(["x"])],
    ["URL", () => new URL("https://example.test")],
    ["Intl.NumberFormat", () => new Intl.NumberFormat("en")],
    ["AbortController", () => new AbortController()],
    ["ReadableStream", () => new ReadableStream()],
  ] as const)("refuses %s with a null prototype before freezing input", (_name, create) => {
    const input = frozen({ args: { value: Object.setPrototypeOf(create(), null) } });
    expect(() => buildApprovalPreview(input)).toThrow(
      new TypeError("An approval preview needs a frozen request of plain data"),
    );
    for (const node of requestNodes(input)) expect(Object.isFrozen(node)).toBe(false);
  });

  it("rejects an Intl formatter with a null prototype before freezing the input", () => {
    const formatter = Object.setPrototypeOf(new Intl.NumberFormat("en"), null);
    let deep: unknown = formatter;
    for (let depth = 0; depth < 3675; depth += 1) deep = [deep];

    for (const value of [formatter, deep]) {
      const args = { value };
      const input = frozen({ args });
      expect(() => buildApprovalPreview(input)).toThrow(
        new TypeError("An approval preview needs a frozen request of plain data"),
      );
      expect(Object.isFrozen(input)).toBe(false);
      expect(Object.isFrozen(args)).toBe(false);
      expect(Object.isFrozen(value)).toBe(false);
    }
    expect(Object.isFrozen(formatter)).toBe(false);
  });

  it("rejects data too deep to verify before freezing the input", () => {
    const leaf = { ok: true };
    let deep: unknown = leaf;
    for (let depth = 0; depth < 20000; depth += 1) deep = [deep];
    const input = frozen({ args: { deep } });

    expect(() => buildApprovalPreview(input)).toThrow(
      new TypeError("An approval preview needs a frozen request of plain data"),
    );
    expect(Object.isFrozen(input)).toBe(false);
    expect(Object.isFrozen(deep)).toBe(false);
    expect(Object.isFrozen(leaf)).toBe(false);
  });

  it("rejects a request at the frozen JSON depth boundary without freezing its input", () => {
    // The depth at which a frozen request stops stringifying depends on the engine and the call
    // stack, so it is located here by bisection instead of being named.
    const frozenStringifyFails = (depth: number) => {
      const snapshot = JSON.parse(JSON.stringify(deepRequest(depth))) as object;
      for (const node of requestNodes(snapshot)) Object.freeze(node);
      try {
        JSON.stringify(snapshot);
        return false;
      } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return true;
      }
    };
    let low = 1;
    if (frozenStringifyFails(low)) {
      throw new Error("A one-level frozen request no longer stringifies");
    }
    let high = 2;
    while (!frozenStringifyFails(high)) {
      low = high;
      high *= 2;
      if (high > 65536) throw new Error("No frozen JSON depth boundary found");
    }
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (frozenStringifyFails(middle)) high = middle;
      else low = middle;
    }
    const boundary = high;

    const input = deepRequest(boundary);
    expect(() => buildApprovalPreview(input), `frozen JSON boundary: ${boundary}`).toThrow(
      new TypeError("An approval preview needs a frozen request of plain data"),
    );
    for (const node of requestNodes(input)) expect(Object.isFrozen(node)).toBe(false);
  });

  it.each([
    ["deep invalid currency", 1200, { currency: "usd" }, "a currency code"],
    [
      "deep invalid deadline",
      1200,
      { expiresAt: "2026-02-30T12:00:00Z" },
      "a deadline that exists",
    ],
    ["shallow invalid currency", 0, { currency: "usd" }, "a currency code"],
  ] as const)("leaves the input unfrozen after %s", (_name, depth, changes, reason) => {
    const input = deepRequest(depth, changes);
    expect(() => buildApprovalPreview(input)).toThrow(
      new TypeError(`An approval preview needs ${reason}`),
    );
    for (const node of requestNodes(input)) expect(Object.isFrozen(node)).toBe(false);
  });

  it("freezes verified deep data and preserves its digest on readback", () => {
    const plain = { constructor: "value", prototype: { toString: "__proto__", valueOf: [1] } };
    const input = deepRequest(1200, {}, [plain, Object.assign(Object.create(null), plain)]);
    const { request, preview, previewDigest } = buildApprovalPreview(input);
    const stored = JSON.stringify(request);
    const readback = JSON.parse(stored) as FrozenApprovalRequest;

    expect(stored).toBe(JSON.stringify(input));
    expect(preview).toEqual(shown);
    expect(`ap1:${goalActionRequestDigest(request)}`).toBe(previewDigest);
    expect(`ap1:${goalActionRequestDigest(readback)}`).toBe(previewDigest);
    expect(buildApprovalPreview(readback).previewDigest).toBe(previewDigest);
    for (const node of requestNodes(request)) expect(Object.isFrozen(node)).toBe(true);
    for (const node of requestNodes(input)) expect(Object.isFrozen(node)).toBe(true);
  });

  it("returns a frozen plain-data request that reads back to the same preview and digest", () => {
    const input = {
      ...named(),
      args: { body: "报价", options: { reply: true } },
    };
    const { request, preview, previewDigest } = buildApprovalPreview(input);

    expect(request).not.toBe(input);
    expect(request).toEqual({
      destination: { id: "group1", label: "甲组" },
      recipients: [{ id: "u1", label: "甲" }],
      artifact: "报价@1",
      amountMicros: "10",
      currency: "USD",
      expiresAt: "2026-01-15T12:00:00Z",
      reversible: false,
      args: { body: "报价", options: { reply: true } },
    });
    expect(goalActionRequestDigest(request)).toBe(previewDigest.slice("ap1:".length));
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen((request.args as Record<string, unknown>).options)).toBe(true);
    expect(Object.getPrototypeOf(request)).toBe(Object.prototype);
    expect(Object.getPrototypeOf(request.args)).toBe(Object.prototype);
    expect(Array.isArray(request.recipients)).toBe(true);
    expect(JSON.parse(JSON.stringify(request))).toEqual(request);
    const again = buildApprovalPreview(request as FrozenApprovalRequest);
    expect(again.preview).toEqual(preview);
    expect(again.previewDigest).toBe(previewDigest);
  });

  it("keeps the returned request and digest the same when hidden state of the input changes", () => {
    class Hidden {
      #state = 0;
      static bump(target: Hidden): number {
        target.#state += 1;
        return target.#state;
      }
    }
    const withoutPrototype = frozen({
      args: { hidden: Object.setPrototypeOf(new Hidden(), null) },
    });
    expect(() => buildApprovalPreview(withoutPrototype)).toThrow(
      new TypeError("An approval preview needs a frozen request of plain data"),
    );
    for (const node of requestNodes(withoutPrototype)) expect(Object.isFrozen(node)).toBe(false);

    const hidden = new Hidden();
    Object.setPrototypeOf(hidden, Object.prototype);
    const { request, preview, previewDigest } = buildApprovalPreview(frozen({ args: { hidden } }));
    const stored = JSON.stringify(request);

    expect(Hidden.bump(hidden)).toBe(1);
    expect(Hidden.bump(hidden)).toBe(2);
    expect(JSON.stringify(request)).toBe(stored);
    expect(request).toEqual({ ...frozen(), args: { hidden: {} } });
    expect(JSON.stringify(preview)).not.toContain("hidden");
    const plain = buildApprovalPreview(frozen({ args: { hidden: {} } }));
    expect(preview).toEqual(plain.preview);
    expect(previewDigest).toBe(plain.previewDigest);
  });

  it("leaves the frozen request digesting as the preview and its digest say", () => {
    const request = frozen();
    const { previewDigest } = buildApprovalPreview(request);
    const stored = JSON.parse(JSON.stringify(request)) as FrozenApprovalRequest;

    expect(goalActionRequestDigest(stored)).toBe(previewDigest.slice("ap1:".length));
  });

  it("freezes the request it read, nested arguments and the recipients included", () => {
    const request = {
      ...frozen(),
      recipients: [{ id: "u1", label: "甲" }],
      args: { recipients: ["甲"], options: { reply: true } },
      connection: { id: "conn1", address: "https://hooks.example.test/send" },
    };
    const { previewDigest } = buildApprovalPreview(request);
    const stored = JSON.parse(JSON.stringify(request)) as Record<string, unknown>;

    expect(goalActionRequestDigest(stored)).toBe(previewDigest.slice("ap1:".length));
    expect(Object.isFrozen(request)).toBe(true);
    expect(Object.isFrozen(request.destination)).toBe(true);
    expect(Object.isFrozen(request.recipients)).toBe(true);
    expect(Object.isFrozen(request.recipients[0])).toBe(true);
    expect(Object.isFrozen(request.args)).toBe(true);
    expect(Object.isFrozen(request.args.recipients)).toBe(true);
    expect(Object.isFrozen(request.args.options)).toBe(true);
    expect(Object.isFrozen(request.connection)).toBe(true);
    expect(() => {
      request.amountMicros = "0";
    }).toThrow(TypeError);
    expect(() => {
      request.destination.label = "乙组";
    }).toThrow(TypeError);
    expect(() => {
      request.recipients.push({ id: "u2", label: "乙" });
    }).toThrow(TypeError);
    expect(() => {
      request.args.recipients.push("乙");
    }).toThrow(TypeError);
    expect(buildApprovalPreview(request).previewDigest).toBe(previewDigest);
  });

  it("returns a frozen result whose digest cannot be replaced", () => {
    const result = buildApprovalPreview(frozen());

    expect(() => {
      result.previewDigest = "changed";
    }).toThrow(TypeError);
    expect(Object.isFrozen(result)).toBe(true);
  });

  it("returns a preview that cannot change after its digest is taken", () => {
    const { preview, previewDigest } = buildApprovalPreview(frozen());
    const group = preview.impact;
    const people = buildApprovalPreview(named()).preview.impact;

    if (group.kind !== "destination") throw new Error("Expected the group as the scope");
    if (people.kind !== "recipients") throw new Error("Expected named recipients");
    const [recipient] = people.recipients;

    if (recipient === undefined) throw new Error("Expected the recipient the action reaches");
    expect(() => {
      preview.destination.label = "乙组";
    }).toThrow(TypeError);
    expect(() => {
      preview.amount.micros = "0";
    }).toThrow(TypeError);
    expect(() => {
      preview.artifact.version = 2;
    }).toThrow(TypeError);
    expect(() => {
      preview.artifact.name = "报价单";
    }).toThrow(TypeError);
    expect(() => {
      preview.destination.id = "group2";
    }).toThrow(TypeError);
    expect(() => {
      preview.amount.currency = "EUR";
    }).toThrow(TypeError);
    expect(() => {
      preview.reversible = true;
    }).toThrow(TypeError);
    expect(() => {
      group.label = "乙组";
    }).toThrow(TypeError);
    expect(() => {
      recipient.label = "乙";
    }).toThrow(TypeError);
    expect(() => {
      recipient.id = "u2";
    }).toThrow(TypeError);
    expect(() => {
      (people.recipients as Array<{ id: string; label: string }>).push({
        id: "u2",
        label: "乙",
      });
    }).toThrow(TypeError);
    expect(buildApprovalPreview(frozen()).previewDigest).toBe(previewDigest);
  });
});
