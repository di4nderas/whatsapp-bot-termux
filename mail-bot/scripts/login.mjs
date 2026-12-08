/**
 * Inicio de sesión con Microsoft 365 (código de dispositivo).
 *
 * Uso:
 *   node scripts/login.mjs
 *
 * Te mostrará un código y una web. Escribe el código en la web una sola vez.
 * El token queda guardado en data/tokens.json y el bot ya no vuelve a pedirlo.
 */
import { loadConfig, DATA_DIR } from "../src/config.js";
import { MsAuth } from "../src/ms-auth.js";

async function main() {
  const config = await loadConfig();
  const auth = new MsAuth({
    tenantId: config.tenantId,
    clientId: config.clientId,
    scopes: config.scopes,
    dataDir: DATA_DIR,
  });

  console.log("Cuenta de correo:", config.mailbox || "(la de tu propio usuario)");
  console.log("Permisos pedidos:", config.scopes);
  console.log("");

  await auth.login({
    onCode(device) {
      console.log("=".repeat(60));
      console.log("  Abre esta web en el móvil o en un ordenador:");
      console.log("  " + device.verification_uri);
      console.log("");
      console.log("  Escribe este código:");
      console.log("  " + device.user_code);
      console.log("=".repeat(60));
      console.log("");
      console.log("Esperando a que lo confirmes... (caduca en unos 15 minutos)");
    },
  });

  console.log("");
  console.log("Login correcto. Sesión guardada en data/tokens.json");
  console.log("Ahora prueba la lectura con:  node scripts/list.mjs");
}

main().catch((error) => {
  console.error("");
  console.error("ERROR:", error.message);
  process.exit(1);
});
