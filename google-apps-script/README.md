# Archivo de fotos: Telegram + Google Sheets

Cada foto que se envíe al grupo de WhatsApp configurado se guarda en **Telegram**
(sin comprimir) y el bot registra los enlaces en una **hoja de Google** a través
de un **webhook de Apps Script**. Las fotos de una misma persona que llegan
seguidas (una "ráfaga") se agrupan en **una sola fila**.

Solo se archivan **fotos**. Los vídeos se ignoran.

---

## Paso 1 — Crear el bot de Telegram

1. Abre Telegram y escribe a **@BotFather**.
2. Envía `/newbot`, ponle un nombre y un nombre de usuario (debe terminar en `bot`).
3. BotFather te da un **token** con este aspecto: `123456789:AA...`. Cópialo.
4. Crea un **canal privado** (o grupo) donde quieras guardar las fotos.
5. Añade tu bot como **administrador** del canal con permiso para publicar.
   Sin esto no podrá subir nada.
6. Anota el **ID del canal**: si es público es `@sunombre`; si es privado,
   consíguelo con el botón **"Ver chats recientes"** de la pestaña Fotos
   (primero publica algo en el canal para que aparezca).

## Paso 2 — Crear la hoja y el script

1. Crea una hoja nueva en [sheets.new](https://sheets.new).
2. Copia el **ID de la hoja**: es la parte de la URL entre `/d/` y `/edit`
   (una cadena larga de letras y números).
3. Menú **Extensiones → Apps Script**.
4. Borra el contenido de `Code.gs` y pega el archivo
   [`Code.gs`](Code.gs) de esta carpeta.
5. En Apps Script, haz clic en **+ → HTML** y nómbralo **exactamente** `Index`.
   Borra su contenido y pega el archivo [`Index.html`](Index.html).
6. (Opcional, recomendado) Copia la **clave secreta** que genera la pestaña
   Fotos del bot con el botón **"Generar"** y pégala en la primera línea:
   `const SECRET = "tu-clave";`
7. Haz clic en **Implementar → Nueva implementación**.
   - Tipo: **Aplicación web**
   - Descripción: la que quieras
   - Ejecutar como: **yo**
   - Quién tiene acceso: **cualquier persona**
8. Copia la **URL de la aplicación web** (termina en `/exec`).

> Si más adelante cambias el código del script, usa
> **Implementar → Gestionar implementaciones → ✏️ → Nueva versión** para que
> los cambios se apliquen.

## Paso 3 — Configurar la pestaña Fotos del bot

En la interfaz del bot (`http://127.0.0.1:8080`), pestaña **Fotos**:

1. Marca **Activar el archivo de fotos**.
2. **Grupo de WhatsApp**: pulsa **Ver grupos detectados** y toca el grupo que
   quieres archivar (rellena el código `...@g.us`). También puedes escribir su
   nombre exacto.
3. **Minutos por ráfaga**: cuánto tiempo se agrupan las fotos de una misma
   persona en la misma fila (por defecto 3 minutos).
4. **Telegram**: pega el **token** y el **canal o grupo de destino**.
   Pulsa **Probar Telegram** (debe mandar un mensaje de prueba).
5. **Google Sheets**: pega el **ID de la hoja**, el nombre de la pestaña
   (`Fotos` por defecto) y la **URL del webhook** del paso 2.
6. **Clave secreta**: genera una y pégala también en Apps Script (paso 2.6).
7. Pulsa **Guardar configuración de fotos** y después **Probar webhook**.
   Debe responder ✅ con el nombre de la hoja.
8. El botón **Copiar columnas** copia los encabezados por si quieres crearlos
   a mano en la hoja (normalmente no hace falta: el script los crea solo).

## Paso 4 — Usarlo

1. Envía una foto al grupo configurado.
2. En segundos el bot la sube a Telegram y la hoja se actualiza: una fila por
   ráfaga, con fecha, grupo, persona, cantidad y los enlaces.
3. Para **ver las fotos** abre de nuevo en Apps Script
   **Implementar → Gestionar implementaciones** y copia la **URL de la
   aplicación web** (la de `/exec`). Ábrela en cualquier navegador: es una
   tabla con miniaturas, buscador y botón "Abrir hoja".

> También puedes enviar una foto desde tu propio teléfono al grupo: la bot
> la archiva igual (aparece como "Yo" o con tu nombre).

---

## Notas y límites

- Las fotos se suben como **documento original**, sin recompresión.
- El enlace directo de Telegram incluye el token del bot: cualquiera con el
  enlace puede abrir la foto. Si cambias el token en BotFather, los enlaces
  antiguos dejan de funcionar.
- Las fotos solo se archivan **mientras el bot esté conectado**. No hay forma
  de recuperar el historial anterior.
- Las fotos "ver una vez" y stickers no se archivan.
- El webhook se reintenta automáticamente si Google no responde; el botón
  **Enviar pendientes** fuerza el reintento a mano.
- La web app se hospeda en Google: puedes abrirla desde cualquier lugar sin
  exponer la tablet.

## Problemas frecuentes

| Síntoma | Causa y solución |
| --- | --- |
| "Probar Telegram" falla con `chat not found` | El ID del canal está mal o el bot no es administrador del canal. |
| "Probar Telegram" falla con `unauthorized` | El token está mal. Cópialo otra vez desde BotFather. |
| La foto se sube a Telegram pero la hoja no se actualiza | El webhook está mal o la clave secreta no coincide. Pulsa **Probar webhook** y revisa el registro del bot. |
| El webhook responde "Clave secreta incorrecta" | La `SECRET` de `Code.gs` y la de la interfaz son distintas. Cópialas de nuevo. |
| La web app dice que falta la hoja | Pulsa **Probar webhook** una vez: guarda el ID de la hoja en el script. |
| No aparece el grupo en "Ver grupos detectados" | WhatsApp no está conectado o el bot no está en ese grupo. Añádelo y reintenta. |
| La fila no se completa cuando llegan más fotos | Comprueba que el grupo configurado es el mismo y que el bot sigue conectado. |
