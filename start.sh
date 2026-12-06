#!/data/data/com.termux/files/usr/bin/bash
# Arranca el bot en primer plano (verás el registro en la terminal).
# Para segundo plano + abrir la interfaz usa: bash scripts/launch.sh
set -u

cd "$(dirname "$0")" || exit 1
source scripts/common.sh

if is_running; then
  echo "El bot ya está en marcha: $URL"
  echo "Para detenerlo: kill \"$(cat "$PID_FILE")\""
  exit 0
fi

if command -v termux-wake-lock >/dev/null 2>&1; then
  termux-wake-lock 2>/dev/null || true
fi

start_ollama

echo "Interfaz: $URL"
echo "Pulsa Ctrl+C para detener el bot."
exec bash scripts/supervisor.sh
