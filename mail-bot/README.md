# Bot de correo — Alertas de solicitud de resguardo

Vigila un buzón de Microsoft 365 y avisa en la tablet **solo** cuando llega un
correo que pide resguardo. No envía nada: por ahora únicamente lee.

Es independiente del bot de WhatsApp, aunque vive en el mismo repositorio.

## Qué detecta

El filtro gira en torno a **“resguardo” / “resguardos”**, pero no se fía de una
sola palabra. Se ha probado con estos correos reales:

| Correo | Dónde está la señal | Cómo lo trata |
|---|---|---|
| `RESGUARDO ADIDAS ECOM 07.12.26` | asunto | Alerta + lee el Excel |
| `ANEXO 02 DEL 10.12` | solo el cuerpo: “asignar resguardo/s” | Alerta + lee el Excel |
| `RE: ADIDAS / SOLICITUD DE RESGUARDO / ...` | asunto y cuerpo | Alerta + lee el Excel |
| `SOLICITUD DE RESGUARDO KAHAN` | asunto + tabla dentro del correo | Alerta + lee la tabla |
| `RE: gracias por el resguardo` | solo la palabra | **No avisa** |
| Boletín interno o respuesta automática | — | **No avisa** |

Reglas, en corto:

- Suma puntos si el asunto dice “resguardo”, si el cuerpo pide resguardo/s,
  si trae Excel o si trae una tabla con la programación.
- Necesita **contenido real** (Excel, tabla o una petición). Un simple
  “gracias por el resguardo” no dispara la alerta.
- Ignora `no-reply`, rebotes y respuestas automáticas.
- **No repite aviso** del mismo hilo: si la misma solicitud llega reenviada
  varias veces, solo suena una vez. Si el contenido cambia de verdad, vuelve
  a avisar.

## Qué hace al detectarlo

1. Lanza notificación de prioridad máxima, con vibración.
2. Reproduce tu sonido (`sonidos/alerta.mp3`) en bucle hasta que pulses
   **Silenciar** en la notificación.
3. Escribe un resumen en el registro: fechas, turnos, número de unidades,
   destinos y los cambios (“Se adicionó tienda ORIGINALS ESPINAR”).
4. Guarda el correo como visto para no repetirlo tras un reinicio.

## Comandos

Desde `~/whatsapp-bot/mail-bot`:

| Comando | Qué hace |
|---|---|
| `node scripts/configurar.mjs` | Pide y guarda los IDs de Azure y el buzón |
| `node scripts/login.mjs` | Login con código de Microsoft (una vez) |
| `node scripts/list.mjs` | Lista los últimos correos |
| `node scripts/revisar.mjs 20` | Enseña qué alertaría, **sin sonido** |
| `node scripts/revisar.mjs 20 --sonar` | Igual, pero lanzando la alerta real |
| `node scripts/probar-alerta.mjs` | Prueba notificación + sonido |
| `bash scripts/arrancar.sh` | Deja el vigilante funcionando 24/7 |
| `bash scripts/detener.sh` | Lo detiene |
| `tail -f data/monitor.log` | Ver qué está pasando |

### Flujo la primera vez

```bash
cd ~/whatsapp-bot/mail-bot
npm install
node scripts/configurar.mjs
node scripts/login.mjs
node scripts/revisar.mjs 20
node scripts/probar-alerta.mjs
bash scripts/arrancar.sh
```

`npm install` solo instala `xlsx` (para leer los Excel adjuntos).

## Sonido

Guarda tu MP3 en `sonidos/alerta.mp3`:

```bash
cp /sdcard/Download/mi-alerta.mp3 ~/whatsapp-bot/mail-bot/sonidos/alerta.mp3
```

Si no hay archivo, avisa con la notificación y la vibración del sistema, pero
sin repetir sonido.

Necesita **Termux:API** (app de F-Droid) y `pkg install termux-api`.
Comprueba con:

```bash
termux-notification --help
```

## Arranque automático

Para que arranque al encender la tablet, dentro de `~/.termux/boot/`:

```bash
mkdir -p ~/.termux/boot
cat > ~/.termux/boot/start-mail-bot <<'EOF'
#!/data/data/com.termux/files/usr/bin/sh
termux-wake-lock
sleep 20
cd ~/whatsapp-bot/mail-bot && bash scripts/arrancar.sh
EOF
chmod +x ~/.termux/boot/start-mail-bot
```

## Configuración

`data/config.json`:

```json
{
  "tenantId": "...",
  "clientId": "...",
  "mailbox": "",
  "pollSeconds": 90,
  "soundFile": "",
  "loops": 10
}
```

- `mailbox`: vacío = tu propio buzón.
- `pollSeconds`: cada cuánto mira (mínimo 30).
- `soundFile`: ruta a tu MP3. Vacío = `sonidos/alerta.mp3`.
- `loops`: cuántas veces repite el sonido (1–60).

## Permisos en Azure

Todos como **permisos delegados** de Microsoft Graph:

- [x] `Mail.Read`
- [x] `Mail.Send`
- [x] `offline_access`
- [x] `User.Read`

Y en **Autenticación** → **Permitir flujos de cliente públicos: Sí**.

El envío (`Mail.Send`) está pedido pero el bot **todavía no envía nada**.
Se usará más adelante, con aprobación previa.

## Datos sensibles

- `data/config.json` — IDs y buzón
- `data/tokens.json` — token de sesión. **No lo compartas.**
- `data/state.json` — correos ya vistos
- `data/monitor.log` — registro

Todo esto está en `.gitignore`.

## Pendiente

1. Probar con tus correos reales (`revisar.mjs`) y ajustar palabras si hace falta.
2. Enviar el resumen también a Telegram, si lo quieres en el móvil.
3. Soporte de PDF adjunto.
4. Respuestas preparadas (borrador + aprobar).
