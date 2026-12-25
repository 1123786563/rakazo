#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
base="$PWD/docs/super-agent/07-experiments/pi-durable"
mkdir -p .tmp
lab="$(mktemp -d "$PWD/.tmp/pi-durable.XXXXXXXX")"
out="$lab/results"
mkdir -p "$lab"/{src,home,npm} "$out"
printf '本轮隔离目录 %s\n' "$lab"
case "${1:-all}" in all|pi|pg) ;; *) exit 2;; esac
if [[ "${1:-all}" != pg ]]; then
  cp "$base/deps.json" "$lab/npm/package.json"
  cp "$base/deps-lock.json" "$lab/npm/package-lock.json"
  (cd "$lab/npm" && npm ci --ignore-scripts --prefer-offline --no-fund --no-audit)
  curl -fsSL --retry 2 --max-time 150 https://codeload.github.com/earendil-works/pi/tar.gz/refs/tags/v1.11.0 -o "$lab/pi.tgz"
  (
    cd "$lab"
    printf '%s  pi.tgz\n' 07f66fd63c6beeb0a47fcec056b04a7bc925784fd7dbb1e816703f24795246fb | shasum -a 256 -c -
    tar -xzf pi.tgz -C src --strip-components=1 pi-1.11.0/{LICENSE,vitest.base.ts,vitest.shared-setup.ts,vitest.support-hooks.ts} \
      pi-1.11.0/packages/{durable,codemode,telemetry,schema,chord/src,chord/package.json}
    # Source conditions for upstream test workers. Probes use ordinary npm imports.
    ln -s npm/node_modules node_modules
    mkdir -p src/node_modules/@earendil-works
    ln -s "$lab/src/packages/chord" src/node_modules/@earendil-works/chord
    for name in codemode schema telemetry; do
      ln -s "$lab/src/packages/$name/src" "npm/node_modules/@earendil-works/pi-$name/src"
    done
    cd src/packages/durable
    env -i PATH="$PATH" TZ=UTC HOME="$lab/home" PI_OFFLINE=1 "$lab/npm/node_modules/.bin/vitest" run \
      --maxWorkers=1 --no-file-parallelism --reporter=json --outputFile="$lab/upstream.json" \
      test/codemode-park{,-deadline,-kill,-restart}.test.ts \
      test/harness-{cancellation-barrier,generation-recovery,nested-tools-restart,ownership,restart-failure,signals,sleep,storage-failure,submissions,tasks-recovery,tools-recovery}.test.ts
  )
  node "$base/upstream.mjs" "$lab" "$out"
  cp "$base"/{writers,sink,handoff,policies,hook}.mjs "$lab/npm/"
  node "$base/pi.mjs" "$out" "$lab/npm"
  node "$lab/npm/writers.mjs" "$out"
  node "$lab/npm/handoff.mjs" "$out"
  node "$lab/npm/hook.mjs" "$out"
fi
if [[ "${1:-all}" != pi ]]; then
  for suite in quick paired twice wall; do
    bash "$base/postgres.sh" "$out" "$suite"
  done
fi
node "$base/check.mjs" "$out" "${1:-all}"
