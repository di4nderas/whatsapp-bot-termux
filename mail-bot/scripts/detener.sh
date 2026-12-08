#!/usr/bin/env bash
# Detiene el vigilante.
# Uso:  bash scripts/detener.sh
set -u

cd "$(dirname "$0")/.." || exit 1

if [ ! -f data/monitor.pid ]; then
  echo "No hay ningún vigilante arrancado desde este script."
  exit 0
fi

PID="$(cat data/monitor.pid)"

if kill -0 "$PID" 2>/dev/null; then
  kill "$PID"
  echo "Vigilante detenido (PID $PID)."
else
  echo "El proceso $PID ya no existía."
fi

rm -f data/monitor.pid
