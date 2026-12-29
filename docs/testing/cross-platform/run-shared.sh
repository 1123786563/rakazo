#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
if (( $# > 1 )) || [[ $# == 1 && $1 != --full ]]; then
  echo "Usage: $0 [--full]" >&2
  exit 2
fi
mkdir -p .tmp
umask 077
out=$(mktemp -d "$PWD/.tmp/shared-qa.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
node --version > "$out/node.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 NODE_ENV=test RAKAZO_ENV_FILE=none "VITEST_MAX_WORKERS=${QA_WORKERS:-2}")
"${runner[@]}" pnpm exec vitest run \
  --reporter=default --reporter=json "--outputFile.json=$out/unit.json" \
  apps/api/src/billing/billing.test.ts \
  apps/api/src/billing/billing-webhook.test.ts \
  packages/testkit/src/screenshots/mobile-screenshots-env.test.ts 2>&1 | tee "$out/unit.log"
if [[ ${1:-} == --full ]]; then
  # run-always-on.sh owns the Goals suites with rolling-version and restore prerequisites.
  git ls-files 'apps/*/src/*.postgres.test.ts' 'packages/*/src/*.postgres.test.ts' |
    grep -Eiv 'goal.*[.]test[.]ts$' > "$out/postgres.txt"
  specs=(--spec=packages/testkit/src/product/)
  while IFS= read -r file; do
    specs+=("--spec=$file")
  done < "$out/postgres.txt"
else
  specs=(
    --spec=product/journeys.test.ts
    --spec=product/authorization.test.ts
    --spec=product/attachments.test.ts
    --spec=auth/user-device-sessions.postgres.test.ts
    --spec=spaces/organization-members.postgres.test.ts
    --spec=billing/billing-checkout.postgres.test.ts
    --spec=billing/billing.postgres.test.ts
    --spec=billing/model-credits.postgres.test.ts
    --spec=billing/model-credit-cap.postgres.test.ts
    --spec=billing/model-credit-grant.postgres.test.ts
  )
fi
"${runner[@]}" "RAKAZO_BOARD_VITEST_REPORT=$out/integration.json" pnpm test:integration \
  "${specs[@]}" 2>&1 | tee "$out/integration.log"
