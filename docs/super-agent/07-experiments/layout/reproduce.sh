#!/bin/bash
# Run from the repository root. All generated files and profiles live in one fresh directory.
set -euo pipefail
root=$(git rev-parse --show-toplevel)
lab="$root/docs/super-agent/07-experiments"
src="$lab/layout"
base="$root/.tmp/sa-audit/phase2/layout"
mkdir -p "$base"
run=$(mktemp -d "$base/run.XXXXXXXX")
echo "$run"
mkdir -p "$run"/{web/node_modules,records,tmp,deps,mobile}
export CI=1 EXPO_NO_DOTENV=1 EXPO_OFFLINE=1 EXPO_NO_TELEMETRY=1 TMPDIR="$run/tmp"
electron=$(cd "$root" && node -p 'require("./apps/desktop/node_modules/electron")')
test -x "$electron"
node "$src/tokens.mjs" --check
cp "$src"/e2e/{main.tsx,workspace.tsx} "$run/web/"
cp "$src"/{index.html,layers.css,prepare.mjs,build.mjs,cascade.mjs,replay.mjs,negative.mjs} "$run/web/"
cp "$src/catalog.mjs" "$run/web/lingui.config.mjs"
cp "$lab/../04-platforms/design-tokens.json" "$run/web/"
cp "$lab/surfaces"/{fixture.mjs,state.mjs,shell.cjs,sources.json} "$run/web/"
cp "$lab/fusion"/{summary.tsx,tailwind.css} "$run/web/"
cp "$lab/surfaces/native/"* "$run/mobile/"
cp "$lab/surfaces/state.mjs" "$run/mobile/"
cp "$lab/surfaces/package.json" "$run/deps/"
cd "$run/deps"
npm install --prefix . --ignore-scripts --no-audit --no-fund --prefer-offline --save-exact \
  @ag-ui/core@1.0.7 @assistant-ui/react@0.16.0 @assistant-ui/core@0.3.46 zod@4.3.6 > ../npm.log 2>&1
cd "$run/mobile"
npm install --prefix . --ignore-scripts --no-audit --no-fund --prefer-offline > ../npm-native.log 2>&1
node_modules/.bin/jest --runInBand --config=jest.config.cjs dom.probe.js --json --outputFile=../native.json > ../native.log 2>&1
cd "$run/web"
echo '{"private":true,"type":"module"}' > package.json
for item in @lingui @rolldown @tailwindcss @vitejs @babel tailwindcss vite react react-dom @rakazo lucide-react @types; do
  ln -s "$root/apps/web/node_modules/$item" "node_modules/$item"
done
for item in @astryxdesign @stylexjs playwright @ag-ui @assistant-ui; do
  ln -s "$run/deps/node_modules/$item" "node_modules/$item"
done
ln -s "$root/apps/web/src/styles.css" host.css
node prepare.mjs
"$root/node_modules/.bin/lingui" extract --config lingui.config.mjs --workers 1 --clean > ../extract.log
"$root/node_modules/.bin/lingui" compile --config lingui.config.mjs --workers 1 --strict --namespace es --typescript
"$root/node_modules/.bin/tsc" --noEmit --ignoreConfig --module preserve --moduleResolution bundler --allowJs \
  --resolveJsonModule --skipLibCheck --jsx react-jsx --target es2023 --strict --types react,react-dom,vite/client,node \
  main.tsx workspace.tsx summary.tsx
node build.mjs disabled > ../disabled.log 2>&1
node negative.mjs
mv dist ../disabled
node build.mjs first > ../first.log 2>&1
# Inspect source and compiled assets, not an empty source directory.
cp "$src"/e2e/{workspace.tsx,main.tsx} ../deps/
(cd ../deps && node_modules/.bin/astryx doctor --built ../web/dist > ../doctor-built.log 2>&1 && node_modules/.bin/astryx doctor --built ../web > ../doctor-source.log 2>&1)
node replay.mjs ../records "$electron"
node "$src/evidence.mjs" "$run"
echo "$run/records"
