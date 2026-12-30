import { expect, it } from "vitest";
import type { Scope } from "./identity";
import { storageKey } from "./identity";

const base: Scope = { server: "demo", session: "session1", space: "s1", target: "g1" };

it("keeps the key on reconnect and separates two accounts sharing a Space and target", () => {
  const scopes: Scope[] = [
    { server: "demo", session: "session1", space: "s1", target: "g1" },
    { server: "demo", session: "session1", space: "s1", target: "g1" },
    { server: "demo", session: "session2", space: "s1", target: "g1" },
  ];
  const keys = scopes.map(storageKey);
  expect({ uniqueKeys: new Set(keys).size, reconnectSame: keys[0] === keys[1] }).toEqual({
    uniqueKeys: 2,
    reconnectSame: true,
  });
  expect(storageKey({ ...base })).toBe(storageKey(base));
  expect(storageKey({ target: "g1", space: "s1", session: "session1", server: "demo" })).toBe(
    storageKey(base),
  );
});

it.each(["server", "session", "space", "target"] as const)(
  "does not share a draft when %s changes",
  (field) => {
    expect(storageKey({ ...base, [field]: `${base[field]}-other` })).not.toBe(storageKey(base));
  },
);

it.each([":", "|", "/", "\u0000"])(
  "keeps field boundaries distinct when a %j separator moves between fields",
  (separator) => {
    const left = { server: `a${separator}b`, session: "c", space: "d", target: "e" };
    const right = { server: "a", session: `b${separator}c`, space: "d", target: "e" };
    expect(storageKey(left)).not.toBe(storageKey(right));
  },
);

it("files a copy only under the identity scope, never under task content", () => {
  const key = storageKey(base);
  const withContent = { ...base, body: "private task body", title: "private title" };
  expect(storageKey(withContent)).toBe(key);
  expect(key).not.toContain("private task body");
});

it.each(["server", "session", "space", "target"] as const)(
  "refuses a scope whose %s is missing or blank",
  (field) => {
    const blank = { ...base, [field]: "   " };
    expect(() => storageKey(blank)).toThrow();
    const missing: Partial<Scope> = { ...base };
    delete missing[field];
    expect(() => storageKey(missing as Scope)).toThrow();
  },
);
