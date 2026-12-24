import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const source = (path) => import(pathToFileURL(resolve(path)).href);
const { eventIdentity } = await source("packages/core/src/goals/event-key.ts");
const { normalize } = await source("packages/adapters/src/goals/envelope.ts");
const binding = { verified: true, sourceId: "p", goalId: "g", epoch: "2", mode: "append" };
const raw = { id: "s", version: null, body: "ok" };
const time = new Date("2026-01-01T00:00:00Z");
function check(call) {
  try {
    call();
    return "accepted";
  } catch (error) {
    return error.constructor.name;
  }
}
const variants = {
  valid: () => normalize(binding, raw, time),
  nul: () => normalize(binding, { ...raw, id: "k\0x" }, time),
  badKey: () => normalize(binding, { ...raw, id: "k\ud800" }, time),
  badBody: () => normalize(binding, { ...raw, body: "x\ud800" }, time),
  badBinding: () => normalize({ ...binding, goalId: undefined }, raw, time),
  badDate: () => normalize(binding, raw, new Date("nope")),
  replacement: () => normalize(binding, { ...raw, body: "x\uFFFD" }, time),
};
const id = (epoch) => eventIdentity("g", "s", epoch, "k");
const big = ["9007199254740992", "9007199254740993"];
console.log(
  JSON.stringify(
    {
      name: "event-input-guards",
      node: process.version,
      event: Object.fromEntries(Object.entries(variants).map(([k, v]) => [k, check(v)])),
      key: {
        unsafeNumber: check(() => id(Number(big[0]))),
        stringsEqual: id(big[0]) === id(big[1]),
        array: check(() => id(["2"])),
        safeIntegerReplay: id(2) === id("2"),
      },
    },
    null,
    2,
  ),
);
