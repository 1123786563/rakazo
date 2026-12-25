#!/usr/bin/env bash
set -euo pipefail

probe="$PWD/docs/super-agent/07-experiments/connector"
assets="$(cd "${1:?缺少独立实验目录}" && pwd)"
bridge="$(cd "${2:?缺少已安装 Mastra 的目录}" && pwd)"
source_dir="$assets/connector/upstream"
sdk="$assets/connector/sdk"
work="$(mktemp -d "$assets/exp09.XXXXXXXX")"
export TMPDIR="$work"
unset DATABASE_URL DATABASE_MIGRATION_URL COPY_TEST_DATABASE VERIFY_DATABASE
case "$(git -C "$source_dir" rev-parse HEAD)" in
  547ce63b89c22b91f08e98742d0bb8e3e7278e1b|2427a2bbaef6a1bb9d283dd15c9ae5278934c381) ;;
  *) echo "不在已核对的两个版本中" >&2; exit 1 ;;
esac
git -C "$source_dir" diff --quiet HEAD -- src migrations
node -e 'const [sdk, bridge] = process.argv.slice(1);
  if (require(sdk+"/node_modules/@oomol-lab/connector/package.json").version !== "1.3.0" ||
      require(bridge+"/node_modules/@mastra/core/package.json").version !== "1.91.0" ||
      require(bridge+"/node_modules/zod/package.json").version !== "4.3.6") process.exit(1)' "$sdk" "$bridge"
node "$probe/standalone.mjs" "$source_dir" "$sdk" | tee "$work/standalone.json"
node --import tsx "$probe/probe.mjs" "$source_dir" "$sdk" "$bridge" | tee "$work/http.json"
node "$probe/refresh.mjs" "$source_dir" | tee "$work/refresh.json"
node "$probe/webhook.mjs" "$source_dir" | tee "$work/webhook.json"
(
  cd "$source_dir"
  node node_modules/vitest/vitest.mjs run --maxWorkers=2 --testTimeout=60000 --reporter=verbose \
    src/oauth/oauth-credential-refresh-service.test.ts \
    src/server/actions/action-idempotency.test.ts \
    src/server/trigger-runtime.test.ts \
    src/server/scope-isolation.test.ts
) | sed -E 's| /[^ ]+| <repo>|g' > "$work/upstream.log"
tail -n 5 "$work/upstream.log"
printf '结果保存于 %s\n' "$(basename "$work")"
