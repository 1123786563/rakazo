#!/bin/bash
set -euo pipefail
lab=docs/super-agent/07-experiments
mode=${1:-replay}
case "$mode" in live|replay|policy) ;; *) echo 'usage: bash run.sh [replay|live|policy]' >&2; exit 2;; esac
bridge=${BRIDGE:-"$PWD/.tmp/sa-audit/bridge"}
weights=${WEIGHTS:-"$PWD/.tmp/sa-audit/open/Qwen3-4B-Instruct-2507-4bit"}
cmp "$lab/bridge/package-lock.json" "$bridge/package-lock.json"
mkdir -p "$PWD/.tmp/sa-audit/personal-agent"
out=$(mktemp -d "$PWD/.tmp/sa-audit/personal-agent/run.XXXXXXXX")
echo "scratch $out" >&2
ln -s "$(cd "$bridge" && pwd)/node_modules" "$out/node_modules"
cp "$lab/alternatives/"*.mjs "$lab/alternatives/"*.ts "$lab/alternatives/infer.py" "$out/"
cp "$lab/alternatives/evidence/recording.json" "$lab/personal-agent/"*.mjs "$out/"
probe() {
  env -i HOME="$out" TMPDIR="$out" NODE_COMPILE_CACHE="$out/compile" PATH="$PATH" LANG=en_US.UTF-8 \
    HF_HUB_OFFLINE=1 MASTRA_TELEMETRY_DISABLED=1 NO_COLOR=1 \
    node --permission --allow-fs-read='*' --allow-fs-write="$out" --allow-worker \
      --allow-addons --allow-child-process --import tsx "$out/$1" "${@:2}"
}
if test "$mode" = policy; then
  probe policy.mjs
else
  probe paired.mjs "$mode" "$weights" "${2:-1}"
fi
