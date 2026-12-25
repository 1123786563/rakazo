#!/bin/bash
# Use two fresh installs for each candidate. Never change the host application dependencies.
set -eu
root=$(git rev-parse --show-toplevel)
lab="$root/docs/super-agent/07-experiments"
scratch="$root/.tmp/sa-audit/phase2/patch"
mkdir -p "$scratch"
dest=$(mktemp -d "$scratch/round.XXXXXXXX")
echo "$dest"
export npm_config_registry=https://registry.npmjs.org/
case "$1" in
  ag)
    for suffix in one two; do
      here="$dest/$suffix"
      mkdir -p "$here"
      cp "$lab/transport/"*.jsx "$lab/transport/"*.mjs "$lab/transport/package.json" "$lab/transport/package-lock.json" "$here/"
      (
       cd "$here"
       npm install --prefix . --save-exact --no-audit --no-fund --ignore-scripts --prefer-online --registry=https://registry.npmjs.org/ @ag-ui/core@1.0.8 @ag-ui/client@1.0.8 @ag-ui/encoder@1.0.8 > npm.log 2>&1
       HOME="$here" TMPDIR="$here" node run.mjs > run.log 2>&1
      )
      cmp "$here/out/trace.jsonl" "$lab/transport/trace.jsonl"
      echo "$suffix 24 cases"
    done
    cmp "$dest/one/out/trace.jsonl" "$dest/two/out/trace.jsonl"
    ;;
  layout)
    sed -e 's/--prefer-offline --save-exact/--prefer-online --save-exact/' -e 's/@ag-ui\/core@1.0.7/@astryxdesign\/core@0.7.35 @astryxdesign\/theme-neutral@0.7.35 @astryxdesign\/cli@0.7.35 @ag-ui\/core@1.0.8/' "$lab/layout/reproduce.sh" > "$dest/reproduce.sh"
    grep -q 'core@0.7.35' "$dest/reproduce.sh"
    for suffix in one two; do
      bash "$dest/reproduce.sh" > "$dest/$suffix.log" 2>&1
      tail -1 "$dest/$suffix.log"
    done
    node "$lab/layout/compare.mjs" "$(tail -1 "$dest/one.log")" "$(tail -1 "$dest/two.log")" > "$dest/comparison.json"
    ;;
  *) echo '请指定 ag 或 layout'; exit 1;;
esac
