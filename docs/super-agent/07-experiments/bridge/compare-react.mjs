import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const [base, host] = process.argv.slice(2);
const web = JSON.parse(readFileSync("apps/web/package.json", "utf8")).dependencies;
const packages = [
  "react",
  "react-dom",
  "@assistant-ui/react",
  "assistant-ui-react-next",
  "@assistant-ui/core",
];
function versions(dir) {
  return Object.fromEntries(
    packages.map((id) => {
      const file = join(dir, "node_modules", id, "package.json");
      return [id, JSON.parse(readFileSync(file, "utf8")).version];
    }),
  );
}

const baseline = versions(base);
const repository = versions(host);
for (const id of ["react", "react-dom"]) {
  assert.equal(baseline[id], "19.2.0");
  assert.equal(repository[id], web[id]);
}
const evidence = {};
for (const file of ["exp-02.json", "exp-03-07.json"]) {
  const original = readFileSync(join(base, file));
  const other = readFileSync(join(host, file));
  assert.ok(original.equals(other), file);
  evidence[file] = { identical: true, sha256: createHash("sha256").update(other).digest("hex") };
}
console.log(JSON.stringify({ baseline, repository, evidence }, null, 2));
