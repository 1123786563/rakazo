#!/usr/bin/env bash
set -euo pipefail
repo=$(git rev-parse --show-toplevel)
cd "$repo"
umask 077
mkdir -p .tmp
out=$(mktemp -d "$repo/.tmp/backup-qa.XXXXXXXX")
echo "Results in $out"
git rev-parse HEAD > "$out/head.txt"
# The backup test resolves .env and output paths relative to its source.
mkdir -p "$out/infra/compose" "$out/scripts" "$out/packages/testkit/src/infra"
cp infra/compose/docker-compose.yml "$out/infra/compose/"
cp scripts/{backup,restore}.sh "$out/scripts/"
cp packages/testkit/src/infra/{compose-stack.ts,compose.backup.test.ts} "$out/packages/testkit/src/infra/"
project=rakazo-qa-$(node -p "crypto.randomUUID()")
owner=$(node -p "crypto.randomUUID()")
runner=(env -i "PATH=$PATH" "HOME=$HOME" CI=1 NODE_ENV=test LANG=en_US.UTF-8 RAKAZO_ENV_FILE=none)
runner+=("COMPOSE_PROJECT_NAME=$project" "POSTGRES_PASSWORD=$owner")
runner+=("POSTGRES_APP_PASSWORD=$(node -p 'crypto.randomUUID()')" "SCREEN_PROXY_SECRET=$(node -p 'crypto.randomUUID()')" "SANDBOX_SUPERVISOR_TOKEN=$(node -p 'crypto.randomUUID()')")
cd "$out"
printf 'export default { envDir: false }\n' > vitest.config.mjs
printf 'services:\n  postgres:\n    ports: ["127.0.0.1::5432"]\n' > local.yml
compose=("${runner[@]}" docker compose -p "$project" -f infra/compose/docker-compose.yml -f local.yml)
cleanup() { "${compose[@]}" down -v; }
trap cleanup EXIT
"${compose[@]}" up -d --no-deps --wait postgres
address=$("${compose[@]}" port postgres 5432)
[[ $address =~ ^127\.0\.0\.1:[0-9]+$ ]]
(cd "$repo" && "${runner[@]}" "DATABASE_MIGRATION_URL=postgres://rakazo:$owner@$address/rakazo" \
 pnpm --filter @rakazo/db exec prisma migrate deploy) > migrations.log 2>&1
# The test never discovers the working checkout's normal Compose project.
"${runner[@]}" VERIFY_COMPOSE_BACKUP=1 "$repo/node_modules/.bin/vitest" run \
 packages/testkit/src/infra/compose.backup.test.ts --reporter=default --reporter=json \
 "--outputFile.json=$out/report.json" 2>&1 | tee "$out/vitest.log"
