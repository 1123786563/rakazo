import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const manifest = (file) => JSON.parse(readFileSync(new URL(file, import.meta.url), "utf8"));
const pins = manifest("package.json").dependencies;
const lock = manifest("package-lock.json").packages;
const packages = {};
for (const name of [
  "@mastra/core",
  "mastra",
  "@assistant-ui/react",
  "@ag-ui/core",
  "@ag-ui/client",
  "@ag-ui/encoder",
]) {
  const url = `https://registry.npmjs.org/${name.replaceAll("/", "%2f")}`;
  const doc = JSON.parse(
    execFileSync("curl", ["-fsSL", "--compressed", "--retry", "2", "--max-time", "90", url], {
      maxBuffer: 100000000,
    }),
  );
  const requested = pins[name] ?? "1.91.0";
  const item = doc.versions[requested];
  const versions = name === "@assistant-ui/react" ? [requested, "0.16.0"] : [requested];
  const checked = versions.map((version) => {
    const published = doc.versions[version];
    if (!published) return { version, exists: false };
    const installed = version === "0.16.0" ? "assistant-ui-react-next" : name;
    const file = `node_modules/${installed}`;
    const local = manifest(`${file}/package.json`);
    assert.equal(local.name, name);
    assert.equal(local.version, version);
    assert.equal(lock[file].integrity, published.dist.integrity);
    return {
      version,
      exists: true,
      published: doc.time[version],
      license: local.license,
      engines: local.engines,
      peerDependencies: local.peerDependencies,
      repository: local.repository,
      tarball: published.dist.tarball,
      integrity: published.dist.integrity,
    };
  });
  const latest = doc["dist-tags"].latest;
  packages[name] = { url, latest, latestPublished: doc.time[latest], checked };
  if (name === "mastra") {
    assert.equal(item, undefined);
    packages[name].matching = Object.keys(doc.versions).filter((v) => /^1\.91\.\d+$/.test(v));
  }
}
console.log(JSON.stringify({ observed: new Date().toISOString(), packages }, null, 2));
