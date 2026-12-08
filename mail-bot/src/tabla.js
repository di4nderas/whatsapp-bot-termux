/**
 * Convierte filas de una tabla (Excel o HTML) en un resumen de resguardo.
 *
 * Se usa igual para el .xlsx adjunto y para las tablas que vienen dentro
 * del cuerpo del correo. Busca la fila de cabecera y agrupa por fecha/turno.
 */

const COLUMNAS = [
  { clave: "fecha", patron: /fecha/i },
  { clave: "dia", patron: /^d[ií]a$/i },
  { clave: "hora", patron: /^hora/i },
  { clave: "turno", patron: /turno/i },
  { clave: "tipo", patron: /tipo\s+de\s+dispositivo|dispositivo|programaci/i },
  { clave: "punto", patron: /punto\s+de\s+salida/i },
  { clave: "destino", patron: /destino/i },
  { clave: "direccion", patron: /direcci/i },
  { clave: "cuenta", patron: /^cuentas?$/i },
  { clave: "transportista", patron: /transportista/i },
  { clave: "cliente", patron: /cliente/i },
  { clave: "distrito", patron: /distrito/i },
  { clave: "placa", patron: /placa/i },
  { clave: "conductor", patron: /conductor/i },
  { clave: "telefono", patron: /tel[eé]fono/i },
  { clave: "observaciones", patron: /observaci/i },
  { clave: "cita", patron: /cita/i },
];

const CLAVES_BASE = ["fecha", "conductor", "destino", "cliente"];
const PALABRAS_CABECERA = ["fecha", "conductor", "destino", "cliente", "turno", "hora", "placa"];

/** Devuelve la posición de la fila de cabecera, o -1. */
export function buscarCabecera(filas) {
  const limite = Math.min(filas.length, 20);
  let mejor = -1;
  let mejorAciertos = 0;

  for (let i = 0; i < limite; i += 1) {
    const texto = (filas[i] || []).map((celda) => String(celda)).join(" | ").toLowerCase();
    if (!texto) continue;
    let aciertos = 0;
    for (const palabra of PALABRAS_CABECERA) {
      if (texto.includes(palabra)) aciertos += 1;
    }
    if (aciertos > mejorAciertos) {
      mejorAciertos = aciertos;
      mejor = i;
    }
  }

  return mejorAciertos >= 3 ? mejor : -1;
}

export function mapearCabecera(filaCabecera) {
  const cabecera = (filaCabecera || []).map((celda) => valorTexto(celda));
  const mapa = {};
  for (const columna of COLUMNAS) {
    const posicion = cabecera.findIndex((texto) => columna.patron.test(texto));
    if (posicion >= 0 && mapa[columna.clave] === undefined) mapa[columna.clave] = posicion;
  }
  return mapa;
}

export function valorTexto(celda) {
  if (celda === null || celda === undefined) return "";
  if (celda instanceof Date) {
    const dos = (numero) => String(numero).padStart(2, "0");
    if (celda.getFullYear() < 1901) {
      // Solo hora (Excel guarda las horas como fecha base 1899)
      return `${dos(celda.getHours())}:${dos(celda.getMinutes())}`;
    }
    return `${dos(celda.getDate())}/${dos(celda.getMonth() + 1)}/${celda.getFullYear()}`;
  }
  return String(celda).replace(/\s+/g, " ").trim();
}

/**
 * @param {Array<Array>} filas  filas completas de la tabla
 * @param {string} origen       nombre de la hoja o "tabla del correo"
 */
export function construirResumen(filas, origen = "") {
  if (!Array.isArray(filas) || filas.length === 0) return null;

  const indiceCabecera = buscarCabecera(filas);
  if (indiceCabecera < 0) return null;

  const mapa = mapearCabecera(filas[indiceCabecera]);
  if (mapa.fecha === undefined && mapa.destino === undefined && mapa.cliente === undefined) {
    return null;
  }

  const registros = [];
  for (const fila of filas.slice(indiceCabecera + 1)) {
    if (!Array.isArray(fila)) continue;
    const registro = {};
    let conDatos = false;
    for (const [clave, posicion] of Object.entries(mapa)) {
      const valor = valorTexto(fila[posicion]);
      registro[clave] = valor;
      if (valor) conDatos = true;
    }
    if (!conDatos) continue;
    if (!registro.fecha && !registro.destino && !registro.cliente) continue;
    registros.push(registro);
  }

  if (registros.length === 0) return null;

  return {
    origen,
    filas: registros.length,
    grupos: agrupar(registros),
    notas: observacionesDestacadas(registros),
    destinos: [...new Set(registros.map((r) => r.destino || r.cliente).filter(Boolean))],
    conductores: [...new Set(registros.map((r) => r.conductor).filter(Boolean))],
  };
}

function agrupar(registros) {
  const mapa = new Map();
  for (const registro of registros) {
    const cuando = registro.fecha || "sin fecha";
    const turno = (registro.turno || registro.hora || "").toUpperCase();
    const clave = turno ? `${cuando} · ${turno}` : cuando;
    if (!mapa.has(clave)) mapa.set(clave, { clave, total: 0, destinos: new Set() });
    const grupo = mapa.get(clave);
    grupo.total += 1;
    const destino = registro.destino || registro.cliente || registro.distrito;
    if (destino) grupo.destinos.add(destino);
  }
  return [...mapa.values()].map((grupo) => ({
    titulo: grupo.clave,
    total: grupo.total,
    destinos: [...grupo.destinos].slice(0, 8),
  }));
}

function observacionesDestacadas(registros) {
  const vistos = new Set();
  const notas = [];
  for (const registro of registros) {
    const texto = registro.observaciones || "";
    if (texto.length < 3) continue;
    if (!/nuev|adicion|añad|cambi|urgent|origen|especial|retir/i.test(texto)) continue;
    const limpio = texto.slice(0, 120);
    if (vistos.has(limpio)) continue;
    vistos.add(limpio);
    notas.push(limpio);
  }
  return notas.slice(0, 5);
}

/** Texto final que se enseña en la alerta. */
export function textoResumen(resumen) {
  if (!resumen) return "";
  const partes = [];
  for (const grupo of resumen.grupos.slice(0, 5)) {
    const destinos = grupo.destinos.length ? ` → ${grupo.destinos.join(", ")}` : "";
    partes.push(`• ${grupo.titulo || grupo.clave}: ${grupo.total} unidad(es)${destinos}`);
  }
  if (resumen.grupos.length > 5) {
    partes.push(`• …y ${resumen.grupos.length - 5} grupo(s) más`);
  }
  if (resumen.notas.length) {
    partes.push("");
    partes.push("Cambios:");
    for (const nota of resumen.notas) partes.push(`⚠ ${nota}`);
  }
  return partes.join("\n");
}
