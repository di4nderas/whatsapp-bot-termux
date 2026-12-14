import { existsSync } from "node:fs";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT_DIR, "data");
export const DEFAULT_CONFIG_PATH = path.join(ROOT_DIR, "config", "default.json");
export const USER_CONFIG_PATH = path.join(DATA_DIR, "config.json");
export const BACKUP_DIR = path.join(DATA_DIR, "backups");

const MAX_BACKUPS = 10;

export function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function deepMerge(base, patch) {
  if (!isPlainObject(base) || !isPlainObject(patch)) {
    return patch === undefined ? base : patch;
  }
  const result = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    result[key] =
      isPlainObject(value) && isPlainObject(base[key])
        ? deepMerge(base[key], value)
        : value;
  }
  return result;
}

/**
 * Devuelve solo lo que difiere de los valores por defecto. Así los cambios
 * del repositorio (nuevas reglas, prompts, etc.) llegan a las instalaciones
 * que no tocaron esa parte de la configuración.
 */
export function diffConfig(base, current) {
  if (!isPlainObject(base) || !isPlainObject(current)) return current;
  const patch = {};
  for (const [key, value] of Object.entries(current)) {
    if (!(key in base)) {
      patch[key] = value;
      continue;
    }
    if (isPlainObject(value) && isPlainObject(base[key])) {
      const nested = diffConfig(base[key], value);
      if (Object.keys(nested).length > 0) patch[key] = nested;
    } else if (JSON.stringify(value) !== JSON.stringify(base[key])) {
      patch[key] = value;
    }
  }
  return patch;
}

async function readJson(file, fallback) {
  try {
    const raw = await readFile(file, "utf8");
    return JSON.parse(raw);
  } catch (error) {
    if (error.code !== "ENOENT") {
      console.warn(`No se pudo leer ${file}: ${error.message}`);
    }
    return fallback;
  }
}

async function writeJsonAtomic(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(temporary, file);
}

export async function getDefaults() {
  return readJson(DEFAULT_CONFIG_PATH, {});
}

const MATCH_TYPES = new Set(["contains", "equals", "startsWith", "regex", "any"]);

function asString(value, fallback, maxLength = 4000) {
  if (typeof value !== "string") return fallback;
  return value.slice(0, maxLength);
}

function asBoolean(value, fallback) {
  return typeof value === "boolean" ? value : fallback;
}

function asNumber(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

function asStringList(value, fallback = []) {
  if (!Array.isArray(value)) return fallback;
  return value
    .filter((item) => typeof item === "string")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 200);
}

function asTime(value, fallback) {
  const text = typeof value === "string" ? value.trim() : "";
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(text) ? text : fallback;
}

function normalizeRules(value, fallback) {
  if (!Array.isArray(value)) return fallback;
  return value
    .filter((rule) => isPlainObject(rule))
    .map((rule, index) => {
      const match = MATCH_TYPES.has(rule.match) ? rule.match : "contains";
      const pattern = asString(rule.pattern, "", 500).trim();
      const response = asString(rule.response, "", 4000).trim();
      const id =
        typeof rule.id === "string" && /^[\w-]{1,64}$/.test(rule.id)
          ? rule.id
          : `regla-${index + 1}`;
      if (!pattern && match !== "any") return null;
      if (!response) return null;
      return {
        id,
        enabled: asBoolean(rule.enabled, true),
        match,
        pattern,
        response,
        priority: Math.round(asNumber(rule.priority, 100, 0, 9999)),
      };
    })
    .filter(Boolean)
    .slice(0, 200);
}

function normalizeGroupKnowledge(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((entry) => isPlainObject(entry))
    .map((entry) => {
      let jid = asString(entry.jid, "", 240).trim();
      if (!jid.includes("@") && /^\d{8,15}$/.test(jid.replace(/\D/g, ""))) {
        jid = `${jid.replace(/\D/g, "")}@s.whatsapp.net`;
      }
      return {
        jid,
        label: asString(entry.label, "", 120).trim(),
        text: asString(entry.text, "", 12000).trim(),
      };
    })
    .filter((entry) => entry.jid && entry.text)
    .slice(0, 100);
}

export function normalizeConfig(raw, defaults) {
  const merged = deepMerge(defaults, isPlainObject(raw) ? raw : {});
  const channel = merged.channel || {};
  const quietHours = channel.quietHours || {};
  const autoReply = merged.autoReply || {};
  const ai = merged.ai || {};
  const aiMentions = merged.aiMentions || {};
  const access = merged.access || {};
  const photos = merged.photos || {};
  const resguardos = merged.resguardos || {};
  const asistencia = merged.asistencia || {};
  const updates = merged.updates || {};
  const scheduler = merged.scheduler || {};

  return {
    botName: asString(merged.botName, "Asistente", 60).trim() || "Asistente",
    channel: {
      replyToDirect: asBoolean(channel.replyToDirect, true),
      replyToGroups: asBoolean(channel.replyToGroups, false),
      groupsRequireMention: asBoolean(channel.groupsRequireMention, true),
      debounceMs: Math.round(asNumber(channel.debounceMs, 1200, 0, 10000)),
      typingIndicator: asBoolean(channel.typingIndicator, true),
      quietHours: {
        enabled: asBoolean(quietHours.enabled, false),
        start: asTime(quietHours.start, "23:00"),
        end: asTime(quietHours.end, "08:00"),
      },
    },
    autoReply: {
      enabled: asBoolean(autoReply.enabled, false),
      text: asString(autoReply.text, "", 2000).trim(),
    },
    rules: normalizeRules(merged.rules, []),
    ai: {
      enabled: asBoolean(ai.enabled, false),
      baseUrl:
        asString(ai.baseUrl, "http://127.0.0.1:11434", 300).trim() ||
        "http://127.0.0.1:11434",
      model: asString(ai.model, "qwen3:8b", 120).trim() || "qwen3:8b",
      systemPrompt: asString(ai.systemPrompt, "", 8000).trim(),
      temperature: asNumber(ai.temperature, 0.6, 0, 2),
      maxTokens: Math.round(asNumber(ai.maxTokens, 220, 32, 2048)),
      contextTokens: Math.round(asNumber(ai.contextTokens, 4096, 512, 32768)),
      contextMessages: Math.round(asNumber(ai.contextMessages, 8, 0, 40)),
      timeoutMs: Math.round(asNumber(ai.timeoutMs, 45000, 5000, 180000)),
      onlyWhenNoRule: asBoolean(ai.onlyWhenNoRule, true),
      disableThinking: asBoolean(ai.disableThinking, true),
      keepAlive: asString(ai.keepAlive, "30m", 20).trim() || "30m",
    },
    aiMentions: {
      enabled: asBoolean(aiMentions.enabled, false),
      useHistory: asBoolean(aiMentions.useHistory, true),
      historyMessages: Math.round(asNumber(aiMentions.historyMessages, 40, 0, 80)),
      useKnowledge: asBoolean(aiMentions.useKnowledge, true),
      useWeb: asBoolean(aiMentions.useWeb, true),
      citeSources: asBoolean(aiMentions.citeSources, true),
      maxOutputTokens: Math.round(asNumber(aiMentions.maxOutputTokens, 700, 128, 2048)),
      timeoutMs: Math.round(asNumber(aiMentions.timeoutMs, 45000, 5000, 120000)),
    },
    groupKnowledge: normalizeGroupKnowledge(merged.groupKnowledge),
    access: {
      allowedChats: asStringList(access.allowedChats),
      blockedChats: asStringList(access.blockedChats),
      humanModeChats: asStringList(access.humanModeChats),
    },
    photos: {
      enabled: asBoolean(photos.enabled, false),
      group: asString(photos.group, "", 240).trim(),
      batchMinutes: Math.round(asNumber(photos.batchMinutes, 3, 1, 60)),
      includeCaption: asBoolean(photos.includeCaption, true),
      telegramToken: asString(photos.telegramToken, "", 240).trim(),
      telegramChatId: asString(photos.telegramChatId, "", 120).trim(),
      sheetId: asString(photos.sheetId, "", 240).trim(),
      sheetName: asString(photos.sheetName, "Fotos", 120).trim() || "Fotos",
      webhookUrl: asString(photos.webhookUrl, "", 800).trim(),
      webhookSecret: asString(photos.webhookSecret, "", 240).trim(),
    },
    resguardos: {
      enabled: asBoolean(resguardos.enabled, false),
      group: asString(resguardos.group, "", 240).trim(),
      windowMinutes: Math.round(asNumber(resguardos.windowMinutes, 240, 5, 1440)),
      telegramToken: asString(resguardos.telegramToken, "", 240).trim(),
      telegramChatId: asString(resguardos.telegramChatId, "", 120).trim(),
      sheetId: asString(resguardos.sheetId, "", 240).trim(),
      sheetName: asString(resguardos.sheetName, "Resguardos", 120).trim() || "Resguardos",
      webhookUrl: asString(resguardos.webhookUrl, "", 800).trim(),
      webhookSecret: asString(resguardos.webhookSecret, "", 240).trim(),
      googleAiEnabled: asBoolean(resguardos.googleAiEnabled, false),
      googleApiKey: asString(resguardos.googleApiKey, "", 300).trim(),
      googleModel:
        asString(resguardos.googleModel, "gemini-3.5-flash-lite", 120).trim() ||
        "gemini-3.5-flash-lite",
    },
    asistencia: {
      enabled: asBoolean(asistencia.enabled, false),
      numbers: asString(asistencia.numbers, "", 2000),
      windowMinutes: Math.round(asNumber(asistencia.windowMinutes, 30, 5, 1440)),
      aiContingency: asBoolean(asistencia.aiContingency, true),
      telegramToken: asString(asistencia.telegramToken, "", 240).trim(),
      telegramChatId: asString(asistencia.telegramChatId, "", 120).trim(),
      sheetId: asString(asistencia.sheetId, "", 240).trim(),
      sheetName: asString(asistencia.sheetName, "Asistencia", 120).trim() || "Asistencia",
      webhookUrl: asString(asistencia.webhookUrl, "", 800).trim(),
      webhookSecret: asString(asistencia.webhookSecret, "", 240).trim(),
    },
    updates: {
      autoCheck: asBoolean(updates.autoCheck, true),
      checkIntervalHours: asNumber(updates.checkIntervalHours, 6, 1, 168),
    },
    scheduler: {
      countryCode: asString(scheduler.countryCode, "51", 4).replace(/\D/g, "").slice(0, 4),
    },
  };
}

export async function loadConfig() {
  const defaults = await getDefaults();
  const patch = await readJson(USER_CONFIG_PATH, {});
  return normalizeConfig(deepMerge(defaults, patch), defaults);
}

export async function saveConfig(config) {
  const defaults = await getDefaults();
  const normalized = normalizeConfig(config, defaults);
  const patch = diffConfig(defaults, normalized);

  await mkdir(DATA_DIR, { recursive: true });
  if (existsSync(USER_CONFIG_PATH)) {
    await backupCurrentConfig();
  }
  await writeJsonAtomic(USER_CONFIG_PATH, patch);
  return normalized;
}

export async function resetConfig() {
  await rm(USER_CONFIG_PATH, { force: true });
  return loadConfig();
}

async function backupCurrentConfig() {
  try {
    await mkdir(BACKUP_DIR, { recursive: true });
    const stamp = new Date()
      .toISOString()
      .replace(/[:.]/g, "-")
      .replace("T", "_")
      .slice(0, 19);
    await copyFile(USER_CONFIG_PATH, path.join(BACKUP_DIR, `config-${stamp}.json`));

    const files = (await readdir(BACKUP_DIR))
      .filter((name) => /^config-[\w-]+\.json$/.test(name))
      .sort();
    while (files.length > MAX_BACKUPS) {
      const oldest = files.shift();
      await rm(path.join(BACKUP_DIR, oldest), { force: true });
    }
  } catch (error) {
    console.warn(`No se pudo crear la copia de configuración: ${error.message}`);
  }
}

export async function listBackups() {
  try {
    const files = await readdir(BACKUP_DIR);
    return files
      .filter((name) => /^config-[\w-]+\.json$/.test(name))
      .sort()
      .reverse();
  } catch {
    return [];
  }
}

export async function readBackup(name) {
  if (!/^config-[\w-]+\.json$/.test(name)) {
    throw new TypeError("Nombre de copia no válido");
  }
  const raw = await readFile(path.join(BACKUP_DIR, name), "utf8");
  return JSON.parse(raw);
}
