# Resguardos: Telegram + Google Sheets

Esta función es **independiente** del archivo de fotos de respaldo. No modifica
el grupo, el bot, el webhook ni la pestaña `Fotos` que ya funcionan.

## Qué hace

- Recibe reportes textuales de un grupo de WhatsApp de resguardos.
- Cada servicio pertenece a un remitente.
- El primer reporte cuenta como **Punto 1**; los siguientes mensajes del mismo
  remitente avanzan a Punto 2, Punto 3, etc.
- Las fotos enviadas por el mismo remitente se anexan al punto abierto.
- `TERMINO DE SERVICIO` o `REPORTE FINAL` cierra el servicio.
- Sube las fotos a Telegram (documento original) y escribe **una fila por
  punto reportado** en la pestaña configurada, por defecto `Resguardos`.
- El visor web agrupa esos puntos y muestra **un solo renglón por servicio**
  (placa + remitente + fecha), sumando fotos, textos y puntos. El botón
  **Ver reporte** abre una ficha con los campos ordenados, la fecha y hora de
  envío de cada punto, y los datos del personal.
- Las miniaturas se abren en un visor interno: no descargan el archivo.
- La IA de Google es opcional: solo interpreta variantes ambiguas (por ejemplo,
  “llegada a Minka, segundo punto”, “servicio culminado”). Las reglas de
  secuencia, tipo, total de puntos y término se determinan localmente.

## Paso 1 — Nuevo destino de Telegram (mismo bot, nuevo grupo)

No necesitas crear otro bot: puede ser el mismo del respaldo, pero con un
**grupo/canal privado distinto y separado**.

1. Crea un grupo privado, por ejemplo `Resguardos - Fotos`.
2. Añade el bot actual como administrador, con permiso para enviar mensajes y
   documentos.
3. Envía un mensaje o una foto en ese grupo para que aparezca al detectar
   chats recientes.
4. En la pestaña **Resguardos** del bot pega:
   - el mismo token del bot, si quieres reutilizarlo, u otro token si prefieres
     un bot independiente;
   - el nuevo `chat_id` detectado.
5. Pulsa **Probar Telegram** desde Resguardos.

> El token puede compartirse porque identifica al bot; lo que debe ser
> distinto es el `chat_id` de destino. La configuración de Fotos no cambia.

## Paso 2 — Crear el Apps Script de Resguardos (proyecto separado)

Para no tocar el webhook de Fotos:

1. Crea una hoja nueva o usa la misma hoja de cálculo, pero una pestaña
   distinta (`Resguardos` por defecto).
2. Entra a [script.google.com](https://script.google.com) y crea un
   **proyecto nuevo y separado** (no el del archivo de fotos).
3. Borra el contenido de `Code.gs` y pega el archivo [`Code.gs`](Code.gs) de
   esta carpeta.
4. Haz clic en **+ → HTML**, nómbralo **exactamente** `Index`, borra su
   contenido y pega el archivo [`Index.html`](Index.html) de esta carpeta.
   Ese `Index.html` es solo el visor web de Resguardos; el de Fotos queda intacto.
5. En la pestaña **Resguardos** del bot genera una clave secreta y pégala en la
   primera línea del script:

   ```js
   const SECRET = "tu-clave";
   ```

6. Haz clic en **Implementar → Nueva implementación**.
   - Tipo: **Aplicación web**
   - Ejecutar como: **yo**
   - Quién tiene acceso: **cualquier persona**
7. Copia la URL `/exec` y pégala en la pestaña **Resguardos** del bot.
8. Configura también el ID de la hoja y el nombre de pestaña (`Resguardos`).

Si luego cambias `Code.gs`, crea una **nueva versión** de la implementación.

### Si la web app muestra 0 reportes pero la hoja sí tiene datos

El visor muestra la versión junto al subtítulo y el diagnóstico dentro de
**Detalles técnicos**, al pie de la tabla:

```text
Hoja «Libro» · pestaña «Resguardos» · 57 fila(s) · encabezado en fila 1 […] · visor 2026-12-11a
```

- **La versión no cambia** (`visor …`) → la web app sigue ejecutando una versión
  vieja. Crea una **nueva versión** de la implementación y vuelve a abrir el
  `/exec`.
- **Muestra otra hoja o «pestaña X» distinta** → la URL `/exec` pertenece a otro
  proyecto/hoja. Usa la URL del proyecto de Resguardos y pulsa **Probar webhook**
  en el bot para guardar el ID correcto.
- **Muestra la hoja y pestaña correctas pero 0 filas** → el encabezado no se
  reconoce en las primeras 20 filas; revisa que existan las columnas `Reporte` y
  `Texto completo`.

## Paso 3 — Configurar la pestaña Resguardos del bot

1. Activa **Resguardos**.
2. Grupo de WhatsApp de reportes: selecciónalo con **Ver grupos detectados**.
3. Minutos de inactividad: por defecto 240 (4 horas) para cerrar servicios que
   no recibieron término.
4. Telegram: token y nuevo grupo/canal.
5. Google Sheets: ID, pestaña `Resguardos`, webhook nuevo y clave secreta.
6. IA de Google (opcional): active solo si quieres interpretación de variantes;
   pega tu API key de Google AI Studio y deja el modelo por defecto.
7. Guarda y prueba Telegram, webhook y, si aplica, la IA.

## Plantilla acordada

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

- El primer reporte cuenta como **Punto 1**.
- Los siguientes reportes del mismo remitente son Punto 2, Punto 3, etc.
- Para un servicio simple solo habrá Punto 1 y después el término.
- El cierre se reconoce por `TERMINO DE SERVICIO` o `REPORTE FINAL` como
  mensaje independiente o dentro del último reporte.
- Los campos vacíos quedan en blanco.

## Notas

- Las fotos de resguardos no pasan por la función de respaldo de Fotos.
- El bot no responde nada en el grupo de resguardos.
- Si la tablet se reinicia, los servicios abiertos y fotos pendientes se
  recuperan desde `data/resguardos-queue.json`.
- El nivel gratuito de Google AI Studio tiene cuotas por proyecto/modelo y su
  contenido puede usarse para mejorar productos; revisa los límites activos en
  AI Studio antes de depender de la IA.
