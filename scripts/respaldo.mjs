// Fuente de respaldo: «Gasolina hoy» (preciosgasolina.es).
// Solo se usa cuando la API del Ministerio está caída. Publica, dos veces al día (hacia las 8:00 y
// las 20:00), un CSV con todas las gasolineras de España y los precios que cada una ha comunicado
// al Ministerio. Licencia CC BY 4.0: hay que citarles, con enlace y fecha de los datos.
// https://preciosgasolina.es/datos/

import { PROVINCIAS, nombreRotulo } from '../docs/transform.mjs';

export const RESPALDO_URL = 'https://preciosgasolina.es/datos/gasolineras-hoy.csv';
export const RESPALDO_WEB = 'https://preciosgasolina.es/datos/';
export const RESPALDO_NOMBRE = 'Gasolina hoy (preciosgasolina.es)';
export const RESPALDO_ATRIBUCION =
  'Fuente: Gasolina hoy (preciosgasolina.es), con datos del Ministerio para la Transición Ecológica y el Reto Demográfico (Geoportal de Gasolineras).';

// Columna del CSV -> clave de combustible de la app (ver FUELS en transform.mjs).
// El CSV no trae la Gasolina 95 Premium (g95p).
export const COLUMNAS = {
  gasolina_95_eur_l: 'g95',
  gasolina_98_eur_l: 'g98',
  gasolina_95_e10_eur_l: 'e10',
  gasoleo_a_eur_l: 'gA',
  gasoleo_premium_eur_l: 'gP',
  gasoleo_b_eur_l: 'gB',
  hvo_eur_l: 'hvo',
  glp_eur_l: 'glp',
  gnc_eur_kg: 'gnc',
  adblue_eur_l: 'adb',
};

/** Separa una línea CSV con comas y comillas dobles ("a, b" y "" para una comilla). */
export function splitCsvLine(line) {
  const out = [];
  let cur = '', q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ',') { out.push(cur); cur = ''; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

const num = (s) => {
  const n = parseFloat(s);
  return Number.isFinite(n) && n > 0 ? n : null;
};

const capitaliza = (s) => String(s || '').trim().replace(/^\p{L}/u, (c) => c.toUpperCase());

/**
 * Convierte el CSV al formato de la app, solo con las gasolineras de Cataluña.
 * `previas` (Map id -> estación de la última copia) sirve para conservar los datos que el CSV no trae
 * o trae de otra forma (localidad, código postal, horario, nombre y dirección tal como los da el
 * Ministerio), de modo que la web se vea igual: del respaldo solo se cogen los precios.
 * Devuelve { fechaDatos, estaciones } o lanza un error si el CSV no tiene la forma esperada.
 */
export function parseRespaldo(text, previas = new Map(), { minEstaciones = 500 } = {}) {
  const lines = String(text || '').split(/\r?\n/);
  let fechaDatos = null;
  let header = null;
  const estaciones = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    if (line.startsWith('#')) {
      const m = /Actualizado:\s*(\S+)/.exec(line);
      if (m && !Number.isNaN(new Date(m[1]).getTime())) fechaDatos = new Date(m[1]).toISOString();
      continue;
    }
    const cols = splitCsvLine(line);
    if (!header) { header = cols; continue; }
    const row = Object.fromEntries(header.map((h, i) => [h, cols[i] ?? '']));
    const pr = row.codigo_ine_provincia;
    if (!(pr in PROVINCIAS) || !/^\d+$/.test(row.id_ministerio)) continue;
    const p = {};
    for (const [col, k] of Object.entries(COLUMNAS)) {
      const v = num(row[col]);
      if (v != null) p[k] = v;
    }
    const prev = previas.get(row.id_ministerio);
    let lat = num(row.latitud), lon = parseFloat(row.longitud);
    if (!lat || !Number.isFinite(lon) || lon === 0) lat = lon = null;
    estaciones.push({
      id: row.id_ministerio,
      n: nombreRotulo(prev?.n || capitaliza(row.rotulo)),
      d: prev?.d || capitaliza(row.direccion),
      m: prev?.m || row.municipio,
      l: prev?.l || row.municipio,
      cp: prev?.cp || '',
      lat: prev ? prev.lat : lat,
      lon: prev ? prev.lon : lon,
      h: prev?.h || (row.abierta_24h === 'si' ? 'L-D: 24H' : ''),
      r: 0, // el CSV solo trae gasolineras de venta al público
      pr,
      p,
    });
  }
  const required = ['id_ministerio', 'codigo_ine_provincia', 'gasolina_95_eur_l', 'gasoleo_a_eur_l'];
  if (!header || required.some((c) => !header.includes(c))) throw new Error('El CSV de respaldo no tiene las columnas esperadas');
  if (!fechaDatos) throw new Error('El CSV de respaldo no dice cuándo se actualizó');
  if (estaciones.length < minEstaciones) throw new Error(`El CSV de respaldo solo trae ${estaciones.length} gasolineras de Cataluña`);
  return { fechaDatos, estaciones };
}

/** Descarga el CSV de respaldo (con reintentos) y lo convierte. */
export async function fetchRespaldo({ previas, url = RESPALDO_URL, minEstaciones, fetchImpl = fetch, tries = 3, delayMs = 5000, timeoutMs = 60_000, log = console } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'text/csv', 'User-Agent': 'precios-carburantes-cataluna/1.0' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return parseRespaldo(await res.text(), previas, { minEstaciones });
    } catch (e) {
      lastErr = e;
      log.warn(`Respaldo, intento ${i + 1} fallido: ${e.message}`);
      if (i < tries - 1) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw lastErr;
}
