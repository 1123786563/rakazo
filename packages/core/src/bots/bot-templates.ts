import type { BotTemplate, ConnectionCatalogItem } from "@rakazo/contracts";
import { matchConnectedAppCatalog } from "../integrations/app-connect.js";

/** The template's apps this server offers, preferring an entry some provider has connected. */
export function botTemplateApps(
  template: Pick<BotTemplate, "apps">,
  catalog: ConnectionCatalogItem[],
): ConnectionCatalogItem[] {
  return template.apps.flatMap((app) => {
    const entry = matchConnectedAppCatalog(catalog, app);
    return entry ? [entry] : [];
  });
}

/** The text shown for the bot a template makes: its description, then its instructions. */
export function botTemplateInstructionsText(
  template: Pick<BotTemplate, "description" | "instructions">,
): string {
  return [template.description, template.instructions].filter(Boolean).join("\n\n");
}

/** The text shown for a skill a template adds: its description, then its body. */
export function botTemplateSkillText(skill: BotTemplate["skills"][number]): string {
  return `${skill.description}\n\n${skill.body}`;
}
