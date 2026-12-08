# Bot de correo — Alertas de programación con resguardo

Lee un buzón de Microsoft 365 **solo para leer** y, más adelante, avisará con
sonido cuando llegue un correo de programación de unidades que requieren
resguardo.

Esta carpeta es independiente del bot de WhatsApp. No comparten configuración
ni proceso.

## Qué hace por ahora

| Script | Qué hace |
|---|---|
| `configurar` | Guarda el ID de inquilino, el ID de app y el buzón |
| `login` | Inicia sesión una vez con un código de Microsoft |
| `list` | Muestra los últimos correos (solo lectura) |
| `send-test` | Envía un correo de prueba a ti mismo (pide `--confirmar`) |

## En la tablet (Termux)

Si has traído esta carpeta con el repo, está en `~/whatsapp-bot/mail-bot`:

```bash
cd ~/whatsapp-bot/mail-bot
node scripts/configurar.mjs
node scripts/login.mjs
node scripts/list.mjs
```

No hace falta `npm install`: los scripts solo usan módulos que ya vienen con
Node.

### Si el buzón es compartido

En `configurar` escribe la dirección del buzón (ej. `resguardos@dinet.com`).
Los permisos necesarios en Azure son:

- `Mail.Read.Shared` — leer ese buzón
- `Mail.Send.Shared` — enviar como ese buzón (solo si se activa el envío)
- `offline_access` y `User.Read`

Además, tu cuenta necesita **Acceso total** y **Enviar como** sobre esa
bandeja; eso lo concede IT, no Azure.

### Si el buzón es tuyo

Deja la dirección vacía. Permisos:

- `Mail.Read` y `Mail.Send`
- `offline_access` y `User.Read`

## Login por código

`node scripts/login.mjs` muestra algo así:

```
Abre esta web: https://microsoft.com/devicelogin
Escribe este código: ABCD-1234
```

Abres la web en el móvil u ordenador, escribes el código, aceptas, y la tablet
queda autenticada. La sesión se guarda en `data/tokens.json` y se renueva sola.

Si caduca o se revoca: vuelve a ejecutar `node scripts/login.mjs`.

## Datos sensibles

- `data/config.json` — IDs de la app y buzón (no son secretos, pero no se suben)
- `data/tokens.json` — token de acceso. **Nunca lo compartas ni lo subas.**

La carpeta `data/` está en `.gitignore`.

## Permisos en Azure (resumen)

En **Permisos de API** → Microsoft Graph → Permisos delegados:

- [x] `Mail.Read`
- [x] `Mail.Send`
- [x] `offline_access`
- [x] `User.Read`
- [ ] `Mail.Read.Shared` — solo si el buzón es compartido
- [ ] `Mail.Send.Shared` — solo si se enviará como ese buzón

Y en **Autenticación** → **Permitir flujos de cliente públicos: Sí**.

## Siguiente fase

Cuando `list` muestre correos, se añadirá:

1. Filtro de asunto/cuerpo: "programación", "resguardo", "unidades".
2. Lectura de adjuntos (Excel, imágenes, tablas HTML).
3. Resumen con IA.
4. Alerta sonora con `termux-media-player` y notificación.
