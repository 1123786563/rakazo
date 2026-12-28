import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const project = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const web = project("../../../apps/web/package.json");
const desktop = project("../../../apps/desktop/package.json");
const mobile = project("../../../apps/mobile/package.json");
const bridge = project("bridge/package.json").dependencies;
const ui = project("surfaces/package.json").dependencies;
const sdk = project("computer/package.json").dependencies;
const pins = {
  ...Object.fromEntries(Object.entries(bridge).filter(([p]) => p.startsWith("@"))),
  ...Object.fromEntries(
    Object.entries(ui).filter(
      ([p]) => p.startsWith("@astryxdesign/") || p.startsWith("@stylexjs/"),
    ),
  ),
  ...sdk,
  "@oomol-lab/connector": "1.3.0",
  vite: web.devDependencies.vite ?? web.dependencies.vite,
  react: web.dependencies.react,
  "react-dom": web.dependencies["react-dom"],
  electron: desktop.devDependencies.electron ?? desktop.dependencies.electron,
  expo: mobile.dependencies.expo,
  "expo-router": mobile.dependencies["expo-router"],
  "react-native": mobile.dependencies["react-native"],
};
const rows = [];
for (const [name, version] of Object.entries(pins)) {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const registry = "https://registry.npmjs.org/" + name.replaceAll("/", "%2F");
  const doc = JSON.parse(
    execFileSync("curl", ["-fsSL", "--compressed", "--retry", "2", "--max-time", "90", registry], {
      maxBuffer: 100_000_000,
    }),
  );
  const { license, repository, homepage, gitHead, dist, deprecated, engines, peerDependencies } =
    doc.versions[version];
  const latest = doc["dist-tags"].latest;
  rows.push({
    name,
    version,
    registry,
    license,
    repository: repository?.url ?? repository,
    homepage,
    gitHead,
    integrity: dist.integrity,
    deprecated: deprecated ?? false,
    engines,
    peerDependencies,
    published: doc.time[version],
    latest,
    latestPublished: doc.time[latest],
  });
  console.error(name, version, latest);
}
console.log(JSON.stringify({ observed: new Date().toISOString(), rows }, null, 2));
