// Pruebas de API de lo que la web pide por HTTP: el servidor local (scripts/serve.mjs) y los
// ficheros de datos que deja el recolector (latest.json, avg.json y h/<id>.json).
// Comprueban el contrato entre el recolector y la web: si cambia el formato, fallan aquí antes
// de que la web se rompa.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { Catalogo, Filtro, Gasolinera } from '../../docs/dominio.mjs';
import { FUELS, PROVINCIAS } from '../../docs/transform.mjs';
import { normAvg } from '../../docs/series.mjs';

const PORT = 19000 + Math.floor(Math.random() * 1000);
const BASE = `http://127.0.0.1:${PORT}`;
let child;

before(async () => {
  const script = fileURLToPath(new URL('../../scripts/serve.mjs', import.meta.url));
  child = spawn(process.execPath, [script, String(PORT)], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, ko) => {
    child.stdout.on('data', (d) => d.toString().includes('localhost') && ok());
    child.on('exit', (c) => ko(new Error('el servidor terminó con código ' + c)));
    setTimeout(() => ko(new Error('el servidor no arrancó')), 10000);
  });
});
after(() => child?.kill());

const get = (path) => fetch(BASE + path);
const getJson = async (path) => {
  const r = await get(path);
  assert.equal(r.status, 200, path);
  assert.match(r.headers.get('content-type'), /^application\/json/, path);
  return r.json();
};

// ---------- Módulos de la web ----------

test('todos los módulos de la web se sirven como JavaScript y sin caché larga', async () => {
  const docs = fileURLToPath(new URL('../../docs/', import.meta.url));
  const modulos = readdirSync(docs).filter((f) => /\.m?js$/.test(f));
  assert.ok(modulos.includes('dominio.mjs') && modulos.includes('vistas.mjs'));
  for (const m of modulos) {
    const r = await get('/' + m);
    assert.equal(r.status, 200, m);
    assert.match(r.headers.get('content-type'), /^text\/javascript; charset=utf-8$/, m);
    assert.equal(r.headers.get('cache-control'), 'no-cache', m);
  }
});

test('index.html carga app.js como módulo y la CSP no deja cargar nada de fuera', async () => {
  const html = await (await get('/')).text();
  assert.match(html, /<script type="module" src="app\.js\?v=\d+"><\/script>/);
  const csp = html.match(/Content-Security-Policy" content="([^"]+)"/)[1];
  assert.match(csp, /script-src 'self'(;|$)/);
  assert.match(csp, /connect-src 'self' https:\/\/energia\.serviciosmin\.gob\.es(;|$)/);
});

// ---------- latest.json: estado actual de todas las gasolineras ----------

let latest;
test('GET /data/latest.json: cabecera con origen, fechas y combustibles', async () => {
  latest = await getJson('/data/latest.json');
  assert.ok(['ministerio', 'preciosgasolina'].includes(latest.origen), latest.origen);
  assert.equal(latest.ccaa, '09');
  for (const f of ['fechaDatos', 'actualizado']) assert.ok(!Number.isNaN(new Date(latest[f]).getTime()), f);
  assert.deepEqual(Object.keys(latest.fuels).sort(), Object.keys(FUELS).sort());
  assert.ok(Array.isArray(latest.estaciones) && latest.estaciones.length > 500, `${latest.estaciones?.length} gasolineras`);
  if (latest.origen === 'preciosgasolina') assert.match(latest.web, /^https:\/\/preciosgasolina\.es\//);
});

test('cada gasolinera de latest.json cumple el formato y se puede crear como Gasolinera', () => {
  const vistos = new Set();
  for (const e of latest.estaciones) {
    assert.match(String(e.id), /^\d+$/, 'id numérico (es nombre de fichero)');
    assert.ok(!vistos.has(e.id), `id repetido ${e.id}`); vistos.add(e.id);
    assert.ok(e.pr in PROVINCIAS, `provincia ${e.pr}`);
    assert.ok(e.r === 0 || e.r === 1);
    assert.ok((e.lat == null) === (e.lon == null), 'latitud y longitud van juntas');
    for (const [k, v] of Object.entries(e.p)) {
      assert.ok(k in FUELS, `combustible desconocido ${k}`);
      assert.ok(typeof v === 'number' && v > 0 && v < 10, `${e.id} ${k}=${v}`);
    }
    for (const [k, c] of Object.entries(e.c || {})) {
      assert.ok(Array.isArray(c) && c.length === 2 && typeof c[1] === 'number', `${e.id} cambio de ${k}`);
    }
    const g = new Gasolinera(e);
    assert.equal(g.id, String(e.id));
  }
});

test('con latest.json el catálogo da una lista ordenada y un podio para la Gasolina 95', () => {
  const sel = new Catalogo(latest.estaciones).seleccionar(new Filtro({ combustible: 'g95' }));
  assert.ok(sel.length > 100);
  const p = sel.precios;
  assert.ok(p.every((v, i) => i === 0 || p[i - 1] <= v), 'ordenada de más barata a más cara');
  assert.equal(sel.podio().top.length, 3);
});

// ---------- avg.json: media por provincia ----------

test('GET /data/avg.json: media de cada provincia por combustible, en series [ts, precio]', async () => {
  const avg = normAvg(await getJson('/data/avg.json'));
  for (const [pr, porComb] of Object.entries(avg)) {
    assert.ok(pr in PROVINCIAS, pr);
    for (const [k, serie] of Object.entries(porComb)) {
      assert.ok(k in FUELS, k);
      for (let i = 0; i < serie.length; i++) {
        const [ts, v] = serie[i];
        assert.ok(Number.isInteger(ts) && typeof v === 'number', `${pr} ${k} punto ${i}`);
        if (i) assert.ok(serie[i - 1][0] < ts, `${pr} ${k}: fechas en orden`);
      }
    }
  }
});

// ---------- h/<id>.json: histórico de cada gasolinera ----------

test('GET /data/h/<id>.json: histórico escalonado de las primeras gasolineras', async () => {
  for (const e of latest.estaciones.slice(0, 5)) {
    const h = await getJson(`/data/h/${e.id}.json`);
    for (const [k, serie] of Object.entries(h)) {
      assert.ok(k in FUELS, k);
      for (let i = 0; i < serie.length; i++) {
        const [ts, v] = serie[i];
        assert.ok(Number.isInteger(ts) && (v === null || typeof v === 'number'), `${e.id} ${k} punto ${i}`);
        if (i) assert.ok(serie[i - 1][0] <= ts, `${e.id} ${k}: fechas en orden`);
      }
    }
  }
});

test('un histórico que no existe da 404 (la ficha lo trata como «sin histórico»)', async () => {
  const r = await get('/data/h/0.json');
  assert.equal(r.status, 404);
});
