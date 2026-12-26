#!/bin/bash
set -euo pipefail
p=docs/super-agent/07-experiments
where="${1:-.tmp/sa-audit/bridge}"
test -d "$where/node_modules"
mkdir -p .tmp/sa-audit
probe="$(mktemp -d "$PWD/.tmp/sa-audit/live.XXXXXXXX")"
ln -s "$(cd "$where" && pwd)/node_modules" "$probe/node_modules"
cp "$p/bridge/"*.mjs "$probe/"
cp "$p/live/"*.mjs "$probe/"
node "$p/postgres/shared.mjs" A node --import tsx "$probe/start.mjs"
