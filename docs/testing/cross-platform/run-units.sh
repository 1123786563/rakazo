#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

case ${1:-} in
  frontend)
    areas=(apps/web/ apps/mobile/ apps/desktop/ packages/ui-web/ packages/chat-ui/ packages/i18n/ packages/ui-tokens/) ;;
  backend)
    areas=(apps/api/ apps/worker/ packages/adapters/ packages/db/ packages/auth/) ;;
  shared)
    areas=(packages/core/ packages/testkit/ packages/contracts/ packages/logging/ packages/page-kit/ packages/memory/ packages/adapter-kit/ apps/cli/ infra/ .agents/skills/) ;;
  *)
    echo "Usage: $0 frontend|backend|shared" >&2
    exit 2 ;;
esac

mkdir -p .tmp
umask 077
out=$(mktemp -d "$PWD/.tmp/units-$1.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
node --version > "$out/node.txt"
# compose-service runs the project's Debian version checks even on a Mac with CI=1.
if [[ $1 == shared ]] && ! command -v dpkg >/dev/null; then
  image=node:24-bookworm-slim
  docker image inspect --format '{{.Id}}' "$image" > "$out/debian-image.txt"
  container=$(docker run -d --rm --network none --read-only --cap-drop ALL "$image" tail -f /dev/null)
  trap 'docker rm -f "$container" >/dev/null' EXIT
  mkdir "$out/bin"
  printf '#!/bin/sh\nexec docker exec %s dpkg "$@"\n' "$container" > "$out/bin/dpkg"
  chmod 700 "$out/bin/dpkg"
  PATH="$out/bin:$PATH"
  dpkg --version > "$out/dpkg.txt"
fi
(
  # The workspace fixtures verify exact POSIX modes. Keep the reports under the private parent.
  umask 022
  env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test \
    pnpm exec vitest run --project isolated --project shared --maxWorkers="${QA_WORKERS:-2}" \
    --reporter=default --reporter=json "--outputFile.json=$out/report.json" "${areas[@]}"
) 2>&1 | tee "$out/vitest.log"
