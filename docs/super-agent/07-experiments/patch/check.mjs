import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = import.meta.dirname;
const file = (name) => resolve(here, name);
const data = (name) => JSON.parse(readFileSync(file(name)));
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const trace = digest(readFileSync(file("../transport/trace.jsonl")));
const registry = data("registry.json");
assert.equal(registry.rows.length, 19);
const work = mkdtempSync(join(tmpdir(), "sa-layout-"));
let shared = 0;
const proof = [];
try {
  for (const side of ["one", "two"]) {
    const dir = "layout-" + side,
      saved = data(dir + "/environment.json");
    const ag = data("ag-" + side + ".json");
    assert.equal(ag.traceSha256, trace);
    assert.equal(ag.cases, 24);
    assert.equal(ag.versions["@mastra/core"], "1.91.0");
    for (const { name, version } of data("packages.json")) {
      assert.equal(version, registry.rows.find((r) => r.name === name).latest);
      if (name.startsWith("@ag-ui/")) assert.equal(ag.versions[name], version);
      else assert.equal(saved.web[name].version, version);
    }
    assert.equal(saved.web["@ag-ui/core"].version, "1.0.8");
    const tmp = join(work, side);
    mkdirSync(tmp);
    proof.push(tmp);
    for (const f of readdirSync(file(dir)).filter((f) => f.endsWith(".json")))
      copyFileSync(file(dir + "/" + f), join(tmp, f));
    for (const [name, image] of Object.entries(saved.images)) {
      assert(/^[a-z0-9-]+\.png$/.test(name));
      const original = file("../layout/evidence/screens/" + name);
      const local = file("screens/" + image.sha256 + ".png");
      const path = existsSync(local) ? local : original;
      if (path === original) shared++;
      assert.equal(digest(readFileSync(path)), image.sha256);
      copyFileSync(path, join(tmp, name));
    }
  }
  const summary = JSON.parse(
    execFileSync(process.execPath, [file("../layout/compare.mjs"), ...proof], { encoding: "utf8" }),
  );
  console.log(JSON.stringify({ trace, casesPerRun: 24, shared, summary }, null, 2));
} finally {
  rmSync(work, { recursive: true, force: true });
}
