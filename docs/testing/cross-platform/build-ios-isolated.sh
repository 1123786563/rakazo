#!/usr/bin/env bash
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
: "${INTEROP_IOS:?Set the dedicated simulator UDID}"
[[ $INTEROP_IOS =~ ^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$ ]] || exit 2
umask 077
case ${1:-} in
  "") variant=interop; url=https://app.rakazo.com ;;
  --catalog)
    variant=catalog
    url=http://127.0.0.1:3110
    export EXPO_PUBLIC_DEFAULT_UI_LOCALE=en
    ;;
  *) echo "Expected no argument or --catalog." >&2; exit 2 ;;
esac
ios=apps/mobile/ios
build=${QA_DERIVED_DATA:-$PWD/.tmp/interop-qa/ios-$variant}
# Separate identifiers keep other accounts, keychain items and URL handlers on this simulator intact.
test -d "$ios/Rakazo.xcworkspace"
test -d "$ios/Pods"
work=$(mktemp -d "$ios/InteropXXXXXX")
project=${work##*/}
trap 'rm -rf -- "$work" "$work.xcodeproj" "$work.xcworkspace"' EXIT
python3 - "$work" "$variant" <<'PY'
import pathlib, re, shutil, sys
work = pathlib.Path(sys.argv[1])
variant = sys.argv[2]
bundle_id = f"com.rakazo.app.{variant}"
name = work.name
ios = work.parent
for ext, file in [(".xcworkspace", "contents.xcworkspacedata"),
                  (".xcodeproj", "xcshareddata/xcschemes/Rakazo.xcscheme")]:
    target = work.with_suffix(ext)
    shutil.copytree(ios / ("Rakazo" + ext), target)
    path = target / file
    path.write_text(path.read_text().replace("Rakazo.xcodeproj", name + ".xcodeproj"))
project = work.with_suffix(".xcodeproj") / "project.pbxproj"
def metadata(match):
    key, source = match.groups()
    path = work / source
    path.parent.mkdir(exist_ok=True, parents=True)
    text = (ios / source).read_text()
    text = text.replace("com.rakazo.app", bundle_id)
    text = text.replace("<string>rakazo</string>", f"<string>rakazo{variant}</string>")
    path.write_text(text)
    return f'{key} = "{name}/{source}";'
pbx = project.read_text().replace("com.rakazo.app", bundle_id)
project.write_text(re.sub(r'\b(CODE_SIGN_ENTITLEMENTS|INFOPLIST_FILE) = "?([^";]+)"?;', metadata, pbx))
PY

export RAKAZO_ENV_FILE=none EXPO_NO_DOTENV=1 EXPO_PUBLIC_API_URL="$url"
xcodebuild -workspace "$ios/$project.xcworkspace" -scheme Rakazo \
  -configuration Release -sdk iphonesimulator -destination "platform=iOS Simulator,id=$INTEROP_IOS" \
  -scmProvider system -derivedDataPath "$build" -jobs 2 ONLY_ACTIVE_ARCH=YES \
  CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- COMPILER_INDEX_STORE_ENABLE=NO build
app="$build/Build/Products/Release-iphonesimulator/Rakazo.app"
codesign --verify "$app"
test "$(plutil -extract CFBundleIdentifier raw "$app/Info.plist")" = "com.rakazo.app.$variant"
test "$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw "$app/Info.plist")" = "rakazo$variant"
grep -aFq "$url" "$app/main.jsbundle"
shasum -a 256 "$app/main.jsbundle"
printf 'Signed simulator release: %s\n' "$app"
