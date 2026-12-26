import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { lingui } from "@lingui/vite-plugin";
import babel from "@rolldown/plugin-babel";
import stylex from "@stylexjs/unplugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build, version } from "vite";

assert.equal(version, "8.4.4");
const config = [
  react(),
  babel({ plugins: ["@lingui/babel-plugin-lingui-macro"] }),
  lingui(),
  tailwindcss(),
];
const mode = process.argv[2];
if (mode === "first") config.unshift(stylex.vite());
else if (mode === "last") config.push(stylex.vite());
else assert.equal(mode, "disabled");
await build({
  base: "./",
  configFile: false,
  envDir: false,
  plugins: config,
  resolve: { dedupe: ["react", "react-dom"] },
});
const assets = resolve("dist/assets");
const select = (ext) =>
  readdirSync(assets)
    .filter((f) => f.endsWith(ext))
    .map((f) => readFileSync(resolve(assets, f), "utf8"))
    .join("");
const css = select(".css");
const js = select(".js");
const result = {
  mode,
  vite: version,
  stylexLayout: css.includes("76rem") && css.includes("36%"),
  tailwind: css.includes(".min-w-"),
  localized: js.includes("三份资料都已核对") && !js.includes("@lingui/core/macro"),
  reactPart: js.includes("assistant-ui") && js.includes("summary-v1"),
};
writeFileSync("../" + mode + ".json", JSON.stringify(result, null, 2) + "\n");
console.log(result);
assert(result.tailwind && result.localized && result.reactPart);
assert.equal(result.stylexLayout, mode !== "disabled");
