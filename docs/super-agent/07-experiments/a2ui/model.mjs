import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { layout } from "../../05-contracts/surface.ts";
import { propose } from "../personal-agent/pi-plan.mjs";
import { forbidSdk } from "../pi-first/guard.mjs";
import { prompts, system } from "./layout.prompt.ts";

const attempts = forbidSdk();
const live = process.argv.includes("--live");
const archived = live ? null : JSON.parse(readFileSync(new URL("model.json", import.meta.url)));
const root = new URL("../alternatives/", import.meta.url);
registerHooks({
  resolve(name, ctx, next) {
    if (name === "zod" && ctx.parentURL?.startsWith(root.href))
      return {
        url: pathToFileURL(createRequire(resolve("packages/contracts/package.json")).resolve(name))
          .href,
        shortCircuit: true,
      };
    return next(name, ctx);
  },
});
const model = live
  ? await (await import("../alternatives/model.mjs")).local(
      resolve(".tmp/sa-audit/open/Qwen3-4B-Instruct-2507-4bit"),
    )
  : null;
const samples = [];
try {
  for (const task of prompts) {
    let output;
    const digest = createHash("sha256")
      .update(JSON.stringify([system, task.prompt]))
      .digest("hex");
    const text = await propose(
      async ({ system, prompt }) => {
        output = live
          ? await model.infer(
              [
                { role: "system", content: system },
                { role: "user", content: prompt },
              ],
              () => {},
            )
          : archived.samples.find((t) => t.id === task.id).output;
        return output;
      },
      { ...task, system },
    );
    const sections = layout(text);
    const matched = !!sections && assertSorted(sections, task.expected);
    samples.push({ id: task.id, digest, output, sections, matched });
  }
} finally {
  await model?.close();
}
function assertSorted(a, b) {
  return JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
}
const result = {
  model: model?.info ?? archived.model,
  runtime: "Pi",
  enterpriseLoads: attempts(),
  samples,
};
assert.equal(result.enterpriseLoads, 0);
if (!live) assert.deepEqual(result, archived);
console.log(JSON.stringify(result, null, 2));
