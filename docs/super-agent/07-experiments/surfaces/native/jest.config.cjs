const preset = require("jest-expo/jest-preset");
module.exports = {
  ...preset,
  testEnvironment: "<rootDir>/node-fetch.cjs",
  transformIgnorePatterns: preset.transformIgnorePatterns.map((rule) =>
    rule.replace(".pnpm|", ".pnpm|@astryxdesign|@stylexjs|intl-messageformat|@formatjs|"),
  ),
  transform: { ...preset.transform, "\\.mjs$": preset.transform["\\.[jt]sx?$"] },
  testRegex: "(host|dom)[.]probe[.]js$",
  testTimeout: 30000,
};
