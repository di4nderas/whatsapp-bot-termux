#!/usr/bin/env bash
# Arranca el vigilante en segundo plano.
# Uso:  bash scripts/arrancar.sh
set -u

cd "$(dirname "$0")/.." || exit 1
mkdir -p data

if [ -f data/monitor.pid ] && kill -0 "$(cat data/monitor.pid)" 2>/dev/null; then
  echo "Ya está funcionando (PID $(cat data/monitor.pid))."
  exit 0
fi

nohup node scripts/monitor.mjs >> data/monitor.out 2>&1 &
echo $! > data/monitor.pid
echo "Vigilante iniciado (PID $!)."
echo "Registro: tail -f data/monitor.log"
