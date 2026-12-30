#!/usr/bin/env bash
# Uses the dedicated simulator build from build-ios-isolated.sh --catalog.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
: "${INTEROP_IOS:?Set the dedicated simulator UDID}"
[[ $INTEROP_IOS =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || exit 2
export PATH="$HOME/.maestro/bin:$PATH"
command -v pnpm >/dev/null
command -v maestro >/dev/null
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/ios-screens.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
node --version > "$out/node.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test)
runner+=(RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1 MAESTRO_CLI_NO_ANALYTICS=1)
runner+=("SIM_UDID=$INTEROP_IOS" "IOS_SCREENSHOT_OUT=$out/report")
runner+=("JAVA_TOOL_OPTIONS=-Xmx768m -XX:ActiveProcessorCount=3")
if [[ -n ${JAVA_HOME:-} ]]; then runner+=("JAVA_HOME=$JAVA_HOME"); fi
status=0
"${runner[@]}" node --import tsx --input-type=module - "$@" <<'NODE' 2>&1 | tee "$out/run.log" || status=$?
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { verifyScreenshots } from "./packages/testkit/src/screenshots/verify-maestro.ts";
import { startPostgres, disposableDatabaseEnv } from "./packages/testkit/src/cli/postgres.ts";
import { runProcess } from "./packages/testkit/src/cli/process.ts";
const sections = process.argv.slice(2);
assert.ok(sections.every(id => /^[a-z0-9-]+$/.test(id) && !id.startsWith("-")));
const catalog = JSON.parse(await readFile("apps/mobile/e2e/ios-screenshots/catalog.json", "utf8"));
const requested = sections.length ? sections : catalog.map(item => item.id);
assert.ok(requested.every(id => catalog.some(item => item.id === id)));
const db = await startPostgres();
try {
  const url = db.getConnectionUri();
  assert.ok(["localhost", "127.0.0.1"].includes(new URL(url).hostname));
  await runProcess(process.execPath, ["--import", "tsx",
    "packages/testkit/src/screenshots/ios-app-screenshots.ts", "--isolated-release",
    ...sections.flatMap(id => ["--section", id])], {
    ...process.env,
    ...disposableDatabaseEnv(url),
  });
  const root = process.env.IOS_SCREENSHOT_OUT;
  const results = JSON.parse(await readFile(root + "/manifest.json", "utf8"));
  assert.deepEqual(results.map(item => item.id).sort(), [...requested].sort());
  for (const item of results) {
    assert.ok(item.ok && item.count > 0 && item.count === item.screenshots.length, item.id);
    const shots = await verifyScreenshots(`${root}/.maestro/${item.id}/debug`, `${root}/${item.id}`);
    assert.deepEqual(item.screenshots, shots, item.id);
  }
} finally {
  await db.stop();
}
NODE
if [[ $# -eq 0 || " $* " == *" auth "* ]]; then
  "${runner[@]}" node docs/testing/cross-platform/verify-ios-auth.mjs "$out"
fi
exit "$status"
