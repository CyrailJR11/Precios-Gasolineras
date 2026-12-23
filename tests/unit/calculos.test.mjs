import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ahorro, precioEfectivo, costeDesvio, mejorDia, DIAS } from '../../docs/calculos.mjs';

test('ahorro: positivo si es más barata que la media, negativo si es más cara', () => {
  assert.equal(ahorro(1.189, 1.420, 50), 11.55);
  assert.equal(ahorro(1.5, 1.42, 40), -3.2);
  assert.equal(ahorro(1.42, 1.42, 50), 0);
});

test('ahorro: null si falta algún dato', () => {
  assert.equal(ahorro(null, 1.4), null);
  assert.equal(ahorro(1.4, undefined), null);
  assert.equal(ahorro(1.4, 1.5, 0), null);
  assert.equal(ahorro(NaN, 1.5), null);
});

test('precioEfectivo: el desvío encarece; lejos y algo más barata puede no compensar', () => {
  assert.equal(precioEfectivo(1.3, 0), 1.3);
  // 20 km ida y vuelta a 6 L/100 km = 2,4 L más sobre 50 L
  assert.ok(Math.abs(precioEfectivo(1.3, 20, 50, 6) - 1.3 * (1 + 2.4 / 50)) < 1e-12);
  const cercaCara = precioEfectivo(1.35, 1);
  const lejosBarata = precioEfectivo(1.30, 25);
  assert.ok(cercaCara < lejosBarata, 'a 25 km no compensa ahorrar 5 céntimos');
  assert.equal(precioEfectivo(1.3, Infinity), Infinity);
});

test('costeDesvio: euros del viaje de ida y vuelta', () => {
  assert.equal(costeDesvio(1.5, 10, 6), 1.8);
});

const DIA = 86400;
// Lunes 7/9/2026 00:00 UTC
const LUNES = Date.UTC(2026, 8, 7) / 1000;

test('mejorDia: encuentra el día más barato de una serie que baja cada martes', () => {
  const serie = [];
  for (let w = 0; w < 20; w++) {
    serie.push([LUNES + w * 7 * DIA, 1.45]);           // lunes: sube
    serie.push([LUNES + (w * 7 + 1) * DIA, 1.40]);     // martes: baja
    serie.push([LUNES + (w * 7 + 2) * DIA, 1.45]);     // miércoles: vuelve a subir
  }
  const r = mejorDia(serie, LUNES + 20 * 7 * DIA);
  assert.equal(DIAS[r.mejor], 'martes');
  assert.ok(Math.abs(r.diferencia - 0.05) < 1e-9);
});

test('mejorDia: precio fijo, el día no importa', () => {
  const r = mejorDia([[LUNES, 1.4]], LUNES + 10 * 7 * DIA);
  assert.equal(r.diferencia, 0);
});

test('mejorDia: null con poco histórico o sin datos', () => {
  assert.equal(mejorDia([[LUNES, 1.4]], LUNES + 3 * 7 * DIA), null);
  assert.equal(mejorDia([], LUNES), null);
  assert.equal(mejorDia(undefined, LUNES), null);
  assert.equal(mejorDia([[LUNES, null]], LUNES + 10 * 7 * DIA), null);
});

test('mejorDia: solo mira las últimas semanas pedidas', () => {
  // Hace un año los martes eran baratos; las últimas 10 semanas el precio es fijo
  const serie = [];
  for (let w = 0; w < 30; w++) { serie.push([LUNES + w * 7 * DIA, 1.5]); serie.push([LUNES + (w * 7 + 1) * DIA, 1.3]); serie.push([LUNES + (w * 7 + 2) * DIA, 1.5]); }
  serie.push([LUNES + 30 * 7 * DIA, 1.45]);
  const r = mejorDia(serie, LUNES + 40 * 7 * DIA, 8);
  assert.equal(r.diferencia, 0);
});
