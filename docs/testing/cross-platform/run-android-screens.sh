#!/usr/bin/env bash
# The repository screenshot flows clear app data. Target a dedicated emulator only.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
serial=${INTEROP_ANDROID:-}
if [[ ! $serial =~ ^emulator-[0-9]+$ ]]; then
  echo "Set INTEROP_ANDROID to the dedicated screenshot emulator's serial." >&2
  exit 2
fi
sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
export PATH="$HOME/.maestro/bin:$sdk/platform-tools:$PATH"
command -v pnpm >/dev/null
command -v maestro >/dev/null
command -v adb >/dev/null
for dir in .tmp/mobile-screenshots-data test-report/mobile-screenshots; do
  if [[ -e $dir || -L $dir ]]; then
    echo "Archive the existing $dir before starting the screenshot runner." >&2
    exit 2
  fi
done
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/android-screens.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
node --version > "$out/node.txt"
archive() {
  if [[ -d test-report/mobile-screenshots ]]; then mv test-report/mobile-screenshots "$out/report"; fi
}
trap archive EXIT
runner=(env -i "PATH=$PATH" "HOME=$HOME" CI=1 LANG=en_US.UTF-8 NODE_ENV=test)
runner+=(RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1 EXPO_PUBLIC_API_URL=http://10.0.2.2:3110)
runner+=("ANDROID_HOME=$sdk" "ANDROID_SDK_ROOT=$sdk" "ANDROID_SERIAL=$serial")
runner+=(MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_DRIVER_STARTUP_TIMEOUT=180000)
runner+=("JAVA_TOOL_OPTIONS=-Xmx768m -XX:ActiveProcessorCount=3")
if [[ -n ${JAVA_HOME:-} ]]; then runner+=("JAVA_HOME=$JAVA_HOME"); fi
"${runner[@]}" node --import tsx --input-type=module - "$@" <<'NODE' 2>&1 | tee "$out/run.log"
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { verifyScreenshots } from "./packages/testkit/src/screenshots/verify-maestro.ts";
import { startPostgres, disposableDatabaseEnv } from "./packages/testkit/src/cli/postgres.ts";
import { runProcess } from "./packages/testkit/src/cli/process.ts";
const requested = process.argv.slice(2);
assert.ok(requested.every(item => /^[a-z][a-z0-9-]+$/.test(item)));
const db = await startPostgres();
try {
  const url = db.getConnectionUri();
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  await runProcess(process.execPath, ["--import", "tsx",
    "packages/testkit/src/screenshots/mobile-screenshots.ts", ...requested], {
    ...process.env,
    ...disposableDatabaseEnv(url),
  });
  const file = "test-report/mobile-screenshots/summary.json";
  const {ok, results} = JSON.parse(await readFile(file, "utf8"));
  assert.equal(ok, true);
  assert.ok(results.length > 0 && results.every(row => row.status === "passed"));
  assert.ok(requested.every(name => results.some(row => row.flow === name)));
  for (const { flow } of results) await verifyScreenshots("test-report/mobile-screenshots/debug/" + flow);
} finally {
  await db.stop();
}
NODE
native=test-report/mobile-screenshots/debug/native-features
if [[ $(uname -s) == Darwin && -d $native ]]; then
  if command -v swift >/dev/null; then
    "${runner[@]}" swift docs/testing/cross-platform/check-pdf-preview.swift \
      "$native"/*/takeScreenshot/46-pdf-viewer.png | tee "$out/pdf-preview.txt"
  else
    echo "PDF text check unavailable. Review the viewer screenshot manually." >&2
  fi
fi
