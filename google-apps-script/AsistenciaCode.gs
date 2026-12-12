/**
 * Asistencia de WhatsApp -> Telegram (fotos, las sube el bot) + Google Sheets.
 *
 * Proyecto de Apps Script INDEPENDIENTE (no tocar el de Fotos ni el de
 * Resguardos):
 * 1. Crea una hoja de Google y copia su ID (la parte entre /d/ y /edit).
 * 2. Extensiones -> Apps Script: borra el contenido y pega este archivo.
 * 3. Pega en SECRET la misma clave que generaste en la pestaña Asistencia.
 * 4. Implementar -> Nueva implementación -> Aplicación web
 *    (Ejecutar como: yo / Quién tiene acceso: cualquier persona).
 * 5. Copia la URL /exec y pégala en el webhook de la pestaña Asistencia.
 *
 * El bot envía el mismo reportId mientras dura el día de una persona;
 * esta hoja actualiza esa misma fila en vez de duplicarla.
 */

const SECRET = ""; // Pega aquí la clave secreta de la interfaz (pestaña Asistencia).
const SHEET_ID = ""; // Opcional: fija el ID de la hoja si no quieres depender del bot.
const SHEET_NAME_DEFAULT = "Asistencia";

const HEADERS = [
  "Registro",
  "Fecha",
  "Persona",
  "Número",
  "Entrada",
  "Salida",
  "Estado",
  "Texto",
  "Cantidad",
  "Fotos",
  "Vista previa",
  "Ubicación",
  "IA",
  "Última actualización",
];

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || "{}");

    if (SECRET && body.secret !== SECRET) {
      return json({ ok: false, error: "Clave secreta incorrecta" });
    }

    const stored = PropertiesService.getScriptProperties();
    const sheetId = body.sheetId || stored.getProperty("SHEET_ID") || SHEET_ID;
    const sheetName = body.sheetName || stored.getProperty("SHEET_NAME") || SHEET_NAME_DEFAULT;

    if (!sheetId) {
      return json({ ok: false, error: "Falta el ID de la hoja de Google" });
    }

    if (body.sheetId || body.sheetName) {
      stored.setProperties({ SHEET_ID: sheetId, SHEET_NAME: sheetName }, false);
    }

    const sheet = getSheet(sheetId, sheetName);
    ensureHeaders(sheet);

    if (body.test) {
      return json({
        ok: true,
        message: "Webhook de Asistencia conectado",
        sheet: sheet.getName(),
        rows: Math.max(0, sheet.getLastRow() - 1),
      });
    }

    if (!body.reportId) {
      return json({ ok: false, error: "El registro no tiene reportId" });
    }

    upsertRow(sheet, body);
    return json({ ok: true, reportId: body.reportId, count: (body.items || []).length });
  } catch (error) {
    return json({ ok: false, error: error.message });
  }
}

function doGet() {
  return ContentService.createTextOutput("Asistencia: webhook activo. Usa la pestaña Asistencia del bot.");
}

function upsertRow(sheet, body) {
  ensureHeaders(sheet);

  const lastRow = sheet.getLastRow();
  let targetRow = 0;
  if (lastRow >= 2) {
    const ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (let i = ids.length - 1; i >= 0; i -= 1) {
      if (String(ids[i][0]) === String(body.reportId)) {
        targetRow = i + 2;
        break;
      }
    }
  }

  const timezone = Session.getScriptTimeZone();
  const timeOf = (iso) => (iso ? Utilities.formatDate(new Date(iso), timezone, "HH:mm") : "");
  const fecha = formatDay(body.day, timezone);
  const urls = (body.items || []).map((item) => item.url).filter(Boolean);
  const previews = (body.items || []).map((item) => item.preview || item.url).filter(Boolean);
  const texto = (body.texts || [])
    .map((entry) => {
      const hora = timeOf(new Date(entry.at).toISOString());
      return `${hora} [${entry.kind || "texto"}${entry.source === "ia" ? " · IA" : ""}] ${entry.text || ""}`;
    })
    .join("\n");
  const ubicacion = body.location
    ? [body.location.name || "", body.location.address || "", `(${body.location.latitude}, ${body.location.longitude})`]
        .map((part) => String(part).trim())
        .filter(Boolean)
        .join(" ")
    : "";
  const estado = body.exitAt ? "COMPLETO" : body.entryAt ? "EN CURSO" : "SIN CLASIFICAR";

  const values = {
    Registro: body.reportId,
    Fecha: fecha,
    Persona: (body.person && body.person.name) || "",
    "Número": (body.person && body.person.number) || "",
    Entrada: timeOf(body.entryAt),
    Salida: timeOf(body.exitAt),
    Estado: estado,
    Texto: texto,
    Cantidad: urls.length,
    Fotos: urls.join("\n"),
    "Vista previa": previews.join("\n"),
    "Ubicación": ubicacion,
    IA: body.ai && body.ai.used ? "Sí" : "No",
    "Última actualización": new Date(),
  };

  const row = HEADERS.map((header) => values[header] ?? "");
  if (targetRow) {
    sheet.getRange(targetRow, 1, 1, HEADERS.length).setValues([row]);
  } else {
    sheet.appendRow(row);
  }
}

function formatDay(day, timezone) {
  const text = String(day || "");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const parts = text.split("-").map(Number);
  const date = new Date(parts[0], parts[1] - 1, parts[2], 12, 0, 0);
  return Utilities.formatDate(date, timezone, "dd/MM/yyyy");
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

function json(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
