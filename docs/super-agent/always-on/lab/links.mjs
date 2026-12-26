import assert from "node:assert/strict";
import { globSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const local = (path) => resolve(root, path);
export function checkLinks(patterns, extra = []) {
  const files = [...globSync(patterns, { cwd: root }), ...extra];
  const content = new Map(),
    headings = new Map(),
    directories = new Set();
  const read = (file) => {
    if (!content.has(file)) content.set(file, readFileSync(file, "utf8"));
    return content.get(file);
  };
  let anchors = 0,
    links = 0,
    sections = 0;
  for (const file of files) {
    const doc = read(local(file));
    assert.equal((doc.match(/^`{3}/gm) ?? []).length % 2, 0, file);
    const prose = doc.replaceAll(/^`{3}[^\n]*\n[\s\S]*?^`{3}\s*$/gm, "");
    for (const [, href] of prose.matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^https?:\/\//.test(href)) continue;
      const [name, fragment] = href.split("#").map(decodeURIComponent);
      const path = local(name ? join(dirname(file), name) : file);
      const ref = file + " → " + href;
      links++;
      if (name.endsWith("/")) {
        if (!directories.has(path)) assert(readdirSync(path).length > 0, ref);
        directories.add(path);
        continue;
      }
      const target = read(path);
      if (/^L\d+$/.test(fragment)) {
        const n = Number(fragment.slice(1));
        assert(n > 0 && target.split("\n")[n - 1]?.trim(), ref);
        anchors++;
      } else if (fragment) {
        if (!headings.has(path)) {
          const slugs = new Set();
          for (const [, title] of target.matchAll(/^#+[ \t]+(.+)$/gm)) {
            const slug = title
              .trim()
              .toLowerCase()
              .replaceAll(/[^\p{L}\p{M}\p{N} _-]/gu, "")
              .replaceAll(" ", "-");
            let item = slug;
            for (let i = 1; slugs.has(item); i++) item = slug + "-" + i;
            slugs.add(item);
          }
          headings.set(path, slugs);
        }
        assert(headings.get(path).has(fragment), ref);
        sections++;
      }
    }
  }
  return { documents: files.length, links, anchors, sections };
}
