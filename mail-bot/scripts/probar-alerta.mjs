/**
 * Prueba la alerta: notificación + sonido + vibración.
 *
 * Uso:
 *   node scripts/probar-alerta.mjs
 */
import { loadConfig } from "../src/config.js";
import { alertar, hayTermuxApi, sonidoPorDefecto } from "../src/alert.js";

async function main() {
  if (!hayTermuxApi()) {
    console.error("Termux:API no está disponible.");
    console.error("");
    console.error("Instálalo así:");
    console.error("  pkg install termux-api");
    console.error("Y desde F-Droid instala la app Termux:API.");
    process.exit(1);
  }

  const config = await loadConfig();
  const sonido = config.soundFile || sonidoPorDefecto();

  console.log("Sonido:", sonido);
  console.log("Lanzando alerta de prueba durante unos segundos...");
  console.log("Pulsa el botón 'Silenciar' de la notificación para pararla.");

  await alertar({
    titulo: "Prueba de alerta",
    cuerpo: "Si ves y oyes esto, las alertas del bot de correo funcionan.",
    sonido,
    repeticiones: 3,
  });

  console.log("Prueba terminada.");
}

main().catch((error) => {
  console.error("ERROR:", error.message);
  process.exit(1);
});
