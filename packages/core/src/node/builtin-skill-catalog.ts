import { AgentSkillFileInput } from "@rakazo/contracts";
import { parseSkillMd } from "../skills/agent-skill.js";
import { readBuiltinContent } from "./builtin-content.js";

const ids = new Set<string>();
const names = new Set<string>();

const skillSources = Object.entries(readBuiltinContent()).filter(([path]) =>
  path.startsWith("skills/"),
);
const filesByFolder = new Map<string, Array<[string, string]>>();

for (const [path, content] of skillSources) {
  const [root, group, id, ...parts] = path.split("/");
  const file = parts.join("/");
  if (file === "SKILL.md") continue;
  const folder = `${root}/${group}/${id}`;
  const parsed = AgentSkillFileInput.safeParse({ path: file, content });
  if (!parsed.success)
    throw new Error(`Invalid built-in skill file: ${path}`, { cause: parsed.error });
  const files = filesByFolder.get(folder) ?? [];
  files.push([file, content]);
  filesByFolder.set(folder, files);
}

export const BUILTIN_SKILL_FILES = skillSources
  .filter(([path]) => path.endsWith("/SKILL.md") && path.split("/").length === 4)
  .map(([path, content]) => {
    const id = path.split("/")[2]!;
    const skill = parseSkillMd(content);
    if ("error" in skill) throw new Error(`Invalid built-in skill ${path}: ${skill.error}`);
    if (!skill.body.trim()) throw new Error(`Empty built-in skill: ${path}`);
    const key = skill.name.toLowerCase();
    if (ids.has(id) || names.has(key)) throw new Error(`Duplicate built-in skill: ${path}`);
    ids.add(id);
    names.add(key);
    const folder = path.slice(0, -"/SKILL.md".length);
    return {
      id,
      name: skill.name,
      description: skill.description,
      content: content.trimEnd(),
      files: Object.fromEntries(filesByFolder.get(folder) ?? []),
    };
  });
