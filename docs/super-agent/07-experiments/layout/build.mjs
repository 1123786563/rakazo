import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { lingui } from "@lingui/vite-plugin";
import babel from "@rolldown/plugin-babel";
import stylex from "@stylexjs/unplugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { build, version } from "vite";

const mode = process.argv[2] ?? "first";
assert(["first", "last", "disabled"].includes(mode));
assert.equal(version, "8.4.4");
const plugins = [
  react(),
  babel({ plugins: ["@lingui/babel-plugin-lingui-macro"] }),
  lingui(),
  tailwindcss(),
];
if (mode === "first") plugins.unshift(stylex.vite());
if (mode === "last") plugins.push(stylex.vite());
const result = await build({
  base: "./",
  mode: "production",
  configFile: false,
  envDir: false,
  publicDir: false,
  plugins,
  resolve: { dedupe: ["react", "react-dom"] },
});
const modules = Object.values(result.output).flatMap((chunk) => Object.keys(chunk.modules ?? {}));
const packages = [
  "/ui-web/src/components/ui/button.tsx",
  "/ui-web/src/components/ui/input.tsx",
  "/ui-tokens/src/index.ts",
  "/@astryxdesign/core/",
  "/@assistant-ui/react/",
  "/@ag-ui/core/",
];
const sources = Object.fromEntries(
  packages.map((name) => [name, modules.filter((path) => path.includes(name)).length]),
);
for (const count of Object.values(sources)) assert(count > 0, JSON.stringify(sources));
const files = readdirSync("dist/assets").sort();
const assets = files.map((file) => {
  const data = readFileSync(`dist/assets/${file}`);
  return {
    file,
    bytes: statSync(`dist/assets/${file}`).size,
    gzip: gzipSync(data).length,
    sha256: createHash("sha256").update(data).digest("hex"),
  };
});
const all = (ext) =>
  files
    .filter((file) => file.endsWith(ext))
    .map((file) => readFileSync(`dist/assets/${file}`, "utf8"))
    .join("");
const js = all(".js");
const css = all(".css");
const checks = {
  extracted: css.includes("100dvh") && css.includes("37.75rem"),
  translated: js.includes("三份资料都已核对") && !js.includes("@lingui/core/macro"),
  summary: js.includes("summary-v1"),
  host: css.includes("--sidebar-accent") && css.includes(".text-body"),
};
assert.equal(checks.extracted, mode !== "disabled");
assert(checks.translated && checks.summary && checks.host);
writeFileSync(
  `../records/${mode}.json`,
  `${JSON.stringify({ mode, vite: version, checks, sources, assets }, null, 2)}\n`,
);
