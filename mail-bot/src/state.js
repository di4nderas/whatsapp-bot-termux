/**
 * Estado del vigilante: última revisión, correos ya vistos y avisos lanzados.
 * Se guarda en data/state.json para no repetir alertas tras un reinicio.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "./config.js";

const STATE_PATH = path.join(DATA_DIR, "state.json");
const MAX_IDS = 800;
const MAX_AVISOS = 200;

function vacio() {
  return { lastCheck: null, processed: [], alerts: {} };
}

export async function loadState() {
  try {
    const raw = JSON.parse(await readFile(STATE_PATH, "utf8"));
    return {
      lastCheck: raw.lastCheck || null,
      processed: Array.isArray(raw.processed) ? raw.processed : [],
      alerts: raw.alerts && typeof raw.alerts === "object" ? raw.alerts : {},
    };
  } catch (error) {
    if (error.code === "ENOENT") return vacio();
    throw new Error(`No se pudo leer ${STATE_PATH}: ${error.message}`);
  }
}

export async function saveState(state) {
  await mkdir(DATA_DIR, { recursive: true });

  const avisos = Object.entries(state.alerts || {})
    .sort((a, b) => Number(b[1]?.at || 0) - Number(a[1]?.at || 0))
    .slice(0, MAX_AVISOS);

  const limpio = {
    lastCheck: state.lastCheck,
    processed: state.processed.slice(-MAX_IDS),
    alerts: Object.fromEntries(avisos),
  };

  await writeFile(STATE_PATH, JSON.stringify(limpio, null, 2), "utf8");
  state.processed = limpio.processed;
  state.alerts = limpio.alerts;
}

export function yaProcesado(state, id) {
  return state.processed.includes(id);
}

export function marcarProcesado(state, id) {
  if (!state.processed.includes(id)) state.processed.push(id);
}

/**
 * ¿Hay que avisar de este hilo? Devuelve false si ya avisamos del mismo
 * contenido hace poco (la misma solicitud reenviada varias veces).
 */
export function debeAvisar(state, conversacionId, huella, { minutos = 45 } = {}) {
  const previo = state.alerts[conversacionId];
  if (!previo) return true;
  if (previo.huella !== huella) return true;
  return Date.now() - Number(previo.at || 0) > minutos * 60 * 1000;
}

export function registrarAviso(state, conversacionId, huella) {
  state.alerts[conversacionId] = { huella, at: Date.now() };
}
