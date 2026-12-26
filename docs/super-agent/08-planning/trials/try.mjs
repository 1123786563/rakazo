import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { nextLocal, readerView, recoverRow } from "./steps.ts";

const checks = {
  "TASK-3005"({ group, inventory }) {
    const result = readerView(group, inventory);
    assert.deepEqual(result, { files: ["B.json"], tools: ["read_file"] });
    assert.throws(() => readerView([...group, "X.json"], inventory), /source/);
    assert.throws(() => readerView([], inventory), /source/);
    result.files.push("D.json");
    assert.deepEqual(group, ["B.json"]);
  },
  "TASK-3006"({ saved, key }) {
    const data = JSON.parse(JSON.stringify(saved));
    assert.equal(recoverRow(data, key), "abc");
    assert.equal(recoverRow([...data, ...data], key), "abc");
    assert.equal(recoverRow(data, "Z"), null);
    assert.throws(() => recoverRow([...data, { key, digest: "x" }], key), /conflict/);
  },
  "TASK-3112"({ online, granted, match }) {
    assert.equal(nextLocal(online, granted, match), "resource");
    assert.equal(nextLocal(true, false, true), "resource");
    assert.equal(nextLocal(true, true, false), "input");
    assert.equal(nextLocal(true, true, true), "ready");
  },
};
const target = process.argv[2];
if (target) {
  const { tasks } = JSON.parse(readFileSync(new URL("../backlog.json", import.meta.url)));
  checks[target](tasks.find((t) => t.id === target).input_example);
} else {
  const ids = Object.keys(checks);
  const trials = [];
  for (const order of [ids, [...ids].reverse(), [...ids.slice(1), ids[0]]]) {
    for (const id of order) {
      const start = performance.now();
      const result = spawnSync(process.execPath, [process.argv[1], id], { encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      trials.push({ id, ms: Math.round((performance.now() - start) * 10) / 10 });
    }
  }
  console.log(JSON.stringify({ node: process.version, assertionsPerProcess: 4, trials }, null, 2));
}
