#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
out="${1:?use a fresh output directory inside .tmp}"
case "${2:-}" in wall|quick|paired|twice) suite="$2";; *) exit 2;; esac
mkdir -p "$out"
out="$(cd "$out" && pwd -P)"
[[ "$out" = "$PWD"/.tmp/* && ! -e "$out/$suite.json" ]]
guard="$(mktemp -d "$out/db-guard.XXXXXXXX")"
trap 'rm -f "$guard/docker"; rmdir "$guard"' EXIT
# Allow calls made by the disposable database helper only on a running instance.
real="$(command -v docker)"
cat >"$guard/docker" <<'SH'
#!/bin/sh
case "$1" in container|inspect|exec) exec "$DOCKER_CLI" "$@";; *) echo "SQL lab will not change a container" >&2; exit 2;; esac
SH
chmod 700 "$guard/docker"
base=docs/super-agent
env -i PATH="$guard:$PATH" DOCKER_CLI="$real" TZ=UTC HOME="$HOME" RAKAZO_ENV_FILE=none \
 node "$base/always-on/plan/agents/pg.mjs" durability-probe run node --conditions=rakazo-lab --import tsx \
 "$base/07-experiments/pi-durable/rakazo.mjs" "$suite" "$out"
