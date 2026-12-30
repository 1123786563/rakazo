#!/usr/bin/env bash
# Use only the dedicated catalog and screenshot installations. Maestro resets their app data.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
if (( $# > 1 )) || [[ $# == 1 && $1 != --native-only ]]; then
  echo "Usage: $0 [--native-only]" >&2
  exit 2
fi
ios=${INTEROP_IOS:-}
android=${INTEROP_ANDROID:-}
apksim=${INTEROP_APKSIM_APK:-}
[[ -z $ios || $ios =~ ^[[:xdigit:]]{8}(-[[:xdigit:]]{4}){3}-[[:xdigit:]]{12}$ ]] || exit 2
[[ -z $android || $android =~ ^emulator-[0-9]+$ ]] || exit 2
if [[ ${1:-} == --native-only && -z $ios && -z $android && -z $apksim ]]; then
  echo "Set INTEROP_IOS, INTEROP_ANDROID or INTEROP_APKSIM_APK for the mobile trial." >&2
  exit 2
fi
if [[ -n $apksim ]]; then
  [[ -f $apksim && -z $android ]] || exit 2
  command -v android >/dev/null
  command -v python3 >/dev/null
fi
if [[ -n $ios || -n $android ]]; then
  export PATH="$HOME/.maestro/bin:${ANDROID_HOME:-$HOME/Library/Android/sdk}/platform-tools:$PATH"
  command -v maestro >/dev/null
fi
command -v docker >/dev/null
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/goals-ui.XXXXXX")
echo "Results in $out"
git rev-parse HEAD > "$out/head.txt"
node --version > "$out/node.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1)
runner+=(RAYON_NUM_THREADS=2 GOMAXPROCS=2 MAESTRO_CLI_NO_ANALYTICS=1 MAESTRO_DRIVER_STARTUP_TIMEOUT=180000)
runner+=("JAVA_TOOL_OPTIONS=-Xmx768m -XX:ActiveProcessorCount=3")
if [[ -n ${JAVA_HOME:-} ]]; then runner+=("JAVA_HOME=$JAVA_HOME"); fi
if [[ -n ${TESTCONTAINERS_HUB_IMAGE_NAME_PREFIX:-} ]]; then
  runner+=("TESTCONTAINERS_HUB_IMAGE_NAME_PREFIX=$TESTCONTAINERS_HUB_IMAGE_NAME_PREFIX")
fi
if [[ -n $apksim ]]; then
  runner+=("INTEROP_APKSIM_APK=$apksim" ANDROID_CLI_APKSIM=1)
  if [[ -n ${APKSIM_HOST_LIB64:-} ]]; then runner+=("APKSIM_HOST_LIB64=$APKSIM_HOST_LIB64"); fi
fi
if [[ -n ${DISPLAY:-} ]]; then runner+=("DISPLAY=$DISPLAY" "XAUTHORITY=${XAUTHORITY:-}"); fi
{
  if [[ ${1:-} != --native-only ]]; then
    "${runner[@]}" pnpm --filter @rakazo/desktop build
    "${runner[@]}" VITE_DEFAULT_UI_LOCALE=en pnpm --filter @rakazo/web run build --outDir "$out/dist"
    test -s "$out/dist/index.html"
  fi
  "${runner[@]}" NODE_ENV=test "INTEROP_IOS=$ios" "INTEROP_ANDROID=$android" \
    node --import tsx apps/web/e2e/interop/goal-trial.mjs "$out" "$@"
} 2>&1 | tee "$out/run.log"
echo 0 > "$out/exit.txt"
