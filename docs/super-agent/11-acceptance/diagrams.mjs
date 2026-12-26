import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const base = fileURLToPath(new URL("../", import.meta.url));
const modules = path.resolve(base, "../../node_modules/.pnpm");
const load = async (name, entry) => {
  const dep = readdirSync(modules).find((d) => d.startsWith(name + "@"));
  assert.ok(dep, name + " is not installed");
  return import(pathToFileURL(path.join(modules, dep, "node_modules", name, entry)));
};
const { JSDOM } = await load("jsdom", "lib/api.js");
const { window } = new JSDOM("<!DOCTYPE html>");
Object.assign(globalThis, {
  window,
  document: window.document,
  Element: window.Element,
  DOMParser: window.DOMParser,
});
const { default: mermaid } = await load("mermaid", "dist/mermaid.esm.mjs");
mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
let formal = 0,
  total = 0;
for (const f of readdirSync(base, { recursive: true }).filter(
  (f) => f.endsWith(".md") && !f.startsWith("always-on/") && !f.startsWith("architecture/"),
)) {
  const doc = readFileSync(path.resolve(base, f), "utf8");
  for (const [, text] of doc.matchAll(/```mermaid\n([\s\S]*?)\n```/g)) {
    try {
      assert.ok(await mermaid.parse(text));
    } catch (err) {
      console.error(f, text.slice(0, 90));
      throw err;
    }
    if (f === "03-architecture/diagrams.md") formal++;
    total++;
  }
}
const manifestGraph = readFileSync(path.join(base, "01-research/evidence/workspace.mmd"), "utf8");
assert.ok(await mermaid.parse(manifestGraph));
assert.equal(formal, 17);
console.log(JSON.stringify({ formal, total: total + 1, manifestGraphs: 1 }));
window.close();
