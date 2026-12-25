import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const web = createRequire(new URL("../../../../apps/web/package.json", import.meta.url));
const labels = await import(pathToFileURL(web.resolve("@rakazo/ui-tokens")));
const sizes = await import(pathToFileURL(web.resolve("@rakazo/ui-tokens/layout")));
const {
  cssVariableName,
  darkTokens,
  lightTokens,
  MAX_FONT_SCALE,
  mobileRadius,
  normalizeAppearancePreference,
  renderTokensCss,
  typeScale,
  webDarkTokens,
  webLightTokens,
} = labels;
const { controlHeight, radius, rowHeight, touchTarget } = sizes;

const css = readFileSync(
  new URL("../../../../packages/ui-web/src/styles.css", import.meta.url),
  "utf8",
);
const size = (token) => {
  const match = css.match(new RegExp(`--text-${token}: (\\d+)px;`));
  assert(match, token);
  return Number(match[1]);
};
const text = [
  "caption",
  "label",
  "body-sm",
  "body",
  "body-lg",
  "heading3",
  "heading2",
  "heading1",
  "display",
];
const slots = [
  "background",
  "foreground",
  "sidebar",
  "sidebarAccent",
  "dialog",
  "card",
  "popover",
  "muted",
  "mutedForeground",
  "chatUser",
  "chatUserForeground",
  "primary",
  "primaryForeground",
  "border",
  "input",
  "ring",
  "success",
  "warning",
  "destructive",
  "statusWorking",
  "overlay",
];
const appearance = ["system", "light", "dark"];
assert.deepEqual(
  appearance.map((value) => normalizeAppearancePreference(value)),
  appearance,
);
const radii = new Set([...renderTokensCss().matchAll(/--radius:\s*([^;]+);/g)].map((m) => m[1]));
assert.equal(radii.size, 1, "web themes need a consistent control radius");
const tokens = {
  schemaVersion: 1,
  source: [
    "packages/ui-tokens/src/index.ts",
    "packages/ui-tokens/src/layout.ts",
    "packages/ui-web/src/styles.css",
  ],
  appearance,
  colorOrder: ["light", "dark"],
  colors: Object.fromEntries(
    slots.map((key) => [
      key,
      {
        css: cssVariableName(key),
        webElectron: [webLightTokens[key], webDarkTokens[key]],
        mobile: [lightTokens[key], darkTokens[key]],
      },
    ]),
  ),
  sizes: { controlHeight, rowHeight, touchTarget, radius },
  webElectron: {
    unit: "css-px",
    radius: [...radii][0],
    typography: Object.fromEntries(
      text.map((key) => [key, { fontSize: size(key), lineHeight: size(`${key}--line-height`) }]),
    ),
  },
  mobile: {
    unit: "pt/dp",
    radius: mobileRadius,
    typography: typeScale,
    maxFontScale: MAX_FONT_SCALE,
  },
  proposal: {
    unit: "css-px",
    sidebar: 248,
    detail: 360,
    minInlineSidebar: 760,
    minInlineDetail: 1160,
  },
};
if (process.argv.includes("--check")) {
  const file = new URL("../../04-platforms/design-tokens.json", import.meta.url);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), tokens);
  console.log("Semantic slots match Rakazo", slots.length);
} else {
  console.log(JSON.stringify(tokens, null, 2));
}
