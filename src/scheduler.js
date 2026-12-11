import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  cleanName,
  isAttachmentId,
  removeAttachmentFile,
  sweepAttachments,
  typeForFile,
} from "./attachments.js";
import { maskChat } from "./activity.js";

const TICK_MS = 30_000;
const MIN_RETRY_MS = 60_000;
const MAX_ITEMS = 500;
const MAX_TEXT = 4000;
const WEEKDAYS = new Set([0, 1, 2, 3, 4, 5, 6]);

/**
 * Convierte lo que escribe el usuario en un JID. Si escribe solo el número
 * local de 9 dígitos, se le añade el código de país (51 por defecto).
 */
function normalizeDestination(value, countryCode = "") {
  const text = String(value ?? "").trim();
  if (!text) throw new TypeError("Indica el destino (número o grupo)");
  if (text.includes("@")) return text;

  const digits = text.replace(/\D/g, "").replace(/^0+/, "");
  if (!digits) throw new TypeError("Indica el número del destinatario");

  const hasCountryCode = Boolean(countryCode) && digits.startsWith(countryCode);
  let full = digits;
  if (countryCode && !hasCountryCode) {
    if (/^\d{9}$/.test(digits)) {
      full = `${countryCode}${digits}`;
    } else if (digits.length < 10) {
      throw new TypeError(
        "Escribe los 9 dígitos del móvil o el número completo con código de país",
      );
    }
  }

  if (!/^\d{8,15}$/.test(full)) {
    throw new TypeError(
      countryCode
        ? "Escribe los 9 dígitos del móvil o el número completo con código de país"
        : "Escribe el número con código de país, solo dígitos (8 a 15)",
    );
  }
  return `${full}@s.whatsapp.net`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function dayKey(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseDay(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseTime(value) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(String(value || ""));
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return { hours, minutes };
}

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

/**
 * Próxima fecha de envío (epoch en ms) a partir de `from`.
 * `null` significa que la programación ya no tiene más ocurrencias.
 */
export function nextOccurrence(schedule, from = Date.now()) {
  if (schedule?.type === "once") return schedule.at ?? null;

  const start = parseDay(schedule?.date);
  const until = schedule?.until ? parseDay(schedule.until) : null;
  const time = parseTime(schedule?.time);
  if (!start || !time) return null;

  const origin = Math.max(from, start.getTime());
  const first = new Date(origin);
  first.setHours(0, 0, 0, 0);

  for (let index = 0; index < 800; index += 1) {
    const day = new Date(first.getFullYear(), first.getMonth(), first.getDate() + index);
    if (until && day.getTime() > until.getTime()) return null;
    if (schedule.type === "weekly" && !(schedule.days || []).includes(day.getDay())) continue;
    const candidate = new Date(
      day.getFullYear(),
      day.getMonth(),
      day.getDate(),
      time.hours,
      time.minutes,
      0,
      0,
    ).getTime();
    if (candidate >= origin) return candidate;
  }
  return null;
}

function normalizeSchedule(input) {
  const type = String(input?.type || "once");
  const windowMinutes = clampInt(input?.windowMinutes, 0, 1440, 30);

  if (type === "once") {
    const at = new Date(input?.at).getTime();
    if (!Number.isFinite(at)) throw new TypeError("Indica la fecha y hora del envío");
    return { type: "once", at, windowMinutes };
  }

  if (type !== "daily" && type !== "weekly") {
    throw new TypeError("Tipo de programación no válido");
  }

  const time = parseTime(input?.time);
  if (!time) throw new TypeError("Indica la hora con formato HH:MM");

  const start = parseDay(input?.date);
  if (!start) throw new TypeError("Indica la fecha de inicio");

  const until = input?.until ? parseDay(input.until) : null;
  if (input?.until && !until) throw new TypeError("La fecha final no es válida");
  if (until && until.getTime() < start.getTime()) {
    throw new TypeError("La fecha final es anterior al inicio");
  }

  let days = [];
  if (type === "weekly") {
    days = Array.isArray(input?.days)
      ? [...new Set(input.days.map(Number))].filter((day) => WEEKDAYS.has(day)).sort()
      : [];
    if (days.length === 0) throw new TypeError("Elige al menos un día de la semana");
  }

  return {
    type,
    time: `${pad(time.hours)}:${pad(time.minutes)}`,
    date: dayKey(start),
    until: until ? dayKey(until) : null,
    days,
    windowMinutes,
  };
}

export class Scheduler {
  constructor({ file, logger, send, resolveName, onLog, onActivity = null, countryCode = "", attachmentsDir = "" }) {
    this.file = file;
    this.logger = logger;
    this.send = send;
    this.resolveName = resolveName;
    this.onLog = onLog;
    this.onActivity = onActivity;
    this.attachmentsDir = attachmentsDir;
    this.items = [];
    this.timer = null;
    this.ticking = false;
    this.countryCode = String(countryCode ?? "").replace(/\D/g, "").slice(0, 4);
  }

  setConfig(config) {
    this.countryCode = String(config?.scheduler?.countryCode ?? "")
      .replace(/\D/g, "")
      .slice(0, 4);
  }

  async load() {
    let raw;
    try {
      raw = await readFile(this.file, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return;
      throw error;
    }

    let list;
    try {
      list = JSON.parse(raw);
    } catch {
      list = [];
    }
    this.items = Array.isArray(list) ? list.filter((item) => item && item.id) : [];

    for (const item of this.items) {
      if (item.status !== "pendiente") continue;
      if (!item.nextAt) {
        item.nextAt = nextOccurrence(item.schedule);
        if (!item.nextAt) item.status = "expirado";
      }
    }
    await this.save();

    if (this.attachmentsDir) {
      const keep = new Set(
        this.items
          .filter((item) => item.attachment?.file)
          .map((item) => item.attachment.file),
      );
      await sweepAttachments(this.attachmentsDir, keep).catch(() => {});
    }
  }

  list() {
    return [...this.items]
      .sort((a, b) => (a.nextAt || Number.MAX_SAFE_INTEGER) - (b.nextAt || Number.MAX_SAFE_INTEGER))
      .map((item) => this.view(item));
  }

  view(item) {
    return {
      id: item.id,
      target: item.target,
      text: item.text,
      attachment: item.attachment || null,
      schedule: item.schedule,
      status: item.status,
      nextAt: item.nextAt ? new Date(item.nextAt).toISOString() : null,
      sentCount: item.sentCount || 0,
      skipped: item.skipped || 0,
      attempts: item.attempts || 0,
      lastError: item.lastError || null,
      lastRunAt: item.lastRunAt || null,
      createdAt: item.createdAt,
    };
  }

  async create(input) {
    const text = String(input?.text || "").trim();
    if (text.length > MAX_TEXT) throw new TypeError(`El mensaje supera los ${MAX_TEXT} caracteres`);

    const attachment = await this.prepareAttachment(input?.attachment);
    if (!text && !attachment) {
      throw new TypeError("Escribe el mensaje o adjunta una foto o un audio");
    }

    const jid = normalizeDestination(input?.to, this.countryCode);

    const pendientes = this.items.filter((item) => item.status === "pendiente").length;
    if (pendientes >= MAX_ITEMS) {
      throw new TypeError("Hay demasiados mensajes pendientes; cancela o elimina alguno");
    }
    if (this.items.length > MAX_ITEMS * 2) {
      const pending = this.items.filter((item) => item.status === "pendiente");
      const finished = this.items.filter((item) => item.status !== "pendiente").slice(-MAX_ITEMS);
      const kept = new Set([...finished, ...pending]);
      const dropped = this.items.filter((item) => !kept.has(item));
      this.items = [...finished, ...pending];
      for (const item of dropped) {
        await removeAttachmentFile(this.attachmentsDir, item.attachment?.file);
      }
    }

    const schedule = normalizeSchedule(input?.schedule || {});
    if (schedule.type === "once" && schedule.at <= Date.now()) {
      throw new TypeError("La fecha y hora ya pasaron");
    }

    const nextAt = nextOccurrence(schedule);
    if (!nextAt) throw new TypeError("No hay próximas fechas para esa programación");

    let name = String(input?.name || "").trim();
    if (!name && this.resolveName) {
      try {
        name = (await this.resolveName(jid)) || "";
      } catch {
        /* el nombre del destino es opcional */
      }
    }

    const item = {
      id: randomUUID(),
      target: { jid, name },
      text,
      attachment,
      schedule,
      status: "pendiente",
      nextAt,
      sentCount: 0,
      skipped: 0,
      attempts: 0,
      lastError: null,
      lastRunAt: null,
      lastAttemptAt: null,
      createdAt: new Date().toISOString(),
    };

    this.items.push(item);
    await this.save();
    this.onLog?.("info", `Mensaje programado para el ${new Date(nextAt).toLocaleString("es")}`);
    this.onActivity?.({
      type: "scheduled",
      stage: "scheduler",
      level: "info",
      title: "Mensaje programado",
      detail: `${maskChat(name, jid)} · ${new Date(nextAt).toLocaleString("es")}`,
    });
    return this.view(item);
  }

  async prepareAttachment(input) {
    if (!input || typeof input !== "object" || !input.id) return null;
    if (!this.attachmentsDir) throw new TypeError("Los adjuntos no están configurados");

    const id = String(input.id);
    if (!isAttachmentId(id)) throw new TypeError("El adjunto no es válido");
    const info = typeForFile(id);
    if (!info) throw new TypeError("Formato de adjunto no admitido");

    const stats = await stat(path.join(this.attachmentsDir, id)).catch(() => null);
    if (!stats?.isFile()) throw new TypeError("El adjunto ya no existe; vuelve a subirlo");
    if (stats.size > info.maxBytes) {
      const limit = Math.round(info.maxBytes / 1024 / 1024);
      throw new TypeError(`El adjunto supera el límite de ${limit} MB`);
    }

    return {
      id,
      file: id,
      name: cleanName(input.name) || id,
      mime: info.mime,
      kind: info.kind,
      size: stats.size,
      voice: info.kind === "audio" && Boolean(input.voice),
    };
  }

  async cancel(id) {
    const item = this.items.find((entry) => entry.id === id);
    if (!item) throw new Error("Ese mensaje programado no existe");
    if (item.status !== "pendiente") return this.view(item);
    item.status = "cancelado";
    item.nextAt = null;
    await this.save();
    this.onLog?.("info", "Mensaje programado cancelado");
    return this.view(item);
  }

  async remove(id) {
    const item = this.items.find((entry) => entry.id === id);
    if (!item) throw new Error("Ese mensaje programado no existe");
    await removeAttachmentFile(this.attachmentsDir, item.attachment?.file);
    this.items = this.items.filter((entry) => entry.id !== id);
    await this.save();
    return { ok: true };
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => {
      this.tick().catch((error) => this.logger?.warn?.(`Programador: ${error.message}`));
    }, TICK_MS);
    this.timer.unref?.();
    this.tick().catch(() => {});
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    let changed = false;

    try {
      const now = Date.now();
      for (const item of this.items) {
        if (item.status !== "pendiente" || !item.nextAt) continue;
        if (now < item.nextAt) continue;

        const windowMs = Math.max(0, Number(item.schedule?.windowMinutes) || 0) * 60000;
        const graceMs = Math.max(windowMs, TICK_MS * 2);
        if (now > item.nextAt + graceMs) {
          this.skip(item, "se pasó la ventana de envío");
          changed = true;
          continue;
        }

        if (item.lastAttemptAt && now - item.lastAttemptAt < MIN_RETRY_MS) continue;
        item.lastAttemptAt = now;

        try {
          await this.send(item);
          item.sentCount = (item.sentCount || 0) + 1;
          item.lastRunAt = new Date().toISOString();
          item.lastError = null;
          this.onLog?.(
            "info",
            `Mensaje programado enviado a ${item.target.name || item.target.jid}`,
          );
          this.onActivity?.({
            type: "scheduled",
            stage: "scheduler",
            level: "ok",
            title: "Programado enviado",
            detail: maskChat(item.target.name, item.target.jid),
          });
          if (item.schedule.type === "once") {
            item.status = "enviado";
            item.nextAt = null;
          } else {
            this.advance(item);
          }
        } catch (error) {
          item.attempts = (item.attempts || 0) + 1;
          item.lastError = error.message;
          this.onLog?.("warn", `Mensaje programado: ${error.message}`);
          this.onActivity?.({
            type: "scheduled",
            stage: "scheduler",
            level: "error",
            title: "Programado falló",
            detail: String(error.message || "").slice(0, 160),
          });
        }
        changed = true;
      }

      if (changed) await this.save();
    } finally {
      this.ticking = false;
    }
  }

  advance(item) {
    const from = Math.max(Date.now(), (item.nextAt || 0) + 60000);
    const next = nextOccurrence(item.schedule, from);
    item.nextAt = next;
    if (!next) item.status = "expirado";
  }

  skip(item, reason) {
    item.skipped = (item.skipped || 0) + 1;
    item.lastError = reason;
    if (item.schedule.type === "once") {
      item.status = "expirado";
      item.nextAt = null;
    } else {
      this.advance(item);
    }
    this.onLog?.("warn", `Mensaje programado omitido (${reason})`);
    this.onActivity?.({
      type: "scheduled",
      stage: "scheduler",
      level: "warn",
      title: "Programado omitido",
      detail: String(reason || "").slice(0, 160),
    });
  }

  async save() {
    await mkdir(path.dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify(this.items, null, 2), "utf8");
    await rename(temporary, this.file);
  }
}
