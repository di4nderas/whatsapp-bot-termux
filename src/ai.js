/**
 * Cliente de IA local basado en Ollama.
 * Ollama expone su API en http://127.0.0.1:11434 y no necesita clave.
 */

export class AiClient {
  constructor({ config, logger }) {
    this.config = config;
    this.logger = logger;
  }

  setConfig(config) {
    this.config = config;
  }

  get options() {
    return this.config?.ai || {};
  }

  baseUrl() {
    return String(this.options.baseUrl || "http://127.0.0.1:11434").replace(/\/+$/, "");
  }

  async listModels({ timeoutMs = 4000 } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(`${this.baseUrl()}/api/tags`, {
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(`Ollama respondió ${response.status}`);
      }
      const data = await response.json();
      const models = (data.models || []).map((model) => ({
        name: model.name || model.model,
        size: model.size || 0,
        modifiedAt: model.modified_at || null,
        family: model.details?.family || null,
        parameters: model.details?.parameter_size || null,
      }));
      return { ok: true, models };
    } catch (error) {
      return {
        ok: false,
        models: [],
        error:
          error.name === "AbortError"
            ? "Ollama no respondió a tiempo"
            : error.message || "No se pudo conectar con Ollama",
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async chat({
    messages,
    model,
    temperature,
    maxTokens,
    contextTokens,
    timeoutMs,
    keepAlive,
    disableThinking,
  }) {
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      Number(timeoutMs) || Number(this.options.timeoutMs) || 45000,
    );

    const body = {
      model: model || this.options.model,
      messages,
      stream: false,
      keep_alive: keepAlive ?? this.options.keepAlive ?? "30m",
      options: {
        temperature:
          temperature === undefined
            ? Number(this.options.temperature ?? 0.6)
            : Number(temperature),
        num_predict:
          maxTokens === undefined
            ? Number(this.options.maxTokens ?? 220)
            : Number(maxTokens),
        num_ctx:
          contextTokens === undefined
            ? Number(this.options.contextTokens ?? 4096)
            : Number(contextTokens),
      },
    };

    if (disableThinking ?? this.options.disableThinking ?? true) {
      body.think = false;
    }

    try {
      const response = await fetch(`${this.baseUrl()}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const raw = await response.text();
      if (!response.ok) {
        let detail = raw;
        try {
          detail = JSON.parse(raw).error || raw;
        } catch {
          /* texto plano */
        }
        throw new Error(`Ollama respondió ${response.status}: ${String(detail).slice(0, 300)}`);
      }

      const data = JSON.parse(raw);
      const text = String(data.message?.content || "").trim();
      if (!text) {
        throw new Error("El modelo devolvió una respuesta vacía");
      }

      const evalCount = Number(data.eval_count || 0);
      const evalDuration = Number(data.eval_duration || 0);
      const promptCount = Number(data.prompt_eval_count || 0);
      const promptDuration = Number(data.prompt_eval_duration || 0);

      return {
        text,
        model: data.model || body.model,
        metrics: {
          evalCount,
          promptCount,
          totalMs: Math.round(Number(data.total_duration || 0) / 1e6),
          tokensPerSecond:
            evalDuration > 0 ? Math.round((evalCount / (evalDuration / 1e9)) * 10) / 10 : 0,
          promptTokensPerSecond:
            promptDuration > 0
              ? Math.round((promptCount / (promptDuration / 1e9)) * 10) / 10
              : 0,
        },
      };
    } catch (error) {
      if (error.name === "AbortError") {
        throw new Error("El modelo tardó demasiado en responder");
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async reply({ text, history = [], contactName = "" }) {
    const options = this.options;
    const model = options.model || "qwen3:8b";

    const messages = [];
    if (options.systemPrompt) {
      messages.push({ role: "system", content: String(options.systemPrompt).slice(0, 8000) });
    }

    const contextCount = Number(options.contextMessages ?? 8);
    const recent = history.slice(-Math.max(0, contextCount));
    for (const item of recent) {
      const content = String(item.text || "").slice(0, 1500).trim();
      if (!content) continue;
      messages.push({ role: item.fromMe ? "assistant" : "user", content });
    }

    const userText = String(text || "").slice(0, 4000).trim();
    messages.push({ role: "user", content: userText });

    this.logger?.debug?.(
      `Consultando IA (${model}) con ${messages.length} mensajes` +
        (contactName ? ` · ${contactName}` : ""),
    );

    return this.chat({ messages, model });
  }
}
