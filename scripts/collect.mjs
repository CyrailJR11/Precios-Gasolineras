// Recolector de precios de carburantes de Cataluña (Barcelona, Girona, Lleida y Tarragona).
// Fuente oficial: Ministerio para la Transición Ecológica (Geoportal de Gasolineras).
// Si la API del Ministerio está caída, se usan los precios de «Gasolina hoy» (preciosgasolina.es,
// ver respaldo.mjs) y, en cuanto el Ministerio vuelve a responder, se vuelve a él solo.
// Sin dependencias: requiere Node 18+ (fetch nativo).
//
// Genera:
//   docs/data/latest.json      -> estado actual de todas las gasolineras
//   docs/data/h/<IDEESS>.json  -> histórico por gasolinera (solo puntos de cambio)
//   docs/data/avg.json         -> media de cada provincia por combustible: { "17": { "g95": [...] }, ... }

import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_CCAA, CCAA, FUELS, FUEL_LABELS, transform, parseFechaMinisterio, isValidResponse } from '../docs/transform.mjs';
import { fetchRespaldo, RESPALDO_ATRIBUCION, RESPALDO_NOMBRE, RESPALDO_WEB } from './respaldo.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const AVG_KEEP_DAYS = 400;
export const AVG_MIN_STATIONS = 3;

export async function fetchWithRetry(url, { tries = 4, fetchImpl = fetch, delayMs = 5000, timeoutMs = 60_000, log = console, headers = {} } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'precios-carburantes-cataluna/1.0', ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
      const json = await res.json();
      if (!isValidResponse(json)) throw new Error('Respuesta sin estaciones');
      return json;
    } catch (e) {
      lastErr = e;
      log.warn(`Intento ${i + 1} fallido: ${e.message}`);
      if (i < tries - 1) await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw lastErr;
}

/**
 * ¿El error indica que el Ministerio está caído (y no que algo haya cambiado o esté mal)?
 * Cuenta como caída: errores 5xx del servidor, tiempo de espera agotado o fallo de red.
 * No cuenta: errores 4xx, JSON inválido o respuesta sin estaciones (podría ser un cambio de formato).
 */
export function isMinisterioCaido(err) {
  if (!err) return false;
  if (typeof err.status === 'number') return err.status >= 500 && err.status <= 599;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return true;
  return err instanceof TypeError && /fetch failed/i.test(err.message);
}

/**
 * Lee el histórico de una gasolinera. Si el fichero existe pero no se puede leer, lanza un error
 * en vez de devolver {}: así nunca se sobrescribe un histórico con uno vacío.
 */
export async function leerHistorial(path, fallback = {}) {
  if (!existsSync(path)) return fallback;
  const text = await readFile(path, 'utf8');
  try {
    return JSON.parse(text);
  } catch (e) {
    throw new Error(`Histórico ilegible en ${path}; no se toca para no perderlo (${e.message})`);
  }
}

/** Escribe en un fichero temporal y lo renombra: si el proceso se corta, el fichero anterior sigue entero. */
export async function escribirSeguro(path, data) {
  const tmp = `${path}.tmp-${process.pid}`;
  await writeFile(tmp, data);
  await rename(tmp, path);
}

async function readJson(path, fallback) {
  if (!existsSync(path)) return fallback;
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return fallback;
  }
}

/**
 * Añade al histórico de una gasolinera los precios que han cambiado.
 * Formato: { "g95": [[ts, precio], ...] }. Un combustible que deja de venderse se marca con null.
 * Con `marcarRetirados = false` (fuente de respaldo, que no trae todos los combustibles) no se marca
 * con null lo que falta: solo se apuntan los precios que llegan.
 * Modifica `h` y devuelve true si ha cambiado algo.
 */
export function updateHistory(h, prices, ts, marcarRetirados = true) {
  let dirty = false;
  for (const [k, v] of Object.entries(prices)) {
    const arr = (h[k] ||= []);
    const last = arr[arr.length - 1];
    if (!last || last[1] !== v) {
      arr.push([ts, v]);
      dirty = true;
    }
  }
  if (!marcarRetirados) return dirty;
  for (const k of Object.keys(h)) {
    const arr = h[k];
    if (!(k in prices) && arr.length && arr[arr.length - 1][1] !== null) {
      arr.push([ts, null]);
      dirty = true;
    }
  }
  return dirty;
}

/**
 * Último cambio de precio de cada combustible que se vende ahora: { g95: [precioAnterior, tsDelCambio] }.
 * Los días sin dato (null) en medio se saltan, igual que en el gráfico. Sirve para la flecha de
 * «ha subido / ha bajado» de cada gasolinera.
 */
export function ultimosCambios(h, prices) {
  const out = {};
  for (const [k, cur] of Object.entries(prices || {})) {
    const arr = (h && h[k]) || [];
    if (cur == null) continue;
    let desde = null;
    for (let i = arr.length - 1; i >= 0; i--) {
      const [ts, v] = arr[i];
      if (v == null) continue;
      if (v === cur) { desde = ts; continue; }
      if (desde != null) out[k] = [v, desde];
      break;
    }
  }
  return out;
}

/**
 * Añade la media provincial de cada combustible (solo venta al público y con al menos
 * AVG_MIN_STATIONS gasolineras). Borra los puntos de más de AVG_KEEP_DAYS días. Devuelve `avg`.
 */
export function updateAverages(avg, stations, ts) {
  const cutoff = ts - AVG_KEEP_DAYS * 86400;
  for (const k of Object.keys(FUELS)) {
    const vals = stations.filter((s) => !s.r && s.p[k] != null).map((s) => s.p[k]);
    if (avg[k]) avg[k] = avg[k].filter((x) => x[0] >= cutoff);
    if (vals.length < AVG_MIN_STATIONS) continue;
    const mean = Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 1000) / 1000;
    const arr = (avg[k] ||= []);
    const last = arr[arr.length - 1];
    if (!last || last[1] !== mean) arr.push([ts, mean]);
  }
  return avg;
}

/**
 * Medias por provincia: { "17": { g95: [...] }, "08": {...} }. Un avg.json antiguo (de cuando solo había
 * Girona, { g95: [...] }) se convierte a { "17": { g95: [...] } } para no perder su histórico.
 */
export function updateProvinceAverages(all, stations, ts) {
  const fuelKeys = new Set(Object.keys(FUELS));
  if (Object.keys(all).some((k) => fuelKeys.has(k))) all = { '17': all };
  const byProv = {};
  for (const s of stations) if (s.pr) (byProv[s.pr] ||= []).push(s);
  for (const [pr, list] of Object.entries(byProv)) all[pr] = updateAverages(all[pr] || {}, list, ts);
  // Provincias que hoy no vienen en la respuesta: solo se recortan los puntos viejos
  for (const pr of Object.keys(all)) if (!byProv[pr]) updateAverages(all[pr], [], ts);
  return all;
}

/**
 * Junta la copia guardada con los precios del respaldo, que son más recientes: cada gasolinera y cada
 * combustible se queda con su precio más nuevo. Lo que el respaldo no trae (gasolineras de venta
 * restringida, la Gasolina 95 Premium...) conserva el último precio conocido.
 */
export function mergeMasReciente(previas, nuevas) {
  const ids = new Set(nuevas.map((s) => String(s.id)));
  return [
    ...nuevas.map((s) => {
      const prev = previas.get(String(s.id));
      return prev ? { ...s, p: { ...prev.p, ...s.p } } : s;
    }),
    ...[...previas.values()].filter((s) => !ids.has(String(s.id))),
  ];
}

/**
 * Puente al Ministerio a través del Worker de Cloudflare (que se ejecuta en Madrid), para cuando
 * GitHub no llega al Ministerio desde fuera de España. Se activa con los secretos
 * MINISTERIO_PROXY_URL (p. ej. https://gasolina-girona-cron.<cuenta>.workers.dev) y MINISTERIO_PROXY_TOKEN.
 */
export function proxyDesdeEntorno(env = process.env) {
  const url = (env.MINISTERIO_PROXY_URL || '').trim().replace(/\/+$/, '');
  const token = (env.MINISTERIO_PROXY_TOKEN || '').trim();
  return /^https:\/\//.test(url) && token ? { url, token } : null;
}

/** Ejecuta una recogida completa. Todo es inyectable para poder probarlo. */
export async function run({
  ccaa = CCAA,
  apiUrl = API_CCAA + ccaa,
  dataDir = join(ROOT, 'docs', 'data'),
  now = new Date(),
  fetchImpl = fetch,
  retry = {},
  respaldo = {},
  proxy = proxyDesdeEntorno(),
  log = console,
} = {}) {
  const latestPath = join(dataDir, 'latest.json');
  let raw, stations, origen, fechaDatos, errMinisterio, via;
  try {
    try {
      // Con el puente configurado no hace falta insistir tanto directamente
      raw = await fetchWithRetry(apiUrl, { fetchImpl, log, ...(proxy ? { tries: 2 } : {}), ...retry });
      via = 'directo';
    } catch (e) {
      if (!proxy || !isMinisterioCaido(e)) throw e;
      log.warn(`No se llega al Ministerio directamente (${e.message}): se prueba a través del Worker de Cloudflare.`);
      try {
        raw = await fetchWithRetry(`${proxy.url}/ministerio/FiltroCCAA/${ccaa}`, {
          fetchImpl, log, ...retry, tries: Math.min(retry.tries ?? 3, 3), headers: { Authorization: `Bearer ${proxy.token}` },
        });
        via = 'cloudflare';
      } catch (e2) {
        log.warn(`El Worker de Cloudflare tampoco llega al Ministerio (${e2.message}).`);
        throw e;
      }
    }
    stations = transform(raw);
    origen = 'ministerio';
    fechaDatos = now.toISOString();
    if (via === 'cloudflare') log.log('Precios oficiales del Ministerio recibidos a través del Worker de Cloudflare.');
  } catch (e) {
    // Solo se recurre al respaldo si el Ministerio está caído; si ha cambiado algo (4xx, otro
    // formato...) se falla para que llegue el aviso y se revise.
    if (!isMinisterioCaido(e)) throw e;
    errMinisterio = e;
    log.warn(`El Ministerio no responde (${e.message}): se usan los precios de ${RESPALDO_NOMBRE}.`);
    const prev = await readJson(latestPath, null);
    const previas = new Map((prev?.estaciones || []).map((s) => [String(s.id), s]));
    let nuevas;
    try {
      ({ estaciones: nuevas, fechaDatos } = await fetchRespaldo({ previas, fetchImpl, log, ...respaldo }));
    } catch (e2) {
      log.warn(`El respaldo tampoco está disponible: ${e2.message}`);
      throw e; // se queda la última copia; el CLI lo trata como caída del Ministerio
    }
    // Siempre el dato más reciente: si la copia guardada es igual de nueva o más que el respaldo
    // (p. ej. el Ministerio respondió hace 30 min y el respaldo es de esta mañana), se queda la copia.
    const fechaPrev = prev ? new Date(prev.fechaDatos || prev.actualizado) : null;
    if (fechaPrev && !(new Date(fechaDatos) > fechaPrev)) {
      log.warn(`El respaldo (${fechaDatos}) no es más reciente que la copia guardada (${fechaPrev.toISOString()}): se mantiene la copia.`);
      throw e;
    }
    stations = mergeMasReciente(previas, nuevas);
    origen = 'preciosgasolina';
  }

  const ts = Math.floor(now.getTime() / 1000);
  const histDir = join(dataDir, 'h');
  await mkdir(histDir, { recursive: true });

  let changed = 0;
  for (const s of stations) {
    if (!/^\d+$/.test(String(s.id))) continue; // el id se usa como nombre de fichero
    const path = join(histDir, `${s.id}.json`);
    let h;
    try {
      h = await leerHistorial(path);
    } catch (e) {
      log.warn(`::warning::${e.message}`); // se salta esta gasolinera y su fichero queda intacto
      continue;
    }
    if (updateHistory(h, s.p, ts, origen === 'ministerio')) {
      await escribirSeguro(path, JSON.stringify(h));
      changed++;
    }
    const c = ultimosCambios(h, s.p);
    if (Object.keys(c).length) s.c = c; else delete s.c;
  }

  const avgPath = join(dataDir, 'avg.json');
  await writeFile(avgPath, JSON.stringify(updateProvinceAverages(await readJson(avgPath, {}), stations, ts)));

  const latest = origen === 'ministerio'
    ? {
      fuente: 'Ministerio para la Transición Ecológica — Geoportal de Gasolineras',
      origen,
      ccaa,
      fechaMinisterio: parseFechaMinisterio(raw.Fecha),
      fechaDatos,
      actualizado: now.toISOString(),
      fuels: FUEL_LABELS,
      estaciones: stations,
    }
    : {
      fuente: RESPALDO_NOMBRE,
      origen,
      atribucion: RESPALDO_ATRIBUCION,
      web: RESPALDO_WEB,
      ccaa,
      fechaDatos, // cuándo publicó Gasolina hoy estos precios
      actualizado: now.toISOString(), // cuándo se comprobó por última vez
      fuels: FUEL_LABELS,
      estaciones: stations,
    };
  await writeFile(latestPath, JSON.stringify(latest));

  log.log(`OK (${origen}): ${stations.length} estaciones, ${changed} con cambios de precio (${now.toISOString()})`);
  return { stations: stations.length, changed, origen, via, errMinisterio };
}

/**
 * Cuando no hay precios nuevos (Ministerio y respaldo sin novedades), se completa la copia guardada
 * con el último cambio de cada gasolinera (las flechas) sin tocar los precios. Devuelve cuántas
 * gasolineras han cambiado.
 */
export async function completarCambios({ dataDir = join(ROOT, 'docs', 'data'), log = console } = {}) {
  const latestPath = join(dataDir, 'latest.json');
  const latest = await readJson(latestPath, null);
  if (!latest?.estaciones) return 0;
  let n = 0;
  for (const s of latest.estaciones) {
    if (!/^\d+$/.test(String(s.id))) continue;
    let h;
    try { h = await leerHistorial(join(dataDir, 'h', `${s.id}.json`)); } catch { continue; }
    const c = ultimosCambios(h, s.p);
    const nuevo = Object.keys(c).length ? c : undefined;
    if (JSON.stringify(nuevo) !== JSON.stringify(s.c)) {
      if (nuevo) s.c = nuevo; else delete s.c;
      n++;
    }
  }
  if (n) {
    await escribirSeguro(latestPath, JSON.stringify(latest));
    log.log(`Flechas de precio completadas en ${n} gasolineras (precios sin cambios).`);
  }
  return n;
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  const { appendFile } = await import('node:fs/promises');
  const output = (line) => (process.env.GITHUB_OUTPUT ? appendFile(process.env.GITHUB_OUTPUT, line + '\n') : null);
  run().then(async (r) => {
    if (r.origen !== 'ministerio') {
      // La web se actualiza con el respaldo; el Informe diario de cada noche cuenta la caída.
      console.warn(`::warning::El Ministerio no responde (${r.errMinisterio.message}). Precios actualizados con el respaldo (preciosgasolina.es).`);
      await output('ministerio_caido=true');
    }
  }).catch(async (e) => {
    if (isMinisterioCaido(e)) {
      // El Ministerio está caído y el respaldo tampoco responde: no es un fallo nuestro. Se termina
      // sin error para no mandar un correo cada 30 minutos; el Informe diario lo cuenta.
      console.warn(`::warning::El Ministerio no responde (${e.message}) ni el respaldo. Se mantienen los últimos precios guardados.`);
      await completarCambios();
      await output('ministerio_caido=true');
      return;
    }
    console.error('ERROR:', e);
    process.exit(1);
  });
}
