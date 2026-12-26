#!/bin/sh
set -eu
test "$(id -u)" = 0
test ! -e /dev/kvm
test "$(cat /sys/class/net/lo/type)" = 772
test "$(ls -1 /sys/class/net)" = lo
test "$(/opt/cube-envd -commit)" = 0313a2b9c4af114e8f3492b0d87ef76618145883
# 在同一容器的独立进程检查新建文件所需的线程隔离调用。
fs_control=$(python3 - <<'PY'
import errno, os
try:
    os.unshare(os.CLONE_FS)
except OSError as error:
    print(errno.errorcode[error.errno])
else:
    print("ok")
PY
)
# 预建空文件，以区分新建路径与既有文件的写入。
: >/tmp/export.bin
/opt/cube-envd -isnotfc -port 49983 > /tmp/envd.log 2>&1 &
daemon=$!
trap 'kill "$daemon" 2>/dev/null || true' EXIT
curl --noproxy '*' -fs --retry-connrefused --retry 8 --retry-delay 1 http://127.0.0.1:49983/health -o /dev/null
setpriv --reuid=1000 --regid=1000 --clear-groups env EXP08_FS_CONTROL="$fs_control" timeout 50s node /probe/envd.mjs
