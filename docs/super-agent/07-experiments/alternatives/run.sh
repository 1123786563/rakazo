#!/bin/bash
set -euo pipefail
p=docs/super-agent/07-experiments
base="$PWD/.tmp/sa-audit/phase2/alternatives"
bridge=${BRIDGE:-"$PWD/.tmp/sa-audit/bridge"}
weights=${WEIGHTS:-"$PWD/.tmp/sa-audit/open/Qwen3-4B-Instruct-2507-4bit"}
mode=${1:-replay}
mkdir -p "$base"
out=$(mktemp -d "$base/run.XXXXXXXX")
echo "evidence $out"
test -d "$bridge/node_modules/@mastra/core"
cmp "$p/bridge/package-lock.json" "$bridge/package-lock.json"
ln -s "$(cd "$bridge" && pwd)/node_modules" "$out/node_modules"
cp "$p/alternatives/"*.mjs "$p/alternatives/"*.ts "$p/alternatives/infer.py" "$out/"
cp "$p/bridge/mastra.mjs" "$p/bridge/rakazo.mjs" "$out/"
probe() {
  env -i HOME="$out" TMPDIR="$out" NODE_COMPILE_CACHE="$out/compile" PATH="$PATH" LANG=en_US.UTF-8 \
    HF_HUB_OFFLINE=1 MASTRA_TELEMETRY_DISABLED=1 NO_COLOR=1 \
    node --permission --allow-fs-read='*' --allow-fs-write="$out" \
    --allow-worker --allow-addons --allow-child-process --import tsx "$out/$1" "${@:2}"
}
case "$mode" in
  live)
    for batch in 1 2; do probe benchmark.mjs live "$batch" "$weights"; done
    cmp "$out/live1-recording.json" "$out/live2-recording.json"
    cp "$out/live1-recording.json" "$out/recording.json"
    ;;
  replay|faults)
    cp "$p/alternatives/evidence/recording.json" "$out/"
    ;;
  *) echo "usage: bash run.sh [live|replay|faults]" >&2; exit 2 ;;
esac
if test "$mode" != faults; then
  for batch in 1 2; do probe benchmark.mjs replay "$batch"; done
fi
for batch in 1 2; do probe faults.mjs "$batch"; done
node "$p/alternatives/check.mjs" "$out" "$mode" > "$out/summary.json"
echo "PASS $mode $out/summary.json"
