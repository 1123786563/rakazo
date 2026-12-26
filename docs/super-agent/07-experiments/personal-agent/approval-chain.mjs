import assert from "node:assert/strict";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { z } from "zod";

// Both adapters use the same trusted directory fixture and the same decision rule.
const roles = ["manager", "finance"];
const state = z.strictObject({
  amount: z.number(),
  decisions: z.array(z.string()),
  result: z.enum(["pending", "declined", "blocked", "approved"]),
});
const decision = z.strictObject({ actor: z.string(), allow: z.boolean() });
function pending(s, role) {
  return s.result === "pending" && (role === "manager" || s.amount > 1000);
}
function apply(s, role, answer, directory) {
  const result =
    directory[role] !== answer.actor || s.decisions.includes(answer.actor)
      ? "blocked"
      : !answer.allow
        ? "declined"
        : role === "manager" && s.amount > 1000
          ? "pending"
          : "approved";
  return { ...s, result, decisions: [...s.decisions, answer.actor] };
}
async function domain(s, reply, directory) {
  const pauses = [];
  for (const role of roles) {
    if (!pending(s, role)) continue;
    pauses.push(role);
    const saved = JSON.stringify(s);
    const answer = reply(role);
    s = apply(JSON.parse(saved), role, answer, directory);
  }
  return { pauses, result: s.result };
}
async function workflow(inputData, reply, directory) {
  const step = (role) =>
    createStep({
      id: role,
      inputSchema: state,
      outputSchema: state,
      suspendSchema: z.object({ role: z.string() }),
      resumeSchema: decision,
      async execute({ inputData: s, resumeData, suspend }) {
        if (!pending(s, role)) return s;
        if (!resumeData) return suspend({ role });
        return apply(s, role, resumeData, directory);
      },
    });
  const manager = step("manager"),
    finance = step("finance");
  const graph = createWorkflow({ id: "expense", inputSchema: state, outputSchema: state })
    .then(manager)
    .then(finance)
    .commit();
  const instance = new Mastra({
    logger: false,
    storage: new InMemoryStore({ id: "store" }),
    workflows: { graph },
  }).getWorkflow("graph");
  const run = () => instance.createRun({ runId: "expense" });
  let response = await (await run()).start({ inputData });
  const pauses = [];
  while (response.status === "suspended") {
    assert(pauses.length < 2);
    const [role] = Object.keys(response.suspendPayload);
    assert.equal(response.suspendPayload[role].role, role);
    assert.equal((await instance.getWorkflowRunById("expense")).status, "suspended");
    pauses.push(role);
    const resumeData = reply(role);
    response = await (await run()).resume({ step: role, resumeData });
  }
  assert.equal(response.status, "success");
  return { pauses, result: response.result.result };
}
export async function compareChain() {
  const rows = [];
  for (const [scenario, amount, expected, count] of [
    ["boundary", 1000, "approved", 1],
    ["large", 1001, "approved", 2],
    ["managerDeclines", 1001, "declined", 1],
    ["financeDeclines", 1001, "declined", 2],
    ["staleFinance", 1001, "blocked", 2],
    ["newFinance", 1001, "approved", 2],
    ["sameReviewer", 1001, "blocked", 2],
  ]) {
    const row = { scenario, amount };
    for (const adapter of [domain, workflow]) {
      const directory = { manager: "lead", finance: "accountant" };
      const reply = (role) => {
        const old = directory[role];
        if (role === "finance") {
          if (["staleFinance", "newFinance"].includes(scenario)) directory.finance = "replacement";
          if (scenario === "sameReviewer") directory.finance = directory.manager;
        }
        return {
          actor: scenario === "staleFinance" ? old : directory[role],
          allow: scenario !== `${role}Declines`,
        };
      };
      const result = await adapter({ amount, decisions: [], result: "pending" }, reply, directory);
      assert.equal(result.result, expected);
      assert.deepEqual(result.pauses, roles.slice(0, count));
      row[adapter.name] = result;
    }
    assert.deepEqual(row.domain, row.workflow);
    rows.push(row);
  }
  return rows;
}
