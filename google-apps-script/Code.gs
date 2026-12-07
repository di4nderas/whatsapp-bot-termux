/**
 * Archivo de fotos de WhatsApp en Telegram + Google Sheets.
 *
 * Instrucciones rápidas:
 * 1. Crea una hoja de Google y copia su ID (la parte entre /d/ y /edit).
 * 2. Extensiones → Apps Script.
 * 3. Pega este archivo como Code.gs y crea Index.html con el otro archivo.
 * 4. Pega la clave secreta que genera la interfaz del bot en SECRET (opcional).
 * 5. Implementar → Nueva implementación → Aplicación web.
 *    - Ejecutar como: yo
 *    - Quién tiene acceso: cualquier persona
 * 6. Copia la URL que termina en /exec y pégala en la pestaña Fotos del bot.
 */

const SECRET = ""; // Pega aquí la clave secreta de la interfaz del bot. Vacío = no comprobar.
const SHEET_NAME_DEFAULT = "Fotos";

const HEADERS = [
  "Lote",
  "Fecha",
  "Hora",
  "Grupo",
  "Persona",
  "Cantidad",
  "Fotos",
  "Vista previa",
  "Última actualización",
];

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || "{}");

    if (SECRET && body.secret !== SECRET) {
      return json({ ok: false, error: "Clave secreta incorrecta" });
    }

    const stored = PropertiesService.getScriptProperties();
    const sheetId = body.sheetId || stored.getProperty("SHEET_ID");
    const sheetName = body.sheetName || stored.getProperty("SHEET_NAME") || SHEET_NAME_DEFAULT;

    if (!sheetId) {
      return json({ ok: false, error: "Falta el ID de la hoja de Google" });
    }

    if (body.sheetId) {
      stored.setProperties({ SHEET_ID: sheetId, SHEET_NAME: sheetName }, false);
    }

    const sheet = getSheet(sheetId, sheetName);
    ensureHeaders(sheet);

    if (body.test) {
      return json({
        ok: true,
        message: "Webhook conectado",
        sheet: sheet.getName(),
        rows: Math.max(0, sheet.getLastRow() - 1),
      });
    }

    if (!body.batchId || !Array.isArray(body.items) || body.items.length === 0) {
      return json({ ok: false, error: "El lote no tiene fotos" });
    }

    upsertRow(sheet, body);
    return json({ ok: true, batchId: body.batchId, count: body.items.length });
  } catch (error) {
    return json({ ok: false, error: error.message });
  }
}

function doGet() {
  return HtmlService.createTemplateFromFile("Index")
    .evaluate()
    .setTitle("Fotos de WhatsApp")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

/**
 * Devuelve las filas para la web app. La llama Index.html con google.script.run.
 */
function getRows() {
  const stored = PropertiesService.getScriptProperties();
  const sheetId = stored.getProperty("SHEET_ID");
  const sheetName = stored.getProperty("SHEET_NAME") || SHEET_NAME_DEFAULT;

  if (!sheetId) {
    throw new Error(
      "Todavía no hay una hoja configurada. Envía una prueba desde la pestaña Fotos del bot.",
    );
  }

  const sheet = getSheet(sheetId, sheetName);
  ensureHeaders(sheet);

  const values = sheet.getDataRange().getValues();
  if (values.length < 2) {
    return { rows: [], sheetUrl: sheet.getParent().getUrl(), sheetName: sheet.getName() };
  }

  const headers = values.shift().map((value) => String(value));
  const index = {};
  headers.forEach((header, position) => {
    index[header] = position;
  });

  const rows = values
    .filter((row) => row[index["Lote"]])
    .map((row) => ({
      lote: cell(row, index, "Lote"),
      fecha: formatDate(cell(row, index, "Fecha")),
      hora: formatTime(cell(row, index, "Hora")),
      grupo: cell(row, index, "Grupo"),
      persona: cell(row, index, "Persona"),
      cantidad: Number(cell(row, index, "Cantidad")) || 0,
      fotos: parseUrls(cell(row, index, "Fotos")),
      previews: parseUrls(cell(row, index, "Vista previa")),
      actualizado: formatDate(cell(row, index, "Última actualización")),
    }))
    .reverse();

  return {
    rows,
    sheetUrl: sheet.getParent().getUrl(),
    sheetName: sheet.getName(),
  };
}

/**
 * Crea o actualiza la fila del lote. El bot envía el mismo batchId mientras
 * dura una ráfaga, así que las fotos de una misma persona no se duplican.
 */
function upsertRow(sheet, body) {
  ensureHeaders(sheet);

  const headers = sheet
    .getRange(1, 1, 1, Math.max(1, sheet.getLastColumn()))
    .getValues()[0]
    .map((value) => String(value));
  const index = {};
  headers.forEach((header, position) => {
    index[header] = position;
  });

  const loteColumn = (index["Lote"] || 0) + 1;
  const lastRow = sheet.getLastRow();
  let targetRow = 0;

  if (lastRow >= 2) {
    const lotes = sheet.getRange(2, loteColumn, lastRow - 1, 1).getValues();
    for (let i = lotes.length - 1; i >= 0; i -= 1) {
      if (String(lotes[i][0]) === String(body.batchId)) {
        targetRow = i + 2;
        break;
      }
    }
  }

  const urls = (body.items || []).map((item) => item.url).filter(Boolean);
  const previews = (body.items || [])
    .map((item) => item.preview || item.url)
    .filter(Boolean);
  const createdAt = body.createdAt ? new Date(body.createdAt) : new Date();
  const timezone = Session.getScriptTimeZone();

  const values = {
    Lote: body.batchId,
    Fecha: Utilities.formatDate(createdAt, timezone, "dd/MM/yyyy"),
    Hora: Utilities.formatDate(createdAt, timezone, "HH:mm"),
    Grupo: body.group || "",
    Persona: body.sender || "",
    Cantidad: urls.length,
    Fotos: urls.join("\n"),
    "Vista previa": previews.join("\n"),
    "Última actualización": new Date(),
  };

  const row = HEADERS.map((header) => values[header] ?? "");
  if (targetRow) {
    sheet.getRange(targetRow, 1, 1, HEADERS.length).setValues([row]);
  } else {
    sheet.appendRow(row);
  }
}

function getSheet(sheetId, sheetName) {
  const spreadsheet = SpreadsheetApp.openById(sheetId);
  return spreadsheet.getSheetByName(sheetName) || spreadsheet.insertSheet(sheetName);
}

function ensureHeaders(sheet) {
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    const header = sheet.getRange(1, 1, 1, HEADERS.length);
    header.setFontWeight("bold");
    header.setBackground("#e8f0fe");
    sheet.setFrozenRows(1);
    return;
  }

  const current = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
  if (current.join("|") !== HEADERS.join("|") && sheet.getLastRow() === 1) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  }
}

function cell(row, index, header) {
  const position = index[header];
  return typeof position === "number" ? row[position] : "";
}

function parseUrls(value) {
  if (!value) return [];
  return String(value)
    .split(/\n+/)
    .map((url) => url.trim())
    .filter(Boolean);
}

function formatDate(value) {
  if (!value) return "";
  if (Object.prototype.toString.call(value) === "[object Date]") {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "dd/MM/yyyy");
  }
  return String(value);
}

function formatTime(value) {
  if (!value) return "";
  if (Object.prototype.toString.call(value) === "[object Date]") {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "HH:mm");
  }
  return String(value);
}

function json(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
