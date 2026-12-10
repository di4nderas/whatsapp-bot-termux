# Bot WhatsApp para Termux

Bot de WhatsApp que corre **dentro de una tablet o teléfono Android**, sin PC y sin servidor en la nube. Usa [Baileys](https://github.com/WhiskeySockets/Baileys) para la conexión, una interfaz web local para controlarlo y **Ollama** para IA local.

- Se vincula por **QR** o por **código de teléfono**.
- La interfaz se abre en el navegador de la propia tablet: `http://127.0.0.1:8080`. Se puede proteger con un **PIN de 4 dígitos**.
- Reglas deterministas primero; IA local solo cuando hace falta.
- Se actualiza con `git pull` desde su propia interfaz, con copia de seguridad y vuelta atrás automática.
- Todo se guarda en la tablet: credenciales, configuración e historial.

> ⚠️ **Cliente no oficial.** WhatsApp puede restringir o bloquear el número. Usa un número secundario, nunca tu cuenta principal. Algunas cuentas piden *passkey* al vincular y eso no está soportado.

---

## 1. Requisitos

| Cosa | Mínimo | Recomendado |
|---|---|---|
| Android | 8 | 12 o superior |
| Arquitectura | arm64 / x86_64 (64 bits) | arm64 |
| RAM libre | 1 GB (sin IA) | 4 GB |
| RAM para IA 8B | — | 8–12 GB |
| Espacio | 300 MB (sin IA) | 6 GB con modelo 8B |
| Termux | desde F-Droid | última versión |
| Node.js | 20 | 22 (LTS de Termux) |

No sirve la versión de Termux de Play Store (está abandonada y `pkg` falla). Instálalo desde **F-Droid**.

---

## 2. Instalación en la tablet (una sola vez)

### 2.1. Preparar Android

1. Ajustes → Seguridad → **Instalar apps desconocidas** → permitir para el navegador o el gestor de archivos.
2. Instala **F-Droid** desde <https://f-droid.org>.
3. Desde F-Droid instala:
   - **Termux**
   - **Termux:Boot** (arranque automático tras reiniciar)
   - Opcional: **Termux:Widget** (atajo en la pantalla de inicio)

Abre Termux una vez y espera a que termine su instalación inicial.

### 2.2. Llevar el proyecto a la tablet

Tienes dos opciones.

**A. Desde un repositorio git (recomendado, permite actualizaciones):**

```bash
pkg install -y git
git clone https://github.com/TU_USUARIO/TU_REPO.git ~/whatsapp-bot
cd ~/whatsapp-bot
```

Si el repositorio es privado, configura antes una clave o token. Para solo leer (lo normal), usa una *deploy key* de solo lectura.

**B. Copiando la carpeta (o el ZIP `whatsapp-bot-termux.zip`):**

1. Pasa la carpeta `whatsapp-bot/` a la tablet (Google Drive, USB, etc.). Si usas el ZIP, descomprímelo en Descargas.
2. En Termux:

```bash
termux-setup-storage
cp -r ~/storage/downloads/whatsapp-bot ~/whatsapp-bot
cd ~/whatsapp-bot
```

Sin repositorio git, el bot funciona igual, pero el botón de actualizaciones no tendrá de dónde descargar.

### 2.3. Ejecutar el instalador

```bash
bash install.sh
```

El script:

- instala Node.js LTS y git;
- instala las dependencias **sin módulos nativos** (importante en Android);
- pregunta si quieres instalar Ollama + Qwen3 8B;
- crea el arranque automático y el atajo;
- arranca Ollama (si está instalado) y el bot, y abre la interfaz.

Opciones sin preguntas:

```bash
bash install.sh --ai      # instala también Ollama y el modelo
bash install.sh --no-ai   # solo el bot
```

### 2.4. Ajustes de Android para que no lo mate

1. Ajustes → Apps → **Termux** → Batería → **Sin restricciones**.
2. Opciones de desarrollador → **Mantener activa la pantalla mientras está cargando**.
3. Si la tablet tiene **carga bypass** (la Legion Tab la tiene), actívala: así puede estar enchufada 24/7 sin degradar la batería.
4. Instala **Termux:Boot** y ábrelo una vez para que el arranque automático funcione.

---

## 3. Primer uso

1. Abre `http://127.0.0.1:8080` (el instalador lo abre solo).
2. Pestaña **Estado**: elige **Vincular con QR** o **Vincular con código**.
   - **QR:** en el teléfono abre WhatsApp → **Dispositivos vinculados** → **Vincular un dispositivo** y escanea el QR de la tablet.
   - **Código:** escribe el número **del teléfono** con código de país, sin `+`, sin espacios y **sin el 0 inicial** (Venezuela: `0414…` se escribe `58414…`). Pulsa **Pedir código**. Después, en ese teléfono: WhatsApp → **Dispositivos vinculados** → **Vincular un dispositivo** → abajo **Vincular con número de teléfono** → escribe el código de 8 caracteres que muestra la tablet. El código se introduce en el teléfono, nunca en la tablet, y caduca en unos 60 segundos.
3. Cuando el estado pase a **Conectado**, configura:
   - **Reglas:** respuestas por palabra clave.
   - **IA:** activar Ollama, modelo y prompt.
   - **Ajustes:** auto-respuesta, grupos, horario, listas de acceso.

La app se puede instalar en la pantalla de inicio: en Chrome, menú → **Añadir a pantalla de inicio**. Queda con icono y pantalla completa.

---

## 4. IA local con Ollama

### 4.1. Instalación

El instalador puede hacerlo, o a mano:

```bash
pkg install -y ollama
ollama serve &
ollama pull qwen3:8b
```

Ollama escucha en `http://127.0.0.1:11434` y **no se expone a la red**.

### 4.2. Modelos según RAM

| RAM de la tablet | Modelo | Peso | Velocidad esperada |
|---|---|---|---|
| 12 GB | **qwen3:8b** (Q4) | ~5 GB | 6–12 tok/s |
| 12 GB, más rápido | qwen3:4b | ~2,5 GB | 15–25 tok/s |
| 8 GB | qwen3:4b | ~2,5 GB | 10–20 tok/s |
| 6 GB | qwen3:1.7b | ~1,3 GB | 20–35 tok/s |

Recomendado para la Legion Tab (12 GB): **qwen3:8b**. Una respuesta de 100 tokens tarda unos 8–15 s; el bot muestra «escribiendo…» mientras tanto.

### 4.3. Ajustes útiles de Ollama

En Termux:

```bash
export OLLAMA_HOST=127.0.0.1:11434
export OLLAMA_KEEP_ALIVE=30m   # mantiene el modelo cargado 30 min
```

El bot ya envía `keep_alive` y desactiva el modo «pensamiento» de Qwen3 para responder más rápido. Se puede cambiar en `config/default.json` (`disableThinking`, `keepAlive`).

### 4.4. Cómo decide responder

```
mensaje entra
  ├─ ¿chat permitido y no bloqueado?      → si no, ignora
  ├─ ¿grupo y no está activado?           → si no, ignora
  ├─ ¿horario de silencio?                → si sí, ignora
  ├─ regla que coincide                   → responde la regla (rápido y gratis)
  ├─ si no, ¿IA activada?                 → Ollama local
  ├─ si la IA falla, ¿auto-respuesta?     → texto fijo
  └─ si nada                            → no responde
```

---

## 5. Actualizaciones desde la interfaz

### 5.1. Cómo funciona

La tablet tiene el código en un repositorio git. La pestaña **Updates**:

1. Ejecuta `git fetch` y muestra cuántos commits hay por detrás.
2. Al pulsar **Aplicar actualización**:
   - comprueba que no haya cambios locales sin confirmar;
   - guarda el commit actual;
   - hace `git pull --ff-only`;
   - ejecuta `npm install` si cambiaron las dependencias;
   - reinicia el bot (código de salida 42, el supervisor lo relanza);
   - si el bot no arranca bien 3 veces, **vuelve solo al commit anterior**.
3. También hay un botón **Restaurar versión anterior**.

### 5.2. Editar el bot y publicar cambios

Puedes editar desde el **navegador de la tablet** (GitHub web), desde la app de GitHub o desde Termux:

```bash
cd ~/whatsapp-bot
# editar archivos...
git add -A
git commit -m "Cambio en las respuestas"
git push
```

Después, en la tablet: **Updates → Comprobar → Aplicar**.

### 5.3. Seguridad del repositorio

- Hazlo **privado**: contiene tu lógica y configuración por defecto.
- La tablet solo necesita **lectura** (`git pull`). Usa una *deploy key* de solo lectura.
- Para publicar cambios, usa tu cuenta desde el navegador o una clave con escritura en tu PC.

### 5.4. Si no usas git

El bot funciona igual. La pestaña Updates dirá que no hay repositorio. Para actualizar, copia la carpeta nueva encima y reinicia:

```bash
bash start.sh
```

---

## 6. Personalizar el comportamiento

Hay tres niveles, de más fácil a más profundo:

| Nivel | Dónde | Qué cambia |
|---|---|---|
| **Formularios** | Pestañas Reglas, IA, Ajustes | Respuestas, palabras clave, prompt, horarios, acceso |
| **`config/default.json`** | Repositorio | Valores por defecto que se aplican al restaurar |
| **Código** | `src/`, `public/` | Lógica nueva, pantallas nuevas, integraciones |

Los cambios hechos en la interfaz se guardan en `data/config.json` como **diferencias** sobre `config/default.json`. Así, si el repositorio añade una regla o cambia un prompt por defecto, tu configuración local no se pisa.

Botón **Restaurar valores por defecto** en Ajustes: borra tus diferencias y vuelve a lo que diga el repositorio.

Variables disponibles en reglas y auto-respuesta: `{{nombre}}`, `{{hora}}`, `{{fecha}}`, `{{texto}}`.

---

## 7. Archivo de fotos en Telegram + Google Sheets

La pestaña **Fotos** guarda automáticamente cada foto que se envíe a un grupo de WhatsApp:

```
Grupo de WhatsApp → bot → Telegram (original) → webhook de Apps Script → Google Sheet → web app
```

- Solo **fotos**: los vídeos se ignoran.
- Las fotos de una misma persona que llegan seguidas (una *ráfaga*) van en **una sola fila** de la hoja.
- El bot **no responde nada** en ese grupo; solo archiva.
- La web app de Apps Script muestra una tabla con miniaturas, buscador y botón para abrir la hoja, desde cualquier navegador y sin exponer la tablet.

La guía paso a paso (crear el bot de Telegram, la hoja, pegar el script y desplegarlo) está en [`google-apps-script/README.md`](google-apps-script/README.md).

Resumen de la configuración en la pestaña **Fotos**:

| Campo | Qué es |
|---|---|
| Grupo de WhatsApp | El grupo a archivar. Usa **Ver grupos detectados** para rellenar su código (`...@g.us`). |
| Minutos por ráfaga | Ventana para agrupar fotos de la misma persona en una fila (3 por defecto). |
| Token del bot | El token que te da **@BotFather**. |
| Canal o grupo de destino | Dónde se guardan las fotos en Telegram. El bot debe ser **administrador**. |
| ID de la hoja | La parte de la URL de la hoja entre `/d/` y `/edit`. |
| URL del webhook | La URL `/exec` de la aplicación web de Apps Script. |
| Clave secreta | Se genera sola; la misma clave debe estar en `SECRET` del script. |

Columnas de la hoja: **Lote, Fecha, Hora, Grupo, Persona, Cantidad, Fotos, Vista previa, Última actualización**. El script las crea solo; para cambiarlas edita `HEADERS` en Apps Script (el botón **Copiar columnas** de la interfaz las copia al portapapeles).

Notas: el enlace de Telegram lleva el token del bot (quien tenga el enlace puede abrir la foto); si cambias el token, los enlaces antiguos dejan de funcionar. Las fotos solo se archivan mientras el bot esté conectado. Si el webhook falla, el bot reintenta solo (botón **Enviar pendientes** para forzarlo).

### 7.1. Diagnóstico: ¿se perdió una foto?

El botón **Diagnóstico** de la pestaña Fotos (o `GET /api/photos/diagnostico`) muestra lo que ha pasado hoy: fotos **recibidas**, **subidas**, **fallidas**, **pendientes** en cola y mensajes que WhatsApp **no pudo descifrar**.

Cada foto deja una línea en `data/photos-log.jsonl` (`recibida`, `subida`, `fallida`, `no_descifrada`) con su hora y su `messageId`. El archivo rota solo a 1 MB (`photos-log.jsonl.old`).

Cómo interpretar los números:

| Situación | Qué significa |
|---|---|
| `recibidas = subidas` | Todo archivado. |
| `pendientes > 0` | Están en la cola: pulsa **Enviar pendientes** o espera al reintento. |
| `fallidas > 0` | La descarga o la subida a Telegram falló. Mira el error en el registro. |
| `noDescifradas > 0` | WhatsApp no dio la clave de sesión (LID). Esas fotos **no se pueden recuperar**; hay que reenviarlas al grupo. |

Ojo con la hoja: la columna **Fecha** es la del **inicio de la ráfaga**, no la de cada foto. Varias tandas seguidas de la misma persona pueden caer en una sola fila; lo que cuenta es **Cantidad**.

### 7.2. Reportes de resguardo (función separada)

La pestaña **Resguardos** es independiente del archivo de fotos de arriba: no modifica su grupo, su ráfaga, su pestaña `Fotos` ni su subida a Telegram. Sirve para un grupo operativo donde varios resguardos entremezclan sus reportes en las mañanas.

Cómo ordena cada servicio:

- El texto y las fotos de un mismo reporte los envía **la misma persona**; la agrupación se hace por remitente, aunque otros resguardos escriban entre medias.
- El primer reporte cuenta como **Punto 1**. En un servicio simple, después llega el término. En un multipunto, los siguientes reportes del mismo remitente son Punto 2, Punto 3, etc.
- `ORIGEN` se mantiene como origen inicial; `DESTINO` es el punto reportado en ese hito.
- El cierre se reconoce por **`TERMINO DE SERVICIO`** o **`REPORTE FINAL`**, como mensaje independiente o dentro del último reporte.
- Cada punto genera **una fila** en la pestaña configurada (por defecto `Resguardos`), con el texto completo y los enlaces/preview de sus fotos ya subidas a su propio destino de Telegram.
- Telegram puede ser el **mismo bot** del respaldo, pero con un **grupo/canal privado distinto**: se configura su token y su nuevo `chat_id` en la pestaña Resguardos.
- Google Sheets usa un **Apps Script separado** (`google-apps-script-resguardos/`), para no tocar el webhook de Fotos. Los pasos están en [`google-apps-script-resguardos/README.md`](google-apps-script-resguardos/README.md).

Plantilla textual acordada:

```text
*REPORTE DE SERVICIO*
FECHA: 10/12/2026
CUENTA: ADIDAS
PLACA: BM8714
ORIGEN: DINET HUACHIPA
DESTINO: MINKA
TIPO: MULTIPUNTO - 3 PUNTOS
CABINERO: GIRON NOLE BRAYAN
LIBRE:
COPILOTO:
OBSERVACIONES:
```

Los campos sin información quedan en blanco. Para puntos siguientes basta repetir el formato base; lo que no cambie (tipo, cabinero, origen, etc.) se hereda del servicio abierto.

La **IA de Google** (opcional, clave de Google AI Studio) solo interpreta variantes ambiguas, como «llegada a Minka, segundo punto de entrega» o «servicio culminado». La secuencia, el total de puntos y el cierre explícito los determinan las reglas locales, así que si la IA no tiene cuota o falla, el reporte igual se registra. Revisa la cuota activa de tu proyecto en AI Studio; en el nivel gratuito el contenido puede usarse para mejorar productos.

API equivalente: `POST /api/resguardos/test-telegram`, `POST /api/resguardos/test-webhook`, `POST /api/resguardos/test-google`, `GET /api/resguardos/telegram-chats`, `POST /api/resguardos/flush` y `GET /api/resguardos/diagnostico`.

---

## 8. Mensajes programados

La pestaña **Programados** envía un mensaje de texto más adelante, a una persona o a un grupo, sin tener la tablet delante.

| Campo | Qué hace |
|---|---|
| Destino | Grupo elegido de la lista o número de persona. Para personas basta con los **9 dígitos** del móvil: se añade el código de país configurado (51 = Perú por defecto). |
| Mensaje | Hasta 4000 caracteres. |
| Adjunto | Foto **JPG/PNG/WEBP** (máx. 5 MB) o audio **MP3/OGG/M4A** (máx. 16 MB). Opcional: también se puede programar solo texto. |
| Una sola vez | Fecha y hora exactas. |
| Todos los días | Hora fija desde una fecha, con fecha final opcional. |
| Días concretos | Hora fija solo los días marcados (L/M/X/J/V/S/D). |
| Margen | Minutos de gracia si la tablet estaba apagada o sin conexión. |

Cómo funciona:

- Todo se guarda en `data/programados.json`; sobrevive a reinicios y actualizaciones.
- El bot revisa cada 30 s. Si a la hora exacta estaba apagado, envía al arrancar **si aún está dentro del margen**; si el margen ya pasó, esa ocurrencia se omite.
- Un envío fallido se reintenta cada 60 s mientras quede margen.
- Un envío único vencido queda como **Expirado**; los recurrentes pasan a la siguiente fecha.
- Estados: **Pendiente**, **Enviado**, **Cancelado**, **Expirado**.
- **Cancelar** detiene los envíos pero deja el registro; **Eliminar** lo borra.
- El texto se envía tal cual: no pasa por reglas ni por IA.
- Con una **foto**, el texto se envía como pie de foto. Con **audio**, WhatsApp no muestra pies: el texto queda solo como nota en la lista.
- El audio se puede marcar como **nota de voz**; el formato más compatible es OGG.
- Los archivos se guardan en `data/adjuntos/`. Al **Eliminar** un programado se borra su archivo; los adjuntos huérfanos (subidos pero nunca usados) se limpian solos a las 48 h.
- Solo funciona con la tablet encendida y Termux vivo. Si Android mata Termux, no se envía hasta que vuelva a arrancar.

Para grupos, el bot debe seguir siendo miembro. El desplegable se llena con **todos los grupos** en los que participa el número del bot (necesita estar conectado); el botón **Actualizar** los vuelve a leer. Si WhatsApp está desconectado, aparecen solo los grupos que el bot ya vio.

El número de persona se puede escribir de tres formas: `940484142` (9 dígitos, se añade el código de país), `51940484142` (completo) o `+51 940 484 142`. El código de país se cambia en **Ajustes → Mensajes programados**; si lo dejas vacío, hay que escribir siempre el número completo.

La API equivalente: `GET /api/programados`, `POST /api/programados`, `POST /api/programados/:id/cancelar`, `DELETE /api/programados/:id`, `GET /api/groups`, `POST /api/programados/adjuntos` (cuerpo binario) y `GET /api/programados/adjuntos/:id`.

---

## 9. PIN de acceso (opcional)

La interfaz puede pedir un **PIN de 4 dígitos** antes de mostrar nada. Es opcional: si no hay PIN configurado, todo funciona como hasta ahora.

- Se activa en **Ajustes → Seguridad**: escribe el PIN nuevo dos veces y pulsa **Guardar PIN**.
- Al activarlo, esa misma sesión queda abierta; cualquier otro navegador verá la pantalla del PIN, y la API responderá `401` hasta iniciar sesión.
- **Bloqueo por inactividad** (como Windows): si no tocas la interfaz durante el tiempo elegido (por defecto **30 minutos**, de 1 minuto a 4 horas en el desplegable de Seguridad), se bloquea sola y pide el PIN. Mientras sí la usas, la sesión se renueva sin límite: no hay un plazo fijo de horas.
- Botón flotante **🔒 Bloquear** en todas las pestañas para bloquear al momento, y botón **Bloquear ahora** en Seguridad. Bloquear no apaga el bot ni WhatsApp: solo cierra el acceso a la interfaz en ese navegador.
- Tras **5 intentos fallidos** hay una espera que empieza en 30 s y crece hasta 5 min.
- El PIN se guarda **cifrado con hash** (scrypt) en `data/seguridad.json`; nunca en texto plano.
- Para **cambiarlo** o **quitarlo** se pide el PIN actual.
- Si lo olvidas: con acceso a la tablet, borra el archivo y reinicia el bot. El PIN vuelve a estar desactivado.

```bash
rm ~/whatsapp-bot/data/seguridad.json
kill "$(cat ~/whatsapp-bot/data/bot.pid)" 2>/dev/null; bash ~/whatsapp-bot/scripts/launch.sh
```

El PIN protege la página y la API del bot. **No cifra** los datos locales ni sustituye la seguridad de la tablet o de la cuenta de WhatsApp. La interfaz escucha en `127.0.0.1`; si algún día la expones fuera de la tablet, pon HTTPS delante (la cookie no lleva `Secure` porque en local no hay TLS).

La API: `GET /api/auth/estado`, `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/ping`, `POST /api/auth/idle`, `POST /api/auth/pin` y `POST /api/auth/pin/remove`. API y página solo se renuevan con actividad real del usuario (toques, teclado, scroll); una pestaña abierta sin tocarla se bloquea igual aunque siga recibiendo el canal de eventos.

---

## 10. Estructura del proyecto

```
termux/
├── config/default.json      Valores por defecto (versionados)
├── data/                    Datos locales (ignorados por git)
│   ├── auth/                Credenciales de Baileys
│   ├── chats.json           Historial visto por el bot
│   ├── config.json          Tus cambios de configuración
│   ├── photo-queue.json     Fotos pendientes de subir a la hoja
│   ├── photos-log.jsonl     Registro por foto (diagnóstico)
│   ├── resguardos-queue.json Servicios/puntos de resguardo pendientes
│   ├── resguardos-log.jsonl  Registro de resguardos (diagnóstico)
│   ├── seguridad.json       PIN de acceso (hash scrypt; nunca el PIN)
│   ├── programados.json     Mensajes programados (texto y adjuntos)
│   ├── adjuntos/            Fotos y audios de los mensajes programados
│   └── backups/             Copias de config.json
├── public/                  Interfaz web (HTML/CSS/JS)
├── scripts/
│   ├── supervisor.sh        Mantiene el bot vivo y lo reinicia
│   ├── launch.sh            Arranque en segundo plano + abrir la interfaz
│   ├── common.sh            Utilidades de arranque y pidfile
│   └── check.mjs            Comprobación de sintaxis (npm run check)
├── src/
│   ├── index.js             Arranque
│   ├── server.js            API + SSE + archivos estáticos
│   ├── whatsapp.js          Baileys: QR, pairing, mensajes, reconexión
│   ├── photo-archive.js     Fotos → Telegram → Google Sheets (webhook)
│   ├── resguardo-reports.js Reportes de resguardo por remitente (pestaña Resguardos)
│   ├── scheduler.js         Mensajes programados (único, diario, semanal)
│   ├── attachments.js       Validación y almacenamiento de fotos y audios
│   ├── security.js          PIN de acceso, sesión y bloqueo por intentos
│   ├── ai.js                Cliente de Ollama
│   ├── rules.js             Motor de reglas
│   ├── chat-store.js        Historial local
│   ├── config.js            Carga, guardado y validación
│   ├── updates.js           git pull, rollback y guardia de arranque
│   └── logger.js            Registro en memoria y consola
├── google-apps-script/      Script y web app para Google Sheets
│   ├── Code.gs              Recibe el webhook y escribe en la hoja
│   ├── Index.html           Web app con miniaturas
│   └── README.md            Guía de montaje paso a paso
├── google-apps-script-resguardos/ Script separado de reportes de resguardo
│   ├── Code.gs              Webhook de Resguardos (una fila por punto)
│   ├── Index.html           Web app de reportes de resguardo
│   └── README.md            Guía de montaje paso a paso
├── install.sh               Instalación en Termux
├── start.sh                 Arranque manual
└── package.json
```

---

## 11. Comandos útiles

```bash
# arrancar en segundo plano y abrir la interfaz
cd ~/whatsapp-bot && bash scripts/launch.sh

# arrancar en primer plano (el registro sale en la terminal)
cd ~/whatsapp-bot && bash start.sh

# ver el registro
tail -f ~/whatsapp-bot/data/bot.log

# comprobar que responde
curl http://127.0.0.1:8080/api/health

# estado de Ollama
curl http://127.0.0.1:11434/api/tags

# actualizar a mano
cd ~/whatsapp-bot && git pull && npm install --omit=dev --omit=peer --omit=optional

# comprobar la sintaxis de todo el código
cd ~/whatsapp-bot && npm run check

# parar el bot (el supervisor cierra también Node)
kill "$(cat ~/whatsapp-bot/data/bot.pid)"
```

---

## 12. Solución de problemas

**El bot se cae al rato o al cerrar Termux.**
Activa el wakelock (`termux-wake-lock`, lo hace el arranque), quita la optimización de batería a Termux y, en Android 12+, desactiva el *phantom process killer*. Sin PC se puede hacer con depuración inalámbrica y `android-tools` en Termux; si no, con ADB desde un PC una vez:

```bash
adb shell settings put global settings_enable_monitor_phantom_procs false
adb shell device_config put activity_manager max_phantom_processes 2147483647
```

**El QR no aparece.**
Espera unos segundos; el QR se renueva solo. Si el estado es «Error», mira la pestaña Log. Comprueba la hora del sistema: una hora muy desviada rompe el protocolo.

**El código de vinculación no se genera o WhatsApp dice «no se pudo vincular».**
El número debe ser el del teléfono que tiene WhatsApp, con código de país, solo dígitos y **sin el 0 inicial**. Comprueba también que escribes el código en el teléfono (no en la tablet) y antes de que caduque (60 s). Si el teléfono dice «No se pudo vincular», revisa que no tengas ya 4 dispositivos vinculados y que WhatsApp esté actualizado. Si la cuenta exige *passkey*, este método no sirve: usa el QR.

**Ollama no responde / la IA tarda.**
Comprueba `curl http://127.0.0.1:11434/api/tags`. Si el modelo no está, `ollama pull qwen3:8b`. En CPU el *prompt processing* es lento: baja el contexto a 2048 y el historial a 4 mensajes. Deja el modelo cargado con `OLLAMA_KEEP_ALIVE=30m`.

**La tablet se calienta o va lenta.**
Baja a `qwen3:4b`, reduce `maxTokens` y `contextTokens`, o desactiva la IA y usa solo reglas.

**La actualización falla.**
Suele ser por cambios locales sin confirmar. En Termux:

```bash
cd ~/whatsapp-bot
git status
git stash        # guarda tus cambios
```

Y vuelve a intentarlo. Si el bot no arranca tras actualizar, el supervisor restaura la versión anterior tras 3 intentos; también puedes usar **Restaurar versión anterior**.

**Un mensaje programado no se envió.**
Mira la pestaña **Programados**: si está **Expirado**, la tablet estaba apagada o Termux muerto más tiempo que el margen configurado. Si está **Pendiente** con un error, revisa que el número tenga código de país y que el bot siga siendo miembro del grupo. Sube el margen si sueles tener la tablet apagada a esa hora.

**Un mensaje programado con foto o audio falla.**
Comprueba el formato y el tamaño: foto JPG/PNG/WEBP hasta 5 MB, audio MP3/OGG/M4A hasta 16 MB. Si el aviso dice que el adjunto ya no existe, vuelve a subirlo (los archivos están en `data/adjuntos/` y se borran al eliminar el programado). Para nota de voz, el formato más compatible es OGG.

**Olvidé el PIN de la interfaz.**
Con acceso a la tablet, borra `data/seguridad.json` y reinicia el bot: el PIN queda desactivado. No hay recuperación desde la propia interfaz, a propósito.

**La interfaz pide el PIN una y otra vez.**
Es el bloqueo por inactividad: si nadie toca la interfaz durante el tiempo elegido en **Ajustes → Seguridad** (30 min por defecto), se bloquea y hay que poner el PIN. Sube ese tiempo si te molesta. La sesión también se pierde si borras los datos del navegador. Si el PIN es correcto pero vuelve a pedirlo estando en uso, comprueba que la hora de la tablet es la correcta (el vencimiento se calcula con la hora local). Durante 5 intentos fallidos hay una espera de 30 s que crece hasta 5 min.

**Quiero empezar de cero con WhatsApp.**
Desvincular desde la interfaz. Borra `data/auth/` y vuelve a conectar.

**Un reporte de resguardo quedó mezclado o incompleto.**
Comprueba en la pestaña **Resguardos** que el grupo configurado, el destino de Telegram y el webhook sean los de esta función (no los de Fotos). El texto y las fotos de cada punto deben enviarlos la misma persona; si el siguiente punto todavía no llegó, la fila queda `EN CURSO`. Si falta `TERMINO DE SERVICIO`/`REPORTE FINAL`, quedará pendiente de cierre hasta que llegue o expire por inactividad. Pulsa **Diagnóstico** y **Enviar pendientes** en Resguardos para ver la cola.

**Faltan fotos en la hoja o en el visor.**
Pulsa **Diagnóstico** en la pestaña Fotos. Si `pendientes > 0`, pulsa **Enviar pendientes**. Si `noDescifradas > 0`, WhatsApp no entregó la clave de ese mensaje (direcciones LID) y esa foto no se puede recuperar: hay que reenviarla al grupo. Recuerda que la **Fecha** de la hoja es la del inicio de la ráfaga, así que varias tandas pueden compartir fila: compara **Cantidad**, no el número de filas.

---

## 13. Límites y riesgos

- **Cliente no oficial:** riesgo real de restricción. Número secundario, volumen bajo, sin envíos masivos.
- **Passkey:** algunas cuentas la exigen al vincular; ni Baileys ni whatsapp-web.js la soportan.
- **Android puede matar el proceso** aunque haya wakelock. Es la parte más frágil de esta arquitectura. Por eso existen el supervisor y Termux:Boot.
- **Historial:** el bot solo ve los mensajes que llegan mientras está conectado. No descarga el historial completo de WhatsApp.
- **IA local:** calidad y velocidad dependen del modelo y del hardware. No es comparable a un modelo grande en la nube.
- **PIN:** protege el acceso casual a la interfaz, pero los datos y la sesión de WhatsApp siguen guardados sin cifrar en la tablet. No sustituye bloquear el dispositivo ni la verificación en dos pasos de WhatsApp.
- **Google Play** rechaza apps que automatizan WhatsApp. Distribución por APK/sideload o F-Droid.
- Si el uso es comercial o regulado, la vía correcta es la **Cloud API oficial de Meta** (sin QR y con plantillas aprobadas).

---

## 14. Ideas para ampliar

- Webhook a un CRM.
- Archivar también vídeos (con el límite de 20 MB de la API de Telegram).
- Panel de métricas por día.
- Múltiples números (varias sesiones).
- Modo «solo responder a contactos guardados».
- Resumen diario por Telegram.

El código está separado por módulos para que cada cosa se pueda cambiar sin tocar las demás.
