// Pruebas de API del Worker de Cloudflare: peticiones HTTP de verdad (Request/Response) contra su
// manejador, comprobando códigos de estado, cabeceras y cuerpo. Es lo que ve el recolector.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import worker, { PuenteMinisterio, LanzadorTarea, MINISTERIO } from '../../cloudflare/worker.js';

const BASE = 'https://gasolina-girona-cron.example.workers.dev';
const env = { PROXY_TOKEN: 'token-de-prueba' };
const pedir = (path, { method = 'GET', token = env.PROXY_TOKEN } = {}) =>
  new Request(BASE + path, { method, headers: token ? { Authorization: `Bearer ${token}` } : {} });

// Sin tocar la red: el manejador real (export default) para todo lo que se rechaza antes de llamar al Ministerio
const RECHAZOS = [
  ['GET', '/', env.PROXY_TOKEN, 404, 'No existe'],
  ['GET', '/otra/cosa', env.PROXY_TOKEN, 404, 'No existe'],
  ['POST', '/ministerio/FiltroCCAA/09', env.PROXY_TOKEN, 405, 'Solo GET'],
  ['DELETE', '/ministerio/FiltroCCAA/09', env.PROXY_TOKEN, 405, 'Solo GET'],
  ['GET', '/ministerio/FiltroCCAA/09', null, 401, 'No autorizado'],
  ['GET', '/ministerio/FiltroCCAA/09', 'otro', 401, 'No autorizado'],
  ['GET', '/ministerio/FiltroCCAA/13', env.PROXY_TOKEN, 404, 'Ruta no permitida'],
  ['GET', '/ministerio/FiltroProvincia/28', env.PROXY_TOKEN, 404, 'Ruta no permitida'],
  ['GET', '/ministerio/../../etc/passwd', env.PROXY_TOKEN, 404, 'No existe'],
  ['GET', '/ministerio/Listados/Provincias', env.PROXY_TOKEN, 404, 'Ruta no permitida'],
];

for (const [method, path, token, status, error] of RECHAZOS) {
  test(`${method} ${path} ${token ? (token === env.PROXY_TOKEN ? 'con token' : 'con otro token') : 'sin token'} → ${status}`, async () => {
    const res = await worker.fetch(pedir(path, { method, token }), env);
    assert.equal(res.status, status);
    assert.match(res.headers.get('content-type'), /^application\/json; charset=utf-8$/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await res.json(), { error });
  });
}

test('sin el secreto PROXY_TOKEN configurado, nadie pasa (ni con un token vacío)', async () => {
  for (const token of [null, '', 'cualquiera']) {
    const res = await worker.fetch(pedir('/ministerio/FiltroCCAA/09', { token }), {});
    assert.equal(res.status, 401);
  }
});

// Con un fetch falso en lugar del Ministerio
function ministerioFalso(respuesta) {
  const llamadas = [];
  const impl = async (url, init) => {
    llamadas.push({ url, init });
    if (respuesta instanceof Error) throw respuesta;
    return new Response(respuesta.body, { status: respuesta.status });
  };
  return Object.assign(impl, { llamadas });
}

for (const ruta of ['FiltroCCAA/09', 'FiltroProvincia/08', 'FiltroProvincia/17', 'FiltroProvincia/25', 'FiltroProvincia/43']) {
  test(`GET /ministerio/${ruta} con token → 200 con el JSON del Ministerio tal cual`, async () => {
    const cuerpo = '{"Fecha":"23/12/2026 10:00:00","ListaEESSPrecio":[{"IDEESS":"1"}],"ResultadoConsulta":"OK"}';
    const fetchImpl = ministerioFalso({ status: 200, body: cuerpo });
    const req = pedir('/ministerio/' + ruta);
    Object.defineProperty(req, 'cf', { value: { colo: 'MAD' } });
    const res = await new PuenteMinisterio(env.PROXY_TOKEN, fetchImpl).atender(req);
    assert.equal(res.status, 200);
    assert.equal(await res.text(), cuerpo, 'no toca los datos');
    assert.equal(res.headers.get('x-colo'), 'MAD', 'dice desde qué centro de Cloudflare se pidió');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(fetchImpl.llamadas[0].url, MINISTERIO + ruta);
    assert.equal(fetchImpl.llamadas[0].init.headers.Authorization, undefined, 'el token no se reenvía al Ministerio');
  });
}

test('si el Ministerio responde con error, el Worker devuelve el mismo código', async () => {
  const res = await new PuenteMinisterio(env.PROXY_TOKEN, ministerioFalso({ status: 503, body: 'caído' })).atender(pedir('/ministerio/FiltroCCAA/09'));
  assert.equal(res.status, 503);
  assert.equal(await res.text(), 'caído');
});

test('si no llega al Ministerio, 504 con un mensaje en JSON', async () => {
  const res = await new PuenteMinisterio(env.PROXY_TOKEN, ministerioFalso(new TypeError('fetch failed'))).atender(pedir('/ministerio/FiltroCCAA/09'));
  assert.equal(res.status, 504);
  assert.deepEqual(await res.json(), { error: 'El Ministerio no responde' });
});

test('PuenteMinisterio.permitida: solo las cinco rutas de precios de Cataluña', () => {
  const si = ['FiltroCCAA/09', 'FiltroProvincia/08', 'FiltroProvincia/17', 'FiltroProvincia/25', 'FiltroProvincia/43'];
  const no = ['FiltroCCAA/01', 'FiltroProvincia/28', 'FiltroCCAA/09/x', 'filtroccaa/09', '', 'FiltroCCAA/09?x=1'];
  for (const r of si) assert.equal(PuenteMinisterio.permitida(r), true, r);
  for (const r of no) assert.equal(PuenteMinisterio.permitida(r), false, r);
});

test('LanzadorTarea: POST a la API de GitHub con el contrato de workflow_dispatch', async () => {
  const llamadas = [];
  const lanzador = new LanzadorTarea('gh-token', async (url, init) => { llamadas.push({ url, init }); return new Response(null, { status: 204 }); });
  assert.deepEqual(await lanzador.lanzar(), { ok: true, status: 204 });
  const { url, init } = llamadas[0];
  assert.equal(url, 'https://api.github.com/repos/CyrailJR11/Precios-Gasolineras/actions/workflows/precios.yml/dispatches');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers.Authorization, 'Bearer gh-token');
  assert.equal(init.headers['X-GitHub-Api-Version'], '2022-11-28');
  assert.deepEqual(JSON.parse(init.body), { ref: 'main' });
});
