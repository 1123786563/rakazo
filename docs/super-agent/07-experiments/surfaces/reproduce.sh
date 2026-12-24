#!/bin/sh
# Run only the local experimental applications in a fresh directory.
set -eu
project=$(git rev-parse --show-toplevel)
source_dir="$project/docs/super-agent/07-experiments/surfaces"
mkdir -p "$project/.tmp/sa-audit/ui"
work=$(mktemp -d "$project/.tmp/sa-audit/ui/replay.XXXXXX")
mkdir -p "$work/probe" "$work/mobile" "$work/source" "$work/records"
cp "$source_dir"/*.mjs "$source_dir"/shell.cjs "$source_dir"/package.json "$source_dir"/main.tsx \
  "$source_dir"/index.html "$source_dir"/sources.json "$work/probe/"
cp "$source_dir"/native/* "$work/mobile/"
cp "$source_dir/state.mjs" "$work/mobile/"
cp "$source_dir/main.tsx" "$work/source/"
export EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 EXPO_OFFLINE=1 CI=1
export ELECTRON_BIN="${ELECTRON_BIN:-$(cd "$project" && node -p 'require("./apps/desktop/node_modules/electron")')}"
test -x "$ELECTRON_BIN"
echo "$work"
cd "$work/probe"
npm install --ignore-scripts --no-audit --no-fund --prefer-offline --maxsockets=3
npm run build
npm run inspect
node_modules/.bin/astryx doctor --built ../source
node probe-theme.mjs > ../records/electron-theme.jsonl
node replay.mjs ../records
cd "$work/mobile"
npm install --ignore-scripts --no-audit --no-fund --prefer-offline --maxsockets=3
node_modules/.bin/expo export --platform ios --platform android --max-workers 1 --output-dir native-export
node_modules/.bin/expo export:embed --platform ios --entry-file dom-control.js --dev false \
  --max-workers 1 --bundle-output dom-control.bundle --assets-dest dom-assets
node_modules/.bin/jest --runInBand --config=jest.config.cjs dom.probe.js
cd "$work/probe"
node native-run.mjs ../records/native.json
echo "$work/records"
