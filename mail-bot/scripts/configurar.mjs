/**
 * Crea data/config.json preguntando los datos por pantalla.
 *
 * Uso:
 *   node scripts/configurar.mjs
 */
import { mkdir, writeFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { CONFIG_PATH, DATA_DIR } from "../src/config.js";

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ask(rl, question, { required = true, validate } = {}) {
  for (;;) {
    const answer = (await rl.question(question)).trim();
    if (!answer && !required) return "";
    if (!answer) {
      console.log("  Este dato es obligatorio.\n");
      continue;
    }
    if (validate && !validate(answer)) {
      console.log("  El formato no parece correcto. Vuelve a intentarlo.\n");
      continue;
    }
    return answer;
  }
}

async function main() {
  const rl = createInterface({ input: stdin, output: stdout });

  console.log("Configuración del bot de correo\n");
  console.log("Estos dos datos están en entra.microsoft.com → Aplicaciones →");
  console.log("Registros de aplicaciones → tu app → Información general.\n");

  const tenantId = await ask(rl, "Id. de directorio (inquilino):  ", {
    validate: (value) => GUID.test(value),
  });
  const clientId = await ask(rl, "Id. de aplicación (cliente):    ", {
    validate: (value) => GUID.test(value),
  });

  console.log("\nBuzón que se va a vigilar:");
  console.log("  - Tu propio correo: pulsa Intro sin escribir nada.");
  console.log("  - Buzón compartido: escribe su dirección (ej. resguardos@dinet.com).");
  const mailbox = await ask(rl, "Dirección del buzón:            ", {
    required: false,
    validate: (value) => value.includes("@"),
  });

  const poll = await ask(rl, "\nRevisar el correo cada cuántos segundos [90]: ", {
    required: false,
    validate: (value) => Number(value) >= 30,
  });

  const config = {
    tenantId,
    clientId,
    mailbox,
    pollSeconds: Number(poll) || 90,
  };

  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");

  console.log("\nGuardado en data/config.json");
  console.log("Buzón:  " + (mailbox || "(tu propio correo)"));
  console.log("Revisión cada: " + config.pollSeconds + " s");
  console.log("\nSiguiente paso:  node scripts/login.mjs");
  rl.close();
}

main().catch((error) => {
  console.error("ERROR:", error.message);
  process.exit(1);
});
