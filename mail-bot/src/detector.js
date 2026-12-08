/**
 * Decide si un correo es una solicitud de resguardo.
 *
 * La señal principal es la palabra "resguardo" (o "resguardos"), pero para
 * no avisar de un simple "gracias por el resguardo" se exige además algún
 * contenido real: Excel adjunto, tabla con la programación o una petición.
 */
import { cuerpoTexto, remitente } from "./graph-mail.js";
import { resumenDeTablas } from "./html-tabla.js";

const RE_RESGUARDO = /resguardos?/i;
const RE_SOLICITUD =
  /solicitud(?:es)?\s+de\s+resguardos?|asignar\s+resguardos?|solicitar\s+resguardos?|resguardos?\s*\/\s*s/i;
const RE_ACCION =
  /\b(asignar|alcancen|alcance|retiro|retiros|se\s+adjunta|adjunto|solicito|solicita|requerimiento|requiere|apoyo|programaci[oó]n)\b/i;
const EXT_EXCEL = /\.(xlsx|xlsm|xls)$/i;

export function detectar(mensaje) {
  const asunto = (mensaje.subject || "").trim();
  const html = mensaje.body?.content || "";
  const cuerpo = cuerpoTexto(mensaje);
  const adjuntos = mensaje.attachments || [];
  const excel = adjuntos.find((adjunto) => EXT_EXCEL.test(adjunto.name || ""));
  const autor = remitente(mensaje);

  const esHtml = (mensaje.body?.contentType || "").toLowerCase() === "html";
  const tabla = esHtml ? resumenDeTablas(html) : null;

  const motivos = [];
  let puntos = 0;

  if (RE_RESGUARDO.test(asunto)) {
    puntos += 3;
    motivos.push("asunto dice 'resguardo'");
  }

  if (RE_SOLICITUD.test(cuerpo)) {
    puntos += 3;
    motivos.push("pide resguardo/s");
  } else if (RE_RESGUARDO.test(cuerpo)) {
    puntos += 2;
    motivos.push("cuerpo menciona 'resguardo'");
  }

  if (RE_ACCION.test(cuerpo)) puntos += 1;

  if (excel) {
    puntos += 2;
    motivos.push(`Excel adjunto (${excel.name})`);
  } else if (tabla) {
    puntos += 2;
    motivos.push(`tabla en el correo (${tabla.filas} fila/s)`);
  }

  // Contenido real: sin esto no alertamos aunque salga la palabra.
  const tieneDatos = Boolean(excel || tabla || RE_SOLICITUD.test(cuerpo));

  const esAutomatico = /no[-_.]?reply|mailer-daemon|postmaster/i.test(autor.email);
  const esRespuestaPropia =
    /automatic reply|respuesta autom[aá]tica|fuera de la oficina|out of office/i.test(asunto);

  const esResguardo =
    !esAutomatico &&
    !esRespuestaPropia &&
    tieneDatos &&
    puntos >= 4 &&
    pideAlgo(asunto, cuerpo, puntos);

  return {
    esResguardo,
    puntos,
    motivos,
    excel,
    tabla,
    autor,
    asunto,
    cuerpo,
    huella: huellaMensaje(mensaje),
  };
}

/** Evita avisar de correos que solo repiten la palabra sin pedir nada. */
function pideAlgo(asunto, cuerpo, puntos) {
  if (RE_RESGUARDO.test(asunto)) return true;
  if (RE_SOLICITUD.test(cuerpo)) return true;
  return puntos >= 6;
}

/** Identifica el contenido, para no avisar dos veces del mismo envío. */
function huellaMensaje(mensaje) {
  const adjuntos = (mensaje.attachments || [])
    .map((adjunto) => `${adjunto.name}:${adjunto.size}`)
    .sort()
    .join("|");
  const texto = `${(mensaje.subject || "").trim().toLowerCase()}|${(mensaje.body?.content || "").length}|${adjuntos}`;
  return texto;
}

/** Resumen corto del cuerpo para el aviso (notas, cambios, fechas). */
export function notasDelCuerpo(cuerpo) {
  const lineas = cuerpo
    .split(/(?<=[.!?])\s+|\n+/)
    .map((linea) => linea.trim())
    .filter((linea) => linea.length > 12 && linea.length < 300);

  const interesantes = lineas.filter((linea) =>
    /nota|adicion|añad|cambio|nuevo|nueva|urgente|importante|tienda|origen|retir/i.test(linea),
  );

  return (interesantes.length ? interesantes : lineas).slice(0, 3);
}

/** Fechas y turnos escritos en el cuerpo. */
export function fechasDelCuerpo(cuerpo) {
  const resultados = [];
  const patron =
    /(lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo)?\s*(\d{1,2})[./](\d{1,2})[./](\d{2,4})/gi;
  let coincidencia;
  while ((coincidencia = patron.exec(cuerpo))) {
    const [, diaNombre, dia, mes, anio] = coincidencia;
    const etiqueta = `${dia.padStart(2, "0")}/${mes.padStart(2, "0")}/${anio}`;
    if (!resultados.includes(etiqueta)) {
      resultados.push(diaNombre ? `${etiqueta} (${diaNombre})` : etiqueta);
    }
  }
  return resultados.slice(0, 6);
}
