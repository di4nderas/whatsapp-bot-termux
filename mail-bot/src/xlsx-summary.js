/**
 * Lee el Excel adjunto y devuelve el mismo tipo de resumen que las tablas HTML.
 */
import * as XLSX from "xlsx";
import { construirResumen } from "./tabla.js";

export { textoResumen } from "./tabla.js";

export function resumirLibro(buffer) {
  const libro = XLSX.read(buffer, { type: "buffer", cellDates: true });
  const nombres = libro.SheetNames || [];

  // Primero la hoja que se llame "resguardo"; luego el resto.
  const ordenadas = nombres
    .slice()
    .sort((a, b) => Number(/resguardo/i.test(b)) - Number(/resguardo/i.test(a)));

  for (const nombre of ordenadas) {
    const hoja = libro.Sheets[nombre];
    let filas;
    try {
      filas = XLSX.utils.sheet_to_json(hoja, {
        header: 1,
        defval: "",
        raw: true,
        blankrows: false,
      });
    } catch {
      continue;
    }

    const resumen = construirResumen(filas, nombre);
    if (resumen) return resumen;
  }

  return null;
}
