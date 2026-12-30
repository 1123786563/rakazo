#!/usr/bin/env bash
# Two terminals share one synthetic account. No payment endpoint or host desktop is needed.
set -euo pipefail
umask 077
cd "$(git rev-parse --show-toplevel)"
if [[ ${1:-} == server && $# == 1 ]]; then
  mkdir -p .tmp
  root=$(mktemp -d "$PWD/.tmp/checkout-qa.XXXXXX")
  echo "Results in $root"
  git rev-parse HEAD > "$root/head.txt"
  mkdir "$root/desktop" "$root/web"
  source docs/testing/cross-platform/isolated-runner.sh
  "${runner[@]}" VITE_DEFAULT_UI_LOCALE=en pnpm --filter @rakazo/web run build --outDir "$root/dist" > "$root/build.log" 2>&1
  test -s "$root/dist/index.html"
  "${runner[@]}" NODE_ENV=test node --import tsx apps/web/e2e/interop/checkout.mjs "$root" 2>&1 | tee "$root/stack.log"
elif [[ ${1:-} == desktop && $# == 3 ]]; then
  root=$(cd "$2" && pwd -P)
  folder=${root##*/}
  [[ "$folder" =~ ^checkout-qa[.][a-zA-Z0-9]+$ && "$root" == "$PWD/.tmp/$folder" ]]
  test -s "$root/private/account.json"
  app=$(cd "$3" && pwd -P)
  test -x "$app/rakazo" && test -s "$app/resources/app.asar" || exit 2
  [[ $EUID != 0 ]]
  docker run --rm -i --init --network host --user "$(id -u):$(id -g)" \
    --cap-drop ALL --security-opt no-new-privileges:true --read-only \
    --tmpfs /tmp:mode=1777,exec,size=900m --tmpfs /qa/.tmp:mode=1777 --tmpfs /qa/.git:mode=0700 --shm-size=640m \
    --mount "type=bind,src=$PWD,dst=/qa,readonly" \
    --mount "type=bind,src=$root,dst=/qa/.tmp/$folder" \
    --mount "type=bind,src=$app,dst=/opt/qa-package,readonly" \
    -e RAKAZO_PERFORMANCE_USER_DATA="/qa/.tmp/$folder/private/profile" \
    -e RAKAZO_WEB_URL=http://127.0.0.1:5195 -e RAKAZO_DISABLE_AUTO_UPDATE=1 \
    -e XDG_CONFIG_HOME=/tmp/home/.config -e XDG_DATA_HOME=/tmp/home/.local/share \
    rakazo-qa-checkout:local /bin/sh -ec 'umask 077; mkdir -p "$HOME"; exec xvfb-run --auto-servernum \
      --server-args="-screen 0 1500x1050x24 -nolisten tcp" dbus-run-session -- \
      /bin/bash docs/testing/cross-platform/checkout/desktop.sh "$@"' -- "/qa/.tmp/$folder" \
    2>&1 | tee "$root/desktop.log"
else
  echo "Usage: $0 server | desktop <run directory> <unpacked Linux app directory>" >&2
  exit 2
fi
