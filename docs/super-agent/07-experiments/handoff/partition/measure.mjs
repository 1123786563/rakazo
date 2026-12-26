import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { pool } from "../planner.mjs";
import { cases, prompts } from "./cases.prompt.ts";

const reverse = process.argv.includes("--reverse");
const pairs = Object.entries(cases).flatMap(([id, facts], index) => {
  const names = Object.keys(prompts);
  return names.map((_, j) => ({ id, facts, key: names[(j + index) % names.length] }));
});
const log = { start: Date.now(), generations: [] };
const engine = await pool(log, "legacy-mastra");
try {
  for (const { id, facts, key } of reverse ? pairs.reverse() : pairs) {
    const system = prompts[key];
    const promptSha256 = createHash("sha256")
      .update(JSON.stringify({ system, facts }))
      .digest("hex");
    const before = log.generations.length;
    try {
      await engine.probe(system, facts);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    assert.equal(log.generations.length, before + 1);
    const sample = log.generations.at(-1);
    console.log(JSON.stringify({ id, key, promptSha256, reverse, model: log.model, ...sample }));
  }
} finally {
  await engine.close();
}
