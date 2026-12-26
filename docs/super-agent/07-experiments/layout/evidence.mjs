import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const run = resolve(process.argv[2]);
const root = resolve(import.meta.dirname, "../../../..");
const records = resolve(run, "records");
const read = (base, file) => readFileSync(resolve(base, file), "utf8");
const load = (base, file) => JSON.parse(read(base, file));
const hash = (base, file) =>
  createHash("sha256")
    .update(readFileSync(resolve(base, file)))
    .digest("hex");
const web = resolve(run, "web");
const mobile = resolve(run, "mobile");
const interactions = load(records, "interactions.json");
const dom = load(run, "native.json");
assert.equal(dom.numPassedTests, 1);
assert(dom.success && interactions.pass);
assert.equal(interactions.scenarios.length, 10);
const packages = (base, names) =>
  Object.fromEntries(
    names.map((name) => {
      const { version, license } = load(base, `node_modules/${name}/package.json`);
      return [name, { version, license }];
    }),
  );
const active = load(records, "first.json");
const disabled = load(records, "disabled.json");
assert(active.checks.extracted && !disabled.checks.extracted);
const nativeName = dom.testResults[0].assertionResults[0].fullName;
const manifests = {};
for (const file of ["deps/package-lock.json", "mobile/package-lock.json"]) {
  const lock = load(run, file);
  manifests[file] = {
    sha256: hash(run, file),
    resolved: Object.fromEntries(
      Object.keys({ ...lock.packages[""].dependencies, ...lock.packages[""].devDependencies }).map(
        (name) => {
          const { integrity, version } = lock.packages[`node_modules/${name}`];
          return [name, { version, integrity }];
        },
      ),
    ),
  };
}
const sourceFiles = [
  "index.html",
  "workspace.tsx",
  "main.tsx",
  "lingui.config.mjs",
  "layers.css",
  "build.mjs",
  "prepare.mjs",
  "replay.mjs",
  "cascade.mjs",
  "negative.mjs",
  "design-tokens.json",
  "fixture.mjs",
  "shell.cjs",
  "state.mjs",
  "sources.json",
  "summary.tsx",
  "tailwind.css",
  "host.css",
];
const images = Object.fromEntries(
  readdirSync(records)
    .filter((f) => f.endsWith(".png"))
    .sort()
    .map((file) => {
      const data = readFileSync(resolve(records, file));
      assert.equal(data.toString("ascii", 1, 4), "PNG");
      return [
        file,
        {
          width: data.readUInt32BE(16),
          height: data.readUInt32BE(20),
          sha256: hash(records, file),
        },
      ];
    }),
);
const info = {
  base: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
  date: new Date().toISOString(),
  os: process.platform,
  arch: process.arch,
  node: process.version,
  browser: interactions.browser,
  electron: interactions.scenarios.find((s) => s.name === "electron-save").host,
  web: packages(web, [
    "vite",
    "@vitejs/plugin-react",
    "@rolldown/plugin-babel",
    "@lingui/core",
    "@lingui/vite-plugin",
    "@lingui/babel-plugin-lingui-macro",
    "@lingui/cli",
    "@tailwindcss/vite",
    "tailwindcss",
    "@rakazo/ui-web",
    "@rakazo/ui-tokens",
    "lucide-react",
    "react",
    "react-dom",
    "@astryxdesign/core",
    "@astryxdesign/theme-neutral",
    "@astryxdesign/cli",
    "@stylexjs/unplugin",
    "@stylexjs/stylex",
    "@ag-ui/core",
    "@assistant-ui/core",
    "@assistant-ui/react",
    "playwright",
  ]),
  mobile: packages(mobile, [
    "expo",
    "react-native",
    "react",
    "jest",
    "jest-expo",
    "@testing-library/react-native",
    "@astryxdesign/core",
  ]),
  manifests,
  sourceSha256: Object.fromEntries(sourceFiles.map((file) => [file, hash(web, file)])),
  priorSummarySha256: hash(import.meta.dirname, "../fusion/summary.tsx"),
  nativeSourceSha256: Object.fromEntries(
    [
      "host.probe.js",
      "dom.probe.js",
      "node-fetch.cjs",
      "jest.config.cjs",
      "index.js",
      "state.mjs",
    ].map((file) => [file, hash(mobile, file)]),
  ),
  compiledMessages: [...read(web, "locales/zh-CN/messages.po").matchAll(/^msgid "[^"]/gm)].length,
  doctor: Object.fromEntries(
    ["built", "source"].map((key) => [
      key,
      read(run, `doctor-${key}.log`)
        .split("\n")
        .filter((line) => /^(pass:|\[warn\]|\[fail\])/.test(line))
        .map((line) => line.replaceAll(root, ".")),
    ]),
  ),
  nativeControl: {
    test: nativeName,
    results: dom.numPassedTests,
    status: dom.testResults[0].status,
  },
  images,
};
writeFileSync(resolve(records, "environment.json"), `${JSON.stringify(info, null, 2)}\n`);
console.log(
  "Verified",
  interactions.scenarios.length,
  "scenarios and",
  Object.keys(images).length,
  "screenshots",
);
