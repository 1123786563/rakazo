import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { requestRead, supervise, toolName } from "./task.prompt.ts";

export const lab = resolve("docs/super-agent/07-experiments");
export const digest = (value) => createHash("sha256").update(value).digest("hex");
export const sources = JSON.parse(readFileSync(`${lab}/assistant/sources.json`, "utf8"));
export const expected = readFileSync(`${lab}/live/report.md`);
const prompts = (name) =>
  JSON.parse(
    execFileSync(process.execPath, [`${lab}/dynamic/${name}.prompt.ts`], {
      encoding: "utf8",
    }),
  );
export const goals = prompts("goal");
export const goal = goals.find((x) => x.id === "three");
const extract = prompts("branch")[0].system;
const source = z.enum(["A", "B", "C"]);
const plan = z.strictObject({ sources: z.array(source), report: z.boolean(), notify: z.boolean() });
const call = z.strictObject({ name: z.literal(toolName), source });
export const readArgs = z.strictObject({ source });
export const fact = z.strictObject({ date: z.string(), update: z.string() });

export function validatePlan(text, selected = ["A", "B", "C"]) {
  const p = plan.parse(JSON.parse(text));
  assert(selected.length && p.report && p.notify, "outside approved scope");
  assert.deepEqual(p.sources.toSorted(), selected.toSorted(), "outside approved scope");
  return p;
}

export function assignment(key) {
  return { id: `read-${key}`, system: requestRead, prompt: JSON.stringify({ source: key }) };
}

export function readCall(text, key) {
  const parsed = call.parse(JSON.parse(text));
  assert.equal(parsed.source, key, "wrong branch");
  return { source: parsed.source };
}

export function extraction(key, result) {
  return { id: `extract-${key}`, system: extract, prompt: JSON.stringify(fact.parse(result)) };
}

export function choice(pending, retry = null) {
  return {
    id: `next-${pending.join("") || "end"}${retry || ""}`,
    system: supervise,
    prompt: JSON.stringify({ pending, retry }),
  };
}
