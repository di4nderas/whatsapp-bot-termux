#!/data/data/com.termux/files/usr/bin/bash
# Utilidades compartidas por start.sh, launch.sh e install.sh.
# Se carga con:  source "$(dirname "$0")/scripts/common.sh"

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PID_FILE="$APP_DIR/data/bot.pid"
LOG_FILE="$APP_DIR/data/bot.log"
PORT="${PORT:-8080}"
URL="http://127.0.0.1:$PORT"

mkdir -p "$APP_DIR/data"

# Devuelve 0 si el supervisor sigue vivo.
is_running() {
  [ -f "$PID_FILE" ] || return 1
  local pid
  pid="$(cat "$PID_FILE" 2>/dev/null || true)"
  [ -n "$pid" ] || return 1
  kill -0 "$pid" 2>/dev/null
}

# Arranca Ollama si está instalado y aún no responde. Si no hay IA instalada,
# no hace nada. El modelo se carga en el primer mensaje, no al arrancar.
start_ollama() {
  command -v ollama >/dev/null 2>&1 || return 0
  if (exec 3<>"/dev/tcp/127.0.0.1/11434") >/dev/null 2>&1; then
    return 0
  fi
  nohup ollama serve >>"$APP_DIR/data/ollama.log" 2>&1 &
  sleep 2
  return 0
}

# Arranca el supervisor en segundo plano (si no estaba ya).
start_background() {
  if is_running; then
    return 0
  fi
  start_ollama
  nohup bash "$APP_DIR/scripts/supervisor.sh" >>"$LOG_FILE" 2>&1 &
  echo $! >"$PID_FILE"
  return 0
}

# Espera hasta que la interfaz responda (máximo ~15 s).
wait_for_http() {
  local tries=0
  while [ "$tries" -lt 15 ]; do
    if command -v curl >/dev/null 2>&1; then
      curl -fsS --max-time 2 "$URL/api/health" >/dev/null 2>&1 && return 0
    else
      (exec 3<>"/dev/tcp/127.0.0.1/$PORT") >/dev/null 2>&1 && return 0
    fi
    tries=$((tries + 1))
    sleep 1
  done
  return 1
}

open_ui() {
  if command -v termux-open-url >/dev/null 2>&1; then
    termux-open-url "$URL" >/dev/null 2>&1 || true
  fi
}
