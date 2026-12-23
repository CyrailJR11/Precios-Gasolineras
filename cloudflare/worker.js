// Cloudflare Worker (plan gratuito) que lanza cada 30 minutos la tarea "Actualizar precios" de GitHub.
//
// GitHub retrasa o descarta a veces sus tareas programadas cuando tiene mucha carga; este Worker
// las lanza desde fuera con la API oficial (workflow_dispatch), que es lo mismo que pulsar
// "Run workflow". Además hace de puente al Ministerio para el recolector (ver más abajo).
//
// Necesita un secreto GITHUB_TOKEN: un token "fine-grained" de GitHub limitado al repositorio
// Precios-Gasolineras con el permiso "Actions: Read and write". Se guarda cifrado en Cloudflare.

const OWNER = 'CyrailJR11';
const REPO = 'Precios-Gasolineras';
const WORKFLOW = 'precios.yml';
const BRANCH = 'main';

/** Lanza la tarea «Actualizar precios» de GitHub (workflow_dispatch). El token va en un campo privado. */
export class LanzadorTarea {
  #token; #fetchImpl;

  constructor(token, fetchImpl = fetch) {
    this.#token = token || '';
    this.#fetchImpl = fetchImpl;
  }

  get url() { return `https://api.github.com/repos/${OWNER}/${REPO}/actions/workflows/${WORKFLOW}/dispatches`; }

  async lanzar() {
    if (!this.#token) {
      console.error('Falta el secreto GITHUB_TOKEN: no se puede lanzar la tarea');
      return { ok: false, status: 0, error: 'sin token' };
    }
    const res = await this.#fetchImpl(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.#token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'gasolina-girona-cron',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ ref: BRANCH }),
    });
    // GitHub responde 204 sin contenido cuando la tarea se ha lanzado
    if (res.status === 204) {
      console.log('Tarea "Actualizar precios" lanzada');
      return { ok: true, status: 204 };
    }
    const error = (await res.text()).slice(0, 300);
    console.error(`GitHub respondió ${res.status}: ${error}`);
    return { ok: false, status: res.status, error };
  }
}

export function dispatch(env, fetchImpl = fetch) {
  return new LanzadorTarea(env.GITHUB_TOKEN, fetchImpl).lanzar();
}

// ---------- Puente al Ministerio ----------
// GitHub Actions (EE. UU.) no llega a la API del Ministerio desde que se mudó a
// energia.serviciosmin.gob.es. Este Worker se ejecuta en Madrid (placement en wrangler.toml) y
// hace de puente: el recolector le pide /ministerio/FiltroCCAA/09 y él lo pide al Ministerio.
// Solo deja pedir las rutas de precios de Cataluña y solo con el secreto PROXY_TOKEN: no es un
// proxy abierto. Los datos no se tocan: llegan tal cual los da el Ministerio.
export const MINISTERIO = 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/';
const RUTAS = /^(FiltroCCAA\/09|FiltroProvincia\/(08|17|25|43))$/;

// Comparación en tiempo constante, para no dar pistas del token por lo que tarda en responder
function mismoToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !b) return false;
  const ea = new TextEncoder().encode(a), eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length;
  for (let i = 0; i < eb.length; i++) diff |= (ea[i] ?? 0) ^ eb[i];
  return diff === 0;
}

const responder = (status, cuerpo, extra = {}) => new Response(typeof cuerpo === 'string' ? cuerpo : JSON.stringify(cuerpo), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra },
});

/** El puente: atiende /ministerio/<ruta> con el token PROXY_TOKEN y lo pide al Ministerio tal cual */
export class PuenteMinisterio {
  #token; #fetchImpl;

  constructor(token, fetchImpl = fetch) {
    this.#token = token;
    this.#fetchImpl = fetchImpl;
  }

  /** ¿La ruta (sin /ministerio/) es una de las de precios de Cataluña? */
  static permitida(ruta) { return RUTAS.test(ruta); }

  autorizado(request) {
    const auth = request.headers.get('Authorization') || '';
    return mismoToken(auth.replace(/^Bearer /, ''), this.#token);
  }

  async atender(request) {
    const url = new URL(request.url);
    if (request.method !== 'GET') return responder(405, { error: 'Solo GET' });
    if (!url.pathname.startsWith('/ministerio/')) return responder(404, { error: 'No existe' });
    if (!this.autorizado(request)) return responder(401, { error: 'No autorizado' });
    const ruta = url.pathname.slice('/ministerio/'.length);
    if (!PuenteMinisterio.permitida(ruta)) return responder(404, { error: 'Ruta no permitida' });
    const colo = request.cf?.colo || '';
    try {
      const res = await this.#fetchImpl(MINISTERIO + ruta, {
        headers: { Accept: 'application/json', 'User-Agent': 'precios-carburantes-cataluna/1.0' },
        signal: AbortSignal.timeout(50_000),
      });
      const cuerpo = await res.text();
      if (!res.ok) console.error(`El Ministerio respondió ${res.status} desde ${colo}`);
      return responder(res.status, cuerpo, { 'X-Colo': colo });
    } catch (e) {
      console.error(`No se llega al Ministerio desde ${colo}: ${e.message}`);
      // 504: para el recolector cuenta como «Ministerio caído» y pasa al respaldo
      return responder(504, { error: 'El Ministerio no responde' }, { 'X-Colo': colo });
    }
  }
}

export function puente(request, env, fetchImpl = fetch) {
  return new PuenteMinisterio(env.PROXY_TOKEN, fetchImpl).atender(request);
}

export default {
  fetch(request, env) {
    return puente(request, env);
  },

  async scheduled(controller, env, ctx) {
    ctx.waitUntil(dispatch(env).then((r) => {
      // Lanzar el error hace que el panel de Cloudflare marque la ejecución como fallida
      if (!r.ok) throw new Error(`No se pudo lanzar la tarea (HTTP ${r.status}): ${r.error}`);
    }));
  },
};
