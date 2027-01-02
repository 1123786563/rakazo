import { BOT_TEMPLATES } from "@rakazo/core/node/bot-template-catalog";
import { botTemplateCopy } from "@rakazo/i18n/bot-template-copy";
import { afterEach, describe, expect, it } from "vitest";
import { resetI18nForTests } from "../i18n/i18n";

afterEach(() => resetI18nForTests());

const localizedTemplates = BOT_TEMPLATES.filter((template) => template.sample !== undefined);

describe("botTemplateCopy", () => {
  it("matches the server's English for every template", () => {
    resetI18nForTests("en");
    for (const template of localizedTemplates) {
      expect(botTemplateCopy(template)).toEqual({
        name: template.name,
        summary: template.summary,
        sample: template.sample,
      });
    }
  });

  it("translates the templates with bundled sample copy", () => {
    resetI18nForTests("de");
    for (const template of localizedTemplates) {
      const copy = botTemplateCopy(template);
      expect(copy.summary).not.toBe(template.summary);
      expect(copy.sample).not.toBe(template.sample);
    }
  });

  it("shows the server's English for a template it does not know", () => {
    resetI18nForTests("de");
    const template = { ...BOT_TEMPLATES[0]!, id: "new-template", name: "New", summary: "S" };
    expect(botTemplateCopy(template)).toMatchObject({ name: "New", summary: "S" });
  });
});
