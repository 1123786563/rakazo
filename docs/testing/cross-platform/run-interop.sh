#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

if (( $# > 1 )) || [[ $# == 1 && $1 != --inject-duplicate ]]; then
  echo "Usage: $0 [--inject-duplicate]" >&2
  exit 2
fi

# Only dedicated, already booted simulators. The installed app must be signed and launchable.
ios=${INTEROP_IOS:-}
android=${INTEROP_ANDROID:-}
variant=${INTEROP_IOS_VARIANT:-release}
if [[ $variant != release && $variant != isolated ]]; then
  echo "Expected INTEROP_IOS_VARIANT=release or isolated." >&2
  exit 2
fi
if [[ -z $ios && -z $android ]]; then
  echo "Set INTEROP_IOS to a simulator UDID or INTEROP_ANDROID to emulator-N." >&2
  exit 2
fi
if [[ -n $ios && ! $ios =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] ||
   [[ -n $android && ! $android =~ ^emulator-[0-9]+$ ]]; then
  echo "Only simulator UDIDs and Android emulator serials are accepted." >&2
  exit 2
fi
api=${API_PORT:-3194}
web=${WEB_PORT:-5194}
for port in "$api" "$web"; do
  if [[ ! $port =~ ^[1-9][0-9]{3,4}$ ]] || (( port < 1024 || port > 65535 )); then
    echo "Expected an unprivileged port number." >&2
    exit 2
  fi
done
if [[ $api == "$web" ]]; then
  echo "Use separate ports for Web and API." >&2
  exit 2
fi
sdk=${ANDROID_HOME:-$HOME/Library/Android/sdk}
export PATH="$HOME/.maestro/bin:$sdk/platform-tools:$PATH"
command -v pnpm >/dev/null
command -v maestro >/dev/null
docker info >/dev/null
umask 077
run=$(node -p 'crypto.randomUUID().slice(0, 6)')
out=.tmp/interop-qa/artifacts/$run
mkdir -p .tmp/interop-qa/artifacts
mkdir "$out"
printf 'Interop run %s, results in %s\n' "$run" "$out"
git rev-parse HEAD > "$out/head.txt"
node --version > "$out/node.txt"

runner=(env -i "PATH=$PATH" "HOME=$HOME" LANG=en_US.UTF-8 CI=1 RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1)
runner+=("JAVA_TOOL_OPTIONS=-Xmx768m -XX:ActiveProcessorCount=3")
if [[ ${1:-} == --inject-duplicate ]]; then
  runner+=(INTEROP_INJECT_DUPLICATE=1)
fi
if [[ -n ${JAVA_HOME:-} ]]; then runner+=("JAVA_HOME=$JAVA_HOME"); fi
if [[ -n $android ]]; then
  adb -s "$android" reverse --no-rebind "tcp:$api" "tcp:$api"
  trap 'adb -s "$android" reverse --remove "tcp:$api"' EXIT
  runner+=("ANDROID_HOME=$sdk" "ANDROID_SDK_ROOT=$sdk")
fi

"${runner[@]}" pnpm --filter @rakazo/desktop build
"${runner[@]}" "INTEROP_IOS=$ios" "INTEROP_IOS_VARIANT=$variant" "INTEROP_ANDROID=$android" "API_PORT=$api" "WEB_PORT=$web" \
  "INTEROP_RUN_ID=$run" E2E_INTEROP=1 E2E_WORKERS=1 E2E_WEB_BUILD=1 \
  pnpm test:e2e --spec=cloud.interop.ts 2>&1 | tee "$out/run.log"
printf '0\n' > "$out/testkit-exit.txt"
if [[ -z $android ]]; then
  node docs/testing/cross-platform/verify-interop.mjs "$run" ios
elif [[ -z $ios ]]; then
  node docs/testing/cross-platform/verify-interop.mjs "$run" android
else
  node docs/testing/cross-platform/verify-interop.mjs "$run"
fi
