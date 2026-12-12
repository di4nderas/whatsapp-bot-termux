import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const TELEGRAM_API = "https://api.telegram.org";
const GOOGLE_API = "https://generativelanguage.googleapis.com/v1beta";
const MAX_SEEN = 2000;
const MAX_LOG_BYTES = 1024 * 1024;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeName(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function stripAccents(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function cleanValue(value) {
  return String(value ?? "")
    .replace(/^\*+/, "")
    .replace(/\*+$/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 400);
}

function plateKey(value) {
  return String(value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** Extrae solo la placa (p. ej. "f9i-766") ignorando texto extra del mensaje. */
function plateToken(value) {
  const text = String(value ?? "").trim();
  const match = text.match(/[A-Za-z0-9]{3}[- ]?\d{3}/);
  return match ? match[0] : text;
}

function extensionFor(mime) {
  const type = String(mime || "").toLowerCase();
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  return "jpg";
}

const TERMINATION_PHRASES = [
  "termino de servicio",
  "reporte final",
  "fin de servicio",
  "fin del servicio",
  "servicio culminado",
  "servicio finalizado",
  "servicio terminado",
  "fin del recorrido",
  "termino del servicio",
];

function hasTerminationPhrase(text) {
  const clean = stripAccents(String(text || "")).toLowerCase().replace(/\s+/g, " ").trim();
  if (!clean) return false;
  if (TERMINATION_PHRASES.some((phrase) => clean.includes(phrase))) return true;
  return /^(termino|fin|finalizado|culminado)\s*(de\s+servicio)?$/.test(clean.replace(/[*_~]/g, "").trim());
}

function potentialTerminationVariant(text) {
  const clean = stripAccents(String(text || "")).toLowerCase();
  return /(termino|finaliz|culmin|concluy|fin de|fin del|reporte final|servicio terminado)/.test(clean);
}

function parseTipo(value) {
  const text = stripAccents(String(value || "")).toUpperCase();
  if (text.includes("MULTIPUNTO")) {
    const match = /(\d+)\s*PUNTOS?/.exec(text);
    return { tipo: "MULTIPUNTO", totalPuntos: match ? Number(match[1]) : null };
  }
  if (text.includes("SIMPLE")) return { tipo: "SIMPLE", totalPuntos: 1 };
  return { tipo: "", totalPuntos: null };
}

const LABEL_MAP = {
  FECHA: "fecha",
  CUENTA: "cuenta",
  CTA: "cuenta",
  PLACA: "placa",
  CABINERO: "cabinero",
  CABINA: "cabinero",
  LIBRE: "libre",
  COPILOTO: "copiloto",
  ORIGEN: "origen",
  DESTINO: "destino",
  TIPO: "tipo",
  OBSERVACIONES: "observaciones",
  OBSERVACION: "observaciones",
};

/**
 * Parsea un reporte textual de resguardo.
 * Acepta el formato acordado y variantes habituales (CTA/CABINA, bullets,
 * numeración o el orden de los campos). La IA se usa después, solo como
 * respaldo cuando el texto trae frases libres o ambiguas.
 */
export function parseReportText(rawText) {
  const raw = String(rawText || "").trim();
  const fields = {
    fecha: "",
    cuenta: "",
    placa: "",
    cabinero: "",
    libre: "",
    copiloto: "",
    origen: "",
    destino: "",
    tipo: "",
    totalPuntos: null,
    observaciones: "",
  };
  let labelCount = 0;
  const present = {};
  const freeLines = [];

  for (const originalLine of raw.split(/\r?\n/)) {
    let line = String(originalLine || "").trim();
    if (!line) continue;
    line = line.replace(/^\*+/, "").replace(/\*+$/, "").trim();
    if (/^reporte(\s+de\s+servicio|\s+final)?$/i.test(stripAccents(line))) continue;

    const withoutPrefix = line
      .replace(/^[-*•·]\s*/, "")
      .replace(/^\d+\.\s*/, "")
      .trim();
    const labelMatch = /^([A-Za-zÁÉÍÓÚÜÑáéíóúüñ ]{2,16})\s*[:=]\s*(.*)$/.exec(withoutPrefix);
    const labelKey = labelMatch
      ? stripAccents(labelMatch[1]).toUpperCase().replace(/[^A-Z]/g, "")
      : "";
    const field = LABEL_MAP[labelKey];

    if (field && labelMatch) {
      labelCount += 1;
      present[field] = true;
      const value = cleanValue(labelMatch[2]);
      if (field === "tipo") {
        const parsed = parseTipo(value);
        fields.tipo = parsed.tipo;
        fields.totalPuntos = parsed.totalPuntos;
      } else if (value) {
        fields[field] = value;
      }
      continue;
    }

    if (withoutPrefix && !/^reporte(\s+de\s+servicio|\s+final)?$/i.test(stripAccents(withoutPrefix))) {
      freeLines.push(withoutPrefix);
    }
  }

  if (!fields.fecha) {
    const dateMatch = /\b\d{1,2}[-/]\d{1,2}[-/]\d{2,4}\b/.exec(raw);
    if (dateMatch) fields.fecha = dateMatch[0];
  }
  if (!fields.placa) {
    const plateMatch = /\b[A-Z]{3}[-\s]?\d{3}\b/i.exec(raw);
    if (plateMatch) fields.placa = cleanValue(plateMatch[0].replace(/\s+/g, ""));
  }
  if (!fields.cuenta) {
    const accountMatch = /(?:CUENTA|CTA)\.?\s*[:=-]?\s*([A-Za-zÁÉÍÓÚÜÑ0-9&.\- ]{2,80})/i.exec(raw);
    if (accountMatch) fields.cuenta = cleanValue(accountMatch[1].split(/[\n\r.;]/)[0]);
  }
  if (!fields.origen) {
    const originMatch = /(?:SALIENDO\s+DE|DESDE)\s+([^.\n\r]{2,100})/i.exec(raw);
    if (originMatch) fields.origen = cleanValue(originMatch[1]);
  }

  const normalizedRaw = stripAccents(raw).toLowerCase();
  const hasHeader = /\breporte(\s+de\s+servicio|\s+final)?\b/.test(normalizedRaw);
  const isTermination = hasTerminationPhrase(raw);
  const isReport =
    hasHeader ||
    labelCount >= 3 ||
    Boolean(fields.placa && (fields.cuenta || fields.origen || fields.destino)) ||
    isTermination;

  return {
    fields,
    present,
    labelCount,
    freeLines,
    hasHeader,
    isReport,
    isTermination,
    isFull: Boolean(fields.tipo) || labelCount >= 5,
    raw,
  };
}

function mergeParsedInto(target, parsedFields, { overwrite = false } = {}) {
  for (const [key, value] of Object.entries(parsedFields || {})) {
    if (value === null || value === undefined || value === "") continue;
    if (overwrite || !target[key]) target[key] = value;
  }
}

/**
 * Reportes de resguardo: función separada del archivo de fotos de respaldo.
 *
 * - Cada servicio pertenece a un remitente.
 * - El primer reporte textual cuenta como Punto 1.
 * - Los siguientes reportes del mismo remitente avanzan la secuencia.
 * - Las fotos del mismo remitente se anexan al hito abierto más reciente.
 * - TERMINO DE SERVICIO / REPORTE FINAL cierra el servicio.
 * - Gemini (opcional) solo interpreta variantes ambiguas; no decide por sí
 *   solo el estado si falta una señal explícita clara.
 */
export class ResguardoReports {
  constructor({ config, logger, dataDir, resolveGroupName, onLog }) {
    this.config = config;
    this.logger = logger;
    this.dataDir = dataDir;
    this.resolveGroupName = resolveGroupName;
    this.onLog = onLog;
    this.services = new Map();
    this.openByKey = new Map();
    this.seen = new Set();
    this.seenFile = path.join(dataDir, "resguardos-seen.json");
    this.queueFile = path.join(dataDir, "resguardos-queue.json");
    this.logFile = path.join(dataDir, "resguardos-log.jsonl");
    this.saveTimer = null;
    this.seenSaveTimer = null;
    this.logSize = null;
    this.stats = {
      photosUploaded: 0,
      failed: 0,
      services: 0,
      hitos: 0,
      aiCalls: 0,
      aiErrors: 0,
      lastUploadAt: null,
      lastWebhookAt: null,
      lastError: null,
    };
    this._ready = Promise.allSettled([this.loadSeen(), this.loadQueue()]).then((results) => {
      for (const result of results) {
        if (result.status === "rejected") {
          this.logger?.warn?.(`No se pudo cargar resguardos: ${result.reason?.message || result.reason}`);
        }
      }
    });
  }

  get cfg() {
    return this.config?.resguardos || {};
  }

  isEnabled() {
    const cfg = this.cfg;
    return Boolean(cfg.enabled && cfg.group && cfg.telegramToken && cfg.telegramChatId && cfg.webhookUrl);
  }

  isAiEnabled() {
    return Boolean(this.cfg.googleAiEnabled && this.cfg.googleApiKey && this.cfg.googleModel);
  }

  isTargetChat(jid, name) {
    const target = String(this.cfg.group || "").trim();
    if (!target) return false;
    if (target.includes("@g.us")) return target === jid;
    return normalizeName(target) === normalizeName(name);
  }

  windowMs() {
    const minutes = Math.max(5, Number(this.cfg.windowMinutes) || 240);
    return minutes * 60_000;
  }

  sheetName() {
    return String(this.cfg.sheetName || "Resguardos").trim() || "Resguardos";
  }

  setConfig(config) {
    const previous = this.config?.resguardos || {};
    this.config = config;
    const next = config?.resguardos || {};
    const keys = [
      "enabled",
      "group",
      "windowMinutes",
      "telegramToken",
      "telegramChatId",
      "sheetId",
      "sheetName",
      "webhookUrl",
      "webhookSecret",
    ];
    const changed = keys.some((key) => previous[key] !== next[key]);
    if (changed && this.services.size > 0) {
      for (const service of [...this.services.values()]) {
        this.finalizeService(service, "cambió la configuración");
      }
      this.onLog?.("info", "Reportes de resguardo cerrados por cambio de configuración");
    }
  }

  snapshot() {
    const services = [...this.services.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const hitos = services.flatMap((service) => service.hitos.map((hito) => ({ service, hito })));
    return {
      enabled: this.isEnabled(),
      aiEnabled: this.isAiEnabled(),
      stats: {
        ...this.stats,
        services: services.length,
        openServices: services.filter((service) => !service.closed).length,
        hitos: hitos.length,
        pending: hitos.filter(({ hito }) => hito.dirty).length,
      },
      services: services.slice(0, 30).map((service) => this.serviceView(service)),
    };
  }

  serviceView(service) {
    return {
      id: service.id,
      group: service.group,
      sender: service.sender,
      senderJid: service.senderJid,
      placa: service.placa || "",
      cuenta: service.cuenta || "",
      cabinero: service.cabinero || "",
      tipo: service.tipo || "",
      totalPuntos: service.totalPuntos ?? null,
      closed: Boolean(service.closed),
      terminated: Boolean(service.terminated),
      closeReason: service.closeReason || "",
      status: this.serviceStatus(service),
      updatedAt: new Date(service.updatedAt).toISOString(),
      hitos: service.hitos.map((hito) => ({
        id: hito.id,
        sequence: hito.sequence,
        phase: hito.phase,
        destino: hito.destino || "",
        count: hito.items.length,
        dirty: Boolean(hito.dirty),
        status: this.hitoStatus(service, hito),
      })),
    };
  }

  serviceStatus(service) {
    if (service.terminated) return "FINALIZADO";
    if (service.closed) return "INCOMPLETO";
    return "EN CURSO";
  }

  hitoStatus(service, hito) {
    const hasText = Boolean(String(hito.rawText || "").trim());
    const hasItems = hito.items.length > 0;
    const isLast = service.hitos[service.hitos.length - 1] === hito;
    if (hito.isFinal || (service.terminated && isLast)) return "FINALIZADO";
    if (service.closed) return hasText && hasItems ? "COMPLETO" : "INCOMPLETO";
    if (!hasText) return "SIN TEXTO";
    if (!hasItems) return "SIN FOTOS";
    return "EN CURSO";
  }

  async groupLabel(jid, chatName) {
    if (chatName && chatName !== jid) return chatName;
    try {
      const resolved = await this.resolveGroupName?.(jid);
      if (resolved) return resolved;
    } catch {
      /* se usa el fallback de abajo */
    }
    const configured = String(this.cfg.group || "").trim();
    if (configured && !configured.includes("@g.us")) return configured;
    return jid;
  }

  keyFor(jid, senderJid) {
    return `${jid}|${senderJid}`;
  }

  createService({ jid, group, senderJid, senderName, timestampMs }) {
    const service = {
      id: randomUUID(),
      key: this.keyFor(jid, senderJid),
      jid,
      group,
      sender: senderName || String(senderJid || "").split("@")[0],
      senderJid,
      createdAt: timestampMs || Date.now(),
      updatedAt: Date.now(),
      lastActivityAt: Date.now(),
      closed: false,
      terminated: false,
      closeReason: "",
      tipo: "",
      totalPuntos: null,
      cuenta: "",
      placa: "",
      cabinero: "",
      libre: "",
      copiloto: "",
      origen: "",
      hitos: [],
      timer: null,
      retryTimer: null,
      retries: 0,
    };
    this.services.set(service.id, service);
    this.openByKey.set(service.key, service);
    this.stats.services += 1;
    return service;
  }

  createHito(service, timestampMs) {
    const sequence = service.hitos.length + 1;
    const hito = {
      id: randomUUID(),
      serviceId: service.id,
      sequence,
      phase: `PUNTO ${sequence}`,
      createdAt: timestampMs || Date.now(),
      updatedAt: Date.now(),
      fecha: "",
      cuenta: service.cuenta || "",
      placa: service.placa || "",
      cabinero: service.cabinero || "",
      libre: service.libre || "",
      copiloto: service.copiloto || "",
      origen: service.origen || "",
      destino: "",
      tipo: service.tipo || "",
      totalPuntos: service.totalPuntos ?? null,
      observaciones: "",
      rawText: "",
      textIds: [],
      items: [],
      dirty: true,
      pushing: false,
      pushPromise: null,
      isFinal: false,
      ai: { used: false, confidence: null },
    };
    service.hitos.push(hito);
    this.stats.hitos += 1;
    return hito;
  }

  lastHito(service) {
    return service?.hitos[service.hitos.length - 1] || null;
  }

  touch(service, timestampMs) {
    service.updatedAt = Date.now();
    service.lastActivityAt = Date.now();
    if (timestampMs && !service.createdAt) service.createdAt = timestampMs;
    this.scheduleExpiry(service);
  }

  scheduleExpiry(service) {
    if (!service || service.closed) return;
    if (service.timer) clearTimeout(service.timer);
    const remaining = Math.max(0, service.lastActivityAt + this.windowMs() - Date.now());
    service.timer = setTimeout(() => {
      service.timer = null;
      this.finalizeService(service, service.terminated ? "termino" : "sin actividad");
    }, remaining);
    service.timer.unref?.();
  }

  isExpired(service) {
    return Boolean(service && !service.closed && Date.now() - service.lastActivityAt > this.windowMs());
  }

  applyParsedToHito(service, hito, parsed) {
    const fields = parsed.fields || {};
    const placaLimpia = fields.placa ? plateToken(fields.placa) : "";
    const serviceFields = {
      cuenta: fields.cuenta,
      placa: placaLimpia,
      cabinero: fields.cabinero,
      libre: fields.libre,
      copiloto: fields.copiloto,
      origen: fields.origen,
    };
    mergeParsedInto(service, serviceFields);
    if (fields.tipo) {
      service.tipo = fields.tipo;
      service.totalPuntos = fields.totalPuntos;
    }

    const hitoFields = {
      fecha: fields.fecha,
      cuenta: fields.cuenta || service.cuenta,
      placa: placaLimpia || service.placa,
      cabinero: fields.cabinero || service.cabinero,
      libre: fields.libre,
      copiloto: fields.copiloto,
      origen: fields.origen || service.origen,
      destino: fields.destino,
      tipo: fields.tipo || service.tipo,
      totalPuntos: fields.totalPuntos ?? service.totalPuntos,
      observaciones: fields.observaciones,
    };
    mergeParsedInto(hito, hitoFields, { overwrite: true });
    for (const key of ["libre", "copiloto"]) {
      if (parsed.present?.[key]) {
        service[key] = fields[key] || "";
        hito[key] = fields[key] || "";
      }
    }
    if (parsed.present?.observaciones) hito.observaciones = fields.observaciones || "";
    if (service.tipo && !hito.tipo) hito.tipo = service.tipo;
    if (service.totalPuntos !== null && hito.totalPuntos === null) hito.totalPuntos = service.totalPuntos;
  }

  identityChanged(service, parsed) {
    const fields = parsed.fields || {};
    if (
      fields.placa &&
      service.placa &&
      plateKey(plateToken(fields.placa)) !== plateKey(plateToken(service.placa))
    )
      return true;
    if (
      fields.cuenta &&
      service.cuenta &&
      normalizeName(fields.cuenta) !== normalizeName(service.cuenta)
    ) {
      return true;
    }
    return false;
  }

  async handleReportText({ message, jid, chatName, senderJid, senderName, text, fromImageCaption = false }) {
    if (!this.isEnabled() || !this.isTargetChat(jid, chatName)) return null;
    await this._ready;

    const rawText = String(text || "").trim();
    if (!rawText) return null;

    const messageId = message?.key?.id || "";
    const timestampMs = Math.round((Number(message?.messageTimestamp) || Date.now() / 1000) * 1000);
    const key = this.keyFor(jid, senderJid);
    let service = this.openByKey.get(key) || null;

    if (service?.closed) {
      this.openByKey.delete(key);
      service = null;
    }
    if (service && this.isExpired(service)) {
      this.finalizeService(service, service.terminated ? "termino" : "sin actividad");
      service = null;
    }

    let parsed = parseReportText(rawText);
    parsed = await this.maybeInterpretWithAi(parsed, service, rawText);

    if (!parsed.isReport && !fromImageCaption) return null;

    // Mensaje de término independiente: no crea un hito, cierra el servicio.
    const standaloneTermination =
      parsed.isTermination &&
      rawText.length <= 80 &&
      !parsed.fields.placa &&
      !parsed.fields.destino &&
      parsed.labelCount === 0;
    if (standaloneTermination) {
      if (!service) return null;
      this.terminateService(service, { fromText: true });
      this.recordLog({
        state: "termino",
        messageId,
        group: service.group,
        sender: service.sender,
        serviceId: service.id,
      });
      this.onLog?.("info", `Servicio terminado · ${service.group} · ${service.sender}`);
      return this.serviceView(service);
    }

    if (!parsed.isReport && !fromImageCaption) return null;

    if (service?.terminated) {
      this.finalizeService(service, "termino");
      service = null;
    }

    if (service && this.identityChanged(service, parsed)) {
      this.finalizeService(service, "nuevo servicio");
      service = null;
    }

    if (service && parsed.fields.tipo && service.totalPuntos && service.hitos.length >= service.totalPuntos) {
      // Ya se reportaron todos los puntos declarados: el siguiente reporte
      // completo abre un servicio nuevo, aunque falte el término anterior.
      const textHitos = service.hitos.filter((hito) => String(hito.rawText || "").trim()).length;
      if (textHitos >= service.totalPuntos) {
        this.finalizeService(service, "nuevo servicio");
        service = null;
      }
    }

    if (!service) {
      const group = await this.groupLabel(jid, chatName);
      service = this.createService({ jid, group, senderJid, senderName, timestampMs });
    }

    let hito = this.lastHito(service);
    const mergeIntoLast = !hito || !String(hito.rawText || "").trim();
    if (!mergeIntoLast || !hito) {
      hito = this.createHito(service, timestampMs);
    }

    if (messageId && hito.textIds.includes(messageId)) {
      return this.serviceView(service);
    }
    if (messageId) hito.textIds.push(messageId);
    hito.rawText = hito.rawText ? `${hito.rawText}\n\n${rawText}` : rawText;
    this.applyParsedToHito(service, hito, parsed);
    if (parsed.ai) hito.ai = parsed.ai;

    if (parsed.isTermination) {
      hito.isFinal = true;
      service.terminated = true;
      service.closeReason = "termino";
    }

    hito.dirty = true;
    hito.updatedAt = Date.now();
    this.touch(service, timestampMs);
    this.saveReports();
    this.recordLog({
      state: "reporte_texto",
      messageId,
      group: service.group,
      sender: service.sender,
      senderJid,
      serviceId: service.id,
      reportId: hito.id,
      sequence: hito.sequence,
      placa: hito.placa || service.placa || "",
      destino: hito.destino || "",
    });
    this.onLog?.(
      "info",
      `Reporte registrado · ${service.group} · ${service.sender} · ${hito.phase}${hito.destino ? ` · ${hito.destino}` : ""}`,
    );
    this.pushHito(service, hito).catch(() => {});
    return this.serviceView(service);
  }

  async handleReportImage({ message, jid, chatName, senderJid, senderName, download }) {
    if (!this.isEnabled() || !this.isTargetChat(jid, chatName)) return null;
    await this._ready;

    const messageId = message?.key?.id;
    if (!messageId) return null;
    if (this.seen.has(messageId)) return null;
    this.seen.add(messageId);
    this.trimSeen();

    const timestampMs = Math.round((Number(message?.messageTimestamp) || Date.now() / 1000) * 1000);
    const key = this.keyFor(jid, senderJid);
    let service = this.openByKey.get(key) || null;
    if (service?.closed) {
      this.openByKey.delete(key);
      service = null;
    }
    if (service && this.isExpired(service)) {
      this.finalizeService(service, service.terminated ? "termino" : "sin actividad");
      service = null;
    }

    let hito = service ? this.lastHito(service) : null;
    const group = service?.group || (await this.groupLabel(jid, chatName));
    const image = message?.message?.imageMessage || {};
    const mime = image.mimetype || "image/jpeg";
    const captionText = String(image.caption || "").trim();

    this.recordLog({
      state: "recibida",
      messageId,
      group,
      sender: senderName,
      senderJid,
      sentAt: new Date(timestampMs).toISOString(),
    });

    let uploaded;
    try {
      const buffer = await download();
      if (!buffer || buffer.length === 0) throw new Error("La imagen llegó vacía");
      uploaded = await this.uploadPhoto(buffer, {
        mime,
        messageId,
        caption: this.buildCaption({
          group,
          senderName: service?.sender || senderName,
          captionText,
          service,
          hito,
        }),
      });
      this.stats.photosUploaded += 1;
      this.stats.lastUploadAt = new Date().toISOString();
      this.stats.lastError = null;
    } catch (error) {
      this.seen.delete(messageId);
      this.stats.failed += 1;
      this.stats.lastError = error.message;
      this.recordLog({
        state: "fallida",
        messageId,
        group,
        sender: senderName,
        senderJid,
        error: error.message,
      });
      this.saveSeen();
      this.onLog?.("warn", `No se pudo guardar la foto de resguardo en Telegram: ${error.message}`);
      throw error;
    }

    // Mientras la foto se subía pudo abrirse el servicio (p. ej. por el
    // caption procesado en paralelo): se reutiliza en vez de crear otro.
    if (!service || service.closed) {
      service = this.openByKey.get(key) || null;
      if (service?.closed) service = null;
    }
    if (!service) {
      service = this.createService({ jid, group, senderJid, senderName, timestampMs });
    }
    if (!hito || hito.serviceId !== service.id) {
      hito = this.lastHito(service) || this.createHito(service, timestampMs);
    }
    if (!hito.items.some((item) => item.messageId === messageId)) {
      hito.items.push(uploaded);
    }
    hito.dirty = true;
    hito.updatedAt = Date.now();
    this.touch(service, timestampMs);
    this.recordLog({
      state: "subida",
      messageId,
      group: service.group,
      sender: service.sender,
      serviceId: service.id,
      reportId: hito.id,
      sequence: hito.sequence,
    });
    this.saveSeen();
    this.saveReports();
    this.onLog?.("info", `Foto de resguardo guardada · ${service.group} · ${service.sender}`);
    this.pushHito(service, hito).catch(() => {});
    return uploaded;
  }

  buildCaption({ group, senderName, captionText, service, hito }) {
    const placa = hito?.placa || service?.placa || "";
    const destino = hito?.destino || "";
    const parts = [
      "Resguardo",
      group,
      senderName,
      hito ? `Punto ${hito.sequence}` : "",
      placa ? `Placa ${placa}` : "",
      destino || "",
      captionText || "",
    ].filter(Boolean);
    return parts.join(" · ").slice(0, 1000);
  }

  terminateService(service, { fromText = false } = {}) {
    if (!service || service.terminated) return;
    service.terminated = true;
    service.closeReason = "termino";
    const hito = this.lastHito(service);
    if (hito) hito.isFinal = true;
    for (const entry of service.hitos) entry.dirty = true;
    this.touch(service);
    this.saveReports();
    for (const entry of service.hitos) {
      this.pushHito(service, entry).catch(() => {});
    }
    if (fromText) this.recordLog({ state: "termino", group: service.group, sender: service.sender, serviceId: service.id });
  }

  finalizeService(service, reason = "") {
    if (!service || service.closed) return;
    service.closed = true;
    if (reason) service.closeReason = reason;
    if (service.timer) clearTimeout(service.timer);
    service.timer = null;
    if (this.openByKey.get(service.key) === service) this.openByKey.delete(service.key);
    for (const hito of service.hitos) hito.dirty = true;
    this.saveReports();
    Promise.allSettled(service.hitos.map((hito) => this.pushHito(service, hito))).then(() => {
      this.cleanupService(service);
      this.saveReports();
    });
  }

  cleanupService(service) {
    if (!service?.closed) return;
    if (service.hitos.some((hito) => hito.dirty || hito.pushing)) return;
    this.services.delete(service.id);
  }

  scheduleRetry(service, hito) {
    if (service.retryTimer || hito.pushing) return;
    const delay = Math.min(5 * 60_000, 30_000 * Math.max(1, service.retries));
    service.retryTimer = setTimeout(() => {
      service.retryTimer = null;
      for (const entry of service.hitos.filter((item) => item.dirty)) {
        this.pushHito(service, entry).catch(() => {});
      }
    }, delay);
    service.retryTimer.unref?.();
  }

  pushHito(service, hito) {
    if (!this.cfg.webhookUrl) return Promise.resolve(null);
    if (hito.pushing) {
      hito.dirty = true;
      return hito.pushPromise || Promise.resolve(null);
    }
    hito.pushing = true;
    hito.dirty = true;
    hito.pushPromise = (async () => {
      try {
        while (hito.dirty) {
          hito.dirty = false;
          await this.sendReportPayload(service, hito);
        }
        service.retries = 0;
        this.stats.lastWebhookAt = new Date().toISOString();
        this.stats.lastError = null;
        if (service.closed) this.cleanupService(service);
        this.saveReports();
        return true;
      } catch (error) {
        hito.dirty = true;
        service.retries = (service.retries || 0) + 1;
        this.stats.lastError = error.message;
        this.onLog?.("warn", `No se pudo actualizar el reporte en la hoja: ${error.message}`);
        this.saveReports();
        this.scheduleRetry(service, hito);
        throw error;
      } finally {
        hito.pushing = false;
        hito.pushPromise = null;
        this.saveReports();
      }
    })();
    return hito.pushPromise;
  }

  payloadFor(service, hito) {
    const fields = {
      fecha: hito.fecha || "",
      cuenta: hito.cuenta || service.cuenta || "",
      placa: hito.placa || service.placa || "",
      cabinero: hito.cabinero || service.cabinero || "",
      libre: hito.libre || "",
      copiloto: hito.copiloto || "",
      origen: hito.origen || service.origen || "",
      destino: hito.destino || "",
      tipo: hito.tipo || service.tipo || "",
      totalPuntos: hito.totalPuntos ?? service.totalPuntos ?? null,
      observaciones: hito.observaciones || "",
    };
    return {
      secret: this.cfg.webhookSecret || "",
      sheetId: this.cfg.sheetId || "",
      sheetName: this.sheetName(),
      type: "resguardo-report",
      reportId: hito.id,
      serviceId: service.id,
      sequence: hito.sequence,
      phase: hito.phase,
      status: this.hitoStatus(service, hito),
      serviceStatus: this.serviceStatus(service),
      group: service.group,
      sender: service.sender,
      senderJid: service.senderJid,
      createdAt: new Date(hito.createdAt).toISOString(),
      updatedAt: new Date().toISOString(),
      text: hito.rawText || "",
      fields,
      count: hito.items.length,
      items: hito.items,
      ai: hito.ai || { used: false, confidence: null },
    };
  }

  async sendReportPayload(service, hito) {
    return this.postWebhook(this.payloadFor(service, hito));
  }

  async postWebhook(payload) {
    const url = String(this.cfg.webhookUrl || "").trim();
    if (!url) throw new TypeError("Falta el webhook de Resguardos");
    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          redirect: "follow",
          signal: AbortSignal.timeout(45000),
        });
        const text = await response.text();
        let data = null;
        try {
          data = text ? JSON.parse(text) : null;
        } catch {
          data = null;
        }
        if (!response.ok) throw new Error(`El webhook respondió ${response.status}`);
        if (data && data.ok === false) throw new Error(data.error || "El webhook rechazó la solicitud");
        return data || { ok: true };
      } catch (error) {
        lastError = error;
        if (attempt === 0) await sleep(1500);
      }
    }
    throw lastError || new Error("No se pudo llamar al webhook de Resguardos");
  }

  async maybeInterpretWithAi(parsed, service, rawText) {
    if (!this.isAiEnabled()) return parsed;
    const standaloneTermination =
      parsed.isTermination &&
      !parsed.fields.placa &&
      !parsed.fields.destino &&
      parsed.labelCount === 0;
    if (standaloneTermination) return parsed;
    const normalized = stripAccents(rawText).toLowerCase();
    const potential =
      /\b(reporte|servicio|llegada|unidad en|punto|termino|final|cierre|culminado|salida|saliendo)\b/.test(normalized);
    if (!potential) return parsed;

    const ambiguous =
      !parsed.isReport ||
      !parsed.fields.placa ||
      !parsed.fields.destino ||
      (parsed.fields.tipo === "MULTIPUNTO" && !parsed.totalPuntos) ||
      (potentialTerminationVariant(rawText) && !parsed.isTermination);
    if (!ambiguous) return parsed;

    const ai = await this.interpretWithGoogleAi(rawText, service);
    if (!ai) return parsed;

    const confidence = Number(ai.confidence || 0);
    const fields = { ...(parsed.fields || {}) };
    const aiFields = ai.fields && typeof ai.fields === "object" ? ai.fields : {};
    for (const key of ["fecha", "cuenta", "placa", "cabinero", "libre", "copiloto", "origen", "destino", "observaciones"]) {
      if (!fields[key] && aiFields[key]) fields[key] = cleanValue(aiFields[key]);
    }
    if (!fields.destino && ai.currentPoint) fields.destino = cleanValue(ai.currentPoint);
    if (!fields.tipo && aiFields.tipo) {
      const parsedTipo = parseTipo(aiFields.tipo);
      fields.tipo = parsedTipo.tipo;
      fields.totalPuntos = parsedTipo.totalPuntos;
    }
    if (fields.tipo === "MULTIPUNTO" && !fields.totalPuntos && Number(ai.totalPuntos) > 0) {
      fields.totalPuntos = Number(ai.totalPuntos);
    }
    if (!fields.placa && aiFields.placa) fields.placa = cleanValue(aiFields.placa);

    return {
      ...parsed,
      fields,
      isReport: parsed.isReport || (ai.isReport === true && confidence >= 0.8),
      isTermination: parsed.isTermination || (ai.isTermination === true && confidence >= 0.85),
      ai: { used: true, confidence: Number.isFinite(confidence) ? confidence : null },
    };
  }

  async interpretWithGoogleAi(text, service) {
    const model = String(this.cfg.googleModel || "gemini-3.5-flash-lite").trim();
    const context = service
      ? {
          tipoActual: service.tipo || "",
          totalPuntos: service.totalPuntos,
          secuenciaActual: service.hitos.length,
          placa: service.placa || "",
          cuenta: service.cuenta || "",
          ultimoDestino: this.lastHito(service)?.destino || "",
          terminado: Boolean(service.terminated),
        }
      : {};
    const prompt = [
      "Interpreta un mensaje operativo de WhatsApp sobre custodia/resguardo de vehículos.",
      "Devuelve SOLO JSON válido, sin explicaciones, con esta forma:",
      '{"isReport":boolean,"isTermination":boolean,"confidence":number,"currentPoint":"string","totalPuntos":number|null,"fields":{"fecha":"","cuenta":"","placa":"","cabinero":"","libre":"","copiloto":"","origen":"","destino":"","tipo":"","observaciones":""}}',
      "Reglas:",
      "- destino/currentPoint es el lugar reportado AHORA en este mensaje, no necesariamente el destino final del servicio.",
      "- isTermination=true solo si el mensaje claramente cierra el servicio (termino de servicio, reporte final, fin del servicio, servicio culminado o equivalente claro).",
      "- No inventes datos que no estén en el texto.",
      "- tipo puede ser SIMPLE o MULTIPUNTO; si dice el número de puntos, ponlo en totalPuntos.",
      `Contexto del servicio abierto: ${JSON.stringify(context)}`,
      `Mensaje: ${String(text || "").slice(0, 4000)}`,
    ].join("\n");

    this.stats.aiCalls += 1;
    try {
      const response = await fetch(`${GOOGLE_API}/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": String(this.cfg.googleApiKey || ""),
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 700,
            responseMimeType: "application/json",
          },
        }),
        signal: AbortSignal.timeout(45000),
      });
      const raw = await response.text();
      if (!response.ok) throw new Error(`Google AI respondió ${response.status}: ${String(raw).slice(0, 200)}`);
      const data = JSON.parse(raw);
      const output = (data?.candidates?.[0]?.content?.parts || [])
        .map((part) => part?.text || "")
        .join("")
        .trim();
      const start = output.indexOf("{");
      const end = output.lastIndexOf("}");
      if (start < 0 || end < start) throw new Error("La IA no devolvió JSON válido");
      return JSON.parse(output.slice(start, end + 1));
    } catch (error) {
      this.stats.aiErrors += 1;
      this.stats.lastError = error.message;
      this.logger?.warn?.(`IA de Resguardos no disponible: ${error.message}`);
      return null;
    }
  }

  async testGoogleAi() {
    if (!this.cfg.googleApiKey) throw new TypeError("Falta la API key de Google AI");
    const result = await this.interpretWithGoogleAi("Llegada a Minka, segundo punto de entrega", null);
    if (!result) throw new Error(this.stats.lastError || "Google AI no respondió");
    return { ok: true, result };
  }

  extensionFor(mime) {
    return extensionFor(mime);
  }

  async uploadPhoto(buffer, { mime, caption, messageId }) {
    const filename = `resguardo-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extensionFor(mime)}`;
    const form = new FormData();
    form.append("chat_id", String(this.cfg.telegramChatId));
    form.append("document", new Blob([buffer], { type: mime }), filename);
    if (caption) form.append("caption", caption);
    form.append("disable_notification", "true");

    const message = await this.telegram("sendDocument", form);
    const document = message?.document;
    if (!document?.file_id) throw new Error("Telegram no devolvió el archivo de resguardo");
    const file = await this.getFile(document.file_id);
    let preview = null;
    if (document.thumbnail?.file_id) {
      preview = await this.getFile(document.thumbnail.file_id).catch(() => null);
    }
    return {
      url: this.fileUrl(file.file_path),
      preview: this.fileUrl(preview?.file_path || file.file_path),
      type: "photo",
      mime: document.mime_type || mime,
      name: document.file_name || filename,
      caption: caption || "",
      messageId,
      telegramMessageId: message.message_id || null,
      uploadedAt: new Date().toISOString(),
    };
  }

  async getFile(fileId) {
    return this.telegram("getFile", { file_id: fileId });
  }

  fileUrl(filePath) {
    return `${TELEGRAM_API}/file/bot${this.cfg.telegramToken}/${filePath}`;
  }

  async telegram(method, body) {
    const token = String(this.cfg.telegramToken || "").trim();
    if (!token) throw new TypeError("Falta el token de Telegram de Resguardos");
    const options = { method: "POST", signal: AbortSignal.timeout(45000) };
    if (body instanceof FormData) {
      options.body = body;
    } else {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body || {});
    }
    const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, options);
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!response.ok || !data?.ok) {
      throw new Error(data?.description || `Telegram respondió ${response.status}`);
    }
    return data.result;
  }

  async testTelegram() {
    const result = await this.telegram("sendMessage", {
      chat_id: String(this.cfg.telegramChatId),
      text: "✅ Prueba de Resguardos del bot de WhatsApp.",
      disable_notification: true,
    });
    return {
      ok: true,
      chat: {
        id: String(result?.chat?.id ?? this.cfg.telegramChatId),
        title: result?.chat?.title || result?.chat?.username || "",
      },
    };
  }

  async listTelegramChats() {
    const updates = await this.telegram("getUpdates", {
      offset: -30,
      limit: 30,
      timeout: 0,
    });
    const chats = new Map();
    for (const update of updates || []) {
      const message = update.message || update.channel_post || update.my_chat_member;
      const chat = message?.chat;
      if (!chat) continue;
      chats.set(String(chat.id), {
        id: String(chat.id),
        title: String(chat.title || chat.first_name || chat.username || ""),
        type: String(chat.type || ""),
      });
    }
    return { chats: [...chats.values()] };
  }

  async testWebhook() {
    return this.postWebhook({
      test: true,
      secret: this.cfg.webhookSecret || "",
      sheetId: this.cfg.sheetId || "",
      sheetName: this.sheetName(),
    });
  }

  async flushAll() {
    await this._ready;
    const jobs = [];
    for (const service of this.services.values()) {
      for (const hito of service.hitos) {
        if (hito.dirty) jobs.push(this.pushHito(service, hito).catch(() => {}));
      }
    }
    await Promise.allSettled(jobs);
    this.saveReports();
  }

  async loadSeen() {
    try {
      const raw = await readFile(this.seenFile, "utf8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const id of list) if (typeof id === "string") this.seen.add(id);
        this.trimSeen();
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  trimSeen() {
    if (this.seen.size <= MAX_SEEN) return;
    const list = [...this.seen];
    this.seen = new Set(list.slice(list.length - MAX_SEEN));
  }

  saveSeen() {
    if (this.seenSaveTimer) return;
    this.seenSaveTimer = setTimeout(() => {
      this.seenSaveTimer = null;
      this.writeSeen().catch(() => {});
    }, 1000);
    this.seenSaveTimer.unref?.();
  }

  async writeSeen() {
    await mkdir(this.dataDir, { recursive: true });
    const temporary = `${this.seenFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify([...this.seen]), "utf8");
    await rename(temporary, this.seenFile);
  }

  serializeService(service) {
    return {
      id: service.id,
      key: service.key,
      jid: service.jid,
      group: service.group,
      sender: service.sender,
      senderJid: service.senderJid,
      createdAt: service.createdAt,
      updatedAt: service.updatedAt,
      lastActivityAt: service.lastActivityAt,
      closed: Boolean(service.closed),
      terminated: Boolean(service.terminated),
      closeReason: service.closeReason || "",
      tipo: service.tipo || "",
      totalPuntos: service.totalPuntos ?? null,
      cuenta: service.cuenta || "",
      placa: service.placa || "",
      cabinero: service.cabinero || "",
      libre: service.libre || "",
      copiloto: service.copiloto || "",
      origen: service.origen || "",
      retries: service.retries || 0,
      hitos: service.hitos.map((hito) => ({
        id: hito.id,
        serviceId: hito.serviceId,
        sequence: hito.sequence,
        phase: hito.phase,
        createdAt: hito.createdAt,
        updatedAt: hito.updatedAt,
        fecha: hito.fecha || "",
        cuenta: hito.cuenta || "",
        placa: hito.placa || "",
        cabinero: hito.cabinero || "",
        libre: hito.libre || "",
        copiloto: hito.copiloto || "",
        origen: hito.origen || "",
        destino: hito.destino || "",
        tipo: hito.tipo || "",
        totalPuntos: hito.totalPuntos ?? null,
        observaciones: hito.observaciones || "",
        rawText: hito.rawText || "",
        textIds: hito.textIds || [],
        items: hito.items || [],
        dirty: Boolean(hito.dirty),
        isFinal: Boolean(hito.isFinal),
        ai: hito.ai || { used: false, confidence: null },
      })),
    };
  }

  saveReports() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.writeReports().catch(() => {});
    }, 500);
    this.saveTimer.unref?.();
  }

  async writeReports() {
    const services = [...this.services.values()]
      .filter((service) => !service.closed || service.hitos.some((hito) => hito.dirty))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, 200)
      .map((service) => this.serializeService(service));
    await mkdir(this.dataDir, { recursive: true });
    const temporary = `${this.queueFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(services, null, 2), "utf8");
    await rename(temporary, this.queueFile);
  }

  async loadQueue() {
    let raw;
    try {
      raw = await readFile(this.queueFile, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }
    const list = JSON.parse(raw);
    if (!Array.isArray(list)) return;
    let restored = 0;

    for (const entry of list) {
      if (!entry?.id) continue;
      const service = {
        ...entry,
        timer: null,
        retryTimer: null,
        hitos: (entry.hitos || []).map((hito) => ({
          ...hito,
          pushing: false,
          pushPromise: null,
        })),
      };
      this.services.set(service.id, service);
      restored += 1;
      if (!service.closed) {
        this.openByKey.set(service.key, service);
        const elapsed = Date.now() - (service.lastActivityAt || service.updatedAt || Date.now());
        if (elapsed > this.windowMs()) {
          this.finalizeService(service, service.terminated ? "termino" : "sin actividad");
        } else {
          this.scheduleExpiry(service);
        }
      }
      for (const hito of service.hitos) {
        if (hito.dirty) this.pushHito(service, hito).catch(() => {});
      }
    }
    if (restored) {
      this.onLog?.("info", `Se recuperaron ${restored} servicio(s) de resguardo`);
      this.saveReports();
    }
  }

  localDay(date = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  recordLog(entry) {
    const line = `${JSON.stringify({
      at: new Date().toISOString(),
      day: this.localDay(),
      ...entry,
    })}\n`;
    const size = Buffer.byteLength(line);
    (async () => {
      try {
        await mkdir(this.dataDir, { recursive: true });
        if (this.logSize === null) {
          try {
            this.logSize = (await stat(this.logFile)).size;
          } catch {
            this.logSize = 0;
          }
        }
        if (this.logSize + size > MAX_LOG_BYTES) {
          try {
            await rename(this.logFile, `${this.logFile}.old`);
          } catch {
            /* sin rotación previa */
          }
          this.logSize = 0;
        }
        await appendFile(this.logFile, line, "utf8");
        this.logSize += size;
      } catch {
        this.logSize = null;
      }
    })();
  }

  async readLog() {
    let raw;
    try {
      raw = await readFile(this.logFile, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return [];
      throw error;
    }
    const entries = [];
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      try {
        entries.push(JSON.parse(line));
      } catch {
        /* línea incompleta */
      }
    }
    return entries;
  }

  async diagnostico(filters = {}) {
    const validDay = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || "")) ? String(value) : null);
    const today = this.localDay();
    const desde = validDay(filters.desde) || validDay(filters.hasta) || today;
    const hasta = validDay(filters.hasta) || validDay(filters.desde) || today;
    const [from, to] = desde <= hasta ? [desde, hasta] : [hasta, desde];
    const servicio = String(filters.servicio || "").trim().toLowerCase();
    const texto = String(filters.texto || "").trim().toLowerCase();
    const limite = Math.min(1000, Math.max(1, Number.parseInt(String(filters.limite || "200"), 10) || 200));

    const entries = await this.readLog().catch(() => []);
    const enRango = entries.filter((entry) => entry.day >= from && entry.day <= to);
    const count = (state) => enRango.filter((entry) => entry.state === state).length;
    const filtrados = enRango.filter((entry) => {
      if (servicio) {
        const ids = `${entry.serviceId || ""} ${entry.reportId || ""}`.toLowerCase();
        if (!ids.includes(servicio)) return false;
      }
      if (texto) {
        const haystack = `${entry.sender || ""} ${entry.group || ""} ${entry.senderJid || ""}`.toLowerCase();
        if (!haystack.includes(texto)) return false;
      }
      return true;
    });

    const services = [...this.services.values()];
    const pendingHitos = services
      .flatMap((service) => service.hitos.map((hito) => ({ service, hito })))
      .filter(({ hito }) => hito.dirty);
    return {
      dia: from === to ? from : `${from} a ${to}`,
      filtros: { desde: from, hasta: to, servicio, texto, limite },
      hoy: {
        recibidas: count("recibida"),
        subidas: count("subida"),
        fallidas: count("fallida"),
        reportesTexto: count("reporte_texto"),
        terminos: count("termino"),
        pendientes: pendingHitos.length,
      },
      cola: {
        archivo: this.services.size > 0,
        servicios: services.map((service) => this.serviceView(service)),
      },
      ia: {
        enabled: this.isAiEnabled(),
        calls: this.stats.aiCalls,
        errors: this.stats.aiErrors,
        model: this.cfg.googleModel || "",
      },
      eventos: filtrados.length,
      ultimos: filtrados.slice(-limite).reverse(),
      registro: this.logFile,
    };
  }
}
