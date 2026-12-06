#!/data/data/com.termux/files/usr/bin/bash
# Arranca el bot en segundo plano y abre la interfaz.
# Es lo que usan el atajo de Termux:Widget y el instalador.
set -u

source "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/common.sh"

if is_running; then
  echo "El bot ya está en marcha en $URL"
else
  start_background
  if wait_for_http; then
    echo "Bot iniciado. Interfaz: $URL"
  else
    echo "El bot todavía no responde. Revisa $LOG_FILE"
  fi
fi

open_ui
