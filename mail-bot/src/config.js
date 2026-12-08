/**
 * Configuración del bot de correo.
 *
 * Prioridad: variables de entorno > data/config.json > valores por defecto.
 * El token de sesión se guarda en data/tokens.json (ignorado por git).
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const MAIL_BOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = path.join(MAIL_BOT_DIR, "data");
export const CONFIG_PATH = path.join(DATA_DIR, "config.json");

const PERSONAL_SCOPES = "offline_access Mail.Read Mail.Send User.Read";
const SHARED_SCOPES = "offline_access Mail.Read.Shared Mail.Send.Shared User.Read";

export async function loadConfig() {
  let fileConfig = {};
  try {
    fileConfig = JSON.parse(await readFile(CONFIG_PATH, "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error(`No se pudo leer ${CONFIG_PATH}: ${error.message}`);
    }
  }

  const mailbox = String(process.env.MS_MAILBOX ?? fileConfig.mailbox ?? "").trim();
  const config = {
    tenantId: String(process.env.MS_TENANT_ID ?? fileConfig.tenantId ?? "").trim(),
    clientId: String(process.env.MS_CLIENT_ID ?? fileConfig.clientId ?? "").trim(),
    mailbox,
    scopes: String(
      process.env.MS_SCOPES ||
        fileConfig.scopes ||
        (mailbox ? SHARED_SCOPES : PERSONAL_SCOPES),
    ).trim(),
    pollSeconds: Math.max(
      30,
      Number(process.env.MAIL_POLL_SECONDS ?? fileConfig.pollSeconds ?? 90),
    ),
    soundFile: String(process.env.MAIL_SOUND ?? fileConfig.soundFile ?? "").trim(),
    loops: Math.min(60, Math.max(1, Number(process.env.MAIL_LOOPS ?? fileConfig.loops ?? 10))),
  };

  if (!config.tenantId || !config.clientId) {
    throw new Error(
      `Faltan datos. Crea ${CONFIG_PATH} (copia config.example.json) con tenantId y clientId, ` +
        "o define MS_TENANT_ID y MS_CLIENT_ID.",
    );
  }

  return config;
}

/** `/me` para el buzón propio o `/users/<email>` para uno compartido. */
export function mailboxBase(mailbox) {
  return mailbox ? `/users/${encodeURIComponent(mailbox)}` : "/me";
}
