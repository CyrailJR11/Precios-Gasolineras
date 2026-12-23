// Pruebas de interfaz de las fuentes de precios (scripts/fuentes.mjs): todas cumplen el mismo
// contrato —obtener() devuelve { estaciones, fechaDatos }— y se pueden usar unas en lugar de otras.
// La red se sustituye por un fetch falso que apunta qué se pidió.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  CadenaOficial, FuenteMinisterio, FuentePrecios, FuentePreciosGasolina, FuentePuenteCloudflare,
} from '../../scripts/fuentes.mjs';
import { API_CCAA } from '../../docs/transform.mjs';

const MINISTERIO = JSON.parse(readFileSync(new URL('../fixtures/ministerio-girona.json', import.meta.url), 'utf8'));
const silent = { warn() {}, log() {} };
const NOW = new Date('2026-12-23T10:00:00Z');

/** fetch falso: responde con `respuestas` en orden y guarda cada petición */
function fetchFalso(...respuestas) {
  const peticiones = [];
  const impl = async (url, init = {}) => {
    peticiones.push({ url, headers: init.headers || {} });
    const r = respuestas.length > 1 ? respuestas.shift() : respuestas[0];
    if (r instanceof Error) throw r;
    const cuerpo = typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
    return new Response(cuerpo, { status: r.status ?? 200 });
  };
  return Object.assign(impl, { peticiones });
}
const ok = (body = MINISTERIO) => ({ status: 200, body });
const caido = { status: 503, body: 'Service Unavailable' };
const rapido = { retry: { tries: 1, delayMs: 1 } };

const CSV = [
  '# Actualizado: 2026-12-23T07:10:00+00:00',
  'id_ministerio,rotulo,direccion,municipio,codigo_ine_provincia,latitud,longitud,gasolina_95_eur_l,gasoleo_a_eur_l,abierta_24h',
  '1001,Repsol,"Carrer Nou, 1",Girona,17,41.98,2.82,1.259,1.499,no',
].join('\n');

test('todas las fuentes son FuentePrecios y dicen su nombre y si son oficiales', () => {
  const casos = [
    [new FuenteMinisterio(), 'Ministerio', true, 'directo'],
    [new FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 't' } }), 'Worker de Cloudflare', true, 'cloudflare'],
    [new FuentePreciosGasolina(), /preciosgasolina\.es/, false, undefined],
  ];
  for (const [f, nombre, oficial, via] of casos) {
    assert.ok(f instanceof FuentePrecios);
    if (nombre instanceof RegExp) assert.match(f.nombre, nombre); else assert.equal(f.nombre, nombre);
    assert.equal(f.oficial, oficial);
    assert.equal(f.via, via);
    assert.equal(typeof f.obtener, 'function');
  }
});

test('contrato común: obtener() devuelve { estaciones, fechaDatos } en el formato de la app', async () => {
  const fuentes = [
    new FuenteMinisterio({ fetchImpl: fetchFalso(ok()), log: silent, ...rapido }),
    new FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 't' }, fetchImpl: fetchFalso(ok()), log: silent, ...rapido }),
    new FuentePreciosGasolina({ fetchImpl: fetchFalso({ body: CSV }), log: silent, opciones: { tries: 1, minEstaciones: 1 } }),
  ];
  for (const f of fuentes) {
    const r = await f.obtener({ now: NOW, previas: new Map() });
    assert.ok(Array.isArray(r.estaciones) && r.estaciones.length > 0, f.nombre);
    assert.ok(!Number.isNaN(new Date(r.fechaDatos).getTime()), `${f.nombre}: fechaDatos es una fecha`);
    for (const e of r.estaciones) {
      assert.equal(typeof e.id, 'string');
      assert.equal(typeof e.p, 'object');
      assert.ok(Object.values(e.p).every((v) => typeof v === 'number' && v > 0));
    }
    // Las oficiales también dan la respuesta en crudo (para la fecha del Ministerio)
    assert.equal('raw' in r, f.oficial, f.nombre);
  }
});

test('FuenteMinisterio pide a la API oficial de Cataluña; la fecha de los datos es la de ahora', async () => {
  const fetchImpl = fetchFalso(ok());
  const r = await new FuenteMinisterio({ fetchImpl, log: silent, ...rapido }).obtener({ now: NOW });
  assert.equal(fetchImpl.peticiones[0].url, API_CCAA + '09');
  assert.equal(fetchImpl.peticiones[0].headers.Authorization, undefined);
  assert.equal(r.fechaDatos, NOW.toISOString());
});

test('FuentePuenteCloudflare pide la misma ruta al Worker con el token, y como mucho 3 veces', async () => {
  const fetchImpl = fetchFalso(caido);
  const f = new FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 'tok' }, fetchImpl, log: silent, retry: { tries: 9, delayMs: 1 } });
  await assert.rejects(f.obtener({ now: NOW }), /HTTP 503/);
  assert.equal(fetchImpl.peticiones.length, 3);
  assert.equal(fetchImpl.peticiones[0].url, 'https://w.example/ministerio/FiltroCCAA/09');
  assert.equal(fetchImpl.peticiones[0].headers.Authorization, 'Bearer tok');
  assert.throws(() => new FuentePuenteCloudflare({ proxy: { url: 'https://w.example' } }), /token/);
});

test('FuentePreciosGasolina conserva de la copia anterior lo que el CSV no trae', async () => {
  const previas = new Map([['1001', { id: '1001', n: 'Repsol Girona', cp: '17001', h: 'L-D: 06:00-22:00', p: {} }]]);
  const f = new FuentePreciosGasolina({ fetchImpl: fetchFalso({ body: CSV }), log: silent, opciones: { tries: 1, minEstaciones: 1 } });
  const { estaciones, fechaDatos } = await f.obtener({ previas });
  assert.equal(fechaDatos, '2026-12-23T07:10:00.000Z');
  assert.equal(estaciones[0].n, 'Repsol Girona');
  assert.equal(estaciones[0].cp, '17001');
  assert.equal(estaciones[0].p.g95, 1.259);
});

test('CadenaOficial: si el Ministerio está caído, prueba el puente y dice por dónde llegó', async () => {
  const directo = new FuenteMinisterio({ fetchImpl: fetchFalso(caido), log: silent, ...rapido });
  const puente = new FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 't' }, fetchImpl: fetchFalso(ok()), log: silent, ...rapido });
  const r = await new CadenaOficial([directo, puente], { log: silent }).obtener({ now: NOW });
  assert.equal(r.fuente, puente);
  assert.equal(r.fuente.via, 'cloudflare');
  assert.ok(r.estaciones.length > 0);
});

test('CadenaOficial: un 4xx del Ministerio no es una caída, se para ahí y no prueba el puente', async () => {
  const puenteFetch = fetchFalso(ok());
  const cadena = new CadenaOficial([
    new FuenteMinisterio({ fetchImpl: fetchFalso({ status: 404, body: '' }), log: silent, ...rapido }),
    new FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 't' }, fetchImpl: puenteFetch, log: silent, ...rapido }),
  ], { log: silent });
  await assert.rejects(cadena.obtener({ now: NOW }), /HTTP 404/);
  assert.equal(puenteFetch.peticiones.length, 0);
});

test('CadenaOficial: si fallan todas, lanza el error del Ministerio directo', async () => {
  const cadena = new CadenaOficial([
    new FuenteMinisterio({ fetchImpl: fetchFalso(caido), log: silent, ...rapido }),
    new FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 't' }, fetchImpl: fetchFalso({ status: 401, body: '' }), log: silent, ...rapido }),
  ], { log: silent });
  await assert.rejects(cadena.obtener({ now: NOW }), /HTTP 503/);
});

test('CadenaOficial solo admite fuentes oficiales: el respaldo nunca se cuela como oficial', () => {
  assert.throws(() => new CadenaOficial([]), /oficial/);
  assert.throws(() => new CadenaOficial([new FuentePreciosGasolina()]), /oficial/);
  assert.throws(() => new CadenaOficial([{ oficial: true, obtener() {} }]), /oficial/);
});
