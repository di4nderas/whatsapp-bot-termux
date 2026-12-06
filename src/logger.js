/**
 * Logger mínimo compatible con la interfaz ILogger de Baileys.
 * Guarda las últimas entradas en memoria para mostrarlas en la interfaz web.
 */

const LEVELS = { trace: 10, debug: 20, info: 30, warn: 40, error: 50, silent: 100 };
const DEFAULT_MAX_HISTORY = 250;

function formatArgs(args) {
  const parts = [];
  for (const arg of args) {
    if (arg instanceof Error) {
      parts.push(arg.stack || arg.message);
    } else if (typeof arg === "string") {
      parts.push(arg);
    } else if (arg && typeof arg === "object") {
      try {
        const json = JSON.stringify(arg);
        if (json && json !== "{}") parts.push(json);
      } catch {
        parts.push(String(arg));
      }
    } else if (arg !== undefined) {
      parts.push(String(arg));
    }
  }
  return parts.join(" ").trim();
}

export function createLogger({
  level = process.env.LOG_LEVEL || "info",
  history = [],
  maxHistory = DEFAULT_MAX_HISTORY,
  prefix = "",
  onLog = null,
} = {}) {
  const threshold = LEVELS[level] ?? LEVELS.info;

  const write = (lvl, args) => {
    if (LEVELS[lvl] < threshold) return;
    const message = formatArgs(args);
    if (!message) return;

    const entry = {
      time: new Date().toISOString(),
      level: lvl,
      message: prefix ? `[${prefix}] ${message}` : message,
    };

    history.push(entry);
    if (history.length > maxHistory) {
      history.splice(0, history.length - maxHistory);
    }

    const line = `${entry.time} ${lvl.toUpperCase().padEnd(5)} ${entry.message}`;
    if (lvl === "error") console.error(line);
    else if (lvl === "warn") console.warn(line);
    else console.log(line);

    if (onLog) {
      try {
        onLog(entry);
      } catch {
        /* el logger nunca debe romper la app */
      }
    }
  };

  return {
    level,
    history,
    trace: (...args) => write("trace", args),
    debug: (...args) => write("debug", args),
    info: (...args) => write("info", args),
    warn: (...args) => write("warn", args),
    error: (...args) => write("error", args),
    child(bindings) {
      const name =
        typeof bindings === "string"
          ? bindings
          : bindings?.name || bindings?.module || bindings?.class || "";
      return createLogger({
        level,
        history,
        maxHistory,
        prefix: [prefix, name].filter(Boolean).join(":"),
        onLog,
      });
    },
  };
}
