import type { BotTemplate } from "@rakazo/contracts";
import { BotTemplateSchema, SHARED_BOT_TEMPLATE_PREFIX } from "@rakazo/contracts";
import { parse } from "yaml";
import { readBuiltinContent } from "./builtin-content.js";
import { BUILTIN_SKILL_FILES } from "./builtin-skill-catalog.js";

const TemplateFileSchema = BotTemplateSchema.extend({
  builtinSkills: BotTemplateSchema.shape.id.array().default([]),
});
const skillNames = new Map(BUILTIN_SKILL_FILES.map((skill) => [skill.id, skill.name]));

const ids = new Set<string>();

/** Bump the YAML version whenever a template's content changes. */
export const BOT_TEMPLATES: readonly BotTemplate[] = Object.entries(readBuiltinContent())
  .filter(([path]) => path.startsWith("bot-templates/"))
  .map(([path, content]) => {
    try {
      const { builtinSkills, ...template } = TemplateFileSchema.parse(
        parse(content, { maxAliasCount: 0 }),
      );
      const names = builtinSkills.map((id) => {
        const name = skillNames.get(id);
        if (!name) throw new Error(`Unknown built-in skill: ${id}`);
        return name;
      });
      if (names.length > 0) {
        template.instructions += `\n\n遇到匹配的任务时，用 skill_read 读取相应技能：${names.join("、")}。`;
      }
      if (ids.has(template.id) || template.id.startsWith(SHARED_BOT_TEMPLATE_PREFIX)) {
        throw new Error(`Duplicate or reserved template id: ${template.id}`);
      }
      ids.add(template.id);
      return BotTemplateSchema.parse(template);
    } catch (cause) {
      throw new Error(`Invalid built-in bot template: ${path}`, { cause });
    }
  });

export function findBotTemplate(id: string): BotTemplate | undefined {
  return BOT_TEMPLATES.find((template) => template.id === id);
}
