#!/usr/bin/env bash
# QA simulator only. Maestro clears the selected test app's state.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
umask 077
case ${1:-} in
  ios) device=${INTEROP_IOS:?Specify the iOS simulator with the catalog build} ;;
  android)
    if [[ -n ${INTEROP_APKSIM_APK:-} ]]; then
      [[ -f $INTEROP_APKSIM_APK && -z ${INTEROP_ANDROID:-} ]] || exit 2
      device=apksim
    else
      device=${INTEROP_ANDROID:?Specify the dedicated Android emulator}
    fi
    ;;
  *) echo "Usage: $0 ios|android [--native-only]" >&2; exit 2 ;;
esac
[[ $# == 1 || ( $# == 2 && $2 == --native-only ) ]] || exit 2
sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
export PATH="$HOME/.maestro/bin:$sdk/platform-tools:$PATH"
if [[ $device == apksim ]]; then
  command -v android >/dev/null
  command -v python3 >/dev/null
else
  command -v maestro >/dev/null
fi
command -v docker >/dev/null
mkdir -p .tmp
out=$(mktemp -d "$PWD/.tmp/mobile-smoke-$1.XXXXXX")
printf 'Results in %s\n' "$out"
git rev-parse HEAD > "$out/head.txt"
runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1)
runner+=(COMPOSE_DISABLE_ENV_FILE=1 TOPOLOGY_API_PORT=3110 MAESTRO_CLI_NO_ANALYTICS=1)
runner+=("TOPOLOGY_APP_IMAGE=${TOPOLOGY_APP_IMAGE:-rakazo/app:topology}")
runner+=("TOPOLOGY_COMPUTER_IMAGE=${TOPOLOGY_COMPUTER_IMAGE:-rakazo/computer:topology}")
runner+=("JAVA_TOOL_OPTIONS=-Xmx768m -XX:ActiveProcessorCount=3" MAESTRO_DRIVER_STARTUP_TIMEOUT=180000)
if [[ $device == apksim ]]; then
  runner+=("INTEROP_APKSIM_APK=$INTEROP_APKSIM_APK" ANDROID_CLI_APKSIM=1)
  if [[ -n ${APKSIM_HOST_LIB64:-} ]]; then runner+=("APKSIM_HOST_LIB64=$APKSIM_HOST_LIB64"); fi
fi
if [[ -n ${JAVA_HOME:-} ]]; then runner+=("JAVA_HOME=$JAVA_HOME"); fi
"${runner[@]}" node --import tsx apps/web/e2e/interop/mobile-smoke.mjs "$1" "$device" "$out" "${@:2}" 2>&1 | tee "$out/run.log"
