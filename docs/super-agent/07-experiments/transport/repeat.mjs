import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

const source = import.meta.dirname;
const root = resolve(source, "../../../..");
const scratch = join(root, ".tmp/sa-audit/phase2/transport");
mkdirSync(scratch, { recursive: true });
const parent = mkdtempSync(join(scratch, "run-"));
const json = (name) => JSON.parse(readFileSync(name, "utf8"));
const save = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const programs = [
  "client.jsx",
  "store.mjs",
  "official.jsx",
  "external.jsx",
  "server.mjs",
  "events.mjs",
  "mastra.mjs",
  "run.mjs",
];
const inputs = [
  ...programs,
  "repeat.mjs",
  "package.json",
  "package-lock.json",
  "prior.json",
  "../bridge/exp-02.json",
  "../bridge/exp-03-07.json",
  "../fusion/result.json",
];
const results = {
  base: "884741e882d84edc8deecb49c66a3de045816034",
  sourceSha256: Object.fromEntries(inputs.map((f) => [f, digest(readFileSync(join(source, f)))])),
  npm: execFileSync("npm", ["--version"], { encoding: "utf8" }).trim(),
  runs: [],
};
console.log(relative(root, parent));
let reference;
for (const name of ["primary-1", "prior-1", "prior-2", "primary-2"]) {
  const cwd = join(parent, name);
  mkdirSync(cwd);
  for (const file of [...programs, "package.json", "package-lock.json"]) {
    copyFileSync(join(source, file), join(cwd, file));
  }
  if (name.startsWith("prior")) {
    const manifest = json(join(cwd, "package.json"));
    const lock = json(join(cwd, "package-lock.json"));
    for (const [key, entry] of Object.entries(json(join(source, "prior.json")))) {
      manifest.dependencies[key] = entry.version;
      lock.packages[""].dependencies[key] = entry.version;
      lock.packages[`node_modules/${key}`] = entry;
    }
    save(join(cwd, "package.json"), manifest);
    save(join(cwd, "package-lock.json"), lock);
  }
  console.log(name);
  execFileSync(
    "npm",
    [
      "ci",
      "--prefix",
      cwd,
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      "--prefer-offline",
      "--maxsockets=2",
      "--registry=https://registry.npmjs.org/",
    ],
    { cwd, stdio: "inherit" },
  );
  execFileSync(process.execPath, ["run.mjs"], {
    cwd,
    stdio: "inherit",
    env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd },
  });
  const raw = readFileSync(join(cwd, "out/trace.jsonl"));
  const result = json(join(cwd, "out/result.json"));
  assert.equal(digest(raw), result.traceSha256);
  reference ??= raw;
  assert(raw.equals(reference), `trace drift: ${name}`);
  results.runs.push({ name, ...result });
}
writeFileSync(join(parent, "trace.jsonl"), reference);
save(join(parent, "results.json"), results);
console.log(
  "PASS",
  results.runs.map((r) => r.cases),
  relative(root, parent),
);
