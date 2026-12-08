/**
 * Detiene la alerta sonora que esté sonando.
 *
 * Uso:
 *   node scripts/silenciar.mjs
 */
import { silenciar } from "../src/alert.js";

await silenciar();
console.log("Alerta silenciada.");
