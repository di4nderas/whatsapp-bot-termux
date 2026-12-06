import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import { createLogger } from "./logger.js";
import { applyTemplate, evaluateRules } from "./rules.js";

const CLOSED_STATES = ["idle", "disconnected", "logged_out", "failed", "conflict"];
const RECONNECT_DELAYS = [1000, 3000, 8000, 15000, 30000, 60000];

export function normalizePhone(input) {
  const digits = String(input ?? "").replace(/\D/g, "");
  if (!/^\d{8,15}$/.test(digits)) {
    throw new TypeError("Escribe el número con código de país, solo dígitos (8 a 15)");
  }
  return digits;
}

export function normalizeTarget(input) {
  const text = String(input ?? "").trim();
  if (!text) throw new TypeError("Indica un número o un chat");
  if (text.includes("@")) return text;
  return `${normalizePhone(text)}@s.whatsapp.net`;
}

export function bareJid(jid) {
  const [user, domain] = String(jid).split("@");
  return domain ? `${user.split(":")[0]}@${domain}` : user.split(":")[0];
}

export function phoneFromJid(jid) {
  if (!jid) return "";
  const user = String(jid).split("@")[0].split(":")[0];
  return /^\d+$/.test(user) ? `+${user}` : "";
}

function isGroupJid(jid) {
  return String(jid).endsWith("@g.us");
}

function isNewsletterJid(jid) {
  return String(jid).endsWith("@newsletter");
}

function isBroadcastJid(jid) {
  return jid === "status@broadcast" || String(jid).endsWith("@broadcast");
}

function unwrapMessage(message) {
  let current = message;
  for (let i = 0; i < 5 && current; i += 1) {
    if (current.ephemeralMessage?.message) {
      current = current.ephemeralMessage.message;
    } else if (current.viewOnceMessage?.message) {
      current = current.viewOnceMessage.message;
    } else if (current.viewOnceMessageV2?.message) {
      current = current.viewOnceMessageV2.message;
    } else if (current.documentWithCaptionMessage?.message) {
      current = current.documentWithCaptionMessage.message;
    } else if (current.editedMessage?.message) {
      current = current.editedMessage.message;
    } else {
      break;
    }
  }
  return current;
}

function extractText(message) {
  const content = unwrapMessage(message);
  if (!content) return "";
  return (
    content.conversation ||
    content.extendedTextMessage?.text ||
    content.imageMessage?.caption ||
    content.videoMessage?.caption ||
    content.documentMessage?.caption ||
    content.buttonsResponseMessage?.selectedDisplayText ||
    content.listResponseMessage?.title ||
    content.templateButtonReplyMessage?.selectedDisplayText ||
    ""
  ).trim();
}

function withTimeout(promise, ms, message) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(message || "Tiempo de espera agotado")), ms);
      timer.unref?.();
    }),
  ]).finally(() => clearTimeout(timer));
}

function matchesList(list, jid) {
  if (!Array.isArray(list) || list.length === 0) return false;
  const bare = bareJid(jid);
  const phone = phoneFromJid(jid);
  return list.some((item) => {
    const value = String(item ?? "").trim();
    if (!value) return false;
    if (value.includes("@")) return bareJid(value) === bare;
    const digits = value.replace(/\D/g, "");
    return Boolean(digits) && digits === phone.replace(/\D/g, "");
  });
}

function inQuietHours(quietHours) {
  if (!quietHours?.enabled) return false;
  const [startHour, startMinute] = String(quietHours.start || "23:00").split(":").map(Number);
  const [endHour, endMinute] = String(quietHours.end || "08:00").split(":").map(Number);
  const start = startHour * 60 + startMinute;
  const end = endHour * 60 + endMinute;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start === end) return false;

  const now = new Date();
  const minutes = now.getHours() * 60 + now.getMinutes();
  return start < end
    ? minutes >= start && minutes < end
    : minutes >= start || minutes < end;
}

export class WhatsAppBot extends EventEmitter {
  constructor({ config, dataDir, logger, chatStore, ai }) {
    super();
    this.config = config;
    this.dataDir = dataDir;
    this.authDir = path.join(dataDir, "auth");
    this.logger = logger;
    this.chatStore = chatStore;
    this.ai = ai;
    this.waLogger = createLogger({
      level: process.env.BAILEYS_LOG_LEVEL || "warn",
      history: logger.history,
    });

    this.socket = null;
    this.status = "idle";
    this.qr = null;
    this.pairingCode = null;
    this.me = null;
    this.error = null;
    this.startedAt = null;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.connecting = false;
    this.connectPromise = null;
    this.stopped = true;
    this.loggingOut = false;
    this.debounces = new Map();
    this.lastMessageAt = null;
    this.lastAiMetrics = null;
    this.stats = {
      received: 0,
      sent: 0,
      ruleReplies: 0,
      aiReplies: 0,
      errors: 0,
    };
  }

  setConfig(config) {
    this.config = config;
  }

  hasSession() {
    return existsSync(path.join(this.authDir, "creds.json"));
  }

  snapshot() {
    return {
      status: this.status,
      qr: this.qr,
      pairingCode: this.pairingCode,
      me: this.me
        ? {
            id: this.me.id || null,
            name: this.me.name || null,
            number: phoneFromJid(this.me.id),
          }
        : null,
      error: this.error,
      startedAt: this.startedAt,
      reconnectAttempt: this.reconnectAttempt,
      hasSession: this.hasSession(),
      stats: { ...this.stats },
      lastMessageAt: this.lastMessageAt,
      lastAiMetrics: this.lastAiMetrics,
      queuedChats: this.debounces.size,
    };
  }

  emitState() {
    this.emit("state", this.snapshot());
  }

  emitLog(level, message) {
    this.emit("log", {
      time: new Date().toISOString(),
      level,
      message,
    });
  }

  async connect() {
    if (this.socket && !CLOSED_STATES.includes(this.status)) {
      return this.snapshot();
    }
    if (this.connecting && this.connectPromise) {
      return this.connectPromise;
    }

    this.connecting = true;
    this.stopped = false;
    this.status = "connecting";
    this.error = null;
    this.qr = null;
    this.pairingCode = null;
    this.emitState();

    this.connectPromise = (async () => {
      try {
        await mkdir(this.authDir, { recursive: true });
        const { state, saveCreds } = await useMultiFileAuthState(this.authDir);

        let version;
        try {
          const info = await fetchLatestBaileysVersion();
          version = info?.version;
        } catch (error) {
          this.logger.warn(`No se pudo consultar la versión de WhatsApp: ${error.message}`);
        }

        const socketConfig = {
          auth: state,
          logger: this.waLogger,
          browser: Browsers.ubuntu("Chrome"),
          printQRInTerminal: false,
          markOnlineOnConnect: false,
          syncFullHistory: false,
          generateHighQualityLinkPreview: false,
          connectTimeoutMs: 30000,
          defaultQueryTimeoutMs: 30000,
          keepAliveIntervalMs: 30000,
          qrTimeout: 60000,
        };
        if (version) socketConfig.version = version;

        const socket = makeWASocket(socketConfig);
        this.socket = socket;

        socket.ev.on("creds.update", () => {
          saveCreds().catch((error) =>
            this.logger.warn(`No se pudieron guardar las credenciales: ${error.message}`),
          );
        });
        socket.ev.on("connection.update", (update) => this.onConnectionUpdate(update));
        socket.ev.on("messages.upsert", (event) => this.onMessagesUpsert(event));
        socket.ev.on("contacts.upsert", (list) => {
          for (const contact of list || []) this.chatStore.setContact(contact);
        });
        socket.ev.on("contacts.update", (list) => {
          for (const contact of list || []) this.chatStore.setContact(contact);
        });
        for (const eventName of ["chats.upsert", "chats.update", "groups.upsert", "groups.update"]) {
          socket.ev.on(eventName, (list) => this.onChats(list));
        }

        this.logger.info("Conectando con WhatsApp...");
        return this.snapshot();
      } catch (error) {
        this.status = "failed";
        this.error = error.message;
        this.socket = null;
        this.logger.error(`No se pudo iniciar WhatsApp: ${error.message}`);
        this.emitState();
        throw error;
      } finally {
        this.connecting = false;
        this.connectPromise = null;
      }
    })();

    return this.connectPromise;
  }

  async requestPairingCode(phoneNumber) {
    const digits = normalizePhone(phoneNumber);

    if (!this.socket || CLOSED_STATES.includes(this.status)) {
      await this.connect();
    }
    const socket = this.socket;
    if (!socket) throw new Error("No se pudo iniciar la conexión con WhatsApp");

    try {
      await withTimeout(
        socket.waitForSocketOpen(),
        30000,
        "WhatsApp no abrió la conexión a tiempo",
      );
    } catch (error) {
      throw new Error(`No se pudo preparar el código: ${error.message}`);
    }

    this.pairingCode = await socket.requestPairingCode(digits);
    this.status = "pairing";
    this.error = null;
    this.logger.info(`Código de vinculación generado para +${digits}`);
    this.emitState();
    return this.pairingCode;
  }

  onConnectionUpdate(update) {
    if (update.qr) {
      QRCode.toDataURL(update.qr, {
        width: 380,
        margin: 1,
        errorCorrectionLevel: "M",
        color: { dark: "#0b0f14", light: "#ffffff" },
      })
        .then((dataUrl) => {
          this.qr = dataUrl;
          if (this.status !== "pairing" && this.status !== "connected") {
            this.status = "qr";
          }
          this.emitState();
        })
        .catch((error) => this.logger.warn(`No se pudo dibujar el QR: ${error.message}`));
    }

    if (update.connection === "open") {
      this.status = "connected";
      this.me = this.socket?.user || this.socket?.authState?.creds?.me || null;
      this.qr = null;
      this.pairingCode = null;
      this.error = null;
      this.startedAt = this.startedAt || Date.now();
      this.reconnectAttempt = 0;
      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
      this.logger.info(
        `WhatsApp conectado${this.me?.id ? ` como ${phoneFromJid(this.me.id) || this.me.id}` : ""}`,
      );
      this.emitState();
      return;
    }

    if (update.connection === "close") {
      const statusCode = update.lastDisconnect?.error?.output?.statusCode;
      this.socket = null;
      this.qr = null;

      if (this.loggingOut) {
        this.status = "idle";
        this.emitState();
        return;
      }

      if (this.stopped) {
        this.status = "disconnected";
        this.emitState();
        return;
      }

      if (statusCode === DisconnectReason.loggedOut) {
        this.status = "logged_out";
        this.error = "La sesión se cerró desde el teléfono. Vuelve a vincular el dispositivo.";
        this.logger.warn(this.error);
      } else if (statusCode === DisconnectReason.connectionReplaced) {
        this.status = "conflict";
        this.error = "La sesión se abrió en otro dispositivo.";
        this.logger.warn(this.error);
      } else if (
        statusCode === DisconnectReason.forbidden ||
        statusCode === DisconnectReason.multideviceMismatch ||
        statusCode === DisconnectReason.badSession
      ) {
        this.status = "failed";
        this.error = `WhatsApp rechazó la conexión (código ${statusCode}).`;
        this.logger.error(this.error);
      } else {
        this.status = "reconnecting";
        this.error = `Conexión perdida (código ${statusCode ?? "?"}). Reintentando...`;
        this.logger.warn(this.error);
        this.scheduleReconnect();
      }

      this.emitState();
    }
  }

  scheduleReconnect() {
    if (this.stopped || this.reconnectTimer) return;
    this.reconnectAttempt += 1;
    const delay = RECONNECT_DELAYS[Math.min(this.reconnectAttempt - 1, RECONNECT_DELAYS.length - 1)];
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect().catch((error) => {
        this.logger.error(`Reconexión fallida: ${error.message}`);
        this.scheduleReconnect();
      });
    }, delay);
    this.reconnectTimer.unref?.();
  }

  async logout() {
    this.stopped = true;
    this.loggingOut = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;

    try {
      await socket?.logout("Cierre solicitado desde la interfaz");
    } catch (error) {
      this.logger.warn(`No se pudo cerrar la sesión: ${error.message}`);
    }
    try {
      await rm(this.authDir, { recursive: true, force: true });
    } catch (error) {
      this.logger.warn(`No se pudieron borrar las credenciales: ${error.message}`);
    }

    this.loggingOut = false;
    this.status = "idle";
    this.me = null;
    this.qr = null;
    this.pairingCode = null;
    this.error = null;
    this.startedAt = null;
    this.logger.info("Sesión de WhatsApp desvinculada");
    this.emitState();
    return this.snapshot();
  }

  async disconnect() {
    this.stopped = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.status = "disconnected";
    this.qr = null;
    this.pairingCode = null;

    try {
      await socket?.end(undefined);
    } catch {
      /* ignorado */
    }

    this.emitState();
    return this.snapshot();
  }

  async shutdown() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const socket = this.socket;
    this.socket = null;
    try {
      await socket?.end(undefined);
    } catch {
      /* ignorado */
    }
  }

  onChats(list) {
    for (const chat of list || []) {
      const id = chat?.id || chat?.jid;
      if (!id) continue;
      this.chatStore.upsertChat({
        id,
        name: chat.name || chat.subject || chat.notify || "",
        isGroup: isGroupJid(id),
        lastMessage: chat.lastMessage?.text || undefined,
        lastTimestamp:
          Number(chat.conversationTimestamp) || Number(chat.lastMessageRecvTimestamp) || undefined,
        unread: Number(chat.unreadCount) || 0,
      });
    }
  }

  onMessagesUpsert({ messages, type }) {
    for (const message of messages || []) {
      try {
        this.handleMessage(message, type);
      } catch (error) {
        this.stats.errors += 1;
        this.logger.error(`Error procesando un mensaje: ${error.message}`);
      }
    }
  }

  handleMessage(message, type) {
    const jid = message.key?.remoteJid;
    if (!jid) return;
    if (isBroadcastJid(jid) || isNewsletterJid(jid)) return;

    const text = extractText(message.message);
    const fromMe = Boolean(message.key.fromMe);
    const timestamp = Number(message.messageTimestamp) || Date.now() / 1000;

    if (text) {
      this.chatStore.recordMessage({
        jid,
        id: message.key.id,
        text,
        fromMe,
        timestamp,
        sender: fromMe ? "me" : message.pushName || "them",
      });
      if (!fromMe && message.pushName && !isGroupJid(jid)) {
        this.chatStore.setContact({ id: bareJid(jid), name: message.pushName });
      }
      this.emit("chat", { jid });
    }

    if (fromMe) return;
    if (type !== "notify") return;

    this.stats.received += 1;
    this.lastMessageAt = Date.now();

    if (text) {
      this.enqueue(jid, { text, message, pushName: message.pushName });
    }
  }

  enqueue(jid, { text, message, pushName }) {
    const debounce = Math.max(0, Number(this.config.channel?.debounceMs ?? 1200));
    let batch = this.debounces.get(jid);
    if (!batch) {
      batch = { jid, texts: [], count: 0, pushName: "", lastMessage: null, timer: null };
      this.debounces.set(jid, batch);
    }

    batch.texts.push(text);
    batch.count += 1;
    batch.pushName = pushName || batch.pushName;
    batch.lastMessage = message;
    if (batch.timer) clearTimeout(batch.timer);

    batch.timer = setTimeout(() => {
      this.debounces.delete(jid);
      this.processIncoming(batch).catch((error) => {
        this.stats.errors += 1;
        this.logger.error(`No se pudo responder a ${jid}: ${error.message}`);
        this.emitLog("error", `No se pudo responder: ${error.message}`);
      });
    }, debounce);
    batch.timer.unref?.();
  }

  async processIncoming(batch) {
    const text = batch.texts.join("\n").trim();
    if (!text) return;

    const jid = batch.jid;
    const config = this.config;
    const isGroup = isGroupJid(jid);

    if (!this.isAllowed(jid)) {
      this.emitLog("debug", `Chat ignorado por configuración: ${jid}`);
      return;
    }
    if (isGroup && !config.channel.replyToGroups) return;
    if (!isGroup && !config.channel.replyToDirect) return;
    if (isGroup && config.channel.groupsRequireMention && !this.isMentioned(batch.lastMessage, text)) {
      return;
    }
    if (inQuietHours(config.channel.quietHours)) {
      this.emitLog("debug", "Horario de silencio activo: no se responde");
      return;
    }

    const name = this.chatStore.nameFor(jid);
    let reply = null;
    let source = "rule";

    const rule = evaluateRules(config.rules, text);
    // Con "solo si no hay regla" activo, las reglas mandan. Desactivado, la IA
    // va primero y la regla queda como red de seguridad si la IA falla.
    const ruleFirst = Boolean(rule) && (!config.ai?.enabled || config.ai.onlyWhenNoRule !== false);

    if (ruleFirst) {
      reply = applyTemplate(rule.response, { name, text });
    } else if (config.ai?.enabled) {
      try {
        if (config.channel.typingIndicator) await this.sendPresence(jid, "composing");
        const result = await this.ai.reply({
          text,
          history: this.historyFor(jid, batch.count),
          contactName: name,
        });
        reply = result.text;
        source = "ai";
        this.stats.aiReplies += 1;
        this.lastAiMetrics = result.metrics;
        this.emitLog(
          "info",
          `IA respondió a ${name || jid} (${result.metrics.tokensPerSecond} tok/s)`,
        );
      } catch (error) {
        this.stats.errors += 1;
        this.logger.warn(`IA no disponible: ${error.message}`);
        this.emitLog("warn", `IA no disponible: ${error.message}`);
      }
      if (!reply && rule) {
        reply = applyTemplate(rule.response, { name, text });
        source = "rule";
      }
    } else if (rule) {
      reply = applyTemplate(rule.response, { name, text });
    }

    if (!reply && config.autoReply?.enabled && config.autoReply.text) {
      reply = applyTemplate(config.autoReply.text, { name, text });
      source = "auto";
    }
    if (!reply) return;

    await this.sendText(jid, reply, { source });
    if (source === "rule") this.stats.ruleReplies += 1;
  }

  historyFor(jid, excludeLast = 0) {
    const messages = this.chatStore.messagesFor(jid);
    return messages.slice(0, Math.max(0, messages.length - excludeLast));
  }

  isAllowed(jid) {
    const access = this.config.access || {};
    if (matchesList(access.humanModeChats, jid)) return false;
    if (matchesList(access.blockedChats, jid)) return false;
    const allowed = access.allowedChats || [];
    return allowed.length === 0 || matchesList(allowed, jid);
  }

  isMentioned(message, text) {
    const contextInfo =
      message?.message?.extendedTextMessage?.contextInfo ||
      message?.message?.imageMessage?.contextInfo ||
      message?.message?.videoMessage?.contextInfo;
    const mentioned = contextInfo?.mentionedJid || [];
    const selfNumber = this.me?.id ? bareJid(this.me.id).split("@")[0] : "";
    if (!selfNumber) return false;

    if (
      mentioned.some((jid) => {
        const user = String(jid).split("@")[0].split(":")[0];
        return user === selfNumber;
      })
    ) {
      return true;
    }
    return new RegExp(`@${selfNumber}\\b`).test(text);
  }

  async sendPresence(jid, type) {
    try {
      await this.socket?.sendPresenceUpdate(type, jid);
    } catch {
      /* la presencia es opcional */
    }
  }

  async sendText(to, text, { source = "manual" } = {}) {
    if (!this.socket || this.status !== "connected") {
      throw new Error("WhatsApp no está conectado");
    }

    const jid = normalizeTarget(to);
    const body = String(text ?? "").trim();
    if (!body) throw new TypeError("El mensaje está vacío");
    if (body.length > 4000) throw new TypeError("El mensaje supera los 4000 caracteres");

    if (source !== "manual" && this.config.channel?.typingIndicator) {
      await this.sendPresence(jid, "composing");
    }

    const sent = await this.socket.sendMessage(jid, { text: body });
    await this.sendPresence(jid, "paused");

    this.stats.sent += 1;
    this.chatStore.recordMessage({
      jid,
      id: sent?.key?.id,
      text: body,
      fromMe: true,
      timestamp: Date.now() / 1000,
      sender: "bot",
    });
    this.emit("chat", { jid });

    return {
      id: sent?.key?.id ?? null,
      jid,
      timestamp: Number(sent?.messageTimestamp) || Date.now() / 1000,
    };
  }
}
