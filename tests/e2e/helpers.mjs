// Datos de prueba deterministas para las pruebas E2E: se interceptan las peticiones de la web
// (copia horaria, histórico, medias y API en directo del Ministerio).
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { transform, FUEL_LABELS } from '../../docs/transform.mjs';

export const RAW = JSON.parse(readFileSync(new URL('../fixtures/ministerio-girona.json', import.meta.url), 'utf8'));
// Con toda Cataluña: 4 gasolineras más (2 en Barcelona, 1 en Lleida y 1 en Tarragona)
export const RAW_CAT = JSON.parse(readFileSync(new URL('../fixtures/ministerio-cataluna.json', import.meta.url), 'utf8'));
// La web pide una provincia (FiltroProvincia/17) o toda Cataluña (FiltroCCAA/09)
export const MINISTERIO = /energia\.serviciosmin\.gob\.es\/.*(FiltroProvincia\/\d{2}|FiltroCCAA\/09)$/;

/** Lo que respondería el Ministerio a esa URL: la provincia pedida o todo. */
export function forUrl(raw, url) {
  const m = /FiltroProvincia\/(\d{2})$/.exec(url);
  return m ? { ...raw, ListaEESSPrecio: raw.ListaEESSPrecio.filter((e) => e.IDProvincia === m[1]) } : raw;
}

// Centro de Girona: a menos de 10 km solo hay 1001, 1002 y 1003 (la más cercana es 1002)
export const GIRONA = { latitude: 41.9794, longitude: 2.8214 };

const HOUR = 3600;

/** Copia horaria: igual que el directo pero 1 céntimo más cara, para distinguir una de otra. */
export function snapshot({ hoursAgo = 1, bump = 0.01, raw = RAW } = {}) {
  const estaciones = transform(raw).map((s) => ({
    ...s,
    p: Object.fromEntries(Object.entries(s.p).map(([k, v]) => [k, Math.round((v + bump) * 1000) / 1000])),
  }));
  return {
    fuente: 'test',
    ccaa: '09',
    fechaMinisterio: '2026-11-17T21:00:00',
    actualizado: new Date(Date.now() - hoursAgo * HOUR * 1000).toISOString(),
    fuels: FUEL_LABELS,
    estaciones,
  };
}

/** Histórico de 30 días con un cambio de precio cada 3 días, terminando en el precio actual. */
export function history(id) {
  const st = transform(RAW_CAT).find((s) => s.id === id);
  const now = Math.floor(Date.now() / 1000);
  const h = {};
  for (const [k, v] of Object.entries(st?.p || {})) {
    h[k] = [];
    for (let d = 30; d >= 3; d -= 3) h[k].push([now - d * 86400, Math.round((v + 0.002 * (d % 9)) * 1000) / 1000]);
    h[k].push([now - 2 * HOUR, v]);
  }
  return h;
}

export function averages() {
  const now = Math.floor(Date.now() / 1000);
  return {
    17: {
      g95: [[now - 30 * 86400, 1.52], [now - 10 * 86400, 1.5], [now - HOUR, 1.48]],
      gA: [[now - 30 * 86400, 1.68], [now - HOUR, 1.65]],
    },
  };
}

/**
 * Prepara las rutas simuladas.
 *  live: 'ok' | 'fail' | { delay: ms } | (route) => void
 *  snap: 'ok' | 'fail' | objeto latest.json
 */
export async function mockData(page, { live = 'ok', snap = 'ok', liveBody = RAW } = {}) {
  const json = (route, body) => route.fulfill({
    status: 200,
    contentType: 'application/json; charset=utf-8',
    headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify(body),
  });

  await page.route('**/data/latest.json*', (route) =>
    snap === 'fail' ? route.fulfill({ status: 500, body: 'error' }) : json(route, snap === 'ok' ? snapshot() : snap));
  await page.route('**/data/avg.json*', (route) => json(route, averages()));
  await page.route('**/data/h/*.json*', (route) => {
    const id = new URL(route.request().url()).pathname.split('/').pop().replace('.json', '');
    return json(route, history(id));
  });
  await page.route(MINISTERIO, async (route) => {
    if (typeof live === 'function') return live(route);
    if (live === 'fail') return route.abort('failed');
    if (live && live.delay) await new Promise((r) => setTimeout(r, live.delay));
    return json(route, forUrl(liveBody, route.request().url()));
  });
}

/** Espera a que termine la consulta en directo (con éxito o sin él). */
export async function waitLiveSettled(page) {
  await page.waitForFunction(() => {
    const el = document.querySelector('#source');
    return el && el.getAttribute('aria-busy') === 'false' && el.dataset.kind && el.dataset.kind !== 'loading';
  });
}

/** Precios de las tarjetas visibles, en orden. */
export async function cardPrices(page) {
  return page.locator('.card .price .v').allTextContents();
}

export async function cardNames(page) {
  return (await page.locator('.card .name').allTextContents()).map((t) => t.replace(/\s*(Más barata|Restringida)/g, '').trim());
}

/** Despliega Provincia/Comarca/Municipio si están recogidos tras el botón de zona. */
export async function abrirZona(page) {
  const btn = page.locator('#zonaBtn');
  if ((await btn.getAttribute('aria-expanded')) !== 'true') await btn.click();
}

/** Si la cabecera se ha recogido al bajar por la lista, la despliega con su pestaña, como haría la persona. */
export async function mostrarFiltros(page) {
  // Primero, que la página deje de moverse: al cerrar la ficha el navegador devuelve el foco a la
  // tarjeta y puede hacer scroll, y ese scroll volvería a recoger la cabecera recién desplegada
  await page.waitForFunction(() => new Promise((ok) => {
    const y = scrollY;
    requestAnimationFrame(() => requestAnimationFrame(() => ok(scrollY === y)));
  }), null, { timeout: 5000 });
  const tab = page.locator('#topTab');
  if (await tab.isVisible() && (await tab.getAttribute('aria-expanded')) === 'false') await tab.click();
  await expect(page.locator('#favBtn')).toBeVisible();
  await expect(page.locator('#topBody')).not.toHaveAttribute('inert', '');
  // Espera a que acabe la animación de desplegar (si no, los colores a medio camino confunden a axe)
  await page.waitForFunction(() => document.getAnimations()
    .filter((a) => a.effect?.getComputedTiming().iterations !== Infinity)
    .every((a) => a.playState !== 'running'), null, { timeout: 5000 });
}
