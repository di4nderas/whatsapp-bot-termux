/**
 * Revisa los últimos correos y enseña qué haría el bot, sin sonar nada.
 *
 * Uso:
 *   node scripts/revisar.mjs             → últimos 10
 *   node scripts/revisar.mjs 30          → últimos 30
 *   node scripts/revisar.mjs 30 --sonar  → además lanza la alerta real
 */
import { DATA_DIR, loadConfig } from "../src/config.js";
import { MsAuth } from "../src/ms-auth.js";
import { listarCorreos, descargarAdjunto } from "../src/graph-mail.js";
import { detectar, notasDelCuerpo, fechasDelCuerpo } from "../src/detector.js";
import { resumirLibro, textoResumen } from "../src/xlsx-summary.js";

const argumentos = process.argv.slice(2);
const sonar = argumentos.includes("--sonar");
const limite = Math.min(50, Math.max(1, Number(argumentos.find((a) => /^\d+$/.test(a))) || 10));

async function leerResumen(auth, config, correo, deteccion) {
  if (deteccion.tabla) return deteccion.tabla;
  if (!deteccion.excel) return null;
  try {
    const contenido = await descargarAdjunto(auth, config, correo.id, deteccion.excel.id);
    return resumirLibro(contenido);
  } catch (error) {
    console.log(`        No se pudo leer el Excel: ${error.message}`);
    return null;
  }
}

async function main() {
  const config = await loadConfig();
  const auth = new MsAuth({
    tenantId: config.tenantId,
    clientId: config.clientId,
    scopes: config.scopes,
    dataDir: DATA_DIR,
  });

  const correos = await listarCorreos(auth, config, { top: limite });
  console.log(`Revisando ${correos.length} correo(s) de ${config.mailbox || "tu buzón"}\n`);

  let alertas = 0;

  for (const correo of correos.slice().reverse()) {
    const deteccion = detectar(correo);
    const marca = deteccion.esResguardo ? "ALERTA " : "ignorar";
    console.log(`${marca} [${deteccion.puntos} pts] ${correo.subject}`);
    if (!deteccion.esResguardo) continue;

    alertas += 1;
    console.log(`        De: ${deteccion.autor.nombre} <${deteccion.autor.email}>`);
    console.log(`        Motivos: ${deteccion.motivos.join("; ") || "-"}`);

    const fechas = fechasDelCuerpo(deteccion.cuerpo);
    if (fechas.length) console.log(`        Fechas: ${fechas.join(" · ")}`);

    const resumen = await leerResumen(auth, config, correo, deteccion);
    if (resumen) {
      console.log(`        Datos: ${resumen.origen} · ${resumen.filas} fila(s)`);
      for (const linea of textoResumen(resumen).split("\n")) {
        if (linea.trim()) console.log(`        ${linea}`);
      }
    }

    for (const nota of notasDelCuerpo(deteccion.cuerpo)) console.log(`        Nota: ${nota}`);

    if (sonar) {
      const { alertar, sonidoPorDefecto } = await import("../src/alert.js");
      await alertar({
        titulo: `Resguardo: ${correo.subject.replace(/^re:\s*/i, "").slice(0, 80)}`,
        cuerpo: textoResumen(resumen) || "Nuevo correo de resguardo.",
        sonido: config.soundFile || sonidoPorDefecto(),
        repeticiones: config.loops,
      });
    }

    console.log("");
  }

  console.log(`Total: ${alertas} alerta(s) de ${correos.length} correo(s).`);
}

main().catch((error) => {
  console.error("");
  console.error("ERROR:", error.message);
  console.error("");
  if (/sesión|session|login/i.test(error.message)) {
    console.error("Ejecuta primero:  node scripts/login.mjs");
  } else if (/Faltan datos/i.test(error.message)) {
    console.error("Ejecuta primero:  node scripts/configurar.mjs");
  }
  process.exit(1);
});
