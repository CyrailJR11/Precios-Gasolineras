// Fuentes de precios del recolector, como clases.
//
//   FuentePrecios (abstracta)
//   ├── FuenteMinisterio            precios oficiales, directo a la API del Ministerio
//   │   └── FuentePuenteCloudflare  los mismos precios oficiales, a través del Worker de Cloudflare
//   └── FuentePreciosGasolina       respaldo: «Gasolina hoy» (preciosgasolina.es), solo si el Ministerio cae
//
// Todas se usan igual (polimorfismo): `await fuente.obtener(contexto)` devuelve
// { estaciones, fechaDatos } y, en las oficiales, también la respuesta en crudo (raw).
// CadenaOficial prueba las fuentes oficiales en orden hasta que una responde.

import { API_CCAA, CCAA, transform, isValidResponse } from '../docs/transform.mjs';
import { fetchRespaldo, RESPALDO_NOMBRE } from './respaldo.mjs';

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
 * Puente al Ministerio a través del Worker de Cloudflare (que se ejecuta en Madrid), para cuando
 * GitHub no llega al Ministerio desde fuera de España. Se activa con los secretos
 * MINISTERIO_PROXY_URL (p. ej. https://gasolina-girona-cron.<cuenta>.workers.dev) y MINISTERIO_PROXY_TOKEN.
 */
export function proxyDesdeEntorno(env = process.env) {
  const url = (env.MINISTERIO_PROXY_URL || '').trim().replace(/\/+$/, '');
  const token = (env.MINISTERIO_PROXY_TOKEN || '').trim();
  return /^https:\/\//.test(url) && token ? { url, token } : null;
}

/**
 * Pide una ruta al Ministerio directamente y, si no se llega (red cortada, espera agotada o error 5xx),
 * a través del puente. Lo usan la vigilancia y las pruebas de contrato, que se ejecutan en GitHub.
 * @param pedir  (url, cabeceras) => Promise<Response>
 * @returns {{ res: Response, via: 'directo' | 'cloudflare' }}
 */
export async function pedirConPuente({ url, ruta, proxy, pedir }) {
  let fallo;
  try {
    const res = await pedir(url, {});
    if (res.status < 500 || !proxy) return { res, via: 'directo' };
    fallo = `HTTP ${res.status}`;
  } catch (e) {
    if (!proxy) throw e;
    fallo = e.message;
  }
  try {
    const res = await pedir(`${proxy.url}/ministerio/${ruta}`, { Authorization: `Bearer ${proxy.token}` });
    return { res, via: 'cloudflare' };
  } catch (e) {
    throw new Error(`no se llega al Ministerio directamente (${fallo}) ni por el puente de Cloudflare (${e.message})`);
  }
}

export class FuentePrecios {
  #fetchImpl; #log;

  constructor({ fetchImpl = fetch, log = console } = {}) {
    if (new.target === FuentePrecios) throw new TypeError('FuentePrecios es abstracta: usa una de sus subclases');
    this.#fetchImpl = fetchImpl;
    this.#log = log;
  }

  get fetchImpl() { return this.#fetchImpl; }
  get log() { return this.#log; }
  /** Nombre para los mensajes del registro */
  get nombre() { throw new TypeError(`${this.constructor.name} debe implementar nombre`); }
  /** ¿Son precios oficiales del Ministerio? */
  get oficial() { return false; }
  /** Pide los precios. Cada fuente lo implementa a su manera. */
  async obtener(_contexto) { throw new TypeError(`${this.constructor.name} debe implementar obtener()`); }
}

export class FuenteMinisterio extends FuentePrecios {
  #ccaa; #apiUrl; #retry; #triesPorDefecto;

  /**
   * @param retry            opciones de fetchWithRetry (tries, delayMs...)
   * @param triesPorDefecto  intentos si `retry` no dice otra cosa (menos si hay puente detrás)
   */
  constructor({ ccaa = CCAA, apiUrl = API_CCAA + ccaa, retry = {}, triesPorDefecto, ...base } = {}) {
    super(base);
    this.#ccaa = ccaa;
    this.#apiUrl = apiUrl;
    this.#retry = { ...retry };
    this.#triesPorDefecto = triesPorDefecto;
  }

  get nombre() { return 'Ministerio'; }
  get oficial() { return true; }
  /** Por dónde llegan los precios: 'directo' o 'cloudflare' */
  get via() { return 'directo'; }
  get ccaa() { return this.#ccaa; }
  get retry() { return { ...this.#retry }; }

  // Las subclases cambian adónde y cómo se pide, no qué se hace con la respuesta
  url() { return this.#apiUrl; }
  cabeceras() { return {}; }
  intentos() { return { ...(this.#triesPorDefecto ? { tries: this.#triesPorDefecto } : {}), ...this.#retry }; }

  async obtener({ now = new Date() } = {}) {
    const raw = await fetchWithRetry(this.url(), { fetchImpl: this.fetchImpl, log: this.log, ...this.intentos(), headers: this.cabeceras() });
    return { raw, estaciones: transform(raw), fechaDatos: now.toISOString() };
  }
}

/**
 * Puente al Ministerio a través del Worker de Cloudflare (que se ejecuta en Madrid), para cuando
 * GitHub no llega al Ministerio desde fuera de España. Son los mismos datos oficiales.
 */
export class FuentePuenteCloudflare extends FuenteMinisterio {
  #proxy;

  constructor({ proxy, ...resto }) {
    if (!proxy?.url || !proxy?.token) throw new TypeError('FuentePuenteCloudflare: faltan la dirección o el token del Worker');
    super(resto);
    this.#proxy = { url: proxy.url, token: proxy.token };
  }

  get nombre() { return 'Worker de Cloudflare'; }
  get via() { return 'cloudflare'; }
  url() { return `${this.#proxy.url}/ministerio/FiltroCCAA/${this.ccaa}`; }
  cabeceras() { return { Authorization: `Bearer ${this.#proxy.token}` }; }
  intentos() { const r = this.retry; return { ...r, tries: Math.min(r.tries ?? 3, 3) }; }
}

/** Respaldo: solo trae precios; lo demás se conserva de la última copia (`previas`) */
export class FuentePreciosGasolina extends FuentePrecios {
  #opciones;

  constructor({ opciones = {}, ...base } = {}) {
    super(base);
    this.#opciones = { ...opciones };
  }

  get nombre() { return RESPALDO_NOMBRE; }
  async obtener({ previas = new Map() } = {}) {
    const { estaciones, fechaDatos } = await fetchRespaldo({ previas, fetchImpl: this.fetchImpl, log: this.log, ...this.#opciones });
    return { estaciones, fechaDatos };
  }
}

/**
 * Prueba las fuentes oficiales en orden. Si la primera falla por algo que no es una caída (4xx,
 * otro formato...), se para ahí para que llegue el aviso. Si fallan todas, lanza el error de la
 * primera (el del Ministerio directo), que es el que se cuenta en el informe.
 */
export class CadenaOficial {
  #fuentes; #log;

  constructor(fuentes, { log = console } = {}) {
    if (!fuentes.length || !fuentes.every((f) => f instanceof FuentePrecios && f.oficial)) {
      throw new TypeError('CadenaOficial: necesita al menos una fuente oficial');
    }
    this.#fuentes = Object.freeze([...fuentes]);
    this.#log = log;
  }

  get fuentes() { return this.#fuentes; }

  /** Devuelve { fuente, raw, estaciones, fechaDatos } de la primera que responde */
  async obtener(contexto) {
    let primerError;
    for (const [i, fuente] of this.#fuentes.entries()) {
      try {
        return { fuente, ...(await fuente.obtener(contexto)) };
      } catch (e) {
        if (i === 0) {
          primerError = e;
          if (!isMinisterioCaido(e)) throw e;
        } else {
          this.#log.warn(`El ${fuente.nombre} tampoco llega al Ministerio (${e.message}).`);
        }
        const siguiente = this.#fuentes[i + 1];
        if (i === 0 && siguiente) this.#log.warn(`No se llega al Ministerio directamente (${e.message}): se prueba a través del ${siguiente.nombre}.`);
      }
    }
    throw primerError;
  }
}
