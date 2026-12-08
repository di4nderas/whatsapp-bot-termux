/**
 * Lectura de correos con Microsoft Graph (solo lectura).
 */
import { mailboxBase } from "./config.js";

const CAMPOS = [
  "id",
  "conversationId",
  "subject",
  "from",
  "receivedDateTime",
  "hasAttachments",
  "bodyPreview",
  "body",
];

const ADJUNTOS = "attachments($select=id,name,contentType,size)";

/** Correos recibidos desde una fecha. */
export async function listarCorreos(auth, config, { since, top = 25 } = {}) {
  const params = new URLSearchParams({
    $top: String(top),
    $select: CAMPOS.join(","),
    $orderby: "receivedDateTime desc",
    $expand: ADJUNTOS,
  });
  if (since) {
    params.set("$filter", `receivedDateTime ge ${new Date(since).toISOString()}`);
  }

  const respuesta = await auth.graph(
    `${mailboxBase(config.mailbox)}/mailFolders/inbox/messages?${params}`,
  );
  if (!respuesta.ok) {
    const detalle = await respuesta.text().catch(() => "");
    throw new Error(`No se pudo leer la bandeja (${respuesta.status}). ${detalle.slice(0, 300)}`);
  }

  const datos = await respuesta.json();
  return datos.value || [];
}

/** Texto plano del cuerpo, venga en HTML o en texto. */
export function cuerpoTexto(mensaje) {
  const contenido = mensaje.body?.content || "";
  if ((mensaje.body?.contentType || "").toLowerCase() === "html") {
    return contenido
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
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
  return contenido.replace(/\s+/g, " ").trim();
}

export function remitente(mensaje) {
  const direccion = mensaje.from?.emailAddress || {};
  return {
    nombre: direccion.name || "",
    email: direccion.address || "",
  };
}

/** Descarga un adjunto como Buffer (para Excel, PDF, imágenes…). */
export async function descargarAdjunto(auth, config, mensajeId, adjuntoId) {
  const respuesta = await auth.graph(
    `${mailboxBase(config.mailbox)}/messages/${encodeURIComponent(mensajeId)}` +
      `/attachments/${encodeURIComponent(adjuntoId)}/$value`,
  );
  if (!respuesta.ok) {
    const detalle = await respuesta.text().catch(() => "");
    throw new Error(`No se pudo descargar el adjunto (${respuesta.status}). ${detalle.slice(0, 200)}`);
  }
  return Buffer.from(await respuesta.arrayBuffer());
}
