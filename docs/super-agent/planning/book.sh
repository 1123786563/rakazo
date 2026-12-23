set -eu
cd "$(dirname "$0")"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
runtime="${RUNTIME:-$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node}"
ln -s "$runtime/node_modules" "$tmp/node_modules"
cp workbook.mjs "$tmp"
"$runtime/bin/node" "$tmp/workbook.mjs"
rm -f project-plan.xlsx.inspect.ndjson
