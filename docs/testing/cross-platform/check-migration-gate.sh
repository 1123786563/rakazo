#!/usr/bin/env bash
# The test topology must not start its API if the one-shot migration failed.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/migration-gate.XXXXXX")
printf 'Results in %s\n' "$out"
project=rakazo-qa-gate-$(node -p 'require("node:crypto").randomBytes(6).toString("hex")')
git rev-parse HEAD > "$out/head.txt"
cat > "$out/fault.yml" <<'YAML'
services:
  migrate:
    command: ["sh", "-c", "exit 29"]
YAML

runner=(env -i "PATH=$PATH" "HOME=$HOME" COMPOSE_DISABLE_ENV_FILE=1 TOPOLOGY_API_PORT=0)
runner+=("TOPOLOGY_APP_IMAGE=${TOPOLOGY_APP_IMAGE:-rakazo/app:topology}")
runner+=("TOPOLOGY_COMPUTER_IMAGE=${TOPOLOGY_COMPUTER_IMAGE:-rakazo/computer:topology}")
compose=("${runner[@]}" docker compose -p "$project" -f infra/compose/docker-compose.topology.yml -f "$out/fault.yml")
cleanup() {
  "${compose[@]}" down --volumes --remove-orphans >> "$out/compose.log" 2>&1
}
"${compose[@]}" config -q
trap cleanup EXIT
if "${compose[@]}" up --no-build --pull never -d api > "$out/compose.log" 2>&1; then
  echo "Unexpected start with a failed migration" >&2
  exit 1
fi
state() {
  "${runner[@]}" docker inspect --format '{{.State.Status}} {{.State.ExitCode}} {{.State.StartedAt}}' "$project-$1-1"
}
migration=$(state migrate)
api=$(state api)
printf 'migrate %s\napi %s\n' "$migration" "$api" | tee "$out/states.txt"
[[ $migration == 'exited 29 '* && $api == 'created 0 0001-'* ]]
cleanup
trap - EXIT
for kind in container network volume; do
  args=(ls -q --filter "label=com.docker.compose.project=$project")
  if [[ $kind == container ]]; then args+=(-a); fi
  remaining=$("${runner[@]}" docker "$kind" "${args[@]}")
  [[ -z $remaining ]]
done
echo "Migration failed as expected. API never started. Test resources removed."
