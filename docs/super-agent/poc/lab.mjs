import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { EventType as T } from "@ag-ui/core";
import { EventEncoder } from "@ag-ui/encoder";
import { fromAgUiMessages as read, toAgUiMessages as write } from "@assistant-ui/react-ag-ui";
import { createStep, createWorkflow } from "@mastra/core/workflows";
import { Sandbox } from "e2b";
import { z } from "zod";
import { plan } from "./planner.mjs";

const dir = mkdtempSync(join(tmpdir(), "agent-lab-"));
const input = z.array(z.string()),
  output = z.number();
let active = 0,
  peak = 0,
  retries = 0;
const steps = plan.map((id, i) =>
  createStep({
    id,
    inputSchema: input,
    outputSchema: output,
    retries: 1,
    execute: async ({ inputData }) => {
      active++;
      peak = Math.max(peak, active);
      await wait(10);
      active--;
      if (i === 1 && retries++ === 0) throw Error("transient");
      return Number(inputData[i].split("=")[1]);
    },
  }),
);
const wf = createWorkflow({ id: "compare", inputSchema: input, outputSchema: output })
  .parallel(steps)
  .then(
    createStep({
      id: "sum",
      inputSchema: z.object({ a: output, b: output, c: output }),
      outputSchema: output,
      execute: async ({ inputData: r }) => {
        const value = r.a + r.b + r.c;
        writeFileSync(
          join(dir, "report.md"),
          "|A|B|C|合计|\n|---|---|---|---|\n|" + [r.a, r.b, r.c, value].join("|") + "|",
        );
        return value;
      },
    }),
  )
  .commit();
const start = performance.now();
const result = await (await wf.createRun()).start({ inputData: ["a=2", "b=3", "c=4"] });
assert.equal(result.result, 9);
assert.equal(peak, 3);
assert.equal(retries, 2);
assert.match(readFileSync(join(dir, "report.md"), "utf8"), /2\|3\|4\|9/);
console.log("Mastra", result.status, {
  peak,
  retriesAfterFirst: retries - 1,
  ms: Math.round(performance.now() - start),
});
const encoder = new EventEncoder();
const events = [
  [T.RUN_STARTED, { threadId: "t", runId: "r" }],
  [T.TEXT_MESSAGE_START, { messageId: "m", role: "assistant" }],
  [T.TEXT_MESSAGE_CONTENT, { messageId: "m", delta: "总计" }],
  [T.TEXT_MESSAGE_CONTENT, { messageId: "m", delta: String(result.result) }],
  [T.TEXT_MESSAGE_END, { messageId: "m" }],
  [T.RUN_FINISHED, { threadId: "t", runId: "r" }],
];
const wire = events.map(([type, data], i) => ({
  seq: i + 1,
  data: encoder.encodeSSE({ type, ...data }),
}));
let cursor = 0,
  content = "";
function consume(rows) {
  for (const r of rows) {
    if (r.seq <= cursor) continue;
    if (r.seq !== cursor + 1) throw Error("gap");
    const e = JSON.parse(r.data.replace(/^data: */, ""));
    if (e.type === T.TEXT_MESSAGE_CONTENT) content += e.delta;
    cursor = r.seq;
  }
}
consume(wire.slice(0, 3));
assert.throws(() => consume(wire.slice(4)), /gap/);
consume(wire.slice(2));
assert.equal(content, "总计9");
const msg = [
  { id: "u", role: "user", content: "汇总" },
  { id: "m", role: "assistant", content },
];
assert.deepEqual(write(read(msg)), msg);
const tool = read([
  {
    id: "a",
    role: "assistant",
    toolCalls: [{ id: "k", type: "function", function: { name: "sum", arguments: "{}" } }],
  },
  { role: "tool", id: "b", toolCallId: "k", content: "9" },
]);
assert.equal(tool[0].content[0].result, 9);
console.log("AG-UI", cursor, content, JSON.stringify(tool));
const path = join(dir, "disk");
let db = new DatabaseSync(path);
db.exec(
  "create table inbox(id text primary key);create table job(owner text,state text,version int);insert into job values('team','wait',1);create table outbox(id text primary key)",
);
db.close();
db = new DatabaseSync(path);
function approve(owner, id) {
  db.exec("begin immediate");
  const fresh = db.prepare("insert or ignore into inbox values(?)").run(id).changes;
  const changed =
    fresh &&
    db.prepare("update job set state='done',version=2 where owner=? and version=1").run(owner)
      .changes;
  if (changed) db.exec("insert into outbox values('summary')");
  db.exec("commit");
  return changed;
}
assert.equal(approve("other", "x"), 0);
assert.equal(approve("team", "y"), 1);
assert.equal(approve("team", "y"), 0);
assert.equal(approve("team", "z"), 0);
assert.equal(db.prepare("select count(*) n from outbox").get().n, 1);
db.close();
console.log("reopen / stale approval / inbox dedup / one delivery OK");
const leases = new Set();
function acquire(id) {
  if (leases.has(id)) throw Error("busy");
  leases.add(id);
}
acquire("desk");
assert.throws(() => acquire("desk"), /busy/);
leases.delete("desk");
assert.equal(typeof Sandbox.create, "function");
const fixture = (owner, scope) => {
  if (owner !== "team" || scope !== "read") throw Error("deny");
  return new Request("https://example.invalid/v1/actions/github.get_current_user", {
    method: "POST",
    body: JSON.stringify({ input: {} }),
  });
};
assert.throws(() => fixture("other", "read"));
assert.throws(() => fixture("team", "write"));
assert.deepEqual(await fixture("team", "read").json(), { input: {} });
console.log("E2B import / fake lease / offline action request OK");
rmSync(dir, { recursive: true });
