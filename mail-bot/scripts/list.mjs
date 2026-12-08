/**
 * Lista los últimos correos de la bandeja de entrada (solo lectura).
 *
 * Uso:
 *   node scripts/list.mjs              → últimos 10
 *   node scripts/list.mjs 25           → últimos 25
 */
import { loadConfig, DATA_DIR, mailboxBase } from "../src/config.js";
import { MsAuth } from "../src/ms-auth.js";

const LIMIT = Math.min(50, Math.max(1, Number(process.argv[2]) || 10));

async function main() {
  const config = await loadConfig();
  const auth = new MsAuth({
    tenantId: config.tenantId,
    clientId: config.clientId,
    scopes: config.scopes,
    dataDir: DATA_DIR,
  });

  const base = mailboxBase(config.mailbox);
  const params = new URLSearchParams({
    $top: String(LIMIT),
    $select: "id,subject,from,receivedDateTime,hasAttachments,isRead,bodyPreview",
    $orderby: "receivedDateTime desc",
  });

  const response = await auth.graph(`${base}/mailFolders/inbox/messages?${params}`);
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`Graph respondió ${response.status}. ${detail.slice(0, 400)}`);
  }

  const { value = [] } = await response.json();
  if (value.length === 0) {
    console.log("La bandeja de entrada está vacía.");
    return;
  }

  console.log(`Últimos ${value.length} correos de ${config.mailbox || "tu buzón"}:\n`);

  value.forEach((message, index) => {
    const from = message.from?.emailAddress?.address || "(desconocido)";
    const name = message.from?.emailAddress?.name || "";
    const date = new Date(message.receivedDateTime).toLocaleString("es-ES");
    const flags = [
      message.isRead ? "" : "NUEVO",
      message.hasAttachments ? "ADJUNTO" : "",
    ].filter(Boolean);

    console.log(`${String(index + 1).padStart(2)}. ${message.subject || "(sin asunto)"}`);
    console.log(`    De: ${name ? `${name} <${from}>` : from}`);
    console.log(`    Fecha: ${date}${flags.length ? `   [${flags.join(" · ")}]` : ""}`);
    if (message.bodyPreview) {
      console.log(`    ${message.bodyPreview.replace(/\s+/g, " ").slice(0, 140)}`);
    }
    console.log("");
  });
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
