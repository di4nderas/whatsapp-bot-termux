/**
 * Envío de prueba a ti mismo. Sirve para comprobar que el permiso de envío funciona.
 *
 * Uso:
 *   node scripts/send-test.mjs --confirmar
 *
 * Sin --confirmar no envía nada: solo muestra lo que haría.
 */
import { loadConfig, DATA_DIR, mailboxBase } from "../src/config.js";
import { MsAuth } from "../src/ms-auth.js";

const confirmed = process.argv.includes("--confirmar");

async function main() {
  const config = await loadConfig();
  const auth = new MsAuth({
    tenantId: config.tenantId,
    clientId: config.clientId,
    scopes: config.scopes,
    dataDir: DATA_DIR,
  });

  const base = mailboxBase(config.mailbox);

  // Destinatario: el propio buzón. Si es compartido, se pregunta a Graph quién eres.
  let to = config.mailbox;
  if (!to) {
    const me = await auth.graph("/me?$select=mail,userPrincipalName");
    if (!me.ok) {
      const detail = await me.text().catch(() => "");
      throw new Error(`Graph respondió ${me.status}. ${detail.slice(0, 300)}`);
    }
    const profile = await me.json();
    to = profile.mail || profile.userPrincipalName;
  }

  if (!to) throw new Error("No se pudo averiguar la dirección de destino.");

  const message = {
    subject: "Prueba del bot de correo",
    body: {
      contentType: "Text",
      content:
        "Este es un correo de prueba enviado por el bot.\n\n" +
        "Si lo recibes, el permiso de envío (Mail.Send) funciona correctamente.\n\n" +
        "Puedes ignorarlo y borrarlo.",
    },
    toRecipients: [{ emailAddress: { address: to } }],
  };

  console.log("De:      " + (config.mailbox || "(tu cuenta)"));
  console.log("Para:    " + to);
  console.log("Asunto:  " + message.subject);
  console.log("");

  if (!confirmed) {
    console.log("Modo simulación: no se ha enviado nada.");
    console.log("Para enviarlo de verdad añade --confirmar:");
    console.log("  node scripts/send-test.mjs --confirmar");
    return;
  }

  const response = await auth.graph(`${base}/sendMail`, {
    method: "POST",
    body: JSON.stringify({ message, saveToSentItems: true }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`No se pudo enviar (${response.status}). ${detail.slice(0, 400)}`);
  }

  console.log("Enviado. Revisa tu bandeja de entrada en unos segundos.");
}

main().catch((error) => {
  console.error("");
  console.error("ERROR:", error.message);
  process.exit(1);
});
