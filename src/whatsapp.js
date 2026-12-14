import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import { maskChat, maskPhone } from "./activity.js";
import { AiResponder } from "./ai-responder.js";
import { createLogger } from "./logger.js";
import { PhotoArchive } from "./photo-archive.js";
import { ResguardoReports } from "./resguardo-reports.js";
import { AsistenciaReports } from "./asistencia.js";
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

function stripAccentsText(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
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
  constructor({ config, dataDir, logger, chatStore, ai, activity = null }) {
    super();
    this.config = config;
    this.dataDir = dataDir;
    this.authDir = path.join(dataDir, "auth");
    this.logger = logger;
    this.chatStore = chatStore;
    this.ai = ai;
    this.activity = activity;
    this.waLogger = createLogger({
      level: process.env.BAILEYS_LOG_LEVEL || "warn",
      history: logger.history,
      onLog: (entry) => this.onBaileysLog(entry),
    });

    this.socket = null;
    this.status = "idle";
    this.qr = null;
    this.pairingCode = null;
    this.pendingPairingPhone = null;
    this.pairingRequested = false;
    this.pairingError = null;
    this.pairingPhone = null;
    this.pairingTimer = null;
    this.me = null;
    this.error = null;
    this.startedAt = null;
    this.reconnectAttempt = 0;
    this.reconnectTimer = null;
    this.lastDecryptAt = 0;
    this.lastDecryptWarnAt = 0;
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
    this.groupNames = new Map();
    this.photoArchive = new PhotoArchive({
      config,
      logger,
      dataDir,
      resolveGroupName: (jid) => this.resolveGroupName(jid),
      onLog: (level, message) => this.emitLog(level, message),
    });
    this.resguardoReports = new ResguardoReports({
      config,
      logger,
      dataDir,
      resolveGroupName: (jid) => this.resolveGroupName(jid),
      onLog: (level, message) => this.emitLog(level, message),
    });
    this.aiResponder = new AiResponder({ config, logger });
    this.asistencia = new AsistenciaReports({
      config,
      logger,
      dataDir,
      ai,
      onLog: (level, message) => this.emitLog(level, message),
      onEvent: (event) => this.activity?.add(event),
      onReact: async ({ jid: chatJid, key, emoji }) => {
        if (!key || !this.socket) return;
        try {
          await this.socket.sendMessage(chatJid, { react: { text: emoji || "✅", key } });
        } catch {
          /* la reacción es opcional */
        }
      },
    });
  }

  setConfig(config) {
    this.config = config;
    this.photoArchive.setConfig(config);
    this.resguardoReports.setConfig(config);
    this.asistencia.setConfig(config);
    this.aiResponder.setConfig(config);
  }

  hasSession() {
    // Solo hay sesión real si WhatsApp confirmó la vinculación (`account`).
    // Un intento de código a medias deja creds.json pero sin `account`.
    const credsPath = path.join(this.authDir, "creds.json");
    if (!existsSync(credsPath)) return false;
    try {
      return Boolean(JSON.parse(readFileSync(credsPath, "utf8")).account);
    } catch {
      return false;
    }
  }

  /**
   * Si un intento de vinculación por código se quedó a medias, Baileys deja
   * `me` (el número) dentro de creds.json pero sin `account`. En el siguiente
   * arranque intentaría iniciar sesión en vez de registrarse, y ya no saldría
   * ni QR ni código. Esto limpia ese estado roto antes de conectar.
   */
  clearPairingTimer() {
    if (this.pairingTimer) {
      clearTimeout(this.pairingTimer);
      this.pairingTimer = null;
    }
  }

  async healInterruptedPairing() {
    const credsPath = path.join(this.authDir, "creds.json");
    try {
      const creds = JSON.parse(await readFile(credsPath, "utf8"));
      if (!creds.me || creds.account) return;
      delete creds.me;
      delete creds.pairingCode;
      creds.registered = false;
      await writeFile(credsPath, JSON.stringify(creds));
      this.logger.warn("Se limpió un intento de vinculación incompleto");
    } catch (error) {
      if (error.code !== "ENOENT") {
        this.logger.warn(`No se pudo revisar la sesión guardada: ${error.message}`);
      }
    }
  }

  snapshot() {
    return {
      status: this.status,
      qr: this.qr,
      pairingCode: this.pairingCode,
      pairingError: this.pairingError,
      pairingPhone: this.pairingPhone,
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
      photos: this.photoArchive.snapshot(),
      resguardos: this.resguardoReports.snapshot(),
      asistencia: this.asistencia.snapshot(),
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

  /**
   * Baileys avisa "failed to decrypt message" cuando no tiene la clave de
   * sesión de un mensaje (habitual con las direcciones LID de los grupos).
   * Antes se perdía en silencio; ahora queda contado y visible.
   */
  onBaileysLog(entry) {
    const text = String(entry?.message || "");
    if (!/failed to decrypt|NO_SESSION|transactWith failed/i.test(text)) return;

    // El mismo fallo genera dos líneas seguidas: se cuenta una sola vez.
    const now = Date.now();
    if (now - this.lastDecryptAt >= 3000) {
      this.lastDecryptAt = now;
      this.photoArchive?.noteUndecryptable(text);
    }

    if (now - this.lastDecryptWarnAt < 60000) return;
    this.lastDecryptWarnAt = now;
    this.emitLog(
      "warn",
      "WhatsApp no pudo descifrar un mensaje (clave de sesión LID): se descartó. Si era una foto, no se archivó.",
    );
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
    this.activity?.add({
      type: "connection",
      stage: "system",
      level: "info",
      title: "Conectando con WhatsApp",
      detail: "Abriendo la sesión",
    });
    this.error = null;
    this.qr = null;
    this.pairingCode = null;
    this.pairingRequested = false;
    this.pairingError = null;
    this.pairingPhone = null;
    this.emitState();

    this.connectPromise = (async () => {
      try {
        await mkdir(this.authDir, { recursive: true });
        await this.healInterruptedPairing();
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
        // Ignora eventos de sockets viejos (por ejemplo, al reiniciar para
        // pasar de código a QR). Sin esto, un cierre tardío puede pisar la
        // conexión nueva.
        const isCurrent = () => this.socket === socket;

        socket.ev.on("creds.update", () => {
          if (!isCurrent()) return;
          saveCreds().catch((error) =>
            this.logger.warn(`No se pudieron guardar las credenciales: ${error.message}`),
          );
        });
        socket.ev.on("connection.update", (update) => {
          if (isCurrent()) this.onConnectionUpdate(update);
        });
        socket.ev.on("messages.upsert", (event) => {
          if (isCurrent()) this.onMessagesUpsert(event);
        });
        socket.ev.on("contacts.upsert", (list) => {
          if (!isCurrent()) return;
          for (const contact of list || []) this.chatStore.setContact(contact);
        });
        socket.ev.on("contacts.update", (list) => {
          if (!isCurrent()) return;
          for (const contact of list || []) this.chatStore.setContact(contact);
        });
        for (const eventName of ["chats.upsert", "chats.update", "groups.upsert", "groups.update"]) {
          socket.ev.on(eventName, (list) => {
            if (isCurrent()) this.onChats(list);
          });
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

    if (digits.startsWith("0")) {
      throw new TypeError(
        "Quita el 0 inicial y usa el código de país. Ejemplo: 584141234567",
      );
    }

    if (this.status === "connected") {
      throw new Error(
        "Ya hay una sesión conectada. Desvincúlala antes de vincular otro número.",
      );
    }

    // Si ya se mostró un código, empezamos de cero para que WhatsApp emita
    // uno nuevo. Si la conexión está a medio abrir, la reutilizamos y solo
    // esperamos al QR interno, que es la señal de que ya se puede pedir.
    const active = this.socket && !CLOSED_STATES.includes(this.status);
    if (active && (this.pairingCode || this.status === "pairing")) {
      await this.disconnect();
    }

    this.pendingPairingPhone = digits;
    this.pairingCode = null;
    this.pairingRequested = false;
    this.pairingError = null;
    this.error = null;
    this.emitState();

    if (!this.socket || CLOSED_STATES.includes(this.status)) {
      try {
        await this.connect();
      } catch (error) {
        this.pendingPairingPhone = null;
        throw error;
      }
    }

    // Si el QR llegó muy rápido, pedimos el código sin esperar al evento.
    if (this.qr && !this.pairingRequested) {
      return this.performPairingRequest(digits);
    }

    return this.waitForPairingCode();
  }

  async performPairingRequest(digits) {
    const socket = this.socket;
    if (!socket) {
      this.pairingError = "La conexión con WhatsApp no está lista";
      throw new Error(this.pairingError);
    }
    if (this.pairingRequested) {
      if (this.pairingCode) return this.pairingCode;
      // Otra llamada ya está generando el código: esperamos a que termine.
      return this.waitForPairingCode();
    }

    this.pairingRequested = true;
    try {
      const code = await socket.requestPairingCode(digits);
      this.pairingCode = code;
      this.qr = null;
      this.pairingPhone = digits;
      this.pendingPairingPhone = null;
      this.pairingError = null;
      this.status = "pairing";
      this.error = null;
      this.logger.info(`Código de vinculación generado para +${digits}`);

      // El código de WhatsApp caduca en ~60 s. Si nadie lo usa, lo retiramos
      // para que la interfaz no se quede esperando para siempre.
      this.clearPairingTimer();
      this.pairingTimer = setTimeout(() => {
        if (this.status !== "pairing" || this.pairingCode !== code) return;
        this.pairingCode = null;
        this.pairingPhone = null;
        this.pairingRequested = false;
        this.pairingError = "El código caducó. Pide uno nuevo o usa el QR.";
        this.pairingTimer = null;
        this.logger.warn("El código de vinculación caducó");
        this.emitState();
      }, 65000);
      this.pairingTimer.unref?.();

      this.emitState();
      return code;
    } catch (error) {
      this.pairingRequested = false;
      this.pendingPairingPhone = null;
      this.pairingCode = null;
      this.pairingPhone = null;
      this.pairingError = `WhatsApp no generó el código: ${error.message}`;
      this.logger.warn(this.pairingError);
      this.emitState();
      throw new Error(this.pairingError);
    }
  }

  waitForPairingCode(timeoutMs = 45000) {
    return new Promise((resolve, reject) => {
      const deadline = Date.now() + timeoutMs;
      const timer = setInterval(() => {
        if (this.pairingCode) {
          clearInterval(timer);
          resolve(this.pairingCode);
          return;
        }
        if (this.pairingError) {
          clearInterval(timer);
          reject(new Error(this.pairingError));
          return;
        }
        if (this.status === "connected") {
          clearInterval(timer);
          reject(
            new Error(
              "La sesión ya está vinculada. Usa “Desvincular” antes de vincular otro número.",
            ),
          );
          return;
        }
        if (["logged_out", "failed", "conflict"].includes(this.status)) {
          clearInterval(timer);
          reject(new Error(this.error || "WhatsApp rechazó la conexión"));
          return;
        }
        if (Date.now() > deadline) {
          clearInterval(timer);
          reject(new Error("WhatsApp no generó el código a tiempo. Prueba con el QR."));
        }
      }, 250);
      timer.unref?.();
    });
  }

  async restartForQr() {
    if (this.status === "connected") {
      throw new Error("Ya hay una sesión conectada");
    }
    this.clearPairingTimer();
    this.pendingPairingPhone = null;
    this.pairingRequested = false;
    this.pairingCode = null;
    this.pairingError = null;
    this.pairingPhone = null;
    if (this.socket) await this.disconnect();
    return this.connect();
  }

  onConnectionUpdate(update) {
    if (update.qr) {
      // Baileys dispara el QR también en modo código. Es la señal de que el
      // socket ya está listo para pedir el código de vinculación.
      if (this.pendingPairingPhone && !this.pairingRequested) {
        const digits = this.pendingPairingPhone;
        this.performPairingRequest(digits).catch((error) => {
          this.logger.warn(`No se pudo generar el código: ${error.message}`);
        });
      }

      if (this.pendingPairingPhone || this.pairingRequested) {
        return;
      }

      QRCode.toDataURL(update.qr, {
        width: 380,
        margin: 1,
        errorCorrectionLevel: "M",
        color: { dark: "#0b0f14", light: "#ffffff" },
      })
        .then((dataUrl) => {
          this.qr = dataUrl;
          if (this.status !== "connected") {
            this.status = "qr";
          }
          this.emitState();
        })
        .catch((error) => this.logger.warn(`No se pudo dibujar el QR: ${error.message}`));
    }

    if (update.connection === "open") {
      this.clearPairingTimer();
      this.status = "connected";
      this.me = this.socket?.user || this.socket?.authState?.creds?.me || null;
      this.qr = null;
      this.pairingCode = null;
      this.pendingPairingPhone = null;
      this.pairingRequested = false;
      this.pairingError = null;
      this.pairingPhone = null;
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
      this.activity?.add({
        type: "connection",
        stage: "system",
        level: "ok",
        title: "WhatsApp conectado",
        detail: this.me?.id
          ? `Cuenta ${maskPhone(phoneFromJid(this.me.id) || this.me.id)}`
          : "Cuenta vinculada",
      });
      this.photoArchive
        .flushAll()
        .catch((error) =>
          this.logger.warn(`No se pudieron reenviar las fotos pendientes: ${error.message}`),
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

      const labels = {
        logged_out: ["error", "Sesión desvinculada", "Se cerró desde el teléfono"],
        conflict: ["error", "Sesión en otro dispositivo", "WhatsApp abrió la sesión en otro equipo"],
        failed: ["error", "WhatsApp rechazó la conexión", this.error],
        reconnecting: ["warn", "Conexión perdida", this.error],
        disconnected: ["info", "Bot detenido", "WhatsApp desconectado"],
      };
      const [level, title, detail] = labels[this.status] || [
        "warn",
        "Conexión cerrada",
        this.error,
      ];
      this.activity?.add({ type: "connection", stage: "system", level, title, detail });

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
    this.clearPairingTimer();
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
    this.pendingPairingPhone = null;
    this.pairingRequested = false;
    this.pairingError = null;
    this.pairingPhone = null;
    this.error = null;
    this.startedAt = null;
    this.logger.info("Sesión de WhatsApp desvinculada");
    this.activity?.add({
      type: "connection",
      stage: "system",
      level: "info",
      title: "WhatsApp desvinculado",
      detail: "Sesión eliminada",
    });
    this.emitState();
    return this.snapshot();
  }

  async disconnect() {
    this.clearPairingTimer();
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
    this.pendingPairingPhone = null;
    this.pairingRequested = false;
    this.pairingError = null;
    this.pairingPhone = null;

    try {
      await this.photoArchive.flushAll();
    } catch {
      /* las fotos pendientes se reintentarán al volver a conectar */
    }

    try {
      await socket?.end(undefined);
    } catch {
      /* ignorado */
    }

    this.activity?.add({
      type: "connection",
      stage: "system",
      level: "info",
      title: "Bot detenido",
      detail: "WhatsApp desconectado",
    });

    this.emitState();
    return this.snapshot();
  }

  async shutdown() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    const socket = this.socket;
    this.socket = null;
    try {
      await this.photoArchive.flushAll();
    } catch {
      /* ignorado */
    }
    try {
      await this.resguardoReports.flushAll();
    } catch {
      /* ignorado */
    }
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

  async resolveGroupName(jid) {
    if (this.groupNames.has(jid)) return this.groupNames.get(jid);

    const fromStore = this.chatStore.nameFor(jid);
    if (fromStore && fromStore !== jid && !fromStore.startsWith("+")) {
      this.groupNames.set(jid, fromStore);
      return fromStore;
    }

    try {
      const metadata = await this.socket?.groupMetadata(jid);
      const name = metadata?.subject || "";
      if (name) {
        this.groupNames.set(jid, name);
        this.chatStore.upsertChat({ id: jid, name, isGroup: true });
      }
      return name;
    } catch (error) {
      this.logger.debug?.(`No se pudo obtener el nombre del grupo ${jid}: ${error.message}`);
      return fromStore || "";
    }
  }

  async listGroups() {
    if (!this.socket || this.status !== "connected") {
      throw new Error("WhatsApp no está conectado");
    }
    const groups = await this.socket.groupFetchAllParticipating();
    return Object.entries(groups || {})
      .map(([id, metadata]) => {
        const name = metadata?.subject || "";
        if (name) this.groupNames.set(id, name);
        this.chatStore.upsertChat({
          id,
          name,
          isGroup: true,
          lastTimestamp: Number(metadata?.creation) || undefined,
        });
        return { id, name: name || id, size: Number(metadata?.size) || 0 };
      })
      .sort((a, b) => a.name.localeCompare(b.name, "es"));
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
    const chatName = this.chatStore.nameFor(jid);
    const isPhotoGroup = this.photoArchive.isTargetChat(jid, chatName);
    const isResguardoGroup = this.resguardoReports.isTargetChat(jid, chatName);
    const content = unwrapMessage(message.message);
    const imageMessage = content?.imageMessage || null;
    const locationMessage =
      content?.locationMessage || content?.liveLocationMessage || null;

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

    const reportSenderJid = fromMe
      ? bareJid(this.me?.id || jid)
      : bareJid(message.key.participant || jid);
    const reportSenderName = fromMe
      ? this.me?.name || "Yo"
      : message.pushName ||
        this.chatStore.nameFor(reportSenderJid) ||
        phoneFromJid(reportSenderJid) ||
        reportSenderJid;

    if (isGroupJid(jid) && isResguardoGroup && type === "notify" && text) {
      this.resguardoReports
        .handleReportText({
          message,
          jid,
          chatName,
          senderJid: reportSenderJid,
          senderName: reportSenderName,
          text,
          fromImageCaption: Boolean(imageMessage),
        })
        .catch((error) => {
          this.stats.errors += 1;
          this.logger.warn(`Resguardos: ${error.message}`);
        });
    }

    // Archivo de fotos: se hace antes del retorno de `fromMe` para incluir
    // también las fotos que se envían desde el propio teléfono.
    if (isGroupJid(jid) && type === "notify" && imageMessage) {
      const senderJid = reportSenderJid;
      const senderName = reportSenderName;
      const download = () =>
        downloadMediaMessage(message, "buffer", {}, {
          logger: this.waLogger,
          reuploadRequest: (msg) => this.socket?.updateMediaMessage?.(msg) ?? msg,
        });

      if (isResguardoGroup) {
        this.resguardoReports
          .handleReportImage({ message, jid, chatName, senderJid, senderName, download })
          .catch((error) => {
            this.stats.errors += 1;
            this.logger.warn(`Resguardos (foto): ${error.message}`);
          });
      } else if (isPhotoGroup) {
        this.photoArchive
          .handleImage({ message, jid, chatName, senderJid, senderName, download })
          .catch((error) => {
            this.stats.errors += 1;
            this.logger.warn(`Archivo de fotos: ${error.message}`);
          });
      }
    }

    // Asistencia por chat directo: un número autorizado reporta texto, foto
    // y/o ubicación; el mensaje se consume aquí y no sigue al auto-reply.
    if (
      !isGroupJid(jid) &&
      type === "notify" &&
      !fromMe &&
      (text || imageMessage || locationMessage) &&
      this.asistencia.isEnabled() &&
      this.asistencia.isAuthorized([
        reportSenderJid,
        message.key?.participantPn || "",
        message.key?.remoteJidAlt || "",
        jid,
      ])
    ) {
      this.asistencia
        .handleDirect({
          message,
          jid,
          senderJid: reportSenderJid,
          senderPn: message.key?.participantPn || "",
          remoteJidAlt: message.key?.remoteJidAlt || "",
          senderName: reportSenderName,
          text,
          imageMessage,
          locationMessage,
          download: imageMessage
            ? () =>
                downloadMediaMessage(message, "buffer", {}, {
                  logger: this.waLogger,
                  reuploadRequest: (msg) => this.socket?.updateMediaMessage?.(msg) ?? msg,
                })
            : null,
        })
        .catch((error) => {
          this.stats.errors += 1;
          this.logger.warn(`Asistencia: ${error.message}`);
        });
      return;
    }

    if (fromMe) return;
    if (type !== "notify") return;

    this.stats.received += 1;
    this.lastMessageAt = Date.now();

    // En el grupo de fotos/resguardos el bot no responde nada.
    if (isPhotoGroup || isResguardoGroup) {
      if (this.aiResponder.isEnabled() && text && this.isMentioned(message, text)) {
        this.activity?.add({
          type: "ai",
          stage: "ai-mentions",
          level: "warn",
          title: "Etiqueta en grupo de archivo",
          detail: `${maskChat(chatName, jid)} · Resguardos/Fotos no responde por diseño`,
          meta: { source: "archive-group" },
        });
        this.emitLog(
          "warn",
          "Etiqueta ignorada: este grupo es de Resguardos/Fotos y el bot no responde ahí por diseño",
        );
      } else {
        this.emitLog("debug", `Mensaje ignorado en grupo de archivo/resguardos: ${chatName || jid}`);
      }
      return;
    }

    this.activity?.add({
      type: "whatsapp",
      stage: "whatsapp",
      level: "info",
      title: "Mensaje recibido",
      detail: maskChat(chatName, jid),
      meta: { group: isGroupJid(jid), media: Boolean(imageMessage) },
    });

    if (text) {
      this.enqueue(jid, { text, message, pushName: message.pushName });
    }
  }

  enqueue(jid, { text, message, pushName }) {
    const debounce = Math.max(0, Number(this.config.channel?.debounceMs ?? 1200));
    let batch = this.debounces.get(jid);
    if (!batch) {
      batch = {
        jid,
        texts: [],
        count: 0,
        pushName: "",
        lastMessage: null,
        mentioned: false,
        timer: null,
      };
      this.debounces.set(jid, batch);
    }

    batch.texts.push(text);
    batch.count += 1;
    batch.pushName = pushName || batch.pushName;
    batch.lastMessage = message;
    // La etiqueta puede venir en cualquier mensaje del lote, no solo el último.
    batch.mentioned = batch.mentioned || this.isMentioned(message, text);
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
    const mentioned = isGroup
      ? Boolean(batch.mentioned) || this.isMentioned(batch.lastMessage, text)
      : false;
    const mentionModule = isGroup && mentioned && this.aiResponder.isEnabled();
    // Una etiqueta explícita al módulo activo se responde aunque la respuesta
    // general en grupos esté apagada (la etiqueta es la autorización). El resto
    // de compuertas (acceso, horario de silencio) se siguen respetando.
    if (isGroup && !config.channel.replyToGroups && !mentionModule) {
      if (mentioned) {
        this.activity?.add({
          type: "ai",
          stage: "ai-mentions",
          level: "warn",
          title: "Etiqueta ignorada",
          detail: `${maskChat(this.chatStore.nameFor(jid), jid)} · Activa «Responder en grupos» en Ajustes`,
          meta: { source: "groups-off" },
        });
      }
      return;
    }
    if (!isGroup && !config.channel.replyToDirect) return;
    if (isGroup && config.channel.groupsRequireMention && !mentioned) {
      if (this.aiResponder.isEnabled() && text.includes("@")) {
        this.emitLog(
          "debug",
          `Posible etiqueta no reconocida (${jid}): mencionadas=${this.mentionedJidsIn(batch.lastMessage).join(",") || "ninguna"}; ids del bot=${this.selfMentionIds().join(",") || "ninguno"}`,
        );
      }
      return;
    }
    if (isGroup && this.aiResponder.isEnabled() && !mentioned && text.includes("@")) {
      this.emitLog(
        "debug",
        `Posible etiqueta no reconocida (${jid}): mencionadas=${this.mentionedJidsIn(batch.lastMessage).join(",") || "ninguna"}; ids del bot=${this.selfMentionIds().join(",") || "ninguno"}`,
      );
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
    }

    // Etiqueta en grupo: primero la información del grupo (historial y base
    // de conocimiento) y, si no alcanza, internet. Las reglas ya tuvieron su
    // oportunidad arriba; si el módulo no sabe o no hay clave, sigue el flujo
    // normal de IA local.
    if (!reply && mentioned && this.aiResponder.isEnabled()) {
      try {
        if (config.channel.typingIndicator) await this.sendPresence(jid, "composing");
        const result = await this.aiResponder.answer({
          jid,
          question: text,
          history: this.historyFor(jid, batch.count),
          groupName: name,
        });
        if (result?.text) {
          reply = result.text;
          source =
            result.source === "web"
              ? "ai-web"
              : result.source === "group"
                ? "ai-group"
                : "ai-none";
          if (result.source !== "none") this.stats.aiReplies += 1;
          this.activity?.add({
            type: "ai",
            stage: "ai-mentions",
            level: result.source === "none" ? "info" : "ok",
            title:
              result.source === "web"
                ? "Etiqueta respondida con internet"
                : result.source === "group"
                  ? "Etiqueta respondida desde el grupo"
                  : "Etiqueta sin datos",
            detail: `${maskChat(name, jid)} · ${result.citations?.length || 0} fuente(s)`,
            meta: { source: result.source },
          });
        } else if (result?.error) {
          this.activity?.add({
            type: "ai",
            stage: "ai-mentions",
            level: "warn",
            title: "Etiqueta sin responder (Gemini)",
            detail: `${maskChat(name, jid)} · ${String(result.error).slice(0, 140)}`,
            meta: { source: "error" },
          });
          this.emitLog("warn", `Etiqueta sin responder: ${result.error}`);
        }
      } catch (error) {
        this.logger.warn(`Respuestas al etiquetar: ${error.message}`);
      }
    }

    if (!reply && config.ai?.enabled) {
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
        this.activity?.add({
          type: "ai",
          stage: "ai",
          level: "ok",
          title: "IA respondió",
          detail: `${maskChat(name, jid)} · ${result.metrics.tokensPerSecond} tok/s · ${(
            result.metrics.totalMs / 1000
          ).toFixed(1)} s`,
          meta: { model: result.model, ...result.metrics },
        });
        this.emitLog(
          "info",
          `IA respondió a ${name || jid} (${result.metrics.tokensPerSecond} tok/s)`,
        );
      } catch (error) {
        this.stats.errors += 1;
        this.logger.warn(`IA no disponible: ${error.message}`);
        this.emitLog("warn", `IA no disponible: ${error.message}`);
        this.activity?.add({
          type: "ai",
          stage: "ai",
          level: "error",
          title: "IA no disponible",
          detail: String(error.message || "").slice(0, 160),
        });
      }
      if (!reply && rule) {
        reply = applyTemplate(rule.response, { name, text });
        source = "rule";
      }
    } else if (!reply && rule) {
      reply = applyTemplate(rule.response, { name, text });
    }

    if (!reply && config.autoReply?.enabled && config.autoReply.text) {
      reply = applyTemplate(config.autoReply.text, { name, text });
      source = "auto";
    }
    if (!reply) return;

    const sourceLabel =
      source === "ai"
        ? "IA"
        : source === "ai-group"
          ? "IA · grupo"
          : source === "ai-web"
            ? "IA · internet"
            : source === "ai-none"
              ? "IA · sin datos"
              : source === "rule"
                ? "Regla"
                : "Automática";
    await this.sendText(jid, reply, { source });
    if (source === "rule" && rule) {
      this.activity?.add({
        type: "rules",
        stage: "rules",
        level: "info",
        title: "Regla aplicada",
        detail: maskChat(name, jid),
        meta: { rule: rule.id || null },
      });
    }
    this.activity?.add({
      type: "reply",
      stage: "whatsapp",
      level: "ok",
      title: "Respuesta enviada",
      detail: `${maskChat(name, jid)} · ${sourceLabel}`,
      meta: { source },
    });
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

  /** Identificadores propios aceptados en una etiqueta: número (PN) y LID. */
  selfMentionIds() {
    const candidates = new Set();
    const addCandidate = (value) => {
      const user = String(value || "").split("@")[0].split(":")[0];
      if (user) candidates.add(user);
    };
    addCandidate(this.me?.id);
    addCandidate(this.me?.lid);
    addCandidate(this.socket?.user?.id);
    addCandidate(this.socket?.user?.lid);
    return [...candidates];
  }

  /** mentionedJid declarados en un mensaje (desenvolviendo efímeros). */
  mentionedJidsIn(message) {
    const content = unwrapMessage(message?.message) || message?.message;
    const contextInfo =
      content?.extendedTextMessage?.contextInfo ||
      content?.imageMessage?.contextInfo ||
      content?.videoMessage?.contextInfo ||
      content?.documentMessage?.contextInfo ||
      content?.locationMessage?.contextInfo;
    return Array.isArray(contextInfo?.mentionedJid) ? contextInfo.mentionedJid : [];
  }

  isMentioned(message, text) {
    const candidates = new Set(this.selfMentionIds());
    const mentioned = this.mentionedJidsIn(message);

    if (
      mentioned.some((jid) => {
        const user = String(jid).split("@")[0].split(":")[0];
        return candidates.has(user);
      })
    ) {
      return true;
    }
    if ([...candidates].some((number) => new RegExp(`@${number}\\b`).test(text))) {
      return true;
    }

    // Etiqueta escrita con el nombre visible del bot, sin seleccionar al
    // participante (sin mentionedJid ni número en el texto).
    const haystack = stripAccentsText(text).toLowerCase();
    for (const rawName of [this.me?.name, this.config?.botName]) {
      const name = stripAccentsText(rawName).trim().toLowerCase().replace(/\s+/g, " ");
      if (name && haystack.includes(`@${name}`)) return true;
    }
    return false;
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

    if (source === "manual") {
      this.activity?.add({
        type: "reply",
        stage: "whatsapp",
        level: "ok",
        title: "Mensaje enviado",
        detail: maskChat(this.chatStore?.nameFor?.(jid), jid),
        meta: { source },
      });
    }

    return {
      id: sent?.key?.id ?? null,
      jid,
      timestamp: Number(sent?.messageTimestamp) || Date.now() / 1000,
    };
  }

  async sendMedia(to, media) {
    if (!this.socket || this.status !== "connected") {
      throw new Error("WhatsApp no está conectado");
    }

    const jid = normalizeTarget(to);
    const buffer = media?.buffer;
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new TypeError("El archivo está vacío");
    }

    const kind = media.kind === "image" ? "image" : "audio";
    const caption = String(media.caption ?? "").trim().slice(0, 4000);
    let content;

    if (kind === "image") {
      content = {
        image: buffer,
        mimetype: media.mime || "image/jpeg",
        fileName: media.fileName || undefined,
        caption: caption || undefined,
      };
    } else if (media.voice) {
      content = {
        audio: buffer,
        mimetype: media.mime || "audio/ogg",
        ptt: true,
      };
    } else {
      content = {
        audio: buffer,
        mimetype: media.mime || "audio/mpeg",
        fileName: media.fileName || undefined,
      };
    }

    await this.sendPresence(jid, "composing");
    const sent = await this.socket.sendMessage(jid, content);
    await this.sendPresence(jid, "paused");

    this.stats.sent += 1;
    this.chatStore.recordMessage({
      jid,
      id: sent?.key?.id,
      text: caption || `[${kind === "image" ? "imagen" : "audio"}] ${media.fileName || ""}`.trim(),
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
