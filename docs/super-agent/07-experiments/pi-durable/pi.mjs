import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { prepare } from "./policies.mjs";
import { sink, variants, verifyEffect } from "./sink.mjs";

const out = realpathSync(process.argv[2]);
const install = realpathSync(process.argv[3]);
for (const p of [out, install]) assert(p.startsWith(`${realpathSync(".tmp")}/`));
const dir = mkdtempSync(join(install, "samples-"));
for (const name of ["pi-process", "policies", "sink"])
  copyFileSync(new URL(`${name}.mjs`, import.meta.url), join(dir, `${name}.mjs`));
const policies = resolve(dir, "policy");
const raw = await prepare(policies);
const trials = [];
const checks = [
  ...variants.flatMap((mode) => ["after", "before"].map((point) => [mode, point])),
  ["downgrade", "after"],
  ...["admit", "model", "result", "loop"].map((point) => ["default", point]),
];
for (let round = 1; round <= 3; round++) {
  for (const [mode, point] of round % 2 ? checks : checks.toReversed()) {
    const path = mkdtempSync(join(dir, "case-"));
    const invoke = (pass) =>
      spawnSync(
        process.execPath,
        [join(dir, "pi-process.mjs"), path, policies, mode, point, pass],
        {
          env: { PATH: process.env.PATH, HOME: path, PI_OFFLINE: "1", TZ: "UTC" },
          timeout: 25000,
          encoding: "utf8",
        },
      );
    let child = invoke("first");
    assert.equal(child.signal, "SIGKILL", `${mode}/${point}${child.stderr.slice(-650)}`);
    let deaths = 0;
    do {
      deaths++;
      child = invoke("resume");
    } while (child.signal === "SIGKILL" && point === "loop" && deaths < 6);
    assert.equal(child.status, 0, `${mode}/${point}${child.stderr.slice(-650)}`);
    const store = sink(path);
    const row = {
      round,
      mode,
      point,
      signal: "SIGKILL",
      deaths,
      ...JSON.parse(child.stdout),
      ...store.report(),
    };
    store.close();
    assert(row.sameId && row.changedPayloadSameId && row.inputs === 1, JSON.stringify(row));
    if (point === "loop") {
      assert.equal(row.status, "unanswered", JSON.stringify(row));
      assert.equal(deaths, 3);
      assert.equal(row.posts, 0);
    } else {
      assert.equal(row.status, "done");
      assert.equal(row.tools, 1);
      if (["before", "after"].includes(point)) {
        verifyEffect(row);
        assert.equal(row.interrupted, mode === "default" || mode === "downgrade");
      } else {
        assert.equal(row.effects, 1);
        assert.equal(row.posts, 1);
        assert.equal(row.errors, 0);
      }
    }
    trials.push(row);
    console.error(round, mode, point, row.outcome, row.models, row.posts, row.effects);
  }
}
writeFileSync(
  join(out, "pi.json"),
  `${JSON.stringify({ node: process.version, durable: "1.11.0", ...raw, trials }, null, 2)}\n`,
  { flag: "wx" },
);
