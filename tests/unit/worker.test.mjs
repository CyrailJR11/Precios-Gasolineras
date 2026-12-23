// Pruebas del Worker de Cloudflare que lanza la tarea de GitHub
import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker, { dispatch } from '../../cloudflare/worker.js';

const quiet = () => { const o = console.log, e = console.error; console.log = console.error = () => {}; return () => { console.log = o; console.error = e; }; };

test('llama a la API de GitHub con el token, la rama main y el workflow correcto', async () => {
  let call;
  const fetchImpl = async (url, opts) => { call = { url, opts }; return { status: 204, text: async () => '' }; };
  const restore = quiet();
  const r = await dispatch({ GITHUB_TOKEN: 'tok' }, fetchImpl);
  restore();
  assert.deepEqual(r, { ok: true, status: 204 });
  assert.equal(call.url, 'https://api.github.com/repos/CyrailJR11/Precios-Gasolineras/actions/workflows/precios.yml/dispatches');
  assert.equal(call.opts.method, 'POST');
  assert.equal(call.opts.headers.Authorization, 'Bearer tok');
  assert.deepEqual(JSON.parse(call.opts.body), { ref: 'main' });
});

test('sin token no llama a GitHub', async () => {
  let called = false;
  const restore = quiet();
  const r = await dispatch({}, async () => { called = true; });
  restore();
  assert.equal(r.ok, false);
  assert.equal(called, false);
});

test('un token caducado (401) se informa como fallo', async () => {
  const restore = quiet();
  const r = await dispatch({ GITHUB_TOKEN: 'x' }, async () => ({ status: 401, text: async () => 'Bad credentials' }));
  restore();
  assert.equal(r.ok, false);
  assert.equal(r.status, 401);
  assert.match(r.error, /Bad credentials/);
});

test('la ejecución programada falla visiblemente si GitHub rechaza la petición', async () => {
  const pending = [];
  const ctx = { waitUntil: (p) => pending.push(p) };
  const restore = quiet();
  await worker.scheduled({}, {}, ctx);
  await assert.rejects(pending[0], /No se pudo lanzar la tarea/);
  restore();
});

// ---------- Puente al Ministerio ----------
import { puente, MINISTERIO } from '../../cloudflare/worker.js';

const pedir = (path, { token = 'secreto', method = 'GET' } = {}) => {
  const r = new Request('https://gasolina.example.workers.dev' + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} });
  Object.defineProperty(r, 'cf', { value: { colo: 'MAD' } });
  return r;
};
const ENV = { PROXY_TOKEN: 'secreto' };

test('puente: con el token pide al Ministerio la ruta de Cataluña y devuelve su respuesta tal cual', async () => {
  let pedido;
  const fetchImpl = async (url) => { pedido = url; return new Response('{"ListaEESSPrecio":[]}', { status: 200 }); };
  const res = await puente(pedir('/ministerio/FiltroCCAA/09'), ENV, fetchImpl);
  assert.equal(pedido, MINISTERIO + 'FiltroCCAA/09');
  assert.equal(res.status, 200);
  assert.equal(await res.text(), '{"ListaEESSPrecio":[]}');
  assert.equal(res.headers.get('X-Colo'), 'MAD');
});

test('puente: sin token, con otro token o sin secreto configurado responde 401 y no llama al Ministerio', async () => {
  let llamado = false;
  const fetchImpl = async () => { llamado = true; return new Response('{}'); };
  assert.equal((await puente(pedir('/ministerio/FiltroCCAA/09', { token: '' }), ENV, fetchImpl)).status, 401);
  assert.equal((await puente(pedir('/ministerio/FiltroCCAA/09', { token: 'otro' }), ENV, fetchImpl)).status, 401);
  assert.equal((await puente(pedir('/ministerio/FiltroCCAA/09', { token: 'secret' }), ENV, fetchImpl)).status, 401);
  assert.equal((await puente(pedir('/ministerio/FiltroCCAA/09'), {}, fetchImpl)).status, 401);
  assert.equal(llamado, false);
});

test('puente: no es un proxy abierto (solo rutas de precios de Cataluña y solo GET)', async () => {
  let llamado = false;
  const fetchImpl = async () => { llamado = true; return new Response('{}'); };
  for (const p of ['/ministerio/FiltroCCAA/13', '/ministerio/FiltroProvincia/28', '/ministerio/../../otra', '/ministerio/https://evil.example', '/otra', '/ministerio/FiltroCCAA/09/x']) {
    assert.equal((await puente(pedir(p), ENV, fetchImpl)).status, 404, p);
  }
  assert.equal((await puente(pedir('/ministerio/FiltroCCAA/09', { method: 'POST' }), ENV, fetchImpl)).status, 405);
  assert.equal(llamado, false);
  for (const pr of ['08', '17', '25', '43']) assert.equal((await puente(pedir(`/ministerio/FiltroProvincia/${pr}`), ENV, async () => new Response('{}'))).status, 200);
});

test('puente: si el Ministerio no responde devuelve 504 (el recolector pasa al respaldo)', async () => {
  const restore = quiet();
  const res = await puente(pedir('/ministerio/FiltroCCAA/09'), ENV, async () => { throw new TypeError('fetch failed'); });
  const res503 = await puente(pedir('/ministerio/FiltroCCAA/09'), ENV, async () => new Response('caído', { status: 503 }));
  restore();
  assert.equal(res.status, 504);
  assert.equal(res503.status, 503);
});

test('el Worker atiende peticiones (fetch) además de la tarea programada', () => {
  assert.equal(typeof worker.fetch, 'function');
  assert.equal(typeof worker.scheduled, 'function');
});
