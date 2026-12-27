// Pruebas del informe diario (scripts/informe-diario.mjs) con respuestas simuladas: no hace peticiones reales
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { componer, resumirEjecuciones, publicar, main, TITULO } from '../../scripts/informe-diario.mjs';

const NOW = new Date('2026-12-09T21:50:00Z');
const res = (status, body) => ({ status, json: async () => body, text: async () => JSON.stringify(body) });
const run = (name, conclusion, extra = {}) => ({
  name, status: 'completed', conclusion, created_at: '2026-12-09T10:00:00Z', html_url: `https://gh/${name}/${conclusion}`, event: 'schedule', head_branch: 'main', ...extra,
});
const vigOk = { ok: true, results: [{ name: 'Web publicada', ok: true, detail: 'responde' }] };

test('resumirEjecuciones agrupa por tarea y separa las fallidas (las canceladas no cuentan como fallo)', () => {
  const t = resumirEjecuciones([
    run('Actualizar precios', 'success'), run('Actualizar precios', 'success'), run('Actualizar precios', 'failure'),
    run('Pruebas', 'cancelled'), run('Pruebas', 'success'), { ...run('Pruebas', null), status: 'in_progress' },
  ]);
  assert.equal(t[0].nombre, 'Actualizar precios');
  assert.deepEqual([t[0].total, t[0].bien, t[0].fallos.length], [3, 2, 1]);
  assert.deepEqual([t[1].total, t[1].bien, t[1].fallos.length, t[1].enCurso], [3, 1, 0, 1]);
});

test('componer: todo bien → título con ✅ y mención al dueño', () => {
  const r = componer({ now: NOW, vigilancia: vigOk, contrato: 'success', tareas: resumirEjecuciones([run('Actualizar precios', 'success')]), origen: 'Ministerio (fuente oficial)', dueno: 'Carlos' });
  assert.equal(r.ok, true);
  assert.match(r.titulo, new RegExp(`^${TITULO} · .*✅ Todo bien$`));
  assert.match(r.cuerpo, /^@Carlos /);
  assert.match(r.cuerpo, /Pruebas de contrato con el Ministerio \| ✅/);
  assert.match(r.cuerpo, /salen ahora del \*\*Ministerio/);
  assert.doesNotMatch(r.cuerpo, /Ejecuciones que fallaron/);
});

test('componer: cuenta los avisos y enlaza las ejecuciones fallidas', () => {
  const vig = { ok: false, results: [{ name: 'API del Ministerio', ok: false, detail: 'HTTP 503 | caída' }] };
  const tareas = resumirEjecuciones([run('Pruebas', 'failure', { event: 'pull_request', head_branch: 'claude/x' }), run('Actualizar precios', 'success')]);
  const r = componer({ now: NOW, vigilancia: vig, contrato: 'failure', tareas, origen: null, dueno: 'Carlos' });
  assert.equal(r.ok, false);
  assert.match(r.titulo, /❌ 3 avisos$/);
  assert.match(r.cuerpo, /HTTP 503 \\\| caída/); // la barra no rompe la tabla
  assert.match(r.cuerpo, /\[Pruebas, \d\d:\d\d\]\(https:\/\/gh\/Pruebas\/failure\) \(PR, rama claude\/x\): failure/);
  assert.match(r.cuerpo, /contrato con el Ministerio \| ❌/);
});

test('componer: sin resultado del contrato no añade esa fila', () => {
  const r = componer({ now: NOW, vigilancia: vigOk, contrato: null, tareas: [], origen: null, dueno: 'Carlos' });
  assert.doesNotMatch(r.cuerpo, /contrato/i);
  assert.match(r.cuerpo, /No se ha ejecutado ninguna tarea/);
});

function fakeGitHub({ abiertas = [] } = {}) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body ? JSON.parse(opts.body) : undefined });
    if (url.includes('/actions/runs')) return res(200, { workflow_runs: [run('Actualizar precios', 'success')] });
    if (url.includes('data/latest.json')) return res(200, { origen: 'preciosgasolina' });
    if (url.includes('/issues?state=open')) return res(200, abiertas);
    if (opts.method === 'PATCH') return res(200, {});
    if (opts.method === 'POST') return res(201, { number: 9, html_url: 'https://gh/issues/9' });
    return res(404, {});
  };
  fn.calls = calls;
  return fn;
}

test('publicar cierra solo los informes anteriores abiertos y crea el nuevo', async () => {
  const f = fakeGitHub({ abiertas: [
    { number: 3, title: `${TITULO} · 8 dic 2026 · ✅ Todo bien` },
    { number: 4, title: 'Otra cosa' },
    { number: 5, title: `${TITULO} · PR`, pull_request: {} },
  ] });
  const issue = await publicar({ fetchImpl: f, repo: 'o/r', token: 't', titulo: 'T', cuerpo: 'C' });
  assert.equal(issue.number, 9);
  const patches = f.calls.filter((c) => c.method === 'PATCH');
  assert.deepEqual(patches.map((c) => c.url), ['https://api.github.com/repos/o/r/issues/3']);
  assert.equal(patches[0].body.state, 'closed');
  const post = f.calls.find((c) => c.method === 'POST');
  assert.deepEqual(post.body, { title: 'T', body: 'C' });
});

test('main junta vigilancia, contrato, tareas y origen, y publica un único informe', async () => {
  const f = fakeGitHub();
  const r = await main({
    fetchImpl: f, now: NOW, log: { log() {} },
    env: { GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'Carlos/repo', SITE_URL: 'https://site/', CONTRATO: 'failure' },
    vigilarImpl: async () => vigOk,
  });
  assert.equal(r.issue.number, 9);
  assert.equal(f.calls.filter((c) => c.method === 'POST').length, 1);
  assert.match(r.cuerpo, /^@Carlos /);
  assert.match(r.cuerpo, /respaldo \(preciosgasolina\.es\)/);
  assert.match(r.titulo, /❌ 1 aviso$/);
  const q = f.calls.find((c) => c.url.includes('/actions/runs')).url;
  assert.match(q, /created=>=2026-12-08T21:50:00Z/); // últimas 24 horas
});

test('main con PUBLICAR=0 no crea la issue; sin token falla', async () => {
  const f = fakeGitHub();
  const r = await main({ fetchImpl: f, now: NOW, log: { log() {} }, env: { GITHUB_TOKEN: 't', PUBLICAR: '0' }, vigilarImpl: async () => vigOk });
  assert.equal(r.issue, null);
  assert.equal(f.calls.filter((c) => c.method !== 'GET').length, 0);
  await assert.rejects(main({ fetchImpl: f, env: {}, vigilarImpl: async () => vigOk }), /GITHUB_TOKEN/);
});

test('la tarea programada que llega de madrugada lleva la fecha del día que acaba', async () => {
  const informe = (iso, evento) => main({
    fetchImpl: fakeGitHub(), now: new Date(iso), log: { log() {} }, vigilarImpl: async () => vigOk,
    env: { GITHUB_TOKEN: 't', PUBLICAR: '0', GITHUB_EVENT_NAME: evento },
  });
  // 20:20, 23:30 y 01:20 en Girona: los tres son el informe del día 9
  for (const iso of ['2026-12-09T19:20:00Z', '2026-12-09T22:30:00Z', '2026-12-10T00:20:00Z']) {
    assert.match((await informe(iso, 'schedule')).titulo, /· 9 dic 2026 ·/, iso);
  }
  const tarde = await informe('2026-12-10T00:20:00Z', 'schedule');
  assert.match(tarde.cuerpo, /resumen del 9 dic 2026 \(comprobado el 10 dic 2026 a las 0?1:20, hora de Girona\)/);
  // Lanzado a mano, la fecha es la del momento
  assert.match((await informe('2026-12-10T08:00:00Z', 'workflow_dispatch')).titulo, /· 10 dic 2026 ·/);
});

test('main pasa a la vigilancia el puente de los secretos', async () => {
  let recibido;
  await main({
    fetchImpl: fakeGitHub(), now: NOW, log: { log() {} }, vigilarImpl: async (o) => { recibido = o.proxy; return vigOk; },
    env: { GITHUB_TOKEN: 't', PUBLICAR: '0', MINISTERIO_PROXY_URL: 'https://p.example/', MINISTERIO_PROXY_TOKEN: 'x' },
  });
  assert.deepEqual(recibido, { url: 'https://p.example', token: 'x' });
});
