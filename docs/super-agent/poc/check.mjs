import assert from "node:assert/strict";
import { command, graph } from "./contracts.ts";

const a = { key: "a", requires: [], objective: "extract", tools: [] };
const b = { ...a, key: "b", requires: ["a"] };
assert(graph.safeParse([a, b]).success);
for (const g of [[a, a], [b, a], [{ ...a, requires: ["a"] }], []])
  assert(!graph.safeParse(g).success);
assert(!command.safeParse({ task: "t", version: 1, nonce: "n", action: "approve" }).success);
console.log("graph + approval guards OK");

import { fromAgUiMessages, toAgUiMessages } from "@assistant-ui/react-ag-ui";

const attachment = {
  type: "image",
  source: { type: "url", url: "https://example.invalid/image.png" },
};
const original = [
  { role: "user", id: "u", content: [{ type: "text", text: "hello" }, attachment] },
];
const converted = toAgUiMessages(fromAgUiMessages(original));
console.log("image round trip", JSON.stringify(converted));
assert.equal(
  converted[0].content,
  "hello",
  "Recheck attachment workaround if the adapter now preserves images",
);
const refs = new Map(original.map((m) => [m.id, m.content.filter((p) => p.type === "image")]));
const restored = [{ type: "text", text: converted[0].content }, ...refs.get(converted[0].id)];
assert.deepEqual(restored, original[0].content);
