import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const resolve = createRequire(
  new URL("../../../../packages/testkit/package.json", import.meta.url),
).resolve;
const { botMessageHopExhausted, nextBotMessageHop, resolveGroupTargets } = await import(
  pathToFileURL(resolve("@rakazo/core"))
);
const { canEditBotRecord, canManageBotAccessRecord, canViewBotRecord } = await import(
  pathToFileURL(resolve("@rakazo/db"))
);

const members = [
  { id: "a", name: "Writer" },
  { id: "b", name: "Writer Plus" },
];
const people = [{ id: "p", name: "Reader" }];
const cases = [
  ["broadcast", {}, undefined, ["a", "b"], [], true],
  ["reply", {}, "b", ["b"], [], false],
  ["chip-over-reply", { explicitMentions: ["a"] }, "b", ["a"], [], false],
  ["person-only", { explicitPeople: ["p"] }, "a", [], ["p"], false],
  [
    "mixed",
    { explicitPeople: ["p"], explicitMentions: ["b", "a"] },
    undefined,
    ["b", "a"],
    ["p"],
    false,
  ],
  ["longest-mention", { text: "@Writer Plus" }, undefined, ["b"], [], false],
  ["stale-reply", {}, "removed", ["a", "b"], [], true],
];
for (const [key, input, reply, botIds, alertUserIds, namesNobody] of cases) {
  const actual = resolveGroupTargets({ text: "", members, people, ...input }, reply);
  assert.deepEqual(
    { ...actual, alertUserIds: actual.alertUserIds ?? [] },
    { botIds, alertUserIds, namesNobody },
  );
  console.log(key, JSON.stringify(actual));
}
for (const [source, expectedHop, exhausted] of [
  [undefined, 1, false],
  [99, 100, false],
  [100, 101, true],
]) {
  const hop = nextBotMessageHop(source);
  assert.equal(hop, expectedHop);
  assert.equal(botMessageHopExhausted(hop), exhausted);
  console.log("hop", hop, "exhausted", exhausted);
}
for (const [key, mode, viewer, owner, role, expected] of [
  ["unlisted", "shared", "other", false, undefined, [false, false, false]],
  ["editor", "shared", "other", false, "editor", [true, true, false]],
  ["private-editor", "private", "other", false, "editor", [true, false, false]],
  ["bot-owner", "private", "creator", false, undefined, [true, true, true]],
  ["space-owner", "private", "other", true, undefined, [true, true, true]],
]) {
  const bot = {
    userId: "creator",
    conversationMode: mode,
    access: "selected",
    members: role ? [{ role }] : [],
  };
  const result = [
    canViewBotRecord(bot, viewer, owner),
    canEditBotRecord(bot, viewer, owner, role),
    canManageBotAccessRecord(bot, viewer, owner),
  ];
  assert.deepEqual(result, expected);
  console.log(key, "view/edit/manage", JSON.stringify(result));
}
