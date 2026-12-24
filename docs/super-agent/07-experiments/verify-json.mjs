import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const [expected, actual] = process.argv.slice(2);
assert(expected && actual, "请输入预期和实际 JSON 路径");
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
assert.deepEqual(read(actual), read(expected));
console.log("JSON 结构、值与数组顺序一致");
