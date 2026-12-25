#!/usr/bin/env bash
# Run from the repository root. Install only in a new scratch directory.
set -euo pipefail
a=docs/super-agent/07-experiments/a2ui
host="$a/../surfaces/native"
mkdir -p .tmp
scratch="$(mktemp -d "$PWD/.tmp/a2ui-probe.XXXXXXXX")"
printf 'A2UI outputs %s\n' "$scratch"
mkdir -p "$scratch/lab" "$scratch/mobile" "$scratch/screen"
cp "$a/package.json" "$a/package-lock.json" "$scratch/lab/"
cp "$host/package.json" "$host/jest.config.cjs" "$host/app.json" "$host/node-fetch.cjs" "$scratch/mobile/"
cp "$a/native-lock.json" "$scratch/mobile/package-lock.json"
cp "$a/native.probe.js" "$scratch/mobile/host.probe.js"
cp "$a/profile.mjs" "$scratch/mobile/"
for project in lab mobile; do
  (cd "$scratch/$project" && npm ci --ignore-scripts --no-audit --no-fund --prefer-offline)
done
node --import tsx "$a/model.mjs" > "$scratch/replay.json"
node --import tsx "$a/compat.mjs" > "$scratch/compat.json"
cmp "$scratch/compat.json" "$a/evidence/compat.json"
node --import tsx "$a/integration.mjs" "$scratch/lab" "$scratch/mobile" > "$scratch/results.json"
node --import tsx "$a/browser.mjs" "$scratch/lab" "$scratch/screen" > "$scratch/screens.json"
node --import tsx "$a/browser.mjs" "$scratch/lab" "$scratch/screen" --electron > "$scratch/electron.json"
(cd "$scratch/mobile" && node_modules/.bin/jest --runInBand --no-cache --runTestsByPath host.probe.js) 2>&1 | tee "$scratch/native.txt"
node --import tsx "$a/check.mjs" "$scratch"
