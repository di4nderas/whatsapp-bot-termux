/**
 * Respuestas al etiquetar al bot en un grupo.
 *
 * Orden de fuentes (sin inventar fuera de ellas):
 * 1. Base de conocimiento cargada para ese grupo + historial reciente del chat.
 * 2. Si eso no alcanza, búsqueda web con Gemini (grounding), citando fuentes.
 * 3. Si tampoco hay dato, lo dice abiertamente en vez de inventar.
 *
 * Reusa la API key y el modelo configurados en Resguardos
 * (`resguardos.googleApiKey` / `resguardos.googleModel`). Si no hay clave,
 * devuelve `null` y el flujo sigue con la IA local de siempre.
 */

const GOOGLE_API = "https://generativelanguage.googleapis.com/v1beta";
const NOT_FOUND_MARKER = "NO_SE";
const MAX_HISTORY_CHARS = 12000;

const STOPWORDS = new Set([
  "que", "de", "del", "la", "el", "en", "y", "a", "los", "las", "un", "una",
  "por", "para", "con", "sin", "es", "se", "su", "al", "lo", "como", "mas",
  "pero", "sus", "le", "ya", "o", "este", "esta", "estos", "estas", "ese",
  "esa", "hay", "cuando", "donde", "cuanto", "quien", "cual", "hola",
]);

function stripAccents(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

function questionTokens(text) {
  const tokens = stripAccents(text)
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g);
  return new Set((tokens || []).filter((token) => !STOPWORDS.has(token)));
}

/** Quita las menciones (@número) de la pregunta antes de enviarla a la IA. */
export function cleanMentionQuestion(text) {
  return String(text ?? "")
    .replace(/@\d{5,15}\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function sameChat(a, b) {
  const clean = (value) =>
    String(value ?? "")
      .trim()
      .split(":")[0];
  return clean(a) === clean(b);
}

/**
 * Elige los mensajes del historial más útiles para la pregunta: los más
 * recientes siempre, y los que más palabras comparten con la pregunta.
 * Devuelve la selección en orden cronológico.
 */
export function selectHistoryMessages(history, question, maxMessages = 40) {
  const list = Array.isArray(history) ? history : [];
  const cap = Math.max(0, Math.floor(Number(maxMessages) || 0));
  if (!list.length || cap === 0) return [];

  const tokens = questionTokens(question);
  const recentCount = Math.min(list.length, 8, cap);
  const picked = new Set(list.slice(-recentCount).map((_, i) => list.length - recentCount + i));

  if (tokens.size && picked.size < cap) {
    const scored = list
      .map((message, index) => {
        const words = new Set(
          (stripAccents(message?.text || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []),
        );
        let score = 0;
        for (const token of tokens) if (words.has(token)) score += 1;
        return { index, score };
      })
      .filter((entry) => entry.score > 0 && !picked.has(entry.index))
      .sort((a, b) => b.score - a.score || b.index - a.index);

    for (const entry of scored) {
      if (picked.size >= cap) break;
      picked.add(entry.index);
    }
  }

  return [...picked].sort((a, b) => a - b).map((index) => list[index]);
}

function formatHistory(messages) {
  const lines = [];
  let chars = 0;
  for (const message of messages) {
    const text = String(message?.text || "").slice(0, 400).trim();
    if (!text) continue;
    const when = Number(message?.timestamp) * 1000;
    const stamp = Number.isFinite(when) && when > 0
      ? new Date(when).toLocaleString("es", {
          day: "2-digit",
          month: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "";
    const who = String(message?.sender || (message?.fromMe ? "Yo" : "Integrante")).trim();
    const line = `[${stamp}] ${who}: ${text}`;
    chars += line.length;
    if (chars > MAX_HISTORY_CHARS) break;
    lines.push(line);
  }
  return lines.join("\n");
}

function isNotFound(text) {
  return new RegExp(`^${NOT_FOUND_MARKER}\\b`, "i").test(String(text ?? "").trim());
}

export class AiResponder {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
    this.lastKeyWarnAt = 0;
  }

  setConfig(config) {
    this.config = config;
  }

  get options() {
    return this.config?.aiMentions || {};
  }

  isEnabled() {
    return Boolean(this.options.enabled);
  }

  knowledgeFor(jid) {
    const entries = Array.isArray(this.config?.groupKnowledge) ? this.config.groupKnowledge : [];
    const entry = entries.find((item) => item?.jid && sameChat(item.jid, jid));
    return String(entry?.text || "").trim();
  }

  apiKey() {
    return String(this.config?.resguardos?.googleApiKey || "").trim();
  }

  warnMissingKey() {
    const now = Date.now();
    if (now - this.lastKeyWarnAt < 60000) return;
    this.lastKeyWarnAt = now;
    this.logger?.warn?.(
      "Respuestas al etiquetar: falta la API key de Google (pestaña Resguardos); se usa la IA local",
    );
  }

  async generate({ prompt, useSearch }) {
    const key = this.apiKey();
    const model =
      String(this.config?.resguardos?.googleModel || "").trim() || "gemini-3.5-flash-lite";
    const timeoutMs =
      Math.max(5000, Math.min(120000, Number(this.options.timeoutMs) || 45000));

    const body = {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        maxOutputTokens: Math.max(128, Math.min(2048, Number(this.options.maxOutputTokens) || 700)),
      },
    };
    if (useSearch) body.tools = [{ google_search: {} }];

    let response;
    try {
      response = await fetch(
        `${GOOGLE_API}/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        },
      );
    } catch (error) {
      const detail =
        error?.cause?.code || error?.cause?.message || error?.name || error?.message || "error de red";
      throw new Error(`No se pudo conectar con Gemini (${detail})`);
    }
    const raw = await response.text();
    if (!response.ok) {
      throw new Error(`Gemini respondió ${response.status}: ${String(raw).slice(0, 200)}`);
    }

    const data = JSON.parse(raw);
    const candidate = data?.candidates?.[0];
    const text = (candidate?.content?.parts || [])
      .map((part) => part?.text || "")
      .join("")
      .trim();

    const seen = new Set();
    const citations = [];
    for (const chunk of candidate?.groundingMetadata?.groundingChunks || []) {
      const web = chunk?.web;
      if (!web?.uri || seen.has(web.uri)) continue;
      seen.add(web.uri);
      citations.push({ title: String(web.title || web.uri), uri: String(web.uri) });
      if (citations.length >= 4) break;
    }
    return { text, citations };
  }

  notFoundText() {
    return this.options.useWeb === false
      ? "No tengo ese dato en la información del grupo."
      : "No tengo ese dato en la información del grupo ni lo encontré en internet.";
  }

  /**
   * Responde una etiqueta en un grupo.
   * Devuelve { text, source: "group"|"web"|"none", citations } o `null`
   * cuando debe seguir el flujo normal (sin clave o fallo de la primera etapa).
   */
  async answer({ jid, question, history = [], groupName = "", knowledgeOverride }) {
    if (!this.isEnabled()) return null;
    if (!this.apiKey()) {
      this.warnMissingKey();
      return null;
    }

    const clean = cleanMentionQuestion(question);
    if (!clean) return null;
    const options = this.options;
    const groupLabel = String(groupName || "el grupo").trim() || "el grupo";

    const knowledge =
      knowledgeOverride !== undefined
        ? String(knowledgeOverride || "")
        : options.useKnowledge === false
          ? ""
          : this.knowledgeFor(jid);
    const selected = options.useHistory === false
      ? []
      : selectHistoryMessages(history, clean, options.historyMessages ?? 40);
    const historyText = formatHistory(selected);

    const groupPrompt = [
      `Eres el asistente de un grupo de WhatsApp llamado "${groupLabel}".`,
      `Alguien te etiquetó y pregunta: "${clean}"`,
      "",
      "Responde ÚNICAMENTE con la información proporcionada abajo (base de conocimiento del grupo e historial reciente).",
      "No uses conocimiento externo ni inventes datos. Si la información no alcanza para responder con seguridad, responde exactamente: NO_SE",
      "Formato: español, breve y claro (máximo unas 120 palabras). Si un dato viene del historial, puedes decir quién lo mencionó.",
      "",
      "--- BASE DE CONOCIMIENTO DEL GRUPO ---",
      knowledge || "(sin base de conocimiento cargada)",
      "",
      "--- HISTORIAL RECIENTE DEL GRUPO ---",
      historyText || "(sin historial reciente)",
    ].join("\n");

    let first;
    try {
      first = await this.generate({ prompt: groupPrompt, useSearch: false });
    } catch (error) {
      this.logger?.warn?.(`Respuestas al etiquetar: ${error.message}`);
      return { text: null, source: "error", error: error.message, citations: [] };
    }
    if (first.text && !isNotFound(first.text)) {
      return { text: first.text, source: "group", citations: [] };
    }

    if (options.useWeb === false) {
      return { text: this.notFoundText(), source: "none", citations: [] };
    }

    const webPrompt = [
      `Alguien etiquetó a un asistente en un grupo de WhatsApp llamado "${groupLabel}" y pregunta: "${clean}"`,
      "La información interna del grupo no alcanzó para responder.",
      "Busca en internet información actual y relevante para el área o tema del grupo y para la pregunta, y responde en español, breve y claro (máximo unas 150 palabras).",
      "No inventes: si tras buscar no hay una respuesta fiable, responde exactamente: NO_SE",
    ].join("\n");

    let second;
    try {
      second = await this.generate({ prompt: webPrompt, useSearch: true });
    } catch (error) {
      this.logger?.warn?.(`Respuestas al etiquetar (web): ${error.message}`);
      return { text: this.notFoundText(), source: "none", citations: [] };
    }
    if (!second.text || isNotFound(second.text)) {
      return { text: this.notFoundText(), source: "none", citations: [] };
    }

    let text = second.text;
    if (options.citeSources !== false && second.citations.length) {
      const sources = second.citations
        .map((citation, index) => `${index + 1}. ${citation.title} — ${citation.uri}`)
        .join("\n");
      text = `${text}\n\nFuentes:\n${sources}`;
    }
    return { text, source: "web", citations: second.citations };
  }

  /**
   * Diagnóstico para el botón «Probar el módulo»: verifica interruptor,
   * clave, modelo y conexión con Gemini, y responde una pregunta de ejemplo
   * usando la primera base de conocimiento configurada (si hay).
   */
  async test() {
    const model =
      String(this.config?.resguardos?.googleModel || "").trim() || "gemini-3.5-flash-lite";
    const base = {
      enabled: this.isEnabled(),
      hasKey: Boolean(this.apiKey()),
      model,
    };
    if (!base.enabled) {
      return { ...base, ok: false, error: "El módulo está apagado. Actívalo y pulsa Guardar IA." };
    }
    if (!base.hasKey) {
      return {
        ...base,
        ok: false,
        error: "Falta la API key de Google. Pégala en la pestaña Resguardos (IA de Google) y guarda.",
      };
    }

    let ping;
    try {
      ping = await this.generate({ prompt: "Responde solo la palabra: OK", useSearch: false });
    } catch (error) {
      return { ...base, ok: false, error: error.message };
    }
    if (!ping.text) {
      return { ...base, ok: false, error: "Gemini respondió vacío. Revisa el modelo configurado." };
    }

    const sample = (Array.isArray(this.config?.groupKnowledge) ? this.config.groupKnowledge : [])[0];
    const out = await this.answer({
      jid: sample?.jid || "test@g.us",
      question: "¿Qué placa está autorizada y en qué horario?",
      history: [
        {
          text: "La placa autorizada es BM8714, con horario de 8 a 22.",
          sender: "Prueba",
          fromMe: false,
          timestamp: Date.now() / 1000,
        },
      ],
      groupName: sample?.label || "Grupo de prueba",
      knowledgeOverride: sample?.text || "",
    });
    if (!out?.text) {
      return { ...base, ok: false, error: out?.error || "Sin respuesta. Revisa el registro (Log)." };
    }
    return { ...base, ok: true, ping: ping.text.slice(0, 40), source: out.source, text: out.text };
  }
}
