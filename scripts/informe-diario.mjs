// Informe diario: un único aviso al final del día con el estado de todo.
// Lo ejecuta el workflow "Informe diario" (.github/workflows/informe-diario.yml) una vez al día.
//
// Junta en un solo texto:
//   1. Las comprobaciones de la vigilancia (web, datos recientes, tarea de precios, API del Ministerio).
//   2. De dónde salen ahora los precios (Ministerio o el respaldo de preciosgasolina.es).
//   3. El resultado de las pruebas de contrato con la API del Ministerio (variable CONTRATO).
//   4. Todas las ejecuciones de GitHub Actions de las últimas 24 horas, con enlace a las que fallaron.
//
// Lo publica como una issue del repositorio que menciona al dueño: GitHub le manda UN correo con el
// informe completo. Cierra la issue del día anterior para que solo quede abierta la última.
// Las tareas que fallan durante el día ya no terminan en error por la caída del Ministerio, así que
// este es el único correo. El script solo termina en error si no puede publicar el informe.
//
// Sin dependencias: requiere Node 20+. Todo es inyectable para poder probarlo.

import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { appendFile } from 'node:fs/promises';

import { proxyDesdeEntorno } from './fuentes.mjs';
import { run as vigilar, REPO, SITE } from './vigilar.mjs';

export const TITULO = 'Informe diario';
const TZ = 'Europe/Madrid';
const fecha = (d) => d.toLocaleDateString('es-ES', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric' });
const hora = (d) => d.toLocaleTimeString('es-ES', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
const celda = (s) => String(s).replace(/\|/g, '\\|').replace(/\n/g, ' ');

function api(fetchImpl, token) {
  return async (path, { method = 'GET', body } = {}) => {
    const res = await fetchImpl(`https://api.github.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'gasolina-girona-informe',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    if (res.status < 200 || res.status > 299) {
      const e = new Error(`API de GitHub ${method} ${path}: HTTP ${res.status}`);
      e.status = res.status;
      throw e;
    }
    return res.status === 204 ? null : res.json();
  };
}

/** Ejecuciones de Actions creadas desde `desde` (todas las páginas, hasta 1.000). */
export async function ejecucionesDelDia({ fetchImpl, repo, token, desde }) {
  const gh = api(fetchImpl, token);
  const runs = [];
  for (let page = 1; page <= 10; page++) {
    const q = `created=>=${desde.toISOString().slice(0, 19)}Z&per_page=100&page=${page}`;
    const r = (await gh(`/repos/${repo}/actions/runs?${q}`)).workflow_runs || [];
    runs.push(...r);
    if (r.length < 100) break;
  }
  return runs;
}

/** Agrupa las ejecuciones por tarea: cuántas fueron bien, cuántas fallaron y cuáles. */
export function resumirEjecuciones(runs) {
  const porTarea = new Map();
  for (const r of runs) {
    const t = porTarea.get(r.name) || { nombre: r.name, total: 0, bien: 0, fallos: [], enCurso: 0 };
    t.total++;
    if (r.status !== 'completed') t.enCurso++;
    else if (r.conclusion === 'success' || r.conclusion === 'skipped' || r.conclusion === 'neutral') t.bien++;
    else if (r.conclusion !== 'cancelled') t.fallos.push(r);
    porTarea.set(r.name, t);
  }
  return [...porTarea.values()].sort((a, b) => b.fallos.length - a.fallos.length || a.nombre.localeCompare(b.nombre));
}

/** De dónde salen los precios que se ven ahora en la web. */
export async function origenActual({ fetchImpl, site, now }) {
  try {
    const res = await fetchImpl(`${site}data/latest.json?t=${now.getTime()}`, { signal: AbortSignal.timeout(30_000) });
    if (res.status !== 200) return null;
    const d = await res.json();
    return d.origen === 'preciosgasolina' ? 'respaldo (preciosgasolina.es), porque el Ministerio no responde' : 'Ministerio (fuente oficial)';
  } catch {
    return null;
  }
}

/**
 * Día del que habla el informe. GitHub lanza las tareas programadas con horas de retraso, a veces ya de
 * madrugada: entonces el resumen sigue siendo del día que acaba de terminar.
 */
export const diaDelInforme = (now, programado) => (programado ? new Date(now - 12 * 3600_000) : now);

const CONTRATO = {
  success: { ok: true, texto: 'correctas: la API del Ministerio mantiene su formato (el servicio histórico y el permiso CORS solo se pueden probar desde España)' },
  failure: { ok: false, texto: 'fallan: la API del Ministerio no responde o ha cambiado de formato' },
};

export function componer({ now, dia = now, vigilancia, contrato, tareas, origen, dueno }) {
  const contratoInfo = contrato ? CONTRATO[contrato] || { ok: false, texto: `sin resultado (${contrato})` } : null;
  const fallosTareas = tareas.reduce((n, t) => n + t.fallos.length, 0);
  const problemas = vigilancia.results.filter((r) => !r.ok).length + (contratoInfo && !contratoInfo.ok ? 1 : 0) + (fallosTareas ? 1 : 0);
  const ok = problemas === 0;

  const titulo = `${TITULO} · ${fecha(dia)} · ${ok ? '✅ Todo bien' : `❌ ${problemas} ${problemas === 1 ? 'aviso' : 'avisos'}`}`;
  const l = [];
  l.push(`@${dueno} este es el resumen del ${fecha(dia)} (comprobado ${fecha(now) === fecha(dia) ? '' : `el ${fecha(now)} `}a las ${hora(now)}, hora de Girona).`, '');
  l.push(ok ? '**Todo ha funcionado bien.**' : '**Hay cosas que revisar.** Los detalles están abajo.', '');

  l.push('### Estado ahora', '', '| Comprobación | Estado | Detalle |', '|---|---|---|');
  for (const r of vigilancia.results) l.push(`| ${r.name} | ${r.ok ? '✅' : '❌'} | ${celda(r.detail)} |`);
  if (contratoInfo) l.push(`| Pruebas de contrato con el Ministerio | ${contratoInfo.ok ? '✅' : '❌'} | ${contratoInfo.texto} |`);
  l.push('');
  if (origen) l.push(`Los precios de la web salen ahora del **${origen}**.`, '');

  l.push('### Tareas de las últimas 24 horas', '');
  if (!tareas.length) l.push('No se ha ejecutado ninguna tarea.', '');
  else {
    l.push('| Tarea | Ejecuciones | Bien | Fallidas |', '|---|---|---|---|');
    for (const t of tareas) l.push(`| ${celda(t.nombre)} | ${t.total} | ${t.bien} | ${t.fallos.length ? `❌ ${t.fallos.length}` : '0'} |`);
    l.push('');
    const fallos = tareas.flatMap((t) => t.fallos);
    if (fallos.length) {
      l.push('Ejecuciones que fallaron:', '');
      for (const r of fallos.slice(0, 20)) {
        const rama = r.event === 'pull_request' ? ` (PR, rama ${r.head_branch})` : '';
        l.push(`- [${celda(r.name)}, ${hora(new Date(r.created_at))}](${r.html_url})${rama}: ${r.conclusion}`);
      }
      if (fallos.length > 20) l.push(`- …y ${fallos.length - 20} más`);
      l.push('');
    }
  }
  l.push('---', '_Este informe se publica cada noche y sustituye al del día anterior. Es el único correo de avisos: las tareas ya no mandan uno cada vez que fallan._');
  return { ok, titulo, cuerpo: l.join('\n') + '\n' };
}

/** Cierra los informes anteriores que sigan abiertos y publica el nuevo. Devuelve la issue creada. */
export async function publicar({ fetchImpl, repo, token, titulo, cuerpo }) {
  const gh = api(fetchImpl, token);
  const abiertas = await gh(`/repos/${repo}/issues?state=open&creator=${encodeURIComponent('github-actions[bot]')}&per_page=100`);
  for (const i of abiertas.filter((i) => !i.pull_request && i.title.startsWith(TITULO))) {
    await gh(`/repos/${repo}/issues/${i.number}`, { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } });
  }
  return gh(`/repos/${repo}/issues`, { method: 'POST', body: { title: titulo, body: cuerpo } });
}

export async function main({
  fetchImpl = fetch,
  env = process.env,
  now = new Date(),
  log = console,
  vigilarImpl = vigilar,
} = {}) {
  const repo = env.GITHUB_REPOSITORY || REPO;
  const site = env.SITE_URL || SITE;
  const token = env.GITHUB_TOKEN;
  if (!token) throw new Error('Falta GITHUB_TOKEN para leer las tareas y publicar el informe');
  const dueno = repo.split('/')[0];

  const vigilancia = await vigilarImpl({ fetchImpl, site, repo, token, now, proxy: proxyDesdeEntorno(env) });
  let tareas;
  try {
    tareas = resumirEjecuciones(await ejecucionesDelDia({ fetchImpl, repo, token, desde: new Date(now - 24 * 3600_000) }));
  } catch (e) {
    tareas = [{ nombre: `No se han podido leer las tareas (${e.message})`, total: 0, bien: 0, fallos: [], enCurso: 0 }];
  }
  const origen = await origenActual({ fetchImpl, site, now });
  const informe = componer({ now, dia: diaDelInforme(now, env.GITHUB_EVENT_NAME === 'schedule'), vigilancia, contrato: env.CONTRATO || null, tareas, origen, dueno });
  log.log(`# ${informe.titulo}\n\n${informe.cuerpo}`);
  if (env.GITHUB_STEP_SUMMARY) await appendFile(env.GITHUB_STEP_SUMMARY, `# ${informe.titulo}\n\n${informe.cuerpo}`);
  if (env.PUBLICAR === '0') return { ...informe, issue: null };
  const issue = await publicar({ fetchImpl, repo, token, titulo: informe.titulo, cuerpo: informe.cuerpo });
  log.log(`Publicado: ${issue.html_url}`);
  return { ...informe, issue };
}

if (process.argv[1] && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1])) {
  try {
    await main();
  } catch (e) {
    console.error(`::error title=Informe diario::${e.message}`);
    process.exit(1);
  }
}
