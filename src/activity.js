/**
 * Registro de actividad en memoria para la pestaña Estado.
 *
 * No escribe archivos: guarda los últimos eventos de la sesión y sigue en
 * vivo los JSONL que ya generan Fotos y Resguardos. El historial persistente
 * de 7 días queda para una entrega posterior.
 */

import { closeSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";

const MAX_ITEMS = 500;
const POLL_MS = 4000;
const DAY_MS = 24 * 60 * 60 * 1000;
const HOURS = 12;

/** Enmascara un número dejando solo los extremos. */
export function maskPhone(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (digits.length <= 4) return "•••";
  return `${digits.slice(0, 2)}•••${digits.slice(-2)}`;
}

/** Devuelve una etiqueta segura: nombres tal cual, teléfonos y JID enmascarados. */
export function maskChat(name, jid = "") {
  const raw = String(name ?? "").trim();
  const target = String(jid ?? "").trim();
  const hasJid = (value) => value.includes("@");
  const looksPhone = (value) => /^[\d+\s()-]+$/.test(value);

  if (raw && !hasJid(raw) && !looksPhone(raw)) return raw;
  if (target.endsWith("@g.us")) return raw && !hasJid(raw) ? raw : "Grupo";
  return maskPhone(raw || target.split("@")[0]);
}

function normalize(event) {
  const type = String(event.type || "system");
  return {
    id: String(event.id || `${type}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`),
    at: event.at || new Date().toISOString(),
    type,
    stage: String(event.stage || type),
    level: ["info", "ok", "warn", "error"].includes(event.level) ? event.level : "info",
    title: String(event.title || "").slice(0, 120),
    detail: String(event.detail || "").slice(0, 240),
    meta: event.meta && typeof event.meta === "object" ? event.meta : undefined,
  };
}

function photoEvent(entry) {
  const state = String(entry.state || "");
  const group = maskChat(entry.group, entry.group);
  const sender = maskChat(entry.sender, entry.senderJid);
  const detail = [group, sender].filter(Boolean).join(" · ");
  const base = {
    type: "photo",
    stage: "photos",
    at: entry.at,
    id: `photo:${entry.at}:${state}:${entry.messageId || entry.batchId || ""}`,
    meta: { state },
  };

  switch (state) {
    case "recibida":
      return { ...base, level: "info", title: "Foto recibida", detail };
    case "subida":
      return { ...base, level: "ok", title: "Foto guardada en Telegram", detail };
    case "fallida":
      return {
        ...base,
        level: "error",
        title: "Foto fallida",
        detail: [detail, entry.error].filter(Boolean).join(" · "),
      };
    case "no_descifrada":
      return {
        ...base,
        level: "warn",
        title: "Mensaje no descifrado",
        detail: String(entry.detalle || "").slice(0, 160),
      };
    default:
      return null;
  }
}

function resguardoEvent(entry) {
  const state = String(entry.state || "");
  const group = maskChat(entry.group, entry.group);
  const sender = maskChat(entry.sender, entry.senderJid);
  const detail = [group, sender].filter(Boolean).join(" · ");
  const base = {
    type: "resguardo",
    stage: "resguardos",
    at: entry.at,
    id: `resguardo:${entry.at}:${state}:${
      entry.messageId || entry.reportId || entry.serviceId || ""
    }`,
    meta: { state, placa: entry.placa || "", sequence: entry.sequence || null },
  };

  switch (state) {
    case "reporte_texto": {
      const extra = [entry.sequence ? `Punto ${entry.sequence}` : "", entry.destino || ""]
        .filter(Boolean)
        .join(" · ");
      return {
        ...base,
        level: "ok",
        title: "Reporte registrado",
        detail: [detail, extra].filter(Boolean).join(" · "),
      };
    }
    case "termino":
      return { ...base, level: "ok", title: "Servicio terminado", detail };
    case "recibida":
      return { ...base, level: "info", title: "Foto de resguardo recibida", detail };
    case "subida":
      return { ...base, level: "ok", title: "Foto de resguardo guardada", detail };
    case "fallida":
      return {
        ...base,
        level: "error",
        title: "Foto de resguardo fallida",
        detail: [detail, entry.error].filter(Boolean).join(" · "),
      };
    default:
      return null;
  }
}

export function createActivity({ logger = null, maxItems = MAX_ITEMS } = {}) {
  const items = [];
  const listeners = new Set();
  const seen = new Set();
  const tails = [];
  let timer = null;

  const add = (event) => {
    const item = normalize(event);
    if (seen.has(item.id)) return null;
    seen.add(item.id);
    items.unshift(item);
    if (items.length > maxItems) items.length = maxItems;
    if (seen.size > maxItems * 4) {
      for (const id of seen) {
        if (items.some((entry) => entry.id === id)) continue;
        seen.delete(id);
        if (seen.size <= maxItems * 2) break;
      }
    }
    for (const listener of listeners) {
      try {
        listener(item);
      } catch {
        /* un oyente roto no debe afectar al bot */
      }
    }
    return item;
  };

  const list = ({ limit = 200, type = "" } = {}) => {
    const cap = Math.min(Math.max(Number(limit) || 200, 1), maxItems);
    const filter = String(type || "");
    return items
      .filter((item) => !filter || filter === "all" || item.type === filter)
      .slice(0, cap);
  };

  const summary = () => {
    const now = Date.now();
    const since = now - DAY_MS;
    const counts = {};
    const levels = { info: 0, ok: 0, warn: 0, error: 0 };
    const buckets = new Map();

    for (let i = HOURS - 1; i >= 0; i -= 1) {
      const hour = new Date(now - i * 60 * 60 * 1000);
      hour.setMinutes(0, 0, 0);
      buckets.set(hour.toISOString(), 0);
    }

    let recent = 0;
    for (const item of items) {
      const time = new Date(item.at).getTime();
      if (!Number.isFinite(time) || time < since) continue;
      recent += 1;
      counts[item.type] = (counts[item.type] || 0) + 1;
      levels[item.level] = (levels[item.level] || 0) + 1;
      const hour = new Date(time);
      hour.setMinutes(0, 0, 0);
      const key = hour.toISOString();
      if (buckets.has(key)) buckets.set(key, buckets.get(key) + 1);
    }

    return {
      total: items.length,
      recent,
      lastAt: items[0]?.at || null,
      counts,
      levels,
      hourly: [...buckets.entries()].map(([hour, total]) => ({ hour, total })),
    };
  };

  const onEvent = (listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const poll = () => {
    for (const tail of tails) {
      let stats;
      try {
        stats = statSync(tail.path);
      } catch {
        continue;
      }
      if (stats.size < tail.offset) tail.offset = 0;
      if (stats.size === tail.offset) continue;

      const length = stats.size - tail.offset;
      const buffer = Buffer.alloc(length);
      let fd;
      try {
        fd = openSync(tail.path, "r");
        readSync(fd, buffer, 0, length, tail.offset);
      } catch {
        continue;
      } finally {
        if (fd !== undefined) closeSync(fd);
      }

      const end = buffer.lastIndexOf(0x0a);
      if (end < 0) continue;
      tail.offset += end + 1;
      const text = buffer.subarray(0, end + 1).toString("utf8");
      for (const line of text.split("\n")) {
        const raw = line.trim();
        if (!raw) continue;
        try {
          const event = tail.map(JSON.parse(raw));
          if (event) add(event);
        } catch {
          /* línea incompleta o corrupta */
        }
      }
    }
  };

  const startTailers = (dataDir) => {
    if (timer) return;
    const files = [
      ["photos-log.jsonl", photoEvent],
      ["resguardos-log.jsonl", resguardoEvent],
    ];
    for (const [name, map] of files) {
      const file = path.join(dataDir, name);
      let offset = 0;
      try {
        offset = statSync(file).size;
      } catch {
        offset = 0;
      }
      tails.push({ path: file, map, offset });
    }
    timer = setInterval(poll, POLL_MS);
    timer.unref?.();
    logger?.info?.("Actividad: seguimiento de fotos y resguardos activo");
  };

  return { add, list, summary, onEvent, startTailers };
}
