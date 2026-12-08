/**
 * Alertas en Android con Termux:API: notificación, sonido en bucle y vibración.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, MAIL_BOT_DIR } from "./config.js";

export const BANDERA_SILENCIO = path.join(DATA_DIR, "silenciar.flag");

export function hayTermuxApi() {
  const resultado = spawnSync("sh", ["-c", "command -v termux-notification"], {
    encoding: "utf8",
  });
  return resultado.status === 0 && Boolean(resultado.stdout.trim());
}

function ejecutar(comando, argumentos, { bloqueante = false } = {}) {
  const resultado = spawnSync(comando, argumentos, {
    encoding: "utf8",
    stdio: bloqueante ? "inherit" : "pipe",
  });
  if (resultado.error) throw resultado.error;
  if (resultado.status !== 0) {
    const salida = (resultado.stderr || resultado.stdout || "").trim();
    throw new Error(`${comando} falló: ${salida || `código ${resultado.status}`}`);
  }
}

function dormir(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function sonidoPorDefecto() {
  return path.join(MAIL_BOT_DIR, "sonidos", "alerta.mp3");
}

/**
 * Lanza la alerta completa. Devuelve true si pudo usar Termux:API.
 * Si no está instalado, solo escribe en el log y devuelve false.
 */
export async function alertar({ titulo, cuerpo, sonido, repeticiones = 10 } = {}) {
  if (!hayTermuxApi()) return false;

  await rm(BANDERA_SILENCIO, { force: true });

  const archivoSonido = sonido || sonidoPorDefecto();

  try {
    ejecutar("termux-notification", [
      "--id", "resguardo",
      "--title", titulo || "Correo de resguardo",
      "--content", cuerpo || "",
      "--priority", "max",
      "--vibrate", "500,300,500",
      ...(existsSync(archivoSonido) ? ["--sound"] : []),
      "--button1", "Silenciar",
      "--button1-action", `touch ${BANDERA_SILENCIO}`,
    ]);
  } catch (error) {
    console.error("No se pudo crear la notificación:", error.message);
  }

  if (!existsSync(archivoSonido)) return true;

  for (let vuelta = 0; vuelta < repeticiones; vuelta += 1) {
    if (existsSync(BANDERA_SILENCIO)) break;
    try {
      ejecutar("termux-media-player", ["play", archivoSonido]);
    } catch (error) {
      console.error("No se pudo reproducir el sonido:", error.message);
      break;
    }
    await dormir(4000);
    if (existsSync(BANDERA_SILENCIO)) break;
    try {
      ejecutar("termux-media-player", ["stop"]);
    } catch {
      /* si ya terminó, da igual */
    }
    await dormir(1200);
  }

  return true;
}

/** Crea la bandera para detener el sonido desde fuera. */
export async function silenciar() {
  await writeFile(BANDERA_SILENCIO, new Date().toISOString(), "utf8");
}
