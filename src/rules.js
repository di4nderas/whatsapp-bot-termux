/**
 * Motor de reglas deterministas. Se evalúan antes que la IA para responder
 * rápido, gratis y sin alucinaciones a lo predecible.
 */

function normalize(text) {
  return String(text ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function matches(rule, text) {
  const normalized = normalize(text);

  switch (rule.match) {
    case "any":
      return true;
    case "equals":
      return normalized === normalize(rule.pattern);
    case "startsWith":
      return normalized.startsWith(normalize(rule.pattern));
    case "regex":
      try {
        return new RegExp(rule.pattern, "iu").test(text);
      } catch {
        return false;
      }
    case "contains":
    default:
      return normalized.includes(normalize(rule.pattern));
  }
}

/**
 * Devuelve la primera regla activa que coincide, respetando prioridad (menor
 * número primero) y, a igualdad, el orden en que aparecen.
 */
export function evaluateRules(rules, text) {
  if (!Array.isArray(rules) || !text) return null;
  const ordered = rules
    .map((rule, index) => ({ rule, index }))
    .filter(({ rule }) => rule?.enabled && rule.response)
    .sort((a, b) => (a.rule.priority ?? 100) - (b.rule.priority ?? 100) || a.index - b.index);

  for (const { rule } of ordered) {
    if (matches(rule, text)) return rule;
  }
  return null;
}

export function applyTemplate(template, context) {
  const now = new Date();
  const values = {
    nombre: context?.name || "",
    hora: now.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" }),
    fecha: now.toLocaleDateString("es-ES"),
    texto: context?.text || "",
  };

  return String(template ?? "").replace(/\{\{\s*(\w+)\s*\}\}/g, (match, key) => {
    return Object.prototype.hasOwnProperty.call(values, key) ? values[key] : match;
  });
}
