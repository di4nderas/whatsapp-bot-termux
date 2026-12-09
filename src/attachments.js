import { randomUUID } from "node:crypto";
import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 16 * 1024 * 1024;
const MAX_ORPHAN_AGE_MS = 48 * 60 * 60 * 1000;

const TYPES = {
  "image/jpeg": { kind: "image", ext: "jpg", maxBytes: MAX_IMAGE_BYTES },
  "image/png": { kind: "image", ext: "png", maxBytes: MAX_IMAGE_BYTES },
  "image/webp": { kind: "image", ext: "webp", maxBytes: MAX_IMAGE_BYTES },
  "audio/mpeg": { kind: "audio", ext: "mp3", maxBytes: MAX_AUDIO_BYTES },
  "audio/ogg": { kind: "audio", ext: "ogg", maxBytes: MAX_AUDIO_BYTES },
  "audio/mp4": { kind: "audio", ext: "m4a", maxBytes: MAX_AUDIO_BYTES },
  "audio/x-m4a": { kind: "audio", ext: "m4a", maxBytes: MAX_AUDIO_BYTES },
  "audio/m4a": { kind: "audio", ext: "m4a", maxBytes: MAX_AUDIO_BYTES },
};

const MIME_BY_EXT = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  mp3: "audio/mpeg",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
};

function extensionOf(name) {
  const match = /\.([a-z0-9]{2,4})$/i.exec(String(name || ""));
  return match ? match[1].toLowerCase() : "";
}

/** Tipo admitido a partir del MIME o, si viene genérico, de la extensión. */
export function resolveType(mime, fileName) {
  const clean = String(mime || "").split(";")[0].trim().toLowerCase();
  let key = TYPES[clean] ? clean : null;
  if (!key) {
    const ext = extensionOf(fileName);
    key = MIME_BY_EXT[ext] || null;
  }
  if (!key) return null;
  return { mime: key, ...TYPES[key] };
}

/** Tipo a partir del nombre de archivo ya guardado (`uuid.ext`). */
export function typeForFile(file) {
  const mime = MIME_BY_EXT[extensionOf(file)];
  return mime ? { mime, ...TYPES[mime] } : null;
}

export function isAttachmentId(id) {
  return /^[a-f0-9-]{36}\.[a-z0-9]{2,4}$/i.test(String(id || ""));
}

export function cleanName(value) {
  const base = path.basename(String(value || "").replace(/\\/g, "/"));
  return base
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 120);
}

export async function saveUpload(dir, buffer, { mime, name }) {
  const info = resolveType(mime, name);
  if (!info) {
    throw new TypeError("Formato no admitido: usa JPG, PNG, WEBP, MP3, OGG o M4A");
  }
  if (buffer.length > info.maxBytes) {
    const limit = Math.round(info.maxBytes / 1024 / 1024);
    throw new TypeError(
      `El archivo supera el límite de ${limit} MB para ${info.kind === "image" ? "imágenes" : "audios"}`,
    );
  }
  if (buffer.length === 0) throw new TypeError("El archivo está vacío");

  const file = `${randomUUID()}.${info.ext}`;
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, file), buffer);

  return {
    id: file,
    name: cleanName(name) || file,
    mime: info.mime,
    kind: info.kind,
    size: buffer.length,
  };
}

export async function statAttachment(dir, id) {
  if (!isAttachmentId(id)) return null;
  try {
    const info = await stat(path.join(dir, id));
    return info.isFile() ? info : null;
  } catch {
    return null;
  }
}

export async function removeAttachmentFile(dir, id) {
  if (!dir || !isAttachmentId(id)) return;
  await unlink(path.join(dir, id)).catch(() => {});
}

/** Borra adjuntos que ya no usa ningún mensaje programado y son antiguos. */
export async function sweepAttachments(dir, keep = new Set(), maxAgeMs = MAX_ORPHAN_AGE_MS) {
  if (!dir) return 0;
  let names;
  try {
    names = await readdir(dir);
  } catch {
    return 0;
  }
  const now = Date.now();
  let removed = 0;
  for (const name of names) {
    if (keep.has(name) || !isAttachmentId(name)) continue;
    try {
      const info = await stat(path.join(dir, name));
      if (!info.isFile() || now - info.mtimeMs < maxAgeMs) continue;
      await unlink(path.join(dir, name));
      removed += 1;
    } catch {
      /* si falla, se reintenta en el próximo arranque */
    }
  }
  return removed;
}
