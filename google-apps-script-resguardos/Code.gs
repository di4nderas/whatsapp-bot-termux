/**
 * Reportes de resguardo de WhatsApp -> Telegram (fotos) + Google Sheets.
 *
 * Este script es INDEPENDIENTE del archivo de fotos de respaldo. Debe
 * desplegarse como un proyecto de Apps Script separado para no tocar el
 * webhook de Fotos que ya funciona.
 *
 * El bot envía una fila por hito/punto reportado (Punto 1, Punto 2, ...),
 * reutilizando el mismo `reportId` mientras llegan las fotos de ese hito.
 */

const SECRET = ""; // Pega aquí la clave secreta configurada en Resguardos.
const SHEET_NAME_DEFAULT = "Resguardos";

const HEADERS = [
  "Reporte",
  "Servicio",
  "Secuencia",
  "Fase",
  "Estado",
  "Fecha",
  "Hora",
  "Grupo",
  "Remitente",
  "Cuenta",
  "Placa",
  "Cabinero",
  "Libre",
  "Copiloto",
  "Origen",
  "Destino",
  "Tipo",
  "Total puntos",
  "Texto completo",
  "Cantidad",
  "Fotos",
  "Vista previa",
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
        message: "Webhook de Resguardos conectado",
        sheet: sheet.getName(),
        rows: Math.max(0, sheet.getLastRow() - 1),
      });
    }

    if (!body.reportId || (!body.text && !(body.items || []).length)) {
      return json({ ok: false, error: "El reporte no tiene texto ni fotos" });
    }

    upsertRow(sheet, body);
    return json({ ok: true, reportId: body.reportId, count: (body.items || []).length });
  } catch (error) {
    return json({ ok: false, error: error.message });
  }
}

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

  const reportColumn = (index["Reporte"] || 0) + 1;
  const lastRow = sheet.getLastRow();
  let targetRow = 0;

  if (lastRow >= 2) {
    const reports = sheet.getRange(2, reportColumn, lastRow - 1, 1).getValues();
    for (let i = reports.length - 1; i >= 0; i -= 1) {
      if (String(reports[i][0]) === String(body.reportId)) {
        targetRow = i + 2;
        break;
      }
    }
  }

  const fields = body.fields || {};
  const createdAt = body.createdAt ? new Date(body.createdAt) : new Date();
  const timezone = Session.getScriptTimeZone();
  const urls = (body.items || []).map((item) => item.url).filter(Boolean);
  const previews = (body.items || []).map((item) => item.preview || item.url).filter(Boolean);
  const aiUsed = body.ai && body.ai.used;
  const aiConfidence =
    body.ai && body.ai.confidence !== null && body.ai.confidence !== undefined
      ? ` (${body.ai.confidence})`
      : "";

  const values = {
    Reporte: body.reportId,
    Servicio: body.serviceId || "",
    Secuencia: body.sequence || "",
    Fase: body.phase || "",
    Estado: body.status || body.serviceStatus || "",
    Fecha: fields.fecha || Utilities.formatDate(createdAt, timezone, "dd/MM/yyyy"),
    Hora: Utilities.formatDate(createdAt, timezone, "HH:mm"),
    Grupo: body.group || "",
    Remitente: body.sender || "",
    Cuenta: fields.cuenta || "",
    Placa: fields.placa || "",
    Cabinero: fields.cabinero || "",
    Libre: fields.libre || "",
    Copiloto: fields.copiloto || "",
    Origen: fields.origen || "",
    Destino: fields.destino || "",
    Tipo: fields.tipo || "",
    "Total puntos": fields.totalPuntos === null || fields.totalPuntos === undefined ? "" : fields.totalPuntos,
    "Texto completo": body.text || "",
    Cantidad: urls.length,
    Fotos: urls.join("\n"),
    "Vista previa": previews.join("\n"),
    IA: aiUsed ? `Sí${aiConfidence}` : "No",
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

function json(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
