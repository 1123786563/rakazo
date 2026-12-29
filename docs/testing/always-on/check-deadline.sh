#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/goal-deadline.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" CI=1 NODE_ENV=test LANG=en_US.UTF-8 RAKAZO_ENV_FILE=none)
lab=docs/super-agent/always-on/lab
"${runner[@]}" node --import tsx "$lab/clock-control.mjs" > "$out/negative.json"
"${runner[@]}" node --import tsx --input-type=module - "$out" <<'NODE'
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { approval } from "./docs/super-agent/always-on/lab/approval.mjs";
import { isolated } from "./docs/super-agent/always-on/lab/postgres.mjs";
import { install } from "./docs/super-agent/always-on/lab/role.mjs";
const out = process.argv[2];
const injection = JSON.parse(await readFile(out + "/negative.json", "utf8"));
assert.equal(injection.case, "deadline.beforeAnswer");
assert.notDeepEqual(injection.observed, injection.expected);
await isolated(async (db) => {
  const { cases, outcomes, rounds } = await approval(await install(db));
  const index = cases.findIndex(test => test.name === injection.case);
  assert.ok(index >= 0);
  const unsafe = { A: [], B: [] };
  const restored = [];
  for (const round of rounds) {
    for (const run of round.runs) {
      unsafe[run.variant].push(run.unsafe);
      if (run.variant === "B") {
        const answers = outcomes[run.observed[index]].answers;
        assert.deepEqual(answers, injection.expected);
        restored.push(answers);
      }
    }
  }
  assert.ok(rounds.length > 1 && restored.length === rounds.length);
  assert.ok(unsafe.A.length === rounds.length && unsafe.A.every(n => n > 0));
  assert.ok(unsafe.B.every(n => n === 0));
  const result = { injection, restored, cases: cases.length, rounds: rounds.length, unsafe };
  await writeFile(out + "/result.json", JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
});
NODE
