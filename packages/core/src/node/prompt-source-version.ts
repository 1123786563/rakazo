import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BUILTIN_PROMPT_GLOBS = [
  "bot-templates/*/*.yml",
  "skills/*/*/SKILL.md",
  "skills/*/*/{scripts,references,assets}/**/*",
];

export const PROMPT_SOURCE_GLOBS = [
  "packages/*/src/**/*.prompt.ts",
  "packages/*/src/**/*.tool-definition.ts",
  ...BUILTIN_PROMPT_GLOBS.map((glob) => `packages/core/src/node/builtin-content/${glob}`),
  "apps/*/src/**/*.prompt.ts",
  "apps/*/src/**/*.tool-definition.ts",
];

/** Hash authored definitions, including branches that a sample rendering would not exercise. */
export function promptSourceVersion(root: string): string {
  const files = globFiles(PROMPT_SOURCE_GLOBS, root);
  if (files.length === 0) throw new Error("No prompt definitions found");
  const hash = createHash("sha256");
  for (const file of files) {
    hash.update(
      JSON.stringify([file, readFileSync(path.join(root, file), "utf8").replaceAll("\r\n", "\n")]),
    );
  }
  return hash.digest("hex");
}

export function readBuiltinPromptSources(): Record<string, string> {
  const root = fileURLToPath(new URL("./builtin-content/", import.meta.url));
  return Object.fromEntries(
    globFiles(BUILTIN_PROMPT_GLOBS, root).map((file) => [
      file,
      readFileSync(path.join(root, file), "utf8"),
    ]),
  );
}

function globFiles(patterns: string[], root: string): string[] {
  return globSync(patterns, { cwd: root, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .map((file) => file.split(path.sep).join("/"))
    .sort();
}
