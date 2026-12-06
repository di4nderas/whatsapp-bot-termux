#!/data/data/com.termux/files/usr/bin/bash
# Mantiene el bot vivo y lo reinicia cuando una actualización lo pide (código 42).
set -u

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$APP_DIR" || exit 1

PID_FILE="$APP_DIR/data/bot.pid"
child=0

cleanup() {
  if [ "$child" -ne 0 ]; then
    kill "$child" 2>/dev/null || true
  fi
  if [ -f "$PID_FILE" ] && [ "$(cat "$PID_FILE" 2>/dev/null)" = "$$" ]; then
    rm -f "$PID_FILE"
  fi
}

trap cleanup EXIT INT TERM

mkdir -p "$APP_DIR/data"
echo $$ >"$PID_FILE"

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock 2>/dev/null || true
fi

while true; do
  node src/index.js &
  child=$!
  wait "$child"
  code=$?
  child=0

  if [ "$code" -eq 42 ]; then
    echo "[supervisor] reinicio solicitado por una actualización"
    sleep 1
    continue
  fi

  if [ "$code" -eq 0 ]; then
    echo "[supervisor] el bot se detuvo"
    break
  fi

  echo "[supervisor] el bot terminó con código $code; reintentando en 5 s"
  sleep 5
done
