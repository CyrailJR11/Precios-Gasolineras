// Integración: el recolector completo contra un servidor HTTP que imita al Ministerio,
// escribiendo en una carpeta temporal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile, mkdir } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run, completarCambios } from '../../scripts/collect.mjs';

const fixture = JSON.parse(readFileSync(new URL('../fixtures/ministerio-girona.json', import.meta.url), 'utf8'));
const clone = () => JSON.parse(JSON.stringify(fixture));
const silent = { warn() {}, log() {} };
const T0 = new Date('2026-11-17T21:00:00Z');
const hours = (n) => new Date(T0.getTime() + n * 3600_000);

// Servidor de prueba: responde lo que haya en `next` (cola) o, si está vacía, `body`
let server, base, body = fixture, next = [], requests = 0;
// Respaldo (preciosgasolina.es): por defecto también caído
let respaldo = { status: 503, body: '' }, respaldoRequests = 0;
before(async () => {
  server = createServer((req, res) => {
    if (req.url.startsWith('/respaldo')) {
      respaldoRequests++;
      res.writeHead(respaldo.status, { 'Content-Type': 'text/csv; charset=utf-8' });
      res.end(respaldo.body);
      return;
    }
    requests++;
    const r = next.shift() || { status: 200, body };
    res.writeHead(r.status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${server.address().port}/17`;
});
after(() => server.close());

async function tmp() {
  return mkdtemp(join(tmpdir(), 'gg-test-'));
}
const readJ = async (p) => JSON.parse(await readFile(p, 'utf8'));
const opts = (dataDir, now) => ({
  apiUrl: base, dataDir, now, log: silent, retry: { delayMs: 1, tries: 3 },
  respaldo: { url: base.replace(/\/17$/, '/respaldo.csv'), delayMs: 1, tries: 2, minEstaciones: 1 },
});

// CSV como el de preciosgasolina.es: dos comentarios, cabecera y filas (una de Madrid, que se descarta)
const CSV_HEADER = 'id_ministerio,rotulo,marca,direccion,municipio,provincia,codigo_ine_provincia,comunidad,latitud,longitud,gasolina_95_eur_l,gasolina_98_eur_l,gasoleo_a_eur_l,gasoleo_premium_eur_l,glp_eur_l,gnc_eur_kg,abierta_24h,ficha,adblue_eur_l,gasoleo_b_eur_l,hvo_eur_l,gnl_eur_kg,gasolina_95_e10_eur_l,gasolina_98_e10_eur_l';
const csv = (rows, fecha = '2026-11-18T07:10:00.123+00:00') => [
  '# Gasolineras de venta al público de España con sus precios de hoy (euros con impuestos).',
  `# Fuente: Gasolina hoy (preciosgasolina.es), con datos del Ministerio. Licencia CC BY 4.0 · Actualizado: ${fecha}`,
  CSV_HEADER,
  ...rows,
].join('\n') + '\n';
const CSV_OK = csv([
  '1001,Repsol,repsol,"Carrer Nou, 1",Girona,Girona,17,Cataluña,41.98,2.82,1.259,1.459,1.499,,,,no,https://preciosgasolina.es/gasolineras/x-1001/,,,,,,',
  '1003,Ballenoil,ballenoil,"Av. França, 2",Girona,Girona,17,Cataluña,41.99,2.83,1.249,,1.469,,,,si,https://preciosgasolina.es/gasolineras/x-1003/,,,,,,',
  '9999,Nueva,,"Carrer Major, 3",Figueres,Girona,17,Cataluña,42.26,2.96,1.300,,1.500,,,,si,https://preciosgasolina.es/gasolineras/x-9999/,,,,,,',
  '5,AVIA Garay,avia,"Avenida Garay, 23",Madrid,Madrid,28,Comunidad de Madrid,40.4,-3.7,1.525,,1.765,,,,no,https://preciosgasolina.es/gasolineras/x-5/,,,,,,',
]);

test('primera ejecución: crea latest.json, histórico por gasolinera y medias', async () => {
  body = fixture;
  const dir = await tmp();
  try {
    const r = await run(opts(dir, T0));
    assert.equal(r.stations, 7);

    const latest = await readJ(join(dir, 'latest.json'));
    assert.equal(latest.estaciones.length, 7);
    assert.equal(latest.ccaa, '09');
    assert.ok(latest.estaciones.every((e) => e.pr === '17'));
    assert.equal(latest.actualizado, T0.toISOString());
    assert.equal(latest.fechaMinisterio, '2026-11-17T22:00:00');
    assert.equal(latest.fuels.gA, 'Diésel');

    // Solo las gasolineras con algún combustible conocido tienen histórico (HAM no)
    const files = (await readdir(join(dir, 'h'))).sort();
    assert.deepEqual(files, ['1001.json', '1002.json', '1003.json', '1004.json', '1005.json', '1007.json']);
    assert.deepEqual((await readJ(join(dir, 'h', '1001.json'))).g95, [[T0.getTime() / 1000, 1.279]]);

    // Media de Gasolina 95: públicas 1001,1002,1003,1005,1007 (la restringida 1004 no cuenta)
    const avg = await readJ(join(dir, 'avg.json'));
    const expected = Math.round(((1.279 + 1.589 + 1.269 + 1.629 + 1.549) / 5) * 1000) / 1000;
    assert.deepEqual(avg['17'].g95, [[T0.getTime() / 1000, expected]]);
    assert.equal(avg['17'].glp, undefined, 'GLP solo en 1 gasolinera: sin media');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('segunda ejecución sin cambios de precio: no toca el histórico (idempotente)', async () => {
  body = fixture;
  const dir = await tmp();
  try {
    await run(opts(dir, T0));
    const before = await readFile(join(dir, 'h', '1002.json'), 'utf8');
    const r = await run(opts(dir, hours(1)));
    assert.equal(r.changed, 0);
    assert.equal(await readFile(join(dir, 'h', '1002.json'), 'utf8'), before);
    assert.equal((await readJ(join(dir, 'latest.json'))).actualizado, hours(1).toISOString());
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('cambio de precio y combustible retirado se reflejan en el histórico', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await run(opts(dir, T0));

    const changed = clone();
    const repsol = changed.ListaEESSPrecio.find((e) => e.IDEESS === '1002');
    repsol['Precio Gasolina 95 E5'] = '1,579';  // baja
    repsol['Precio Gasoleo Premium'] = '';      // deja de venderse
    body = changed;
    const r = await run(opts(dir, hours(1)));
    assert.equal(r.changed, 1);

    const h = await readJ(join(dir, 'h', '1002.json'));
    const t0 = T0.getTime() / 1000, t1 = t0 + 3600;
    assert.deepEqual(h.g95, [[t0, 1.589], [t1, 1.579]]);
    assert.deepEqual(h.gP, [[t0, 1.799], [t1, null]]);
    assert.deepEqual(h.gA, [[t0, 1.689]], 'el diésel no cambió');
    // latest.json lleva el último cambio para la flecha de la tarjeta
    const st = (await readJ(join(dir, 'latest.json'))).estaciones.find((s) => String(s.id) === '1002');
    assert.deepEqual(st.c, { g95: [1.589, t1] });
  } finally {
    body = fixture;
    await rm(dir, { recursive: true, force: true });
  }
});

test('el Ministerio falla dos veces y luego responde: se recupera', async () => {
  const dir = await tmp();
  try {
    requests = 0;
    next = [{ status: 500, body: 'error' }, { status: 200, body: '<html>mantenimiento</html>' }];
    await run(opts(dir, T0));
    assert.equal(requests, 3);
    assert.equal((await readJ(join(dir, 'latest.json'))).estaciones.length, 7);
  } finally {
    next = [];
    await rm(dir, { recursive: true, force: true });
  }
});

test('el Ministerio no responde nunca: falla sin estropear los datos existentes', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await run(opts(dir, T0));
    const before = await readFile(join(dir, 'latest.json'), 'utf8');
    next = [{ status: 503, body: '' }, { status: 503, body: '' }, { status: 503, body: '' }];
    respaldo = { status: 503, body: '' }; // el respaldo tampoco responde
    respaldoRequests = 0;
    await assert.rejects(run(opts(dir, hours(1))), /HTTP 503/);
    assert.equal(respaldoRequests, 2);
    assert.equal(await readFile(join(dir, 'latest.json'), 'utf8'), before);
  } finally {
    next = [];
    await rm(dir, { recursive: true, force: true });
  }
});

test('un id raro no se usa como nombre de fichero (path traversal)', async () => {
  const dir = await tmp();
  try {
    const evil = clone();
    evil.ListaEESSPrecio[0].IDEESS = '../../hack';
    body = evil;
    await run(opts(dir, T0));
    const files = await readdir(join(dir, 'h'));
    assert.ok(!files.some((f) => f.includes('hack')));
    await assert.rejects(readFile(join(dir, '..', 'hack.json')));
  } finally {
    body = fixture;
    await rm(dir, { recursive: true, force: true });
  }
});

test('un histórico ilegible no se sobrescribe (nunca se pierde) y el resto se actualiza', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await mkdir(join(dir, 'h'), { recursive: true });
    await writeFile(join(dir, 'h', '1001.json'), '{roto');
    const r = await run(opts(dir, T0));
    assert.ok(r.stations > 0);
    assert.equal(await readFile(join(dir, 'h', '1001.json'), 'utf8'), '{roto');
    assert.ok((await readdir(join(dir, 'h'))).every((f) => !f.includes('.tmp-')), 'no quedan temporales');
    assert.ok((await readJ(join(dir, 'h', '1003.json'))).g95.length > 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const cataluna = JSON.parse(readFileSync(new URL('../fixtures/ministerio-cataluna.json', import.meta.url), 'utf8'));

test('toda Cataluña: histórico de las 4 provincias y una media por provincia', async () => {
  const dir = await tmp();
  try {
    body = cataluna;
    const r = await run(opts(dir, T0));
    assert.equal(r.stations, 11);
    const latest = await readJ(join(dir, 'latest.json'));
    assert.deepEqual([...new Set(latest.estaciones.map((e) => e.pr))].sort(), ['08', '17', '25', '43']);
    assert.deepEqual((await readJ(join(dir, 'h', '2003.json'))).g95, [[T0.getTime() / 1000, 1.499]]);
    const avg = await readJ(join(dir, 'avg.json'));
    // Barcelona (2), Lleida y Tarragona (1) no llegan al mínimo de 3 gasolineras: sin media
    for (const pr of ['08', '25', '43']) assert.deepEqual(avg[pr], {});
    // La media de Girona no se mezcla con las demás provincias
    const expected = Math.round(((1.279 + 1.589 + 1.269 + 1.629 + 1.549) / 5) * 1000) / 1000;
    assert.deepEqual(avg['17'].g95, [[T0.getTime() / 1000, expected]]);
  } finally {
    body = fixture;
    await rm(dir, { recursive: true, force: true });
  }
});

test('un avg.json antiguo (solo Girona) se conserva como media de Girona', async () => {
  const dir = await tmp();
  try {
    body = cataluna;
    const old = T0.getTime() / 1000 - 86400;
    await writeFile(join(dir, 'avg.json'), JSON.stringify({ g95: [[old, 1.5]], gA: [[old, 1.6]] }));
    await run(opts(dir, T0));
    const avg = await readJ(join(dir, 'avg.json'));
    assert.equal(avg.g95, undefined);
    assert.deepEqual(avg['17'].g95[0], [old, 1.5]);
    assert.equal(avg['17'].g95.length, 2);
    assert.deepEqual(avg['17'].gA[0], [old, 1.6]);
  } finally {
    body = fixture;
    await rm(dir, { recursive: true, force: true });
  }
});

test('el Ministerio está caído: usa preciosgasolina.es y, cuando vuelve, vuelve al Ministerio solo', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await run(opts(dir, T0)); // copia del Ministerio
    const antes = await readJ(join(dir, 'latest.json'));
    const r1001 = antes.estaciones.find((s) => s.id === '1001');

    next = [{ status: 503, body: '' }, { status: 503, body: '' }, { status: 503, body: '' }];
    respaldo = { status: 200, body: CSV_OK };
    const r = await run(opts(dir, hours(10)));
    assert.equal(r.origen, 'preciosgasolina');
    const latest = await readJ(join(dir, 'latest.json'));
    assert.equal(latest.origen, 'preciosgasolina');
    assert.equal(latest.fechaDatos, '2026-11-18T07:10:00.123Z');
    assert.equal(latest.actualizado, hours(10).toISOString());
    assert.match(latest.atribucion, /Gasolina hoy \(preciosgasolina\.es\)/);
    assert.equal(latest.web, 'https://preciosgasolina.es/datos/');
    // Solo Cataluña (la de Madrid se descarta); las que el respaldo no trae conservan su último dato
    assert.deepEqual(latest.estaciones.map((s) => s.id), ['1001', '1003', '9999', '1002', '1004', '1005', '1006', '1007']);
    assert.deepEqual(latest.estaciones.find((s) => s.id === '1004'), antes.estaciones.find((s) => s.id === '1004'));
    // Precios del respaldo (los combustibles que no trae, con su último precio);
    // nombre, dirección, horario, CP y localidad de la copia del Ministerio
    const s1 = latest.estaciones.find((s) => s.id === '1001');
    assert.deepEqual(s1.p, { ...r1001.p, g95: 1.259, g98: 1.459, gA: 1.499 });
    for (const k of ['n', 'd', 'm', 'l', 'cp', 'h', 'lat', 'lon']) assert.deepEqual(s1[k], r1001[k], k);
    // Una gasolinera que no estaba en la copia se completa con lo que trae el CSV
    const nueva = latest.estaciones.find((s) => s.id === '9999');
    assert.equal(nueva.d, 'Carrer Major, 3');
    assert.equal(nueva.h, 'L-D: 24H');
    assert.equal(nueva.pr, '17');
    // El histórico apunta el precio nuevo y no marca como retirados los combustibles que el CSV no trae
    const h = await readJ(join(dir, 'h', '1001.json'));
    assert.deepEqual(h.g95.at(-1), [hours(10).getTime() / 1000, 1.259]);
    assert.ok(Object.values(h).every((arr) => arr.at(-1)[1] !== null));

    // El Ministerio vuelve: se usa otra vez él, sin tocar nada
    next = [];
    respaldoRequests = 0;
    const r2 = await run(opts(dir, hours(11)));
    assert.equal(r2.origen, 'ministerio');
    assert.equal(respaldoRequests, 0);
    const otra = await readJ(join(dir, 'latest.json'));
    assert.equal(otra.origen, 'ministerio');
    assert.equal(otra.atribucion, undefined);
    assert.equal(otra.estaciones.length, 7);
  } finally {
    next = [];
    respaldo = { status: 503, body: '' };
    await rm(dir, { recursive: true, force: true });
  }
});

test('si el Ministerio responde con un error que no es una caída (404), no se usa el respaldo', async () => {
  const dir = await tmp();
  try {
    next = [{ status: 404, body: '' }, { status: 404, body: '' }, { status: 404, body: '' }];
    respaldo = { status: 200, body: CSV_OK };
    respaldoRequests = 0;
    await assert.rejects(run(opts(dir, T0)), /HTTP 404/);
    assert.equal(respaldoRequests, 0);
  } finally {
    next = [];
    respaldo = { status: 503, body: '' };
    await rm(dir, { recursive: true, force: true });
  }
});

test('un CSV de respaldo con otro formato no se usa: se queda la última copia', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await run(opts(dir, T0));
    const before = await readFile(join(dir, 'latest.json'), 'utf8');
    next = [{ status: 503, body: '' }, { status: 503, body: '' }, { status: 503, body: '' }];
    respaldo = { status: 200, body: 'id,nombre\n1,x\n' };
    await assert.rejects(run(opts(dir, hours(1))), /HTTP 503/);
    assert.equal(await readFile(join(dir, 'latest.json'), 'utf8'), before);
  } finally {
    next = [];
    respaldo = { status: 503, body: '' };
    await rm(dir, { recursive: true, force: true });
  }
});

test('siempre el dato más reciente: un respaldo más viejo que la copia guardada no la sustituye', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await run(opts(dir, hours(12))); // copia del Ministerio de las 09:00 del 18/11 (hora UTC)
    const before = await readFile(join(dir, 'latest.json'), 'utf8');
    next = [{ status: 503, body: '' }, { status: 503, body: '' }, { status: 503, body: '' }];
    respaldo = { status: 200, body: CSV_OK }; // publicado a las 07:10 UTC del 18/11: más viejo
    await assert.rejects(run(opts(dir, hours(13))), /HTTP 503/);
    assert.equal(await readFile(join(dir, 'latest.json'), 'utf8'), before);
  } finally {
    next = [];
    respaldo = { status: 503, body: '' };
    await rm(dir, { recursive: true, force: true });
  }
});

test('el historial nunca se pierde: un histórico largo se conserva entero tras recoger del Ministerio', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await mkdir(join(dir, 'h'), { recursive: true });
    const viejo = { g95: Array.from({ length: 400 }, (_, i) => [1_700_000_000 + i * 86400, i === 200 ? null : 1.2 + (i % 7) / 100]) };
    await writeFile(join(dir, 'h', '1001.json'), JSON.stringify(viejo));
    await run(opts(dir, T0));
    const h = await readJ(join(dir, 'h', '1001.json'));
    assert.deepEqual(h.g95.slice(0, 400), viejo.g95);
    assert.equal(h.g95.length, 401);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('sin precios nuevos: la copia guardada se completa con las flechas sin tocar los precios', async () => {
  const dir = await tmp();
  try {
    body = fixture;
    await run(opts(dir, T0));
    const t0 = T0.getTime() / 1000;
    // Una copia antigua sin flechas y un histórico con una bajada
    const latest = await readJ(join(dir, 'latest.json'));
    for (const s of latest.estaciones) delete s.c;
    await writeFile(join(dir, 'latest.json'), JSON.stringify(latest));
    const st = latest.estaciones.find((s) => String(s.id) === '1002');
    await writeFile(join(dir, 'h', '1002.json'), JSON.stringify({ g95: [[t0 - 86400, st.p.g95 + 0.02], [t0, st.p.g95]] }));
    assert.ok(await completarCambios({ dataDir: dir, log: silent }) >= 1);
    const despues = await readJ(join(dir, 'latest.json'));
    const st2 = despues.estaciones.find((s) => String(s.id) === '1002');
    assert.deepEqual(st2.c.g95, [st.p.g95 + 0.02, t0]);
    assert.deepEqual(st2.p, st.p);
    assert.equal(despues.actualizado, latest.actualizado);
    // Repetirlo no cambia nada
    assert.equal(await completarCambios({ dataDir: dir, log: silent }), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('GitHub no llega al Ministerio: los precios oficiales llegan a través del Worker de Cloudflare', async () => {
  const dir = await tmp();
  // Servidor que hace de Worker: exige el token y devuelve la respuesta del Ministerio
  let pedidos = [];
  const worker = createServer((req, res) => {
    pedidos.push({ url: req.url, auth: req.headers.authorization });
    if (req.headers.authorization !== 'Bearer tok') { res.writeHead(401); res.end('{}'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(fixture));
  });
  await new Promise((ok) => worker.listen(0, '127.0.0.1', ok));
  const wurl = `http://127.0.0.1:${worker.address().port}`;
  // fetch que deja pasar el puente por http en la prueba (en producción solo se acepta https)
  try {
    next = [{ status: 503, body: '' }, { status: 503, body: '' }, { status: 503, body: '' }];
    respaldo = { status: 200, body: CSV_OK };
    respaldoRequests = 0;
    const r = await run({ ...opts(dir, T0), ccaa: '09', proxy: { url: wurl, token: 'tok' } });
    assert.equal(r.origen, 'ministerio');
    assert.equal(r.via, 'cloudflare');
    assert.equal(respaldoRequests, 0, 'no hace falta el respaldo');
    assert.deepEqual(pedidos.map((p) => p.url), ['/ministerio/FiltroCCAA/09']);
    assert.equal(pedidos[0].auth, 'Bearer tok');
    const latest = await readJ(join(dir, 'latest.json'));
    assert.equal(latest.origen, 'ministerio');
    assert.equal(latest.estaciones.length, 7);

    // Si el Worker tampoco llega, se usa el respaldo como siempre
    next = [{ status: 503, body: '' }, { status: 503, body: '' }, { status: 503, body: '' }];
    const r2 = await run({ ...opts(dir, hours(10)), ccaa: '09', proxy: { url: wurl, token: 'mal' } });
    assert.equal(r2.origen, 'preciosgasolina');
    assert.equal(respaldoRequests, 1);
  } finally {
    next = [];
    respaldo = { status: 503, body: '' };
    worker.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('el puente solo se activa con una dirección https y un token', async () => {
  const { proxyDesdeEntorno } = await import('../../scripts/collect.mjs');
  assert.equal(proxyDesdeEntorno({}), null);
  assert.equal(proxyDesdeEntorno({ MINISTERIO_PROXY_URL: 'https://x.workers.dev' }), null);
  assert.equal(proxyDesdeEntorno({ MINISTERIO_PROXY_URL: 'http://x.workers.dev', MINISTERIO_PROXY_TOKEN: 't' }), null);
  assert.deepEqual(proxyDesdeEntorno({ MINISTERIO_PROXY_URL: ' https://x.workers.dev/ ', MINISTERIO_PROXY_TOKEN: ' t ' }), { url: 'https://x.workers.dev', token: 't' });
});
