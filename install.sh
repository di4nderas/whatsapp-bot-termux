#!/data/data/com.termux/files/usr/bin/bash
# Instalador del bot de WhatsApp para Termux (Android).
# Uso:  bash install.sh            (pregunta si quieres IA local)
#       bash install.sh --ai       (instala Ollama + qwen3:8b sin preguntar)
#       bash install.sh --no-ai    (sin IA)
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

source "$APP_DIR/scripts/common.sh"

WITH_AI="ask"
for arg in "$@"; do
  case "$arg" in
    --ai) WITH_AI="yes" ;;
    --no-ai) WITH_AI="no" ;;
    *) ;;
  esac
done

info() { printf '\n\033[1;32m== %s ==\033[0m\n' "$1"; }
warn() { printf '\033[1;33m%s\033[0m\n' "$1"; }

if command -v pkg >/dev/null 2>&1; then
  info "Actualizando Termux (necesario para que Node.js funcione)"
  pkg upgrade -y

  info "Instalando Node.js (LTS), git y herramientas"
  pkg install -y nodejs-lts git
else
  warn "No se detectó Termux (no existe el comando pkg)."
  warn "Se supone que Node.js 20+ y git ya están instalados."
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js no está instalado. Instálalo con: pkg install nodejs-lts" >&2
  exit 1
fi

NODE_MAJOR="$(node -p "process.versions.node.split('.')[0]")"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Se necesita Node 20 o superior. Tienes: $(node -v)" >&2
  echo "Prueba: pkg install nodejs-lts" >&2
  exit 1
fi
echo "Node $(node -v) correcto."

info "Instalando dependencias del bot (sin módulos nativos)"
npm install --omit=dev --omit=peer --omit=optional --no-audit --no-fund

mkdir -p data

if [ "$WITH_AI" = "ask" ]; then
  printf '\n¿Instalar la IA local (Ollama + Qwen3 8B)? Ocupa unos 6 GB y tarda un rato. [s/N] '
  read -r answer || true
  case "${answer:-n}" in
    s|S|si|SI|sí|SÍ|y|Y|yes|YES) WITH_AI="yes" ;;
    *) WITH_AI="no" ;;
  esac
fi

if [ "$WITH_AI" = "yes" ]; then
  info "Instalando Ollama"
  if pkg install -y ollama; then
    if ! (exec 3<>"/dev/tcp/127.0.0.1/11434") >/dev/null 2>&1; then
      nohup ollama serve >> data/ollama.log 2>&1 &
      sleep 4
    fi

    info "Descargando el modelo qwen3:8b (unos 5 GB, puede tardar)"
    if ! ollama pull qwen3:8b; then
      warn "No se pudo descargar el modelo."
      warn "Puedes intentarlo más tarde con: ollama pull qwen3:8b"
    fi
  else
    warn "El paquete ollama no está disponible en este repositorio de Termux."
    warn "Actualiza Termux con 'pkg update' o instala la IA más adelante."
  fi
fi

info "Configurando el arranque automático"
mkdir -p "$HOME/.termux/boot"
BOOT_SCRIPT="$HOME/.termux/boot/start-whatsapp-bot"
cat > "$BOOT_SCRIPT" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
termux-wake-lock 2>/dev/null || true
cd "$APP_DIR" || exit 1
source scripts/common.sh
start_background
EOF
chmod +x "$BOOT_SCRIPT"
warn "Para que arranque solo tras reiniciar: instala Termux:Boot (F-Droid) y ábrelo una vez."

info "Creando el atajo para la pantalla de inicio"
mkdir -p "$HOME/.shortcuts"
SHORTCUT="$HOME/.shortcuts/Bot WhatsApp"
cat > "$SHORTCUT" <<EOF
#!/data/data/com.termux/files/usr/bin/bash
cd "$APP_DIR" || exit 1
exec bash scripts/launch.sh
EOF
chmod +x "$SHORTCUT"

info "Iniciando el bot"
start_background
if wait_for_http; then
  echo "El bot responde en $URL"
else
  warn "El bot aún no responde. Revisa: tail -f $LOG_FILE"
fi
open_ui

info "Listo"
cat <<'EOF'
La interfaz está en: http://127.0.0.1:8080

Siguientes pasos:
  1. Pestaña Estado → Conectar.
  2. Escanea el QR o pide un código con tu número.
  3. Configura Reglas, IA y Ajustes desde la interfaz.

Para que el bot aguante en segundo plano:
  - Instala Termux:Boot desde F-Droid y ábrelo una vez.
  - Ajustes > Apps > Termux > Batería > Sin restricciones.
  - Opciones de desarrollador > Mantener activa la pantalla mientras carga.
  - Si Android lo mata igualmente, desactiva el "phantom process killer"
    (ver README, sección Solución de problemas).

Aviso: cliente no oficial de WhatsApp. Usa un número secundario.
EOF
