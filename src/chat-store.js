import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Almacén local de conversaciones vistas por el bot.
 * No descarga el historial completo de WhatsApp: guarda lo que pasa mientras
 * el bot está conectado, para que la interfaz tenga contexto y para la IA.
 */
export class ChatStore {
  constructor({ file, logger, maxChats = 300, maxMessages = 80 }) {
    this.file = file;
    this.logger = logger;
    this.maxChats = maxChats;
    this.maxMessages = maxMessages;
    this.chats = new Map();
    this.contacts = new Map();
    this.messages = new Map();
    this.saveTimer = null;
    this.dirty = false;
  }

  async load() {
    try {
      const raw = await readFile(this.file, "utf8");
      const data = JSON.parse(raw);
      for (const chat of data.chats || []) {
        if (chat?.id) this.chats.set(chat.id, chat);
      }
      for (const [id, name] of Object.entries(data.contacts || {})) {
        if (typeof name === "string" && name) this.contacts.set(id, name);
      }
      for (const [jid, list] of Object.entries(data.messages || {})) {
        if (Array.isArray(list)) {
          this.messages.set(jid, list.slice(-this.maxMessages));
        }
      }
      this.logger?.debug?.(`Historial local cargado: ${this.chats.size} chats`);
    } catch (error) {
      if (error.code !== "ENOENT") {
        this.logger?.warn?.(`No se pudo cargar el historial local: ${error.message}`);
      }
    }
  }

  upsertChat({ id, name, isGroup, lastMessage, lastTimestamp, unread }) {
    if (!id) return;
    const previous = this.chats.get(id) || {};
    const chat = {
      id,
      name: name || previous.name || this.contacts.get(id) || "",
      isGroup: typeof isGroup === "boolean" ? isGroup : previous.isGroup ?? false,
      lastMessage:
        typeof lastMessage === "string" ? lastMessage.slice(0, 500) : previous.lastMessage || "",
      lastTimestamp: Number(lastTimestamp) || previous.lastTimestamp || 0,
      unread: typeof unread === "number" ? unread : previous.unread || 0,
    };
    this.chats.set(id, chat);
    this.trimChats();
    this.scheduleSave();
  }

  setContact(contact) {
    if (!contact?.id) return;
    const name = contact.name || contact.notify || contact.verifiedName || "";
    if (!name) return;
    this.contacts.set(contact.id, name);
    const chat = this.chats.get(contact.id);
    if (chat && !chat.name) {
      chat.name = name;
      this.scheduleSave();
    }
  }

  recordMessage({ jid, id, text, fromMe, timestamp, sender }) {
    if (!jid) return;
    const body = typeof text === "string" ? text.slice(0, 4000) : "";
    const list = this.messages.get(jid) || [];

    if (id && list.some((message) => message.id === id)) return;

    list.push({
      id: id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text: body,
      fromMe: Boolean(fromMe),
      timestamp: Number(timestamp) || Date.now() / 1000,
      sender: sender || (fromMe ? "me" : "them"),
    });

    this.messages.set(jid, list.slice(-this.maxMessages));
    this.upsertChat({
      id: jid,
      isGroup: String(jid).endsWith("@g.us"),
      lastMessage: body,
      lastTimestamp: Number(timestamp) || Date.now() / 1000,
    });
    this.scheduleSave();
  }

  list() {
    return [...this.chats.values()]
      .sort((a, b) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0))
      .slice(0, this.maxChats)
      .map((chat) => ({
        ...chat,
        name: this.nameFor(chat.id),
        phone: phoneFromJid(chat.id),
      }));
  }

  nameFor(jid) {
    const chat = this.chats.get(jid);
    return chat?.name || this.contacts.get(jid) || phoneFromJid(jid) || jid;
  }

  messagesFor(jid) {
    return (this.messages.get(jid) || []).slice(-this.maxMessages);
  }

  trimChats() {
    if (this.chats.size <= this.maxChats) return;
    const ordered = [...this.chats.values()].sort(
      (a, b) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0),
    );
    const keep = new Set(ordered.slice(0, this.maxChats).map((chat) => chat.id));
    for (const id of this.chats.keys()) {
      if (!keep.has(id)) this.chats.delete(id);
    }
  }

  scheduleSave() {
    this.dirty = true;
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save().catch((error) =>
        this.logger?.warn?.(`No se pudo guardar el historial: ${error.message}`),
      );
    }, 3000);
    this.saveTimer.unref?.();
  }

  async save() {
    if (!this.dirty) return;
    this.dirty = false;
    const data = {
      chats: [...this.chats.values()],
      contacts: Object.fromEntries(this.contacts),
      messages: Object.fromEntries(this.messages),
    };
    try {
      await mkdir(path.dirname(this.file), { recursive: true });
      const temporary = `${this.file}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(data), "utf8");
      await rename(temporary, this.file);
    } catch (error) {
      this.dirty = true;
      throw error;
    }
  }
}

export function phoneFromJid(jid) {
  if (!jid || typeof jid !== "string") return "";
  const user = jid.split("@")[0].split(":")[0];
  return /^\d+$/.test(user) ? `+${user}` : "";
}
