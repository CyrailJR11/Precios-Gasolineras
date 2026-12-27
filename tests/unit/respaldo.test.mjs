import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitCsvLine, parseRespaldo } from '../../scripts/respaldo.mjs';

const HEADER = 'id_ministerio,rotulo,marca,direccion,municipio,provincia,codigo_ine_provincia,comunidad,latitud,longitud,gasolina_95_eur_l,gasolina_98_eur_l,gasoleo_a_eur_l,gasoleo_premium_eur_l,glp_eur_l,gnc_eur_kg,abierta_24h,ficha,adblue_eur_l,gasoleo_b_eur_l,hvo_eur_l,gnl_eur_kg,gasolina_95_e10_eur_l,gasolina_98_e10_eur_l';
const csv = (rows, comment = '# Fuente: Gasolina hoy · Actualizado: 2026-12-08T19:10:00.26227+00:00') =>
  ['# Gasolineras de venta al público', comment, HEADER, ...rows].join('\n');

test('separa líneas CSV con comillas, comas dentro y comillas dobles', () => {
  assert.deepEqual(splitCsvLine('1,"Calle Anselm Clave, 5",,x'), ['1', 'Calle Anselm Clave, 5', '', 'x']);
  assert.deepEqual(splitCsvLine('"Bar ""El Pi""",2'), ['Bar "El Pi"', '2']);
});

test('convierte el CSV de preciosgasolina.es al formato de la web, solo con Cataluña', () => {
  const { fechaDatos, estaciones } = parseRespaldo(csv([
    '396,E.s.gelida,,"Calle Anselm Clave, 5176901",Gelida,Barcelona,08,Cataluña,41.433140,1.863810,1.399,1.599,1.649,,,,no,https://x/396/,0.999,,,,1.389,',
    '1538,3 Punt Tres,,"Mossen Jacinto Verdaguer, 83-85",Sant Joan Despí,Barcelona,08,Cataluña,41.374640,2.072840,1.549,1.699,1.739,,,,si,https://x/1538/,,,,,,',
    '5,AVIA Garay,avia,"Avenida Garay, 23",Artziniega,Álava,01,País Vasco,43.123360,-3.122530,1.525,1.655,1.765,1.815,,,no,https://x/5/,,1.445,,,,',
  ]), new Map(), { minEstaciones: 1 });
  assert.equal(fechaDatos, '2026-12-08T19:10:00.262Z');
  assert.equal(estaciones.length, 2);
  assert.deepEqual(estaciones[0], {
    id: '396', n: 'E.s.gelida', d: 'Calle Anselm Clave, 5176901', m: 'Gelida', l: 'Gelida', cp: '',
    lat: 41.43314, lon: 1.86381, h: '', r: 0, pr: '08',
    p: { g95: 1.399, g98: 1.599, e10: 1.389, gA: 1.649, adb: 0.999 },
  });
  assert.equal(estaciones[1].h, 'L-D: 24H');
});

test('conserva los datos descriptivos de la última copia del Ministerio y coge solo los precios', () => {
  const prev = { id: '396', n: 'Gelida', d: 'Calle Anselm Clavé, 51', m: 'Gelida', l: 'Gelida', cp: '08790', lat: 41.4, lon: 1.8, h: 'L-D: 06:00-22:00', r: 0, pr: '08', p: { g95: 1.5 } };
  const { estaciones } = parseRespaldo(csv([
    '396,E.s.gelida,,"Calle Anselm Clave, 5176901",Gelida,Barcelona,08,Cataluña,41.433140,1.863810,1.399,,1.649,,,,no,https://x/396/,,,,,,',
  ]), new Map([['396', prev]]), { minEstaciones: 1 });
  assert.deepEqual(estaciones[0], { ...prev, p: { g95: 1.399, gA: 1.649 } });
});

test('un «-» como nombre, en el CSV o en la última copia, se enseña como «Sin rótulo»', () => {
  const fila = '396,-,,Calle,Gelida,Barcelona,08,Cataluña,41.4,1.8,1.399,,1.649,,,,no,u,,,,,,';
  for (const previas of [new Map(), new Map([['396', { id: '396', n: '-', p: {} }]])]) {
    assert.equal(parseRespaldo(csv([fila]), previas, { minEstaciones: 1 }).estaciones[0].n, 'Sin rótulo');
  }
});

test('rechaza un CSV con otro formato, sin fecha o con muy pocas gasolineras', () => {
  assert.throws(() => parseRespaldo('id,nombre\n1,x\n'), /columnas esperadas/);
  assert.throws(() => parseRespaldo(csv(['396,X,,Calle,Gelida,Barcelona,08,Cataluña,41.4,1.8,1.399,,1.649,,,,no,u,,,,,,'], '# sin fecha'), new Map(), { minEstaciones: 1 }), /cuándo se actualizó/);
  assert.throws(() => parseRespaldo(csv(['396,X,,Calle,Gelida,Barcelona,08,Cataluña,41.4,1.8,1.399,,1.649,,,,no,u,,,,,,'])), /solo trae 1 gasolineras/);
});
