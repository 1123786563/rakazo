#!/bin/sh
# macOS, private network only. User data and keys stay outside the checkout.
set -eu
umask 077
cd "$(dirname "$0")"
export BOARD_HOME="${BOARD_HOME:-$HOME/.rakazo-board}"
mkdir -p "$BOARD_HOME"
BOARD_HOST=$(ipconfig getifaddr "${BOARD_INTERFACE:-en0}")
echo "$BOARD_HOST" | awk -F. '($1==10 || ($1==192 && $2==168) || ($1==172 && $2>=16 && $2<=31)){ok=1}END{exit !ok}' || { echo "需要局域网地址"; exit 1; }
export BOARD_HOST
export BOARD_PORT="${BOARD_PORT:-41873}"
export BOARD_LOCAL_PORT="${BOARD_LOCAL_PORT:-41872}"
if [ -z "${BOARD_CERT:-}" ] && [ -z "${BOARD_KEY:-}" ]; then
  export BOARD_CERT="$BOARD_HOME/board-$BOARD_HOST.pem"
  export BOARD_KEY="$BOARD_HOME/board-$BOARD_HOST.key"
  if [ ! -f "$BOARD_CERT" ] || ! openssl x509 -in "$BOARD_CERT" -checkend 86400 -noout >/dev/null; then
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 90 \
      -subj '/CN=Rakazo Board' -addext "subjectAltName=IP:$BOARD_HOST" \
      -addext 'basicConstraints=critical,CA:FALSE' -addext 'extendedKeyUsage=serverAuth' \
      -keyout "$BOARD_KEY" -out "$BOARD_CERT"
  fi
fi
printf 'https://%s:%s/\n' "$BOARD_HOST" "$BOARD_PORT" > "$BOARD_HOME/address.txt"
openssl x509 -in "$BOARD_CERT" -noout -fingerprint -sha256 >> "$BOARD_HOME/address.txt"
exec node server.mjs
