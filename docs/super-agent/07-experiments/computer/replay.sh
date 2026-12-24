#!/usr/bin/env bash
set -euo pipefail

# 从仓库根执行。按 README 准备仅含 SDK 的目录、编译产物和临时镜像。
probe="$PWD/docs/super-agent/07-experiments/computer"
assets="$(cd "${1:?缺少产物目录}" && pwd)"
image="${2:?缺少本地镜像}"
work="$(mktemp -d "$assets/exp08.XXXXXXXX")"
export TMPDIR="$work/tmp"
mkdir "$TMPDIR" "$work/probe"
printf '%s\n' '{"type":"commonjs","private":true}' > "$TMPDIR/package.json"
unset COPY_TEST_DATABASE VERIFY_DATABASE DATABASE_URL DATABASE_MIGRATION_URL
cp -R "$assets/computer/node_modules" "$work/probe/"
cp "$probe"/{probe.mjs,api.mjs,envd.mjs,screens.py,guest.sh} "$work/probe/"
node --import tsx "$probe/screens.mjs" > "$work/probe/screens.json"
docker image inspect --format '{{.Id}} {{.Os}} {{.Architecture}} {{.Config.User}}' "$image" > "$work/image.txt"
test "$(docker image inspect --format '{{.Config.User}}' "$image")" = 1000:1000
common=(--rm --pull=never --network=none --cap-drop=ALL --security-opt=no-new-privileges --cpus=1
  --mount "type=bind,source=$work/probe,target=/probe,readonly" --entrypoint=/usr/bin/env)
docker run "${common[@]}" --user=1000:1000 --pids-limit=64 --memory=256m "$image" \
  -u LD_PRELOAD timeout 40s node /probe/probe.mjs | tee "$work/wire.log"
docker run "${common[@]}" --user=1000:1000 --pids-limit=80 --memory=384m \
  --mount "type=bind,source=$assets/compiled-api/cube-api,target=/opt/cube-api,readonly" \
  "$image" -u LD_PRELOAD timeout 50s node /probe/api.mjs | tee "$work/api.json"
run_guest() {
  docker run "${common[@]}" --user=0:0 --cap-add=SETUID --cap-add=SETGID --cap-add=CHOWN "$@" \
    --pids-limit=80 --memory=512m \
    --mount "type=bind,source=$assets/compiled/cube-envd,target=/opt/cube-envd,readonly" \
    "$image" -u LD_PRELOAD timeout 65s sh /probe/guest.sh
}
run_guest --env EXP08_NO_KILL=1 | tee "$work/no-kill.json"
run_guest --cap-add=KILL | tee "$work/envd.json"
node --import tsx "$probe/delivery.mjs" "$work/envd.json" | tee "$work/delivery.json"
docker run "${common[@]}" --user=1000:1000 --pids-limit=256 --memory=1500m --shm-size=384m \
  "$image" -u LD_PRELOAD sh -ec 'rakazo-computer >/tmp/desktop.log 2>&1 & timeout 100s python3 /probe/screens.py' \
  | tee "$work/screens.json"

# 输出去掉宿主工作目录。仓库的团队桌面测试自带 --network none 和 finally 回收。
vitest=(node node_modules/vitest/vitest.mjs run --no-cache --maxWorkers=2 --reporter=verbose)
"${vitest[@]}" --testTimeout=60000 \
  packages/core/src/node/screen-capability.test.ts apps/api/src/computers/screen-proxy.test.ts \
  packages/adapters/src/storage/workspace-archive.test.ts \
  packages/adapters/src/computers/sandbox/sandbox-conformance.test.ts \
  packages/adapters/src/runs/tools/run-tools-files.test.ts \
  packages/adapters/src/computers/screens/computer-control.test.ts \
  apps/api/src/computers/computer-control.test.ts \
  packages/adapters/src/computers/sandbox/sandbox-safety-stop.test.ts \
  | sed -E 's| /[^ ]+| <repo>|g' > "$work/rakazo.log"
VERIFY_DOCKER_TEAM_SCREENS=1 RAKAZO_COMPUTER_IMAGE="$image" "${vitest[@]}" \
  infra/sandboxes/supervisor/src/team-desktops.docker.test.ts \
  | sed -E 's| /[^ ]+| <repo>|g' > "$work/desktop.log"
tail -n 5 "$work/rakazo.log" "$work/desktop.log"
tail -n 2 "$assets/compiled-api/api-tests.log"
cat "$assets/compiled-policy/policy.log"
printf '结果保存于 %s\n' "$(basename "$work")"
