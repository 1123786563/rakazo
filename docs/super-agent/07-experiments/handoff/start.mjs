import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import data from "../assistant/sources.json" with { type: "json" };
import { forbidSdk } from "../pi-first/guard.mjs";
import { boot, trace } from "./boot.mjs";
import { durableJoin } from "./collector.mjs";
import { compose, pool } from "./planner.mjs";
import { assignment, goal } from "./team.prompt.ts";

const legacy = process.argv.includes("--legacy-mastra");
const resolutions = legacy ? null : forbidSdk();
const log = { generations: [] };
const receive = process.argv.includes("--crash-join") ? await durableJoin(log) : null;
const ai = await pool(log, legacy ? "legacy-mastra" : "pi");
const text = (text) => ({ type: "text", text });
const call = (name, id, args) => ({ type: "tool", name, id, arguments: args });
const assigned = [],
  reads = [[], []],
  summaries = new Map();
let report,
  attachment,
  joined = false;
async function dispatch(body, req) {
  const user = body.messages.findLast((m) => m.role === "user");
  const last = body.messages.at(-1);
  const input = JSON.stringify(user?.content);
  const all = JSON.stringify(body.messages);
  const i = ["Alpha", "Beta"].findIndex(
    (n) => input.includes("background helper named") && input.includes(n),
  );
  trace("turn", req.step, i, input.slice(0, 97), last.role, last.tool_call_id ?? "");
  if (i >= 0) {
    req.role = "helper-" + i;
    assert(!body.tools.some((t) => t.function.name === "run_subagent"));
    const rows = reads[i];
    if (last.role === "tool") {
      const resp =
        last.content === "TEMPORARY_READ_UNAVAILABLE"
          ? { error: last.content }
          : JSON.parse(last.content);
      if (resp.error) {
        assert.equal(resp.error, "TEMPORARY_READ_UNAVAILABLE");
        assert(!log.retry);
        log.retry = { slot: i, received: resp.error, scope: "single-read" };
      } else {
        const doc = JSON.parse(resp.content);
        assert(assigned[i].includes(doc.source + ".json"));
        rows.push(await ai.extract(doc, i));
      }
    }
    if (rows.length === assigned[i].length) return text(JSON.stringify(rows));
    const path = await ai.select(
      assigned[i],
      rows.map((d) => d.source + ".json"),
      i,
    );
    return call("read_file", "read-" + i + "-" + req.step, { path });
  }
  if (input.includes(goal) && !assigned.length) {
    req.role = "plan";
    assigned.push(...(await ai.propose(!legacy || process.argv.includes("--sources"))));
    return {
      type: "tools",
      calls: assigned.map((g, n) => ({
        id: "fork-" + n,
        name: "run_subagent",
        arguments: { name: ["Alpha", "Beta"][n], task: assignment(g) },
      })),
    };
  }
  if (last.role === "tool") {
    if (last.tool_call_id === "note") return text("报告已交付。备注处理结果可在任务中查看。");
    const reply = JSON.parse(last.content);
    trace("parent-tool", last.tool_call_id, Object.keys(reply).join(","));
    if (last.tool_call_id.startsWith("fork-")) {
      req.role = "parent";
      return text("已安排两组资料核对。");
    }
    if (last.tool_call_id === "save") {
      assert(reply.ok);
      return call("attach_file", "share", { path: "comparison.md", name: "comparison.md" });
    }
    if (last.tool_call_id === "share") {
      assert(reply.artifactId);
      attachment = reply.artifactId;
      return call("CRM_CREATE_NOTE", "note", {
        recordId: "customer-1",
        text: "三份测试材料已核对",
      });
    }
  }
  if (input.includes("helper_result")) {
    const raw =
      typeof user.content === "string" ? user.content : user.content.map((p) => p.text).join("");
    const item = raw.match(
      /<helper_result from="(Alpha|Beta)" status="completed">\s*([^<]+)\s*<\/helper_result>/,
    );
    if (!item) trace("result", raw.slice(-580));
    assert(item);
    const rows = JSON.parse(item[2]);
    req.role = "return-" + item[1];
    if (!receive) summaries.set(item[1], rows);
    const accepted = receive
      ? await receive(item[1], rows)
      : summaries.size === 2
        ? [...summaries.values()].flat()
        : null;
    if (!accepted) return text("已核对一组，等待另一组。");
    assert(!joined);
    joined = true;
    report = compose(accepted, data);
    return call("write_file", "save", { path: "comparison.md", content: report });
  }
  trace("unknown", input.slice(-420), all.includes("helper_result"));
  throw Error("unknown request");
}
try {
  if (process.argv.includes("--crash-api")) {
    const { restart } = await import("./restart-api.mjs");
    await restart(dispatch, log);
  } else {
    const { journey } = await import("./journey.mjs");
    const lab = await boot(dispatch, process.argv.includes("--fault"));
    try {
      await journey(lab, log, () => ({ attachment, report }));
    } finally {
      await lab.close();
    }
  }
  if (resolutions) {
    log.sdkResolutions = resolutions();
    assert.equal(log.sdkResolutions, 0);
  }
  if (process.argv.includes("--crash-api")) {
    delete log.start;
    assert(log.generations.every((g) => Number.isFinite(g.start) && g.finishMs >= g.start));
  }
  writeFileSync(process.env.RAKAZO_TEST_RESULT, JSON.stringify(log));
} finally {
  await ai.close();
}
