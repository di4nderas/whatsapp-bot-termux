/**
 * Asistencia por chat directo: un número autorizado envía texto, foto y/o
 * ubicación al bot; todo se reúne en un registro por persona y día que se
 * respalda en Telegram (foto) y en una hoja de Google separada.
 */

import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { maskChat } from "./activity.js";

const TELEGRAM_API = "https://api.telegram.org";
const MAX_LOG_BYTES = 1_000_000;
const KEEP_DAYS = 7;

function digitsOf(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function extensionFor(mime) {
  const type = String(mime || "").toLowerCase();
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  return "jpg";
}

function normalizeText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

const EXIT_PATTERN = /\b(sali|me voy|ya me voy|termin|finalic|regreso a casa|me retiro)/;
const ENTRY_PATTERN =
  /\b(lleg|entrad|ingres|present|ya estoy|comenc|inici|empec|arranc|activ|en servicio|en turno)/;

/** Nombre declarado en el texto ("me llamo Javier Huaman activandome…"). */
function declaredName(text) {
  const match = String(text || "").match(
    /\b(?:me llamo|mi nombre es|soy)\s+([A-Za-zÁÉÍÓÚÜÑáéíóúüñ ]{2,60})/i,
  );
  if (!match) return null;
  const name = match[1]
    .replace(
      /\s+(activandome|activando|activado|en servicio|en turno|iniciando|desde|reportandome|y estoy).*$/i,
      "",
    )
    .replace(/[.,;]+$/, "")
    .trim();
  return name.length >= 2 ? name : null;
}

export function classifyAttendanceText(text) {
  const normalized = normalizeText(text);
  if (!normalized.trim()) return null;
  if (EXIT_PATTERN.test(normalized)) return "salida";
  if (ENTRY_PATTERN.test(normalized)) return "entrada";
  return null;
}

export class AsistenciaReports {
  constructor({ config, logger, dataDir, ai = null, onLog, onEvent, onReact }) {
    this.config = config;
    this.logger = logger;
    this.dataDir = dataDir;
    this.ai = ai;
    this.onLog = onLog;
    this.onEvent = onEvent;
    this.onReact = onReact;
    this.records = new Map();
    this.seen = new Set();
    this.queueFile = path.join(dataDir, "asistencia-queue.json");
    this.seenFile = path.join(dataDir, "asistencia-seen.json");
    this.logFile = path.join(dataDir, "asistencia-log.jsonl");
    this.saveTimer = null;
    this.seenTimer = null;
    this.logSize = null;
    this.stats = {
      photosUploaded: 0,
      failed: 0,
      records: 0,
      entries: 0,
      exits: 0,
      aiCalls: 0,
      aiErrors: 0,
      lastError: null,
    };
    this._ready = Promise.allSettled([this.loadSeen(), this.loadQueue()]).then((results) => {
      for (const result of results) {
        if (result.status === "rejected") {
          this.logger?.warn?.(`No se pudo cargar asistencia: ${result.reason?.message || result.reason}`);
        }
      }
    });
  }

  get cfg() {
    return this.config?.asistencia || {};
  }

  setConfig(config) {
    this.config = config;
  }

  authorizedNumbers() {
    const raw = this.cfg.numbers;
    const list = Array.isArray(raw) ? raw : String(raw || "").split(/[\n,;]/);
    return [...new Set(list.map(digitsOf).filter(Boolean))];
  }

  matchAuthorized(candidates) {
    const authorized = this.authorizedNumbers();
    if (!authorized.length) return null;
    const candidateDigits = [...new Set((candidates || []).map(digitsOf).filter(Boolean))];
    for (const allowed of authorized) {
      for (const candidate of candidateDigits) {
        if (candidate === allowed) return allowed;
        if (allowed.length >= 9 && candidate.endsWith(allowed)) return allowed;
        if (candidate.length >= 9 && allowed.endsWith(candidate)) return allowed;
      }
    }
    return null;
  }

  isAuthorized(candidates) {
    // Sin lista configurada, cualquier número puede registrar asistencia.
    if (!this.authorizedNumbers().length) return true;
    return Boolean(this.matchAuthorized(candidates));
  }

  senderNumber(candidates) {
    const list = (candidates || []).filter(Boolean).map(String);
    const phone = list.find((value) => value.includes("@s.whatsapp.net"));
    if (phone) return digitsOf(phone);
    for (const value of list) {
      const digits = digitsOf(value);
      if (digits) return digits;
    }
    return "desconocido";
  }

  isEnabled() {
    return Boolean(this.cfg.enabled);
  }

  windowMs() {
    const minutes = Math.max(5, Number(this.cfg.windowMinutes) || 30);
    return minutes * 60_000;
  }

  localDay(date = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  latestRecord(personKey, day) {
    const candidates = [...this.records.values()]
      .filter((record) => record.personKey === personKey && record.day === day)
      .sort((a, b) => b.lastActivityAt - a.lastActivityAt);
    return candidates[0] || null;
  }

  createRecord({ personKey, senderJid, senderName, day, timestampMs }) {
    const record = {
      id: randomUUID(),
      day,
      personKey,
      sender: senderName || personKey,
      senderJid: senderJid || "",
      createdAt: timestampMs,
      updatedAt: Date.now(),
      lastActivityAt: timestampMs,
      entryAt: null,
      exitAt: null,
      texts: [],
      items: [],
      location: null,
      textKey: null,
      reactTimer: null,
      dirty: true,
      pushing: false,
      pushPromise: null,
    };
    this.records.set(record.id, record);
    this.stats.records += 1;
    return record;
  }

  touch(record, timestampMs) {
    record.lastActivityAt = Math.max(record.lastActivityAt || 0, timestampMs || 0);
    record.updatedAt = Date.now();
    record.dirty = true;
  }

  isComplete(record) {
    return Boolean(
      record && record.texts.length > 0 && record.items.length > 0 && record.location,
    );
  }

  // La reacción ✅ solo va cuando el reporte está completo (texto + foto +
  // ubicación, en cualquier orden), unos 4 segundos después de la última
  // pieza. Cada pieza nueva reinicia la cuenta.
  scheduleReaction(record) {
    if (!record) return;
    if (record.reactTimer) {
      clearTimeout(record.reactTimer);
      record.reactTimer = null;
    }
    if (!record.textKey || !this.isComplete(record)) return;
    record.reactTimer = setTimeout(async () => {
      record.reactTimer = null;
      if (!this.isComplete(record) || !record.textKey) return;
      try {
        await this.onReact?.({ jid: record.textKey.jid, key: record.textKey.key, emoji: "✅" });
      } catch {
        /* la reacción es opcional */
      }
    }, 4000);
    record.reactTimer.unref?.();
  }

  async classifyWithAi(text) {
    if (!this.ai?.chat || !this.config?.ai?.enabled) return null;
    this.stats.aiCalls += 1;
    try {
      const result = await this.ai.chat({
        messages: [
          {
            role: "system",
            content:
              "Clasifica el mensaje de asistencia en una sola palabra: ENTRADA si indica llegada o inicio de jornada, SALIDA si indica salida o fin de jornada, u OTRO si no es ninguna de las dos. Responde solo esa palabra.",
          },
          { role: "user", content: String(text).slice(0, 500) },
        ],
        temperature: 0,
        maxTokens: 8,
      });
      const answer = String(result?.text || "").toUpperCase();
      if (answer.includes("ENTRADA")) return { kind: "entrada" };
      if (answer.includes("SALIDA")) return { kind: "salida" };
      return null;
    } catch (error) {
      this.stats.aiErrors += 1;
      this.stats.lastError = error.message;
      this.logger?.warn?.(`IA de asistencia no disponible: ${error.message}`);
      return null;
    }
  }

  async handleDirect({
    message,
    jid,
    senderJid = "",
    senderPn = "",
    remoteJidAlt = "",
    senderName = "",
    text = "",
    imageMessage = null,
    locationMessage = null,
    download = null,
  }) {
    await this._ready;
    if (!this.isEnabled()) return false;

    const candidates = [senderPn, remoteJidAlt, senderJid, jid];
    const matched = this.matchAuthorized(candidates);
    if (this.authorizedNumbers().length && !matched) return false;

    const messageId = message?.key?.id || "";
    // Las actualizaciones de ubicación en tiempo real pueden repetir el
    // mismo id de mensaje: esas sí se vuelven a procesar.
    if (messageId && this.seen.has(messageId) && !locationMessage) return true;
    if (messageId) {
      this.seen.add(messageId);
      this.trimSeen();
      this.saveSeen();
    }

    const timestampMs = Math.round((Number(message?.messageTimestamp) || Date.now() / 1000) * 1000);
    const day = this.localDay(new Date(timestampMs));
    const personKey = matched || this.senderNumber(candidates);
    // Solo se registra el ingreso: cada entrada nueva abre una fila nueva.
    // La foto y la ubicación se adjuntan al registro más reciente de la persona.
    let record = null;
    const ensureRecord = (forEntry) => {
      const latest = this.latestRecord(personKey, day);
      if (latest && (!forEntry || !latest.entryAt)) {
        record = latest;
        return record;
      }
      record = this.createRecord({ personKey, senderJid, senderName, day, timestampMs });
      return record;
    };
    const applySender = () => {
      if (!record) return;
      if (senderName && senderName !== personKey) record.sender = senderName;
      if (senderJid) record.senderJid = senderJid;
    };

    let handled = false;
    let changed = false;

    const rawText = String(text || "").trim();
    if (rawText) {
      let kind = classifyAttendanceText(rawText);
      let source = "texto";
      if (!kind && this.cfg.aiContingency !== false) {
        const aiResult = await this.classifyWithAi(rawText);
        if (aiResult) {
          kind = aiResult.kind;
          source = "ia";
        }
      }

      if (kind === "salida") {
        this.recordLog({
          state: "salida_ignorada",
          messageId,
          sender: senderName,
          senderJid,
          senderNumber: personKey,
          source,
        });
        this.onLog?.(
          "info",
          `Asistencia: salida ignorada (solo ingresos) · ${maskChat(senderName, senderJid)}`,
        );
        return true;
      }

      ensureRecord(kind === "entrada");
      applySender();
      if (kind === "entrada" && !record.entryAt) record.entryAt = timestampMs;
      const name = declaredName(rawText);
      if (name) record.sender = name;
      record.texts.push({ at: timestampMs, text: rawText, kind: kind || "sin_clasificar", source });
      record.textKey = { jid, key: message.key };
      if (kind === "entrada") this.stats.entries += 1;
      this.touch(record, timestampMs);
      changed = true;
      handled = true;
      this.recordLog({
        state: kind || "texto",
        messageId,
        sender: record.sender,
        senderJid,
        senderNumber: personKey,
        reportId: record.id,
        source,
      });
      this.onEvent?.({
        type: "asistencia",
        stage: "asistencia",
        level: "ok",
        title: kind === "entrada" ? "Asistencia: entrada" : "Asistencia registrada",
        detail: maskChat(record.sender, senderJid),
        meta: { kind: kind || "sin_clasificar", source },
      });
      this.onLog?.("info", `Asistencia registrada · ${record.sender} · ${kind || "sin clasificar"}`);
      this.scheduleReaction(record);
    }

    if (locationMessage) {
      ensureRecord(false);
      applySender();
      const latitude = Number(locationMessage.degreesLatitude);
      const longitude = Number(locationMessage.degreesLongitude);
      if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
        record.location = {
          latitude,
          longitude,
          name: String(locationMessage.name || ""),
          address: String(locationMessage.address || ""),
          live: Boolean(locationMessage.isLiveLocation || locationMessage.liveLocation),
          at: timestampMs,
        };
        this.touch(record, timestampMs);
        changed = true;
        this.recordLog({
          state: "ubicacion",
          messageId,
          sender: record.sender,
          senderJid,
          senderNumber: personKey,
          reportId: record.id,
        });
        this.onEvent?.({
          type: "asistencia",
          stage: "asistencia",
          level: "info",
          title: "Asistencia: ubicación",
          detail: maskChat(record.sender, senderJid),
          meta: { kind: "ubicacion" },
        });
        this.scheduleReaction(record);
      }
      handled = true;
    }

    if (imageMessage && download) {
      handled = true;
      try {
        const buffer = await download();
        if (!buffer || buffer.length === 0) throw new Error("La imagen llegó vacía");
        const uploaded = await this.uploadPhoto(buffer, {
          mime: imageMessage.mimetype || "image/jpeg",
          caption: rawText || `Asistencia · ${senderName || personKey}`,
          messageId,
        });
        this.stats.photosUploaded += 1;
        this.stats.lastError = null;
        ensureRecord(false);
        applySender();
        if (!record.items.some((item) => item.messageId === messageId)) record.items.push(uploaded);
        this.touch(record, timestampMs);
        changed = true;
        this.recordLog({
          state: "subida",
          messageId,
          sender: record.sender,
          senderJid,
          senderNumber: personKey,
          reportId: record.id,
        });
        this.onEvent?.({
          type: "asistencia",
          stage: "asistencia",
          level: "ok",
          title: "Asistencia: foto",
          detail: maskChat(record.sender, senderJid),
          meta: { kind: "foto" },
        });
        this.scheduleReaction(record);
      } catch (error) {
        this.stats.failed += 1;
        this.stats.lastError = error.message;
        this.recordLog({
          state: "fallida",
          messageId,
          sender: record?.sender || senderName,
          senderJid,
          senderNumber: personKey,
          reportId: record?.id || "",
          error: error.message,
        });
        this.onLog?.("warn", `No se pudo guardar la foto de asistencia: ${error.message}`);
      }
    }

    if (changed) {
      this.saveReports();
      this.pushRecord(record).catch(() => {});
    }
    return handled;
  }

  payloadFor(record) {
    return {
      secret: this.cfg.webhookSecret || "",
      sheetId: this.cfg.sheetId || "",
      sheetName: this.cfg.sheetName || "Asistencia",
      type: "asistencia",
      reportId: record.id,
      day: record.day,
      person: { name: record.sender, number: record.personKey, senderJid: record.senderJid },
      entryAt: record.entryAt ? new Date(record.entryAt).toISOString() : null,
      exitAt: record.exitAt ? new Date(record.exitAt).toISOString() : null,
      texts: record.texts,
      count: record.items.length,
      items: record.items,
      location: record.location,
      ai: { used: record.texts.some((entry) => entry.source === "ia"), calls: this.stats.aiCalls },
      createdAt: new Date(record.createdAt).toISOString(),
      updatedAt: new Date(record.updatedAt).toISOString(),
    };
  }

  pushRecord(record) {
    if (record.pushing && record.pushPromise) return record.pushPromise;
    if (!this.cfg.webhookUrl) {
      record.dirty = true;
      return Promise.resolve(null);
    }
    record.pushing = true;
    record.dirty = false;
    record.pushPromise = (async () => {
      try {
        return await this.postWebhook(this.payloadFor(record));
      } catch (error) {
        record.dirty = true;
        this.stats.lastError = error.message;
        this.logger?.warn?.(`Asistencia: no se pudo enviar a la hoja: ${error.message}`);
        return null;
      } finally {
        record.pushing = false;
        record.pushPromise = null;
        this.saveReports();
      }
    })();
    return record.pushPromise;
  }

  async flushAll() {
    const dirty = [...this.records.values()].filter((record) => record.dirty);
    await Promise.allSettled(dirty.map((record) => this.pushRecord(record)));
  }

  async postWebhook(payload) {
    const url = String(this.cfg.webhookUrl || "").trim();
    if (!url) throw new TypeError("Falta el webhook de Asistencia");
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
        if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
    throw lastError || new Error("No se pudo llamar al webhook de Asistencia");
  }

  async uploadPhoto(buffer, { mime, caption, messageId }) {
    const filename = `asistencia-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extensionFor(mime)}`;
    const form = new FormData();
    form.append("chat_id", String(this.cfg.telegramChatId));
    form.append("document", new Blob([buffer], { type: mime }), filename);
    if (caption) form.append("caption", caption);
    form.append("disable_notification", "true");

    const message = await this.telegram("sendDocument", form);
    const document = message?.document;
    if (!document?.file_id) throw new Error("Telegram no devolvió el archivo de asistencia");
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
    if (!token) throw new TypeError("Falta el token de Telegram de Asistencia");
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
    return this.telegram("sendMessage", {
      chat_id: String(this.cfg.telegramChatId),
      text: "Asistencia: Telegram conectado correctamente.",
    });
  }

  async testWebhook() {
    return this.postWebhook({
      secret: this.cfg.webhookSecret || "",
      sheetId: this.cfg.sheetId || "",
      sheetName: this.cfg.sheetName || "Asistencia",
      type: "asistencia",
      test: true,
    });
  }

  async detectTelegramChats() {
    const updates = await this.telegram("getUpdates", { allowed_updates: ["message"] });
    const chats = new Map();
    for (const update of updates || []) {
      const chat = update?.message?.chat;
      if (chat?.id) chats.set(String(chat.id), { id: String(chat.id), title: chat.title || chat.first_name || String(chat.id), type: chat.type || "" });
    }
    return { chats: [...chats.values()] };
  }

  recordView(record) {
    return {
      id: record.id,
      day: record.day,
      sender: record.sender,
      senderJid: record.senderJid,
      number: record.personKey,
      entryAt: record.entryAt ? new Date(record.entryAt).toISOString() : null,
      exitAt: record.exitAt ? new Date(record.exitAt).toISOString() : null,
      texts: record.texts.length,
      photos: record.items.length,
      location: record.location
        ? `${record.location.latitude},${record.location.longitude}`
        : "",
      dirty: Boolean(record.dirty),
      createdAt: new Date(record.createdAt).toISOString(),
      updatedAt: new Date(record.updatedAt).toISOString(),
    };
  }

  snapshot() {
    const todayDay = this.localDay();
    const all = [...this.records.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const today = all.filter((record) => record.day === todayDay);
    return {
      enabled: this.isEnabled(),
      authorized: this.authorizedNumbers().length,
      stats: {
        records: today.length,
        entries: today.filter((record) => record.entryAt).length,
        exits: today.filter((record) => record.exitAt).length,
        photos: today.reduce((sum, record) => sum + record.items.length, 0),
        pending: all.filter((record) => record.dirty).length,
        failed: this.stats.failed,
      },
      records: today.slice(0, 30).map((record) => this.recordView(record)),
    };
  }

  async diagnostico() {
    const day = this.localDay();
    const entries = await this.readLog().catch(() => []);
    const today = entries.filter((entry) => entry.day === day);
    const count = (state) => today.filter((entry) => entry.state === state).length;
    const snap = this.snapshot();
    return {
      dia: day,
      hoy: {
        entradas: count("entrada"),
        salidas: count("salida"),
        fotos: count("subida"),
        ubicaciones: count("ubicacion"),
        sinClasificar: count("texto"),
        fallidas: count("fallida"),
        registros: snap.stats.records,
        pendientes: snap.stats.pending,
      },
      ia: {
        enabled: Boolean(this.config?.ai?.enabled),
        calls: this.stats.aiCalls,
        errors: this.stats.aiErrors,
        model: this.config?.ai?.model || "",
      },
      cola: { archivo: this.records.size > 0, registros: snap.records },
      ultimos: today.slice(-50).reverse(),
      registro: this.logFile,
    };
  }

  saveReports() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(async () => {
      this.saveTimer = null;
      try {
        await mkdir(this.dataDir, { recursive: true });
        const records = [...this.records.values()].map(({ pushing, pushPromise, reactTimer, ...rest }) => rest);
        const temporary = `${this.queueFile}.${process.pid}.tmp`;
        await writeFile(temporary, `${JSON.stringify({ records }, null, 2)}\n`, "utf8");
        await rename(temporary, this.queueFile);
      } catch {
        /* la cola se reintenta en el próximo cambio */
      }
    }, 400);
    this.saveTimer.unref?.();
  }

  async loadQueue() {
    try {
      const raw = await readFile(this.queueFile, "utf8");
      const data = JSON.parse(raw);
      const cutoff = this.localDay(new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000));
      for (const record of data.records || []) {
        if (!record?.id || String(record.day || "") < cutoff) continue;
        record.pushing = false;
        record.pushPromise = null;
        record.reactTimer = null;
        this.records.set(record.id, record);
      }
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  trimSeen() {
    while (this.seen.size > 2000) this.seen.delete(this.seen.values().next().value);
  }

  saveSeen() {
    if (this.seenTimer) return;
    this.seenTimer = setTimeout(async () => {
      this.seenTimer = null;
      try {
        await mkdir(this.dataDir, { recursive: true });
        await writeFile(this.seenFile, `${JSON.stringify([...this.seen])}\n`, "utf8");
      } catch {
        /* no crítico */
      }
    }, 400);
    this.seenTimer.unref?.();
  }

  async loadSeen() {
    try {
      const raw = await readFile(this.seenFile, "utf8");
      for (const id of JSON.parse(raw) || []) this.seen.add(String(id));
      this.trimSeen();
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  }

  recordLog(entry) {
    const line = `${JSON.stringify({ at: new Date().toISOString(), day: this.localDay(), ...entry })}\n`;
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
        if (this.logSize + Buffer.byteLength(line) > MAX_LOG_BYTES) {
          try {
            await rename(this.logFile, `${this.logFile}.old`);
          } catch {
            /* sin rotación previa */
          }
          this.logSize = 0;
        }
        await appendFile(this.logFile, line, "utf8");
        this.logSize += Buffer.byteLength(line);
      } catch {
        /* el registro en disco no debe afectar el flujo */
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
    return raw
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        try {
          return JSON.parse(line);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }
}
