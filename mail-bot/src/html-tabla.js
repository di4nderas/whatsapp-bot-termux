/**
 * Extrae y resume las tablas que vienen dentro del cuerpo HTML del correo.
 *
 * Algunos correos (p. ej. "SOLICITUD DE RESGUARDO KAHAN") no traen Excel:
 * la programación está pegada como tabla en el propio mensaje.
 */
import { construirResumen } from "./tabla.js";

const RE_TABLA = /<table[\s\S]*?<\/table>/gi;
const RE_FILA = /<tr[\s\S]*?<\/tr>/gi;
const RE_CELDA = /<(td|th)\b[^>]*>([\s\S]*?)<\/\1>/gi;

export function tablasDelCuerpo(html) {
  if (!html || !/<table/i.test(html)) return [];

  const tablas = [];
  for (const bloque of html.match(RE_TABLA) || []) {
    const filas = [];
    for (const filaHtml of bloque.match(RE_FILA) || []) {
      const celdas = [];
      let celda;
      RE_CELDA.lastIndex = 0;
      while ((celda = RE_CELDA.exec(filaHtml))) {
        celdas.push(limpiarHtml(celda[2]));
      }
      if (celdas.some((texto) => texto.length > 0)) filas.push(celdas);
    }
    if (filas.length >= 2) tablas.push(filas);
  }
  return tablas;
}

/** La mejor tabla del correo, ya resumida, o null. */
export function resumenDeTablas(html) {
  let mejor = null;

  for (const filas of tablasDelCuerpo(html)) {
    const resumen = construirResumen(filas, "tabla del correo");
    if (!resumen) continue;
    if (!mejor || resumen.filas > mejor.filas) mejor = resumen;
  }

  return mejor;
}

function limpiarHtml(texto) {
  return String(texto)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
}
