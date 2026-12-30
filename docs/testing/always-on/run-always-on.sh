#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
mkdir -p .tmp packages/db/.tmp
out=$(mktemp -d "$PWD/.tmp/goals-qa.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test RAKAZO_ENV_FILE=none VITEST_MAX_WORKERS=2)
previous=5e4fa8b4d3233b2572e2043949ed5d98c73fbfea
git cat-file -e "$previous:packages/db/prisma/schema.prisma"
old=$(mktemp -d "$PWD/packages/db/.tmp/a27.XXXXXXXX")
trap 'rm -rf -- "$old"' EXIT
git archive "$previous:packages/db" src prisma/schema.prisma prisma.config.ts package.json | tar -xf - -C "$old"
(
  cd "$old"
  "${runner[@]}" ../../node_modules/.bin/prisma generate
) > "$out/previous-client.log" 2>&1

# The recovery suite drops its own isolated copies. Its guard requires the repository's board DB.
restore=packages/testkit/src/goals/restore.postgres.test.ts
git ls-files apps packages | grep -Ei 'goal.*\.test\.tsx?$' > "$out/suites.txt"
units=()
postgres=()
while IFS= read -r file; do
  case "$file" in
    "$restore") continue ;;
    *.postgres.test.ts) postgres+=("--spec=$file") ;;
    *) units+=("$file") ;;
  esac
done < "$out/suites.txt"

"${runner[@]}" pnpm exec vitest run --reporter=default --reporter=json \
  "--outputFile.json=$out/unit.json" "${units[@]}" 2>&1 | tee "$out/unit.log"
"${runner[@]}" "A27_PREVIOUS=${old##*/}" "RAKAZO_BOARD_VITEST_REPORT=$out/postgres.json" \
  pnpm test:integration "${postgres[@]}" 2>&1 | tee "$out/postgres.log"
"${runner[@]}" "RAKAZO_BOARD_VITEST_REPORT=$out/restore.json" \
  node docs/super-agent/always-on/plan/agents/pg.mjs qa-local run \
  pnpm test:integration "--spec=$restore" 2>&1 | tee "$out/restore.log"

node --input-type=module - "$out" <<'NODE'
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const read = file => readFileSync(process.argv[2]+"/"+file, "utf8");
const expected = read("suites.txt").trim().split("\n");
const seen = [];
let total = 0;
for (const file of ["unit.json","postgres.json","restore.json"]) {
  const result = JSON.parse(read(file));
  assert.ok(result.success && result.numPassedTests === result.numTotalTests, file);
  for (const suite of result.testResults) {
    assert.equal(suite.status, "passed", suite.name);
    seen.push(suite.name.slice(process.cwd().length + 1));
  }
  total += result.numPassedTests;
}
assert.deepEqual(seen.sort(),expected.sort());
console.log(JSON.stringify({files:seen.length, passed:total}));
NODE
