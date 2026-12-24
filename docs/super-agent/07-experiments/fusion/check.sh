#!/bin/bash
set -euo pipefail
root=$(git rev-parse --show-toplevel)
lab="$root/docs/super-agent/07-experiments"
base="$root/.tmp/sa-audit"
ui=${1:-"$base/ui/probe"}
bridge=${2:-"$base/bridge"}
web="$root/apps/web/node_modules"
work=$(mktemp -d "$base/fusion.XXXXXXXX")
echo "$work"
mkdir -p "$work/site/node_modules"
cp "$lab/surfaces"/{main.tsx,index.html,shell.cjs,state.mjs,sources.json,fixture.mjs,replay.mjs,package.json} "$work/site/"
cp "$lab/fusion"/{summary.tsx,tailwind.css,build.mjs} "$work/site/"
export ELECTRON_BIN="${ELECTRON_BIN:-$(node -p 'require("./apps/desktop/node_modules/electron")')}"
cd "$work/site"
for item in @lingui @rolldown @tailwindcss @vitejs @babel tailwindcss vite react react-dom; do
  ln -s "$web/$item" "node_modules/$item"
done
for item in @astryxdesign @stylexjs playwright; do
  ln -s "$ui/node_modules/$item" "node_modules/$item"
done
ln -s "$bridge/node_modules/@ag-ui" node_modules/@ag-ui
mkdir -p node_modules/@assistant-ui
ln -s "$bridge/node_modules/assistant-ui-react-next" node_modules/@assistant-ui/react
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const entry = readFileSync("main.tsx","utf8");
const patched = entry.replace(/<Text>\s*三份资料都已核对。[^<]+<\/Text>/,"<Summary/>");
if(entry===patched)throw new Error("source changed");
writeFileSync("main.tsx", 'import { Summary } from "./summary";\n'+patched);
const probe=readFileSync("replay.mjs","utf8");
const stable=probe.replace('await btn(page, "允许保存").waitFor();','await btn(page, "允许保存").waitFor();\n  assert.equal(await page.locator("[data-origin=assistant-ui]").count(),1);');
if(stable===probe)throw new Error("probe changed");
writeFileSync("replay.mjs",stable);
JS
for mode in first last disabled; do
  node build.mjs "$mode"
  if [ "$mode" != disabled ]; then
    node replay.mjs "../$mode"
  fi
done
