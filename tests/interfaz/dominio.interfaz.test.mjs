// Pruebas de interfaz del modelo (docs/dominio.mjs): el contrato público de cada clase, es decir,
// qué métodos ofrece, qué devuelven y cómo se combinan. Si alguien cambia una clase por dentro,
// estas pruebas siguen valiendo; si cambia lo que promete, fallan.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  Catalogo, Criterio, Filtro, Gasolinera, Orden, OrdenPorDistancia, OrdenPorLoQueCompensa, OrdenPorPrecio,
  PorCombustible, PorRadio, PorTexto, PorZona, Seleccion, SoloFavoritas, VentaRestringida, haversine,
} from '../../docs/dominio.mjs';

const GIRONA = { lat: 41.9794, lon: 2.8214 };
const datos = [
  { id: '1', n: 'Barata Lejos', d: 'Carrer Major 1', m: 'Figueres', l: 'Figueres', cp: '17600', pr: '17', lat: 42.2667, lon: 2.9611, r: 0, p: { g95: 1.40, gA: 1.50 } },
  { id: '2', n: 'Media Cerca', d: 'Avinguda Jaume I', m: 'Girona', l: 'Girona', cp: '17001', pr: '17', lat: 41.98, lon: 2.82, r: 0, p: { g95: 1.45 }, c: { g95: [1.50, 1798000000] } },
  { id: '3', n: 'Cara', d: 'Plaça Catalunya', m: 'Barcelona', l: '', cp: '08002', pr: '08', lat: 41.387, lon: 2.170, r: 0, p: { g95: 1.60, gA: 1.55 } },
  { id: '4', n: 'Socios Sólo', d: 'Polígon', m: 'Girona', l: 'Girona', cp: '17005', pr: '17', lat: null, lon: null, r: 1, p: { g95: 1.30 } },
];
const catalogo = () => new Catalogo(datos);
const ids = (sel) => sel.filas.map((g) => g.id);

// ---------- Gasolinera ----------

test('Gasolinera: ofrece sus datos con nombres claros y solo lectura', () => {
  const g = new Gasolinera(datos[0]);
  assert.equal(g.id, '1');
  assert.equal(g.nombre, 'Barata Lejos');
  assert.equal(g.direccion, 'Carrer Major 1');
  assert.equal(g.municipio, 'Figueres');
  assert.equal(g.lugar, 'Figueres');
  assert.equal(g.cp, '17600');
  assert.equal(g.provincia, '17');
  assert.equal(g.restringida, false);
  assert.equal(g.tieneUbicacion, true);
  assert.equal(g.precio('g95'), 1.40);
  assert.equal(g.precio('g98'), null, 'un combustible que no vende da null');
  assert.equal(g.vende('gA'), true);
  assert.deepEqual(g.combustibles(['gA', 'g98', 'g95']), ['gA', 'g95'], 'respeta el orden pedido');
  assert.equal(new Gasolinera(datos[2]).lugar, 'Barcelona', 'sin localidad, el municipio');
});

test('Gasolinera: exige id y precios', () => {
  assert.throws(() => new Gasolinera({}), TypeError);
  assert.throws(() => new Gasolinera({ id: '1' }), TypeError);
  assert.throws(() => new Gasolinera(null), TypeError);
});

test('Gasolinera.desde acepta datos en crudo o una Gasolinera (y no la duplica)', () => {
  const g = Gasolinera.desde(datos[0]);
  assert.ok(g instanceof Gasolinera);
  assert.equal(Gasolinera.desde(g), g);
});

test('Gasolinera: último cambio de precio, distancia, búsqueda y enlace a Maps', () => {
  const g = new Gasolinera(datos[1]);
  const c = g.ultimoCambio('g95');
  assert.equal(c.antes, 1.50);
  assert.equal(c.sube, false);
  assert.ok(Math.abs(c.cts - 5) < 1e-9);
  assert.ok(c.desde instanceof Date);
  assert.equal(new Gasolinera(datos[0]).ultimoCambio('g95'), null);

  assert.ok(g.distanciaA(GIRONA) < 1);
  assert.equal(new Gasolinera(datos[3]).distanciaA(GIRONA), Infinity, 'sin ubicar, infinitamente lejos');
  assert.equal(g.tieneDistancia, false);
  assert.equal(g.conDistancia(2.5).tieneDistancia, true);

  assert.equal(g.coincideCon('JAUME'), true, 'sin mayúsculas');
  assert.equal(new Gasolinera(datos[3]).coincideCon('solo'), true, 'sin tildes');
  assert.equal(g.coincideCon('Tarragona'), false);
  assert.equal(g.coincideCon(''), true, 'sin texto, todas');

  assert.match(g.urlMapa(), /^https:\/\/www\.google\.com\/maps\/dir\/\?api=1&destination=41\.98,2\.82$/);
  assert.match(new Gasolinera(datos[3]).urlMapa(), /destination=Pol%C3%ADgon%2C%2017005%20Girona$/, 'sin coordenadas, por la dirección');
});

test('Gasolinera.coincideCon: todas las palabras, en cualquier orden y con cualquier apóstrofo', () => {
  const seu = new Gasolinera({ ...datos[0], n: 'Repsol', d: 'Avinguda Valls', m: "Seu d'Urgell (La)", l: "Seu d'Urgell (La)" });
  const hosp = new Gasolinera({ ...datos[0], n: 'Cepsa', m: "Hospitalet de Llobregat (L')", l: '' });
  for (const q of ["la seu d'urgell", 'la seu d’urgell', 'seu urgell', 'urgell repsol', 'REPSOL, Valls', '  ']) assert.equal(seu.coincideCon(q), true, q);
  for (const q of ['l’hospitalet', "L'Hospitalet de Llobregat"]) assert.equal(hosp.coincideCon(q), true, q);
  assert.equal(seu.coincideCon('repsol girona'), false, 'falta una palabra');
});

test('haversine: Girona–Barcelona son unos 85 km en línea recta', () => {
  const km = haversine(GIRONA, { lat: 41.3874, lon: 2.1686 });
  assert.ok(km > 80 && km < 90, `${km}`);
});

// ---------- Criterios ----------

test('cada Criterio responde a acepta(gasolinera) con true o false', () => {
  const [lejos, cerca, cara, socios] = datos.map((d) => new Gasolinera(d));
  const casos = [
    [new PorCombustible('gA'), [true, false, true, false]],
    [new VentaRestringida(false), [true, true, true, false]],
    [new VentaRestringida(true), [true, true, true, true]],
    [new SoloFavoritas(['2', '3']), [false, true, true, false]],
    [new PorZona({ pr: '17' }), [true, true, false, true]],
    [new PorZona({ mu: 'Girona' }), [false, true, false, true]],
    [new PorZona({ co: 'Gironès' }, (m) => (m === 'Girona' ? 'Gironès' : 'Otra')), [false, true, false, true]],
    [new PorTexto('plaça'), [false, false, true, false]],
  ];
  for (const [criterio, esperado] of casos) {
    assert.ok(criterio instanceof Criterio);
    assert.deepEqual([lejos, cerca, cara, socios].map((g) => criterio.acepta(g)), esperado, criterio.constructor.name);
  }
});

test('PorRadio usa la distancia calculada; 0 quiere decir sin límite', () => {
  const g = new Gasolinera(datos[0]);
  assert.equal(new PorRadio(10).acepta(g.conDistancia(5)), true);
  assert.equal(new PorRadio(10).acepta(g.conDistancia(15)), false);
  assert.equal(new PorRadio(10).acepta(g), false, 'sin distancia no se puede decir que esté cerca');
  assert.equal(new PorRadio(0).acepta(g.conDistancia(500)), true);
});

// ---------- Órdenes ----------

test('cada Orden compara dos gasolineras para un combustible', () => {
  const a = new Gasolinera(datos[0]).conDistancia(30); // 1,40 a 30 km
  const b = new Gasolinera(datos[1]).conDistancia(1); //  1,45 a 1 km
  assert.ok(new OrdenPorPrecio().comparar(a, b, 'g95') < 0, 'por precio, la más barata antes');
  assert.ok(new OrdenPorDistancia().comparar(a, b, 'g95') > 0, 'por distancia, la más cerca antes');
  // Con 50 L, ir 30 km (60 km ida y vuelta, 3,6 L) no compensa por 5 céntimos
  assert.ok(new OrdenPorLoQueCompensa(50).comparar(a, b, 'g95') > 0, 'lo que compensa: la cercana');
  for (const O of [OrdenPorPrecio, OrdenPorDistancia, OrdenPorLoQueCompensa]) assert.ok(new O() instanceof Orden);
});

test('solo «Lo que compensa» cambia el podio (polimorfismo de Orden.podio)', () => {
  assert.equal(new OrdenPorPrecio().compensaDistancia, false);
  assert.equal(new OrdenPorDistancia().compensaDistancia, false);
  assert.equal(new OrdenPorLoQueCompensa().compensaDistancia, true);
  assert.equal(new OrdenPorLoQueCompensa(30).litros, 30);
});

// ---------- Filtro, Seleccion y Catalogo ----------

test('Filtro valida lo que recibe', () => {
  assert.throws(() => new Filtro({}), /combustible/);
  assert.throws(() => new Filtro({ combustible: 'g95', criterios: [() => true] }), /Criterio/);
  assert.throws(() => new Filtro({ combustible: 'g95', orden: (a, b) => a - b }), /Orden/);
});

test('Catalogo.seleccionar devuelve una Seleccion con las filas, la más barata, la media y el podio', () => {
  const sel = catalogo().seleccionar(new Filtro({ combustible: 'g95' }));
  assert.ok(sel instanceof Seleccion);
  assert.deepEqual(ids(sel), ['4', '1', '2', '3'], 'por precio');
  assert.equal(sel.length, 4);
  assert.equal(sel.vacia, false);
  assert.equal(sel.combustible, 'g95');
  assert.equal(sel.minimo, 1.30);
  assert.ok(Math.abs(sel.media - (1.30 + 1.40 + 1.45 + 1.60) / 4) < 1e-9);
  const { compensa, top } = sel.podio();
  assert.equal(compensa, false);
  assert.deepEqual(top.map((g) => g.id), ['4', '1', '2']);
});

test('el combustible siempre filtra: no salen las que no lo venden', () => {
  const sel = catalogo().seleccionar(new Filtro({ combustible: 'gA' }));
  assert.deepEqual(ids(sel), ['1', '3']);
});

test('los criterios se combinan (todos deben cumplirse)', () => {
  const sel = catalogo().seleccionar(new Filtro({
    combustible: 'g95', criterios: [new PorZona({ pr: '17' }), new VentaRestringida(false), new PorTexto('girona')],
  }));
  assert.deepEqual(ids(sel), ['2']);
});

test('con origen se calcula la distancia de cada una; el radio y el orden por distancia la usan', () => {
  const sel = catalogo().seleccionar(new Filtro({
    combustible: 'g95', origen: GIRONA, criterios: [new PorRadio(50)], orden: new OrdenPorDistancia(),
  }));
  assert.deepEqual(ids(sel), ['2', '1'], 'la de Barcelona (85 km) y la sin ubicar quedan fuera');
  assert.ok(sel.filas.every((g) => g.tieneDistancia));
});

test('con «Lo que compensa» el podio es el principio de la lista', () => {
  const sel = catalogo().seleccionar(new Filtro({
    combustible: 'g95', origen: GIRONA, criterios: [new VentaRestringida(false)], orden: new OrdenPorLoQueCompensa(50),
  }));
  const { compensa, top } = sel.podio();
  assert.equal(compensa, true);
  assert.deepEqual(top.map((g) => g.id), ids(sel).slice(0, 3));
  assert.equal(top[0].id, '2', 'la cercana compensa más que la barata lejana');
});

test('una selección vacía no inventa precios', () => {
  const sel = catalogo().seleccionar(new Filtro({ combustible: 'g95', criterios: [new PorTexto('no existe')] }));
  assert.equal(sel.vacia, true);
  assert.equal(sel.minimo, null);
  assert.equal(sel.media, null);
  assert.deepEqual(sel.podio().top, []);
});

test('Catalogo: buscar por id (texto o número), todas, tamaño y combustibles presentes', () => {
  const c = catalogo();
  assert.equal(c.tamano, 4);
  assert.equal(c.buscar('3').nombre, 'Cara');
  assert.equal(c.buscar(3).nombre, 'Cara');
  assert.equal(c.buscar('99'), null);
  assert.equal(c.todas().length, 4);
  assert.deepEqual(c.combustibles(['g98', 'gA', 'g95']), ['gA', 'g95']);
  assert.throws(() => c.seleccionar({ aplicar: () => [] }), /Filtro/);
});

test('polimorfismo: el Filtro acepta un criterio nuevo sin cambiar nada más', () => {
  class SoloConHorario24h extends Criterio {
    acepta(g) { return /24H/i.test(g.horario); }
  }
  const c = new Catalogo([...datos, { id: '5', n: 'Siempre abierta', h: 'L-D: 24H', p: { g95: 1.5 } }]);
  const sel = c.seleccionar(new Filtro({ combustible: 'g95', criterios: [new SoloConHorario24h()] }));
  assert.deepEqual(ids(sel), ['5']);
});
