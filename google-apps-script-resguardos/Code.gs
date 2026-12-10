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

function doGet() {
  return HtmlService.createTemplateFromFile("Index")
    .evaluate()
    .setTitle("Resguardos de WhatsApp")
    .addMetaTag("viewport", "width=device-width, initial-scale=1");
}

/**
 * Devuelve las filas para la web app (Index.html). La llama Index.html con
 * google.script.run. Es solo lectura: la escritura sigue en doPost.
 */
function getRows() {
  const stored = PropertiesService.getScriptProperties();
  const sheetId = stored.getProperty("SHEET_ID");
  const sheetName = stored.getProperty("SHEET_NAME") || SHEET_NAME_DEFAULT;

  if (!sheetId) {
    throw new Error(
      "Todavía no hay una hoja configurada. Envía una prueba desde la pestaña Resguardos del bot.",
    );
  }

  const sheet = findReportSheet(sheetId, sheetName);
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
    .filter((row) => row[index["Reporte"]])
    .map((row) => ({
      reporte: cell(row, index, "Reporte"),
      servicio: cell(row, index, "Servicio"),
      secuencia: cell(row, index, "Secuencia"),
      fase: cell(row, index, "Fase"),
      estado: cell(row, index, "Estado"),
      fecha: cell(row, index, "Fecha"),
      hora: cell(row, index, "Hora"),
      grupo: cell(row, index, "Grupo"),
      remitente: cell(row, index, "Remitente"),
      cuenta: cell(row, index, "Cuenta"),
      placa: cell(row, index, "Placa"),
      cabinero: cell(row, index, "Cabinero"),
      libre: cell(row, index, "Libre"),
      copiloto: cell(row, index, "Copiloto"),
      origen: cell(row, index, "Origen"),
      destino: cell(row, index, "Destino"),
      tipo: cell(row, index, "Tipo"),
      totalPuntos: cell(row, index, "Total puntos"),
      texto: cell(row, index, "Texto completo"),
      cantidad: Number(cell(row, index, "Cantidad")) || 0,
      fotos: parseUrls(cell(row, index, "Fotos")),
      previews: parseUrls(cell(row, index, "Vista previa")),
      ia: cell(row, index, "IA"),
      actualizado: formatDateTime(cell(row, index, "Última actualización")),
    }))
    .reverse();

  return { rows, sheetUrl: sheet.getParent().getUrl(), sheetName: sheet.getName() };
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

/**
 * Localiza la pestaña correcta para el visor. Si el nombre guardado no
 * coincide (por ejemplo, quedó otra pestaña en propiedades), busca por los
 * encabezados propios de Resguardos.
 */
function findReportSheet(sheetId, preferredName) {
  const spreadsheet = SpreadsheetApp.openById(sheetId);
  const preferred = preferredName ? spreadsheet.getSheetByName(preferredName) : null;
  if (preferred && hasReportHeaders(preferred)) return preferred;

  const sheets = spreadsheet.getSheets();
  for (const candidate of sheets) {
    if (hasReportHeaders(candidate)) return candidate;
  }

  return preferred || spreadsheet.getSheetByName(SHEET_NAME_DEFAULT) || sheets[0];
}

function hasReportHeaders(sheet) {
  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) return false;
  const count = Math.min(HEADERS.length, sheet.getLastColumn());
  const headers = sheet
    .getRange(1, 1, 1, count)
    .getValues()[0]
    .map((value) => String(value));
  return headers.includes("Reporte") && headers.includes("Texto completo");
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
  return position === undefined ? "" : row[position];
}

function parseUrls(value) {
  if (!value) return [];
  return String(value)
    .split(/\n+/)
    .map((url) => url.trim())
    .filter(Boolean);
}

function formatDateTime(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "dd/MM/yyyy HH:mm");
  }
  return String(value ?? "");
}

function json(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
