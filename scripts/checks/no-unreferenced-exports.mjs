// Finds exports in apps/* and packages/* whose name no other tracked file mentions: dead code, or
// an `export` the file does not need. Run with --tighten to drop fixed entries from the baseline.
// See README.md.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
export const baselinePath = path.join(here, "no-unreferenced-exports.baseline.json");

const SOURCE = /^(?:apps|packages)\/[^/]+\/.+\.(?:ts|tsx|mts|mjs|js)$/;
// Tests, declarations and config files; Expo Router screens, whose exports the router reads; and
// the marketing site, whose modules also serve pages cloned in from a private repository at build.
const SKIP =
  /\.(?:test|spec)\.|\.d\.ts$|(?:^|\/)[^/]+\.config\.[a-z]+$|^apps\/mobile\/app\/|^apps\/www\/|^apps\/exact\//;
const EXPORT =
  /^export\s+(?:declare\s+)?(?:async\s+)?(?:abstract\s+)?(?:function\*?|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm;
const IDENTIFIER = /[A-Za-z_$][\w$]*/g;
const TEXT =
  /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|astro|md|mdx|json|jsonc|yml|yaml|html|css|sh|rs|py|toml)$/;

// A local run also reads files not yet staged, as ratchets.mjs does; CI has none.
const UNTRACKED = process.env.CI ? [] : ["--others", "--exclude-standard"];

function trackedFiles(root, extra = UNTRACKED) {
  return execFileSync("git", ["ls-files", "-z", "--cached", ...extra], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  })
    .split("\0")
    .filter((file) => TEXT.test(file) && path.join(repoRoot, file) !== baselinePath);
}

function read(root, file) {
  try {
    return readFileSync(path.join(root, file), "utf8");
  } catch (error) {
    // Deleted in the working tree but still in the index, or a submodule directory.
    if (error.code === "ENOENT" || error.code === "EISDIR") return undefined;
    throw error;
  }
}

/** Sorted `path:name` entries for exports no other tracked file mentions. */
export function findUnreferenced(root = repoRoot, files = trackedFiles(root)) {
  const texts = new Map();
  for (const file of files) {
    const text = read(root, file);
    if (text === undefined) continue;
    texts.set(file, text);
  }
  return unreferencedIn(texts);
}

function unreferencedIn(texts) {
  const exports = new Map();
  for (const [file, text] of texts) {
    if (!SOURCE.test(file) || SKIP.test(file)) continue;
    for (const match of text.matchAll(EXPORT)) {
      const owners = exports.get(match[1]) ?? new Set();
      owners.add(file);
      exports.set(match[1], owners);
    }
  }
  const referencedFrom = new Map([...exports.keys()].map((name) => [name, new Set()]));
  for (const [file, text] of texts) {
    for (const [name] of text.matchAll(IDENTIFIER)) referencedFrom.get(name)?.add(file);
  }
  const found = [];
  for (const [name, owners] of exports) {
    const users = referencedFrom.get(name);
    for (const owner of owners) {
      if ([...users].every((file) => file === owner)) found.push(`${owner}:${name}`);
    }
  }
  return found.sort();
}

// Only the listed files changed. Compare their local findings first, then check
// whether another committed file references a candidate. Ignore unrelated local notes.
export function newlyUnreferenced(root, before, files) {
  const prior = new Set(unreferencedIn(before));
  const candidates = findUnreferenced(root, [...before.keys()]).filter((key) => !prior.has(key));
  if (!candidates.length) return [];
  const names = new Set(candidates.map((key) => key.slice(key.lastIndexOf(":") + 1)));
  for (const file of files ?? trackedFiles(root, [])) {
    if (before.has(file)) continue;
    const text = read(root, file);
    if (!text || ![...names].some((name) => text.includes(name))) continue;
    for (const [word] of text.matchAll(IDENTIFIER)) names.delete(word);
    if (!names.size) return [];
  }
  return candidates.filter((key) => names.has(key.slice(key.lastIndexOf(":") + 1)));
}

export function readBaseline() {
  return JSON.parse(readFileSync(baselinePath, "utf8"));
}

// Keeps only entries that are still unreferenced, so a cleanup never adds new ones to the baseline.
if (process.argv[1] === fileURLToPath(import.meta.url) && process.argv.includes("--tighten")) {
  const current = new Set(findUnreferenced());
  const kept = readBaseline().filter((entry) => current.has(entry));
  writeFileSync(baselinePath, `${JSON.stringify(kept, null, 2)}\n`);
}
