import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { appendFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

const TELEGRAM_API = "https://api.telegram.org";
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

function extensionFor(mime) {
  const type = String(mime || "").toLowerCase();
  if (type.includes("png")) return "png";
  if (type.includes("webp")) return "webp";
  if (type.includes("gif")) return "gif";
  return "jpg";
}

/**
 * Archiva las fotos de un grupo de WhatsApp en Telegram y registra los enlaces
 * en Google Sheets a través del webhook de Apps Script.
 *
 * Una ráfaga es un conjunto de fotos de la misma persona en el mismo grupo.
 * Mientras dura la ráfaga se actualiza la misma fila de la hoja (upsert por
 * `batchId`), no se crea una fila por foto.
 */
export class PhotoArchive {
  constructor({ config, logger, dataDir, resolveGroupName, onLog }) {
    this.config = config;
    this.logger = logger;
    this.dataDir = dataDir;
    this.resolveGroupName = resolveGroupName;
    this.onLog = onLog;
    this.batches = new Map();
    this.seen = new Set();
    this.seenFile = path.join(dataDir, "photos-seen.json");
    this.queueFile = path.join(dataDir, "photo-queue.json");
    this.logFile = path.join(dataDir, "photos-log.jsonl");
    this.saveTimer = null;
    this.queueTimer = null;
    this.logSize = null;
    this.logChain = Promise.resolve();
    this.undecryptable = { total: 0, lastAt: null, last: [] };
    this.stats = {
      uploaded: 0,
      failed: 0,
      undecryptable: 0,
      lastUploadAt: null,
      lastWebhookAt: null,
      lastError: null,
    };
    this.loadSeen().catch((error) => {
      this.logger?.warn?.(`No se pudo cargar el estado del archivo de fotos: ${error.message}`);
    });
    this.loadQueue().catch((error) => {
      this.logger?.warn?.(`No se pudo recuperar la cola de fotos: ${error.message}`);
    });
  }

  setConfig(config) {
    const previous = this.config?.photos || {};
    this.config = config;
    const next = config?.photos || {};
    const changed =
      previous.group !== next.group ||
      previous.telegramToken !== next.telegramToken ||
      previous.telegramChatId !== next.telegramChatId ||
      previous.webhookUrl !== next.webhookUrl ||
      previous.sheetId !== next.sheetId ||
      previous.sheetName !== next.sheetName;
    if (changed && this.batches.size > 0) {
      this.resetBatches("cambió la configuración");
    }
  }

  resetBatches(reason) {
    for (const batch of this.batches.values()) {
      if (batch.timer) clearTimeout(batch.timer);
      if (batch.retryTimer) clearTimeout(batch.retryTimer);
    }
    this.batches.clear();
    this.saveQueue();
    this.onLog?.("info", `Cola de fotos reiniciada porque ${reason}`);
  }

  get photos() {
    return this.config?.photos || {};
  }

  isEnabled() {
    const photos = this.photos;
    return Boolean(
      photos.enabled &&
        photos.group &&
        photos.telegramToken &&
        photos.telegramChatId &&
        photos.webhookUrl,
    );
  }

  isTargetChat(jid, name) {
    const target = String(this.photos.group || "").trim();
    if (!target) return false;
    if (target.includes("@g.us")) return target === jid;
    return normalizeName(target) === normalizeName(name);
  }

  snapshot() {
    const batches = [...this.batches.values()];
    return {
      enabled: this.isEnabled(),
      stats: {
        ...this.stats,
        pending: batches.filter((batch) => batch.dirty).length,
        batches: batches.length,
      },
      batches: batches.map((batch) => ({
        id: batch.id,
        group: batch.group,
        sender: batch.sender,
        count: batch.items.length,
        dirty: batch.dirty,
        updatedAt: new Date(batch.updatedAt).toISOString(),
      })),
    };
  }

  async handleImage({ message, jid, chatName, senderJid, senderName, download }) {
    if (!this.isEnabled()) return null;

    const messageId = message?.key?.id;
    if (!messageId) return null;
    if (this.seen.has(messageId)) {
      this.logger?.debug?.(`Foto ya archivada antes: ${messageId}`);
      return null;
    }

    this.seen.add(messageId);
    this.trimSeen();

    this.recordLog({
      state: "recibida",
      messageId,
      group: chatName || jid,
      sender: senderName,
      senderJid,
      sentAt: new Date(
        (Number(message.messageTimestamp) || Date.now() / 1000) * 1000,
      ).toISOString(),
    });

    let uploaded;
    let group = "";
    try {
      const buffer = await download();
      if (!buffer || buffer.length === 0) {
        throw new Error("La imagen llegó vacía");
      }

      const image = message?.message?.imageMessage || {};
      const mime = image.mimetype || "image/jpeg";
      const captionText = String(image.caption || "").trim();
      group = await this.groupLabel(jid, chatName);

      uploaded = await this.uploadPhoto(buffer, {
        mime,
        messageId,
        caption: this.buildCaption({ group, senderName, captionText }),
      });

      this.stats.uploaded += 1;
      this.stats.lastUploadAt = new Date().toISOString();
      this.stats.lastError = null;
      this.onLog?.("info", `Foto guardada en Telegram · ${group} · ${senderName}`);
    } catch (error) {
      this.seen.delete(messageId);
      this.stats.failed += 1;
      this.stats.lastError = error.message;
      this.recordLog({
        state: "fallida",
        messageId,
        group: chatName || jid,
        sender: senderName,
        error: error.message,
      });
      this.saveSeen();
      this.onLog?.("warn", `No se pudo guardar la foto en Telegram: ${error.message}`);
      throw error;
    }

    const timestamp = Number(message.messageTimestamp) || Date.now() / 1000;
    const batch = this.getBatch({
      jid,
      group,
      senderJid,
      senderName,
      timestamp,
    });
    batch.items.push(uploaded);
    batch.updatedAt = Date.now();
    batch.dirty = true;
    this.scheduleExpiry(batch);
    this.recordLog({
      state: "subida",
      messageId,
      batchId: batch.id,
      group,
      sender: senderName,
    });
    this.saveSeen();
    this.saveQueue();

    // El webhook se envía en segundo plano: si falla, el lote queda pendiente
    // y se reintenta sin perder la foto que ya está en Telegram.
    this.pushBatch(batch).catch(() => {});

    return uploaded;
  }

  async groupLabel(jid, chatName) {
    // Preferimos el nombre real del grupo; si aún no lo conocemos, el que
    // puso el usuario; y como último recurso el código del grupo.
    if (chatName && chatName !== jid) return chatName;

    try {
      const resolved = await this.resolveGroupName?.(jid);
      if (resolved) return resolved;
    } catch (error) {
      this.logger?.debug?.(`No se pudo resolver el nombre del grupo: ${error.message}`);
    }

    const configured = String(this.photos.group || "").trim();
    if (configured && !configured.includes("@g.us")) return configured;
    return jid;
  }

  buildCaption({ group, senderName, captionText }) {
    const parts = ["📷 Archivo WhatsApp", group, senderName].filter(Boolean);
    if (this.photos.includeCaption !== false && captionText) parts.push(captionText);
    return parts.join(" · ").slice(0, 1000);
  }

  async uploadPhoto(buffer, { mime, caption, messageId }) {
    const filename = `foto-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${extensionFor(mime)}`;
    const form = new FormData();
    form.append("chat_id", String(this.photos.telegramChatId));
    form.append("document", new Blob([buffer], { type: mime }), filename);
    if (caption) form.append("caption", caption);
    form.append("disable_notification", "true");

    const message = await this.telegram("sendDocument", form);
    const document = message?.document;
    if (!document?.file_id) {
      throw new Error("Telegram no devolvió el archivo subido");
    }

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
    return `${TELEGRAM_API}/file/bot${this.photos.telegramToken}/${filePath}`;
  }

  async telegram(method, body) {
    const token = String(this.photos.telegramToken || "").trim();
    if (!token) throw new TypeError("Falta el token del bot de Telegram");

    const options = {
      method: "POST",
      signal: AbortSignal.timeout(45000),
    };
    if (body instanceof FormData) {
      options.body = body;
    } else {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body || {});
    }

    let response;
    try {
      response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, options);
    } catch (error) {
      throw new Error(`No se pudo conectar con Telegram: ${error.message}`);
    }

    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    if (!response.ok || !data?.ok) {
      throw new Error(data?.description || `Telegram respondió ${response.status}`);
    }
    return data.result;
  }

  getBatch({ jid, group, senderJid, senderName, timestamp }) {
    const key = `${jid}|${senderJid}`;
    const maxAge = Math.max(1, Number(this.photos.batchMinutes) || 3) * 60000;
    let batch = this.batches.get(key);

    if (batch && Date.now() - batch.updatedAt > maxAge) {
      if (batch.timer) clearTimeout(batch.timer);
      if (batch.retryTimer) clearTimeout(batch.retryTimer);
      this.batches.delete(key);
      batch = null;
    }

    if (!batch) {
      batch = {
        key,
        id: randomUUID(),
        jid,
        group,
        sender: senderName || senderJid.split("@")[0],
        senderJid,
        createdAt: Math.round((Number(timestamp) || Date.now() / 1000) * 1000),
        updatedAt: Date.now(),
        items: [],
        dirty: false,
        pushing: false,
        pushPromise: null,
        timer: null,
        retryTimer: null,
        retries: 0,
      };
      this.batches.set(key, batch);
    }
    return batch;
  }

  scheduleExpiry(batch) {
    if (batch.timer) clearTimeout(batch.timer);
    const delay = Math.max(1, Number(this.photos.batchMinutes) || 3) * 60000;
    batch.timer = setTimeout(() => {
      batch.timer = null;
      this.expireBatch(batch).catch((error) => {
        this.onLog?.("warn", `No se pudo cerrar un lote de fotos: ${error.message}`);
      });
    }, delay);
    batch.timer.unref?.();
  }

  async expireBatch(batch) {
    if (batch.dirty) {
      try {
        await this.pushBatch(batch);
      } catch {
        /* el reintento queda programado */
      }
    }
    if (!batch.dirty && !batch.pushing) {
      this.batches.delete(batch.key);
      this.saveQueue();
      this.onLog?.(
        "debug",
        `Lote cerrado · ${batch.group} · ${batch.sender} · ${batch.items.length} foto(s)`,
      );
      return;
    }
    this.scheduleExpiry(batch);
  }

  scheduleRetry(batch) {
    if (batch.retryTimer) return;
    const delay = Math.min(5 * 60000, 30000 * Math.max(1, batch.retries));
    batch.retryTimer = setTimeout(() => {
      batch.retryTimer = null;
      this.pushBatch(batch).catch(() => {});
    }, delay);
    batch.retryTimer.unref?.();
  }

  pushBatch(batch) {
    if (!this.photos.webhookUrl) return Promise.resolve(null);
    if (batch.pushing) {
      batch.dirty = true;
      return batch.pushPromise || Promise.resolve(null);
    }

    batch.pushing = true;
    batch.dirty = true;
    batch.pushPromise = (async () => {
      try {
        while (batch.dirty) {
          batch.dirty = false;
          await this.sendBatchPayload(batch);
        }
        if (batch.retryTimer) {
          clearTimeout(batch.retryTimer);
          batch.retryTimer = null;
        }
        batch.retries = 0;
        this.stats.lastWebhookAt = new Date().toISOString();
        this.stats.lastError = null;
        this.onLog?.(
          "info",
          `Hoja actualizada · ${batch.group} · ${batch.sender} · ${batch.items.length} foto(s)`,
        );
        return true;
      } catch (error) {
        batch.dirty = true;
        batch.retries += 1;
        this.stats.lastError = error.message;
        this.onLog?.("warn", `No se pudo actualizar la hoja: ${error.message}`);
        this.scheduleRetry(batch);
        throw error;
      } finally {
        batch.pushing = false;
        batch.pushPromise = null;
        this.saveQueue();
      }
    })();
    return batch.pushPromise;
  }

  async sendBatchPayload(batch) {
    const payload = {
      secret: this.photos.webhookSecret || "",
      sheetId: this.photos.sheetId || "",
      sheetName: this.photos.sheetName || "Fotos",
      batchId: batch.id,
      group: batch.group,
      sender: batch.sender,
      senderJid: batch.senderJid,
      createdAt: new Date(batch.createdAt).toISOString(),
      updatedAt: new Date().toISOString(),
      count: batch.items.length,
      items: batch.items,
    };
    return this.postWebhook(payload);
  }

  async postWebhook(payload) {
    const url = String(this.photos.webhookUrl || "").trim();
    if (!url) throw new TypeError("Falta la URL del webhook de Apps Script");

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
          data = JSON.parse(text);
        } catch {
          data = null;
        }
        if (!response.ok) {
          throw new Error(`El webhook respondió ${response.status}`);
        }
        if (data && data.ok === false) {
          throw new Error(data.error || "El webhook rechazó la solicitud");
        }
        return data || { ok: true };
      } catch (error) {
        lastError = error;
        if (attempt === 0) await sleep(1500);
      }
    }
    throw lastError || new Error("No se pudo llamar al webhook");
  }

  async testTelegram() {
    const token = String(this.photos.telegramToken || "").trim();
    const chatId = String(this.photos.telegramChatId || "").trim();
    if (!token) throw new TypeError("Falta el token del bot de Telegram");
    if (!chatId) throw new TypeError("Falta el canal o grupo de destino en Telegram");

    const result = await this.telegram("sendMessage", {
      chat_id: chatId,
      text: "✅ Prueba del archivo de fotos del bot de WhatsApp.",
      disable_notification: true,
    });
    return {
      ok: true,
      chat: {
        id: String(result?.chat?.id ?? chatId),
        title: result?.chat?.title || result?.chat?.username || "",
      },
    };
  }

  async listTelegramChats() {
    if (!String(this.photos.telegramToken || "").trim()) {
      throw new TypeError("Falta el token del bot de Telegram");
    }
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
        title:
          chat.title ||
          [chat.first_name, chat.last_name].filter(Boolean).join(" ") ||
          chat.username ||
          String(chat.id),
        type: chat.type || "",
        username: chat.username || "",
      });
    }
    return { chats: [...chats.values()] };
  }

  async testWebhook() {
    if (!String(this.photos.webhookUrl || "").trim()) {
      throw new TypeError("Falta la URL del webhook de Apps Script");
    }
    const result = await this.postWebhook({
      test: true,
      secret: this.photos.webhookSecret || "",
      sheetId: this.photos.sheetId || "",
      sheetName: this.photos.sheetName || "Fotos",
    });
    return { ok: true, response: result };
  }

  async flushAll() {
    const batches = [...this.batches.values()].filter((batch) => batch.items.length > 0);
    for (const batch of batches) {
      try {
        await this.pushBatch(batch);
      } catch {
        /* se reintentará en el siguiente arranque o al recibir otra foto */
      }
    }
  }

  /**
   * La cola de la hoja vive en memoria. Se guarda en disco para que un
   * reinicio (o una caída de Termux) no pierda las filas pendientes: las fotos
   * ya están en Telegram, solo falta el webhook.
   */
  queueSnapshot() {
    return [...this.batches.values()]
      .filter((batch) => batch.dirty && batch.items.length > 0)
      .map((batch) => ({
        key: batch.key,
        id: batch.id,
        jid: batch.jid,
        group: batch.group,
        sender: batch.sender,
        senderJid: batch.senderJid,
        createdAt: batch.createdAt,
        updatedAt: batch.updatedAt,
        items: batch.items,
      }));
  }

  saveQueue() {
    if (this.queueTimer) return;
    this.queueTimer = setTimeout(() => {
      this.queueTimer = null;
      this.writeQueue().catch((error) => {
        this.logger?.warn?.(`No se pudo guardar la cola de fotos: ${error.message}`);
      });
    }, 500);
    this.queueTimer.unref?.();
  }

  async writeQueue() {
    const pending = this.queueSnapshot();
    if (pending.length === 0) {
      await rm(this.queueFile, { force: true });
      return;
    }
    await mkdir(this.dataDir, { recursive: true });
    const temporary = `${this.queueFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(pending), "utf8");
    await rename(temporary, this.queueFile);
  }

  async loadQueue() {
    let list;
    try {
      list = JSON.parse(await readFile(this.queueFile, "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      return;
    }
    if (!Array.isArray(list)) return;

    let restored = 0;
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const items = Array.isArray(entry.items)
        ? entry.items.filter((item) => item && item.url)
        : [];
      if (items.length === 0) continue;

      const key = String(entry.key || `${entry.jid}|${entry.senderJid}`);
      const existing = this.batches.get(key);
      if (existing) {
        // Ya hay un lote en vivo con ese grupo/persona: no duplicar fotos.
        const known = new Set(existing.items.map((item) => item.messageId));
        for (const item of items) {
          if (!known.has(item.messageId)) existing.items.push(item);
        }
        existing.dirty = true;
        continue;
      }

      const batch = {
        key,
        id: String(entry.id || randomUUID()),
        jid: entry.jid || "",
        group: entry.group || "",
        sender: entry.sender || "",
        senderJid: entry.senderJid || "",
        createdAt: Number(entry.createdAt) || Date.now(),
        updatedAt: Number(entry.updatedAt) || Date.now(),
        items,
        dirty: true,
        pushing: false,
        pushPromise: null,
        timer: null,
        retryTimer: null,
        retries: 0,
      };
      this.batches.set(key, batch);
      this.scheduleExpiry(batch);
      restored += 1;
    }

    if (restored === 0) return;

    this.onLog?.("info", `Se recuperaron ${restored} lote(s) de fotos pendientes de la hoja`);
    await this.flushAll().catch(() => {});
    this.saveQueue();
  }

  async loadSeen() {
    try {
      const raw = await readFile(this.seenFile, "utf8");
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const id of list) {
          if (typeof id === "string") this.seen.add(id);
        }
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
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.writeSeen().catch((error) => {
        this.logger?.warn?.(`No se pudo guardar el estado del archivo de fotos: ${error.message}`);
      });
    }, 1500);
    this.saveTimer.unref?.();
  }

  async writeSeen() {
    await mkdir(this.dataDir, { recursive: true });
    const temporary = `${this.seenFile}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify([...this.seen]), "utf8");
    await rename(temporary, this.seenFile);
  }

  localDay(date = new Date()) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  /**
   * Registro append-only de cada foto (una línea JSON). Sirve para responder
   * "¿esta foto llegó, se subió o se perdió?" sin tener que adivinar.
   */
  recordLog(entry) {
    const line = `${JSON.stringify({
      at: new Date().toISOString(),
      day: this.localDay(),
      ...entry,
    })}\n`;
    const size = Buffer.byteLength(line);

    this.logChain = this.logChain
      .then(async () => {
        await mkdir(this.dataDir, { recursive: true });
        if (this.logSize === null) {
          try {
            this.logSize = (await stat(this.logFile)).size;
          } catch {
            this.logSize = 0;
          }
        }
        if (this.logSize + size > MAX_LOG_BYTES) {
          await rm(`${this.logFile}.old`, { force: true }).catch(() => {});
          await rename(this.logFile, `${this.logFile}.old`).catch(() => {});
          this.logSize = 0;
        }
        await appendFile(this.logFile, line, "utf8");
        this.logSize += size;
      })
      .catch((error) => {
        this.logSize = null;
        this.logger?.warn?.(`No se pudo escribir el registro de fotos: ${error.message}`);
      });

    return this.logChain;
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
        /* línea a medio escribir: se ignora */
      }
    }
    return entries;
  }

  /** Un mensaje que WhatsApp no pudo descifrar (clave de sesión LID). */
  noteUndecryptable(detail = "") {
    const text = String(detail || "").slice(0, 400);
    const at = new Date().toISOString();
    this.undecryptable.total += 1;
    this.undecryptable.lastAt = at;
    this.undecryptable.last.unshift({ at, detalle: text });
    if (this.undecryptable.last.length > 10) this.undecryptable.last.length = 10;
    this.stats.undecryptable = this.undecryptable.total;
    this.recordLog({ state: "no_descifrada", detalle: text });
  }

  async diagnostico() {
    const day = this.localDay();
    const entries = await this.readLog().catch(() => []);
    const today = entries.filter((entry) => entry.day === day);
    const count = (state) => today.filter((entry) => entry.state === state).length;
    const batches = [...this.batches.values()];
    const pendientes = batches.reduce(
      (total, batch) => total + (batch.dirty ? batch.items.length : 0),
      0,
    );

    return {
      dia: day,
      hoy: {
        recibidas: count("recibida"),
        subidas: count("subida"),
        fallidas: count("fallida"),
        noDescifradas: count("no_descifrada"),
        pendientes,
      },
      cola: {
        archivo: existsSync(this.queueFile),
        lotes: batches.map((batch) => ({
          id: batch.id,
          grupo: batch.group,
          persona: batch.sender,
          fotos: batch.items.length,
          pendiente: batch.dirty,
          actualizado: new Date(batch.updatedAt).toISOString(),
        })),
      },
      noDescifradas: this.undecryptable,
      ultimos: today.slice(-25).reverse(),
      registro: this.logFile,
    };
  }
}
