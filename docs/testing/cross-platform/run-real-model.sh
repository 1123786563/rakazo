#!/usr/bin/env bash
# Opt-in only. The real model must already be serving Chat Completions on loopback.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
if [[ $# != 2 || ! $1 =~ ^http://127[.]0[.]0[.]1:[0-9]+/v1$ || -z $2 ]]; then
  echo "Usage: $0 http://127.0.0.1:PORT/v1 MODEL_ID" >&2
  exit 2
fi
command -v pnpm >/dev/null
docker info >/dev/null
curl -fsS --max-time 10 "$1/models" -o /dev/null
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/real-agent.XXXXXX")
echo "Results in $out"
git rev-parse HEAD > "$out/head.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1)
runner+=(RAYON_NUM_THREADS=2 GOMAXPROCS=2)
"${runner[@]}" pnpm --filter @rakazo/desktop build > "$out/desktop-build.log" 2>&1
"${runner[@]}" VITE_DEFAULT_UI_LOCALE=en pnpm --filter @rakazo/web run build --outDir "$out/dist" > "$out/web-build.log" 2>&1
test -s "$out/dist/index.html"
"${runner[@]}" NODE_ENV=test node --import tsx apps/web/e2e/interop/real-model.mjs "$out" "$@" 2>&1 | tee "$out/stack.log"
