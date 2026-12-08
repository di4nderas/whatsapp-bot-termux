/**
 * Vigilante del buzón: revisa cada X segundos y avisa solo de los correos
 * que piden resguardo.
 *
 * Uso:
 *   node scripts/monitor.mjs
 */
import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR, loadConfig } from "../src/config.js";
import { MsAuth } from "../src/ms-auth.js";
import {
  loadState,
  saveState,
  yaProcesado,
  marcarProcesado,
  debeAvisar,
  registrarAviso,
} from "../src/state.js";
import { listarCorreos, descargarAdjunto } from "../src/graph-mail.js";
import { detectar, notasDelCuerpo, fechasDelCuerpo } from "../src/detector.js";
import { resumirLibro, textoResumen } from "../src/xlsx-summary.js";
import { alertar, hayTermuxApi, sonidoPorDefecto } from "../src/alert.js";

const LOG = path.join(DATA_DIR, "monitor.log");
const MARGEN_INICIAL = 6 * 60 * 60 * 1000; // 6 horas hacia atrás la primera vez

function dormir(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function log(texto) {
  const linea = `[${new Date().toISOString()}] ${texto}`;
  console.log(linea);
  try {
    await mkdir(DATA_DIR, { recursive: true });
    await appendFile(LOG, linea + "\n", "utf8");
  } catch {
    /* el log no debe tumbar el vigilante */
  }
}

function fechaCorta(iso) {
  return new Date(iso).toLocaleString("es-ES");
}

async function main() {
  const config = await loadConfig();
  const auth = new MsAuth({
    tenantId: config.tenantId,
    clientId: config.clientId,
    scopes: config.scopes,
    dataDir: DATA_DIR,
  });

  const estado = await loadState();
  const sonido = config.soundFile || sonidoPorDefecto();

  await log("Vigilante iniciado.");
  await log(`Buzón: ${config.mailbox || "(el tuyo)"}`);
  await log(`Revisión cada ${config.pollSeconds} s.`);
  await log(`Sonido: ${sonido}`);

  if (!hayTermuxApi()) {
    await log("AVISO: Termux:API no está disponible. Los avisos irán solo al registro, sin sonido.");
  }
  if (!estado.lastCheck) await log("Primera ejecución: se revisan las últimas 6 horas.");

  for (;;) {
    const desde = estado.lastCheck
      ? new Date(estado.lastCheck)
      : new Date(Date.now() - MARGEN_INICIAL);

    try {
      const correos = await listarCorreos(auth, config, { since: desde, top: 25 });
      const nuevos = correos.filter((correo) => !yaProcesado(estado, correo.id));

      if (nuevos.length) {
        await log(`${nuevos.length} correo(s) nuevo(s) desde ${fechaCorta(desde.toISOString())}.`);
      }

      for (const correo of nuevos.reverse()) {
        const deteccion = detectar(correo);

        if (deteccion.esResguardo) {
          const hilo = correo.conversationId || correo.id;
          if (debeAvisar(estado, hilo, deteccion.huella)) {
            await log(`ALERTA: "${deteccion.asunto}" de ${deteccion.autor.email}`);
            await avisarCorreo(auth, config, correo, deteccion, sonido);
            registrarAviso(estado, hilo, deteccion.huella);
          } else {
            await log(`Mismo hilo ya avisado, se omite: "${deteccion.asunto}"`);
          }
        } else if (deteccion.puntos >= 2) {
          await log(`Ignorado (${deteccion.puntos} pts): "${correo.subject}"`);
        }

        marcarProcesado(estado, correo.id);
      }

      estado.lastCheck = new Date().toISOString();
      await saveState(estado);
    } catch (error) {
      await log(`ERROR: ${error.message}`);
    }

    await dormir(config.pollSeconds * 1000);
  }
}

async function avisarCorreo(auth, config, correo, deteccion, sonido) {
  const lineas = [];

  const fechas = fechasDelCuerpo(deteccion.cuerpo);
  if (fechas.length) lineas.push(`Fechas: ${fechas.join(" · ")}`);

  let resumen = deteccion.tabla;
  if (!resumen && deteccion.excel) {
    try {
      const contenido = await descargarAdjunto(auth, config, correo.id, deteccion.excel.id);
      resumen = resumirLibro(contenido);
      if (!resumen) await log("El Excel no tiene una tabla reconocible.");
    } catch (error) {
      await log(`No se pudo leer el Excel: ${error.message}`);
      lineas.push(`Adjunto: ${deteccion.excel.name}`);
    }
  }

  if (resumen) {
    const texto = textoResumen(resumen);
    if (texto) lineas.push(texto);
    await log(
      `Programación leída (${resumen.origen}): ${resumen.filas} fila(s), ${resumen.grupos.length} grupo(s).`,
    );
  }

  const notas = notasDelCuerpo(deteccion.cuerpo);
  if (notas.length) {
    lineas.push("");
    lineas.push("Del mensaje:");
    for (const nota of notas) lineas.push(`· ${nota}`);
  }

  const cuerpo = lineas.join("\n").trim() || "Nuevo correo de resguardo.";
  const titulo = `Resguardo: ${deteccion.asunto.replace(/^re:\s*/i, "").slice(0, 80)}`;

  const enviado = await alertar({
    titulo,
    cuerpo,
    sonido,
    repeticiones: config.loops,
  });

  await log(enviado ? "Alerta lanzada con sonido." : "Alerta solo en el registro.");
}

main().catch((error) => {
  console.error("ERROR:", error.message);
  process.exit(1);
});
