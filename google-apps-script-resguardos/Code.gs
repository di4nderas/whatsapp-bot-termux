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
const SHEET_ID = ""; // Opcional: fija el ID de la hoja aquí si no quieres depender del bot.
const SHEET_NAME_DEFAULT = "Resguardos";
const BUILD = "2026-12-10g"; // Se muestra en el visor para confirmar la versión desplegada.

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
    const sheetId = body.sheetId || stored.getProperty("SHEET_ID") || SHEET_ID;
    const sheetName = body.sheetName || stored.getProperty("SHEET_NAME") || SHEET_NAME_DEFAULT;

    if (!sheetId) {
      return json({ ok: false, error: "Falta el ID de la hoja de Google" });
    }

    if (body.sheetId || body.sheetName) {
      stored.setProperties({ SHEET_ID: sheetId, SHEET_NAME: sheetName }, false);
    }

    const spreadsheet = SpreadsheetApp.openById(sheetId);
    const sheet = resolveForWrite(spreadsheet, sheetName);
    ensureHeaders(sheet);

    if (body.test) {
      return json({
        ok: true,
        build: BUILD,
        message: "Webhook de Resguardos conectado",
        sheet: sheet.getName(),
        rows: Math.max(0, sheet.getLastRow() - firstDataRow(sheet) + 1),
      });
    }

    if (!body.reportId || (!body.text && !(body.items || []).length)) {
      return json({ ok: false, error: "El reporte no tiene texto ni fotos" });
    }

    upsertRow(sheet, body);
    return json({ ok: true, build: BUILD, reportId: body.reportId, count: (body.items || []).length });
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
 *
 * Incluye `diagnostics` para que el visor pueda mostrar qué hoja, qué pestaña
 * y qué fila de encabezado está leyendo. Si no aparecen datos, esa línea dice
 * exactamente dónde está mirando.
 */
function getRows() {
  const stored = PropertiesService.getScriptProperties();
  const sheetId = stored.getProperty("SHEET_ID") || SHEET_ID;
  const sheetName = stored.getProperty("SHEET_NAME") || SHEET_NAME_DEFAULT;

  if (!sheetId) {
    throw new Error(
      "Todavía no hay una hoja configurada. Pulsa «Probar webhook» en la pestaña Resguardos del bot.",
    );
  }

  const spreadsheet = SpreadsheetApp.openById(sheetId);
  const sheet = findReportSheet(spreadsheet, sheetName);
  ensureHeaders(sheet);

  const values = sheet.getDataRange().getValues();
  const located = locateHeader(values);

  const diagnostics = {
    build: BUILD,
    spreadsheet: spreadsheet.getName(),
    sheet: sheet.getName(),
    lastRow: sheet.getLastRow(),
    lastColumn: sheet.getLastColumn(),
    headerRow: located ? located.rowNumber : 0,
    headers: located ? located.headers.filter(Boolean).slice(0, 8) : [],
  };

  if (!located) {
    return { rows: [], diagnostics, sheetUrl: spreadsheet.getUrl(), sheetName: sheet.getName() };
  }

  const index = located.index;
  const reportColumn = columnIndex(index, "Reporte");

  const dataRows = values
    .slice(located.rowNumber)
    .filter((row) =>
      reportColumn === undefined
        ? row.some((value) => isFilled(value))
        : isFilled(row[reportColumn]),
    );

  diagnostics.dataRows = dataRows.length;
  diagnostics.sample = dataRows.length
    ? dataRows[0].slice(0, 3).map((value) => safeText(value))
    : [];

  const records = dataRows.map((row) => {
    const text = (header) => safeText(cell(row, index, header));
    return {
      reporte: text("Reporte"),
      servicio: text("Servicio"),
      secuencia: text("Secuencia"),
      fase: text("Fase"),
      estado: text("Estado"),
      fecha: formatDateCell(cell(row, index, "Fecha")),
      hora: formatTimeCell(cell(row, index, "Hora")),
      grupo: text("Grupo"),
      remitente: text("Remitente"),
      cuenta: text("Cuenta"),
      placa: text("Placa"),
      cabinero: text("Cabinero"),
      libre: text("Libre"),
      copiloto: text("Copiloto"),
      origen: text("Origen"),
      destino: text("Destino"),
      tipo: text("Tipo"),
      totalPuntos: text("Total puntos"),
      texto: text("Texto completo"),
      cantidad: Number(cell(row, index, "Cantidad")) || 0,
      fotos: parseUrls(text("Fotos")),
      previews: parseUrls(text("Vista previa")),
      ia: text("IA"),
      actualizado: formatDateTime(cell(row, index, "Última actualización")),
    };
  });

  const rows = groupRecords(records).reverse();
  diagnostics.services = rows.length;

  return { rows, diagnostics, sheetUrl: spreadsheet.getUrl(), sheetName: sheet.getName() };
}

/**
 * Agrupa los hitos de la hoja en un servicio por fila. La hoja guarda un
 * renglón por punto (necesario para el upsert de fotos); el visor los une por
 * placa + remitente + fecha para que cada servicio ocupe un solo renglón.
 */
function groupRecords(records) {
  const placasPorRemitenteDia = new Map();

  for (const record of records) {
    const placa = normalizeKey(record.placa);
    if (!placa) continue;
    const key = `${normalizeKey(record.remitente)}|${dateKey(record)}`;
    if (!placasPorRemitenteDia.has(key)) placasPorRemitenteDia.set(key, new Set());
    placasPorRemitenteDia.get(key).add(placa);
  }

  const groups = new Map();

  for (const record of records) {
    const placa = normalizeKey(record.placa);
    const remitente = normalizeKey(record.remitente);
    const day = dateKey(record);
    let key;

    if (placa) {
      key = `placa:${placa}|${remitente}|${day}`;
    } else if (record.servicio) {
      // Reporte sin placa: si el remitente tiene una sola placa ese día, se une a ella.
      const candidatos = placasPorRemitenteDia.get(`${remitente}|${day}`);
      key =
        candidatos && candidatos.size === 1
          ? `placa:${[...candidatos][0]}|${remitente}|${day}`
          : `servicio:${record.servicio}`;
    } else {
      key = `reporte:${record.reporte}`;
    }

    let group = groups.get(key);
    if (!group) {
      group = emptyGroup();
      groups.set(key, group);
    }
    addToGroup(group, record);
  }

  const result = [...groups.values()];
  result.forEach(finalizeGroup);
  return result;
}

function emptyGroup() {
  return {
    reporte: "",
    servicio: "",
    grupo: "",
    remitente: "",
    cuenta: "",
    placa: "",
    cabinero: "",
    libre: "",
    copiloto: "",
    origen: "",
    destino: "",
    tipo: "",
    totalPuntos: "",
    fecha: "",
    hora: "",
    actualizado: "",
    estado: "",
    secuencia: "",
    texto: "",
    ia: "",
    cantidad: 0,
    fotos: [],
    previews: [],
    puntos: 0,
    hitos: [],
  };
}

function addToGroup(group, record) {
  group.hitos.push({
    fase: record.fase || "",
    destino: record.destino || "",
    hora: record.hora || "",
    secuencia: record.secuencia || "",
    cantidad: record.cantidad || 0,
    estado: record.estado || "",
    reporte: record.reporte || "",
    texto: record.texto || "",
  });

  if (!group.reporte) group.reporte = record.reporte || "";
  if (!group.servicio) group.servicio = record.servicio || "";
  if (!group.grupo) group.grupo = record.grupo || "";
  if (!group.remitente) group.remitente = record.remitente || "";
  if (!group.placa) group.placa = record.placa || "";
  if (!group.cuenta) group.cuenta = record.cuenta || "";
  if (!group.cabinero) group.cabinero = record.cabinero || "";
  if (!group.libre) group.libre = record.libre || "";
  if (!group.copiloto) group.copiloto = record.copiloto || "";
  if (!group.origen) group.origen = record.origen || "";
  if (!group.tipo) group.tipo = record.tipo || "";
  if (!group.totalPuntos) group.totalPuntos = record.totalPuntos || "";

  if (record.destino) group.destino = record.destino;
  if (record.hora && !group.hora) group.hora = record.hora;
  if (record.fecha && isSaneDate(record.fecha) && !isSaneDate(group.fecha)) {
    group.fecha = record.fecha;
  }
  if (record.actualizado) group.actualizado = record.actualizado;
  if (record.estado) {
    if (statusRank(record.estado) >= statusRank(group.estado)) group.estado = record.estado;
  }
  if (record.secuencia !== "" && record.secuencia !== null && record.secuencia !== undefined) {
    const actual = Number(group.secuencia);
    const siguiente = Number(record.secuencia);
    if (Number.isNaN(actual) || (!Number.isNaN(siguiente) && siguiente >= actual)) {
      group.secuencia = record.secuencia;
    }
  }
  if (record.texto) group.texto = group.texto ? `${group.texto}\n\n${record.texto}` : record.texto;
  if (record.ia && record.ia !== "No") group.ia = record.ia;
  group.fotos.push(...(record.fotos || []));
  group.previews.push(...(record.previews || []));
  group.cantidad += record.cantidad || 0;
}

function finalizeGroup(group) {
  group.hitos.sort((a, b) => {
    const na = Number(a.secuencia);
    const nb = Number(b.secuencia);
    if (Number.isNaN(na) || Number.isNaN(nb)) return 0;
    return na - nb;
  });

  const secuencias = group.hitos
    .map((h) => Number(h.secuencia))
    .filter((n) => !Number.isNaN(n) && n > 0);
  const maxSecuencia = secuencias.length ? Math.max(...secuencias) : 0;
  const fases = new Set(
    group.hitos.map((h) => normalizeKey(h.fase)).filter(Boolean),
  );

  group.puntos = Math.max(maxSecuencia, fases.size, 1);
  group.fase =
    group.puntos > 1
      ? `${group.puntos} PUNTOS`
      : group.hitos[0]?.fase || group.hitos[0]?.destino || "";

  if (!isSaneDate(group.fecha)) {
    const match = String(group.actualizado || "").match(/\d{2}\/\d{2}\/\d{4}/);
    group.fecha = match ? match[0] : "";
  }
  group.cantidad = group.fotos.length;
}

const STATUS_RANK = {
  FINALIZADO: 6,
  INCOMPLETO: 5,
  COMPLETO: 4,
  "EN CURSO": 3,
  "SIN TEXTO": 2,
  "SIN FOTOS": 2,
};

function statusRank(status) {
  const key = normalizeHeader(status).toUpperCase();
  return STATUS_RANK[key] || 0;
}

function normalizeKey(value) {
  return normalizeHeader(value).toUpperCase();
}

function dateKey(record) {
  if (isSaneDate(record.fecha)) return record.fecha;
  const match = String(record.actualizado || "").match(/\d{2}\/\d{2}\/\d{4}/);
  return match ? match[0] : "";
}

function isSaneDate(value) {
  const match = String(value ?? "").match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (!match) return false;
  const year = Number(match[3]);
  return year >= 2000 && year <= 2100;
}

function upsertRow(sheet, body) {
  ensureHeaders(sheet);

  const snapshot = sheet.getDataRange().getValues();
  const located = locateHeader(snapshot);
  const headerRow = located ? located.rowNumber : 1;
  const index = located ? located.index : buildIndex(HEADERS);
  const sheetHeaders = located ? located.headers : HEADERS.slice();
  const reportColumn = columnIndex(index, "Reporte");
  const lastRow = sheet.getLastRow();
  let targetRow = 0;

  if (reportColumn !== undefined && lastRow > headerRow) {
    const reports = sheet
      .getRange(headerRow + 1, reportColumn + 1, lastRow - headerRow, 1)
      .getValues();
    for (let i = reports.length - 1; i >= 0; i -= 1) {
      if (String(reports[i][0]) === String(body.reportId)) {
        targetRow = i + headerRow + 1;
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

  const record = {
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
    "Total puntos":
      fields.totalPuntos === null || fields.totalPuntos === undefined ? "" : fields.totalPuntos,
    "Texto completo": body.text || "",
    Cantidad: urls.length,
    Fotos: urls.join("\n"),
    "Vista previa": previews.join("\n"),
    IA: aiUsed ? `Sí${aiConfidence}` : "No",
    "Última actualización": new Date(),
  };

  const row = sheetHeaders.map((header) => {
    const key = resolveKey(record, header);
    return key === undefined ? "" : record[key];
  });

  if (targetRow) {
    sheet.getRange(targetRow, 1, 1, Math.max(1, row.length)).setValues([row]);
  } else {
    sheet.appendRow(row);
  }
}

/** Fila donde empiezan los datos (encabezado + 1). */
function firstDataRow(sheet) {
  const values = sheet.getDataRange().getValues();
  const located = locateHeader(values);
  return located ? located.rowNumber + 1 : 2;
}

/**
 * Busca la pestaña correcta dentro del libro: primero el nombre esperado, luego
 * cualquier pestaña cuyos encabezados sean de Resguardos.
 */
function findReportSheet(spreadsheet, preferredName) {
  const preferred = preferredName ? spreadsheet.getSheetByName(preferredName) : null;
  if (preferred && hasReportHeaders(preferred)) return preferred;

  const sheets = spreadsheet.getSheets();
  for (const candidate of sheets) {
    if (hasReportHeaders(candidate)) return candidate;
  }

  return preferred || spreadsheet.getSheetByName(SHEET_NAME_DEFAULT) || sheets[0];
}

/** Para escritura: usa la pestaña por nombre o reutiliza una de Resguardos ya existente. */
function resolveForWrite(spreadsheet, sheetName) {
  const exact = spreadsheet.getSheetByName(sheetName);
  if (exact) return exact;

  for (const candidate of spreadsheet.getSheets()) {
    if (hasReportHeaders(candidate)) return candidate;
  }

  return spreadsheet.insertSheet(sheetName);
}

function hasReportHeaders(sheet) {
  if (!sheet || sheet.getLastRow() < 1 || sheet.getLastColumn() < 1) return false;
  const values = sheet
    .getRange(1, 1, Math.min(sheet.getLastRow(), 20), sheet.getLastColumn())
    .getValues();
  return Boolean(locateHeader(values));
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

  const values = sheet
    .getRange(1, 1, Math.min(sheet.getLastRow(), 20), Math.max(1, sheet.getLastColumn()))
    .getValues();
  if (locateHeader(values)) return;

  if (sheet.getLastRow() === 1) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
  }
}

/** Detecta la fila de encabezados aunque no esté en la fila 1. */
function locateHeader(values) {
  const limit = Math.min(values.length, 20);
  for (let i = 0; i < limit; i += 1) {
    const index = buildIndex(values[i]);
    if (index["Reporte"] !== undefined || index["Texto completo"] !== undefined) {
      return {
        rowNumber: i + 1,
        index,
        headers: values[i].map((value) => normalizeHeader(value)),
      };
    }
  }
  return null;
}

function buildIndex(row) {
  const index = {};
  (row || []).forEach((value, position) => {
    const key = normalizeHeader(value);
    if (key && index[key] === undefined) index[key] = position;
  });
  return index;
}

function normalizeHeader(value) {
  return String(value ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Compara encabezados sin importar mayúsculas, tildes ni espacios repetidos. */
function foldHeader(value) {
  return normalizeHeader(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function columnIndex(index, header) {
  if (!index) return undefined;
  if (index[header] !== undefined) return index[header];
  const target = foldHeader(header);
  for (const key of Object.keys(index)) {
    if (foldHeader(key) === target) return index[key];
  }
  return undefined;
}

function resolveKey(source, header) {
  if (Object.prototype.hasOwnProperty.call(source, header)) return header;
  const target = foldHeader(header);
  for (const key of Object.keys(source)) {
    if (foldHeader(key) === target) return key;
  }
  return undefined;
}

function cell(row, index, header) {
  const position = columnIndex(index, header);
  return position === undefined ? "" : row[position];
}

function isFilled(value) {
  return String(value ?? "").trim() !== "";
}

/**
 * Convierte cualquier valor de celda a texto seguro para google.script.run.
 * Google Sheets convierte "10/12/2026" en una fecha real; si se devuelve tal
 * cual, el visor puede quedarse sin datos. Aquí todo sale como texto.
 */
function safeText(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return formatDateTime(value);
  if (typeof value === "object") return String(value);
  return String(value);
}

function formatDateCell(value) {
  if (value instanceof Date) {
    // Celdas con solo hora llegan como 30/12/1899: no son una fecha válida.
    if (value.getFullYear() < 2000) return "";
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "dd/MM/yyyy");
  }
  const text = safeText(value);
  return isSaneDate(text) ? text : "";
}

function formatTimeCell(value) {
  if (value instanceof Date) {
    return Utilities.formatDate(value, Session.getScriptTimeZone(), "HH:mm");
  }
  return safeText(value);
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
  return value === null || value === undefined ? "" : String(value);
}

function json(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
    ContentService.MimeType.JSON,
  );
}
