#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/billing-qa.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
src=apps/api/src/billing
work=$(mktemp -d "$src/.qa-charge.XXXXXX")
trap 'rm -rf -- "$work"' EXIT
# The production file and assertions stay unchanged. Only the copy treats activation as payment.
node --input-type=module - "$src" "$work" <<'NODE'
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [, , src, dest] = process.argv;
const read = file => readFileSync(join(src,file), "utf8");
const text = read("trial-outcome.ts");
const gate = 'if (live.paidAt) return "paid";';
assert.equal(text.split(gate).length, 2);
writeFileSync(join(dest,"trial-outcome.ts"), text.replace(gate, 'if (live.paidAt || live.status === "active") return "paid";'));
writeFileSync(join(dest,"billing.test.ts"), read("billing.test.ts")
  .replace('"../rpc-errors.js"', '"../../rpc-errors.js"')
  .replace('"./billing.js"', '"../billing.js"'));
NODE
runner=(env -i "PATH=$PATH" "HOME=$HOME" CI=1 NODE_ENV=test RAKAZO_ENV_FILE=none pnpm exec vitest run
  --no-file-parallelism --reporter=default --reporter=json)
if "${runner[@]}" "--outputFile.json=$out/fault.json" "$work/billing.test.ts" > "$out/fault.log" 2>&1; then
  echo "The test missed the false payment." >&2
  exit 1
fi
"${runner[@]}" "--outputFile.json=$out/restored.json" "$src/billing.test.ts" 2>&1 | tee "$out/restored.log"
node --input-type=module - "$out" <<'NODE'
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const report = type => JSON.parse(readFileSync(process.argv[2] + "/" + type + ".json","utf8"));
const bad = report("fault");
const good = report("restored");
const cases = r => r.testResults.flatMap(s => s.assertionResults);
const failed = cases(bad).filter(c => c.status === "failed");
assert.equal(failed.length,1);
assert.match(failed[0].title, /waits for the first charge/);
assert.match(failed[0].failureMessages.join("\n"), /expected 'paid' to be null/);
assert.deepEqual(cases(bad).map(t=>t.fullName),cases(good).map(t=>t.fullName));
assert.ok(good.success && good.numPassedTests === good.numTotalTests);
assert.equal(bad.numPassedTests+1,good.numPassedTests);
console.log("Activation alone failed the expected payment assertion. Restored suite passed:",good.numPassedTests);
NODE
