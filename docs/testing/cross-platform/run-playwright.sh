#!/usr/bin/env bash
# Each invocation owns its test stack, traces and JSON report.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
case ${1:-} in
  pr|dev|core|pages|browser|desktop|www) mode=$1 ;;
  *) echo "Usage: $0 pr|dev|core [file-regex]|pages|browser|desktop|www" >&2; exit 2 ;;
esac
[[ $# == 1 || ($# == 2 && $mode == core && -n $2 && $2 != -* ) ]] || exit 2
workers=${QA_WORKERS:-2}
[[ $workers =~ ^[1-9][0-9]*$ ]] || exit 2
umask 077
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/playwright-$mode.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
node --version > "$out/node.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1)
runner+=("PLAYWRIGHT_JSON_OUTPUT_NAME=$out/results.json")
case $mode in
  desktop)
    "${runner[@]}" pnpm --filter @rakazo/desktop build 2>&1 | tee "$out/build.log"
    shots=apps/desktop/e2e/screenshots
    if [[ -L $shots ]]; then echo "Unexpected screenshot symlink" >&2; exit 2; fi
    if [[ -d $shots ]]; then mv "$shots" "$out/previous"; fi
    archive_desktop() {
      if [[ -d $shots ]]; then mv "$shots" "$out/screens"; fi
      if [[ -d $out/previous ]]; then mv "$out/previous" "$shots"; fi
    }
    trap archive_desktop EXIT
    mkdir -p "$shots"
    cmd=(pnpm --filter @rakazo/desktop exec playwright test --config e2e/playwright.config.ts
         "--output=$out/test-results" --reporter=list,json)
    ;;
  www)
    runner+=(WWW_PORT=4597 RAKAZO_GITHUB_API=offline ASTRO_TELEMETRY_DISABLED=1)
    cmd=(pnpm --filter @rakazo/www exec playwright test "--output=$out/test-results" --reporter=list,json)
    ;;
  *)
    for dir in apps/web/test-results playwright-report; do
      if [[ -e $dir || -L $dir ]]; then
        echo "Archive existing $dir before starting Web E2E" >&2
        exit 2
      fi
    done
    archive_web() {
      for dir in apps/web/test-results playwright-report; do
        if [[ -d $dir ]]; then mv "$dir" "$out/"; fi
      done
    }
    trap archive_web EXIT
    runner+=("API_PORT=${API_PORT:-3198}" "WEB_PORT=${WEB_PORT:-5198}")
    if [[ $mode != dev ]]; then runner+=(E2E_WEB_BUILD=1); fi
    cmd=(pnpm test:e2e)
    case $mode in
      dev|pr) runner+=(E2E_SKIP_HEAVY=1 E2E_SKIP_NIGHTLY=1 "E2E_WORKERS=$workers") ;;
      core)
        runner+=(E2E_SKIP_HEAVY=1 "E2E_WORKERS=$workers")
        if [[ $# == 2 ]]; then
          printf '%s\n' "$2" > "$out/selection.txt"
          cmd+=("--spec=$2")
        fi
        ;;
      pages) runner+=("E2E_WORKERS=$workers"); cmd+=(--spec=pages/pages.spec.ts) ;;
      browser)
        : "${RAKAZO_AGENT_BROWSER:?Use the pinned agent-browser binary}"
        [[ $RAKAZO_AGENT_BROWSER == /* && -x $RAKAZO_AGENT_BROWSER ]] || exit 2
        runner+=(E2E_WORKERS=1 "RAKAZO_AGENT_BROWSER=$RAKAZO_AGENT_BROWSER")
        cmd+=(--spec=pages/page-browser.spec.ts)
        ;;
    esac
    ;;
esac
start=$(date +%s)
if "${runner[@]}" "${cmd[@]}" 2>&1 | tee "$out/run.log"; then status=0; else status=$?; fi
echo "$status" > "$out/exit.txt"
echo "$(($(date +%s) - start))" > "$out/wall.txt"
if [[ $status != 0 ]]; then exit "$status"; fi
node --input-type=module - "$out/results.json" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const { errors, stats } = JSON.parse(readFileSync(process.argv[2], "utf8"));
console.log(JSON.stringify(stats));
assert.deepEqual(errors, []);
assert.ok(stats.expected > 0);
assert.equal(stats.unexpected, 0);
assert.equal(stats.flaky, 0);
NODE
