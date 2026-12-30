#!/usr/bin/env bash
# Only inside the read-only, disposable QA container.
set -euo pipefail
umask 077
[[ -f /.dockerenv && "$HOME" == /tmp/home && $EUID != 0 ]]
[[ "$RAKAZO_PERFORMANCE_USER_DATA" =~ ^/qa/\.tmp/checkout-qa\.[a-zA-Z0-9]+/private/profile$ ]]
case "$1" in
  external)
    [[ "$2" =~ ^https://billing[.]emulator[.]invalid/credits/cus_emulated_[0-9]+$ ]]
    set -C
    printf '%s\n' "$2" > "${RAKAZO_PERFORMANCE_USER_DATA%/profile}/external"
    exit ;;
  activate)
    [[ "$2" == rakazo://billing || "$2" == rakazo://billing/ ]]
    # Match Playwright's launcher in this unprivileged test container with no SUID helper.
    exec /opt/qa-package/rakazo --no-sandbox "$2" ;;
esac

[[ "$RAKAZO_PERFORMANCE_USER_DATA" == "$1/private/profile" ]]
apps="$HOME/.local/share/applications"
mkdir -p "$apps" "$HOME/.config" "$RAKAZO_PERFORMANCE_USER_DATA"
register() {
  cat > "$apps/qa-$1.desktop" <<ENTRY
[Desktop Entry]
Type=Application
Name=Rakazo QA $1
Exec=/bin/bash /qa/docs/testing/cross-platform/checkout/desktop.sh $2 %u
MimeType=x-scheme-handler/$1;
Terminal=false
ENTRY
  update-desktop-database "$apps"
  xdg-mime default "qa-$1.desktop" "x-scheme-handler/$1"
  [[ "$(xdg-mime query default "x-scheme-handler/$1")" == "qa-$1.desktop" ]]
}
register https external
register rakazo activate
export XDG_CURRENT_DESKTOP=GNOME
openbox --sm-disable > /tmp/wm.log 2>&1 &
wm=$!
until xprop -root _NET_SUPPORTING_WM_CHECK 2>/dev/null | grep -q 'window id # 0x'; do
  kill -0 "$wm" && [[ "$SECONDS" -lt 20 ]] || exit 2
  sleep 0.1
done
exec node --import tsx apps/web/e2e/interop/checkout-desktop.mjs "$1"
