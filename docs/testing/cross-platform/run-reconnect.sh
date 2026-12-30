#!/usr/bin/env bash
# Interactive cross-client check. The server accepts only loopback connections.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/relay-qa.XXXXXX")
echo "Results in $out"
git rev-parse HEAD >"$out/head.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1)
runner+=(RAYON_NUM_THREADS=2 GOMAXPROCS=2)
"${runner[@]}" pnpm --filter @rakazo/desktop build > "$out/desktop-build.log" 2>&1
"${runner[@]}" VITE_DEFAULT_UI_LOCALE=en pnpm --filter @rakazo/web run build --outDir "$out/dist" > "$out/web-build.log" 2>&1
test -s "$out/dist/index.html"
"${runner[@]}" NODE_ENV=test node --import tsx apps/web/e2e/interop/reconnect.mjs "$out" 2>&1 | tee "$out/stack.log"
