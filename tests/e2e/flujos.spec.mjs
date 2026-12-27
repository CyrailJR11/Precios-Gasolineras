// Flujos de uso en el móvil
import { test, expect } from '@playwright/test';
import { mockData, waitLiveSettled, cardPrices, cardNames, GIRONA, RAW, RAW_CAT, snapshot, abrirZona, mostrarFiltros } from './helpers.mjs';

/** Hora actual en Madrid, con decimales (p. ej. 9,5 = 9:30). */
const horaMadrid = () => {
  const [h, m] = new Date().toLocaleString('en-GB', { timeZone: 'Europe/Madrid', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).split(':').map(Number);
  return h + m / 60;
};

test.describe('carga de datos y barra de origen', () => {
  test('muestra los precios en directo del Ministerio, ordenados por precio', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);

    const src = page.locator('#source');
    await expect(src).toHaveAttribute('data-kind', 'live');
    await expect(src.locator('.src-main')).toHaveText(/^Actualizado hoy a las \d{2}:\d{2}$/);
    await expect(src.locator('.src-sub')).toHaveText('En directo del Ministerio');
    await expect(page.locator('#credit')).toBeHidden();

    // Gasolina 95 por defecto; la de venta restringida (1004) sale siempre, con su etiqueta
    await expect.poll(() => cardPrices(page)).toEqual(['1,199', '1,269', '1,279', '1,549', '1,589', '1,629']);
    await expect.poll(() => cardNames(page)).toEqual(['Cooperativa Agrícola', 'Petrem', 'Ballenoil', 'Galp', 'Repsol', 'Shell']);
    await expect(page.locator('#summary')).toContainText('1,199 €/L');
    await expect(page.locator('#summary')).toContainText('6');
    await expect(page.locator('.card').first()).toContainText('Más barata');
  });

  test('primero enseña la copia horaria y luego la sustituye por el directo', async ({ page }) => {
    await mockData(page, { live: { delay: 2500 } });
    await page.goto('/');
    const src = page.locator('#source');
    // Copia (1 céntimo más cara) mientras se consulta
    await expect(page.locator('.card .price .v').first()).toHaveText('1,209');
    await expect(src.locator('.src-sub')).toHaveText('Copia del Ministerio · consultando al Ministerio…');
    // Llega el directo
    await expect(src).toHaveAttribute('data-kind', 'live', { timeout: 10_000 });
    await expect(page.locator('.card .price .v').first()).toHaveText('1,199');
  });

  test('si el Ministerio no responde, se queda la copia horaria y lo indica; tocar reintenta', async ({ page }) => {
    let liveOk = false;
    await mockData(page, {
      live: (route) => liveOk
        ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(RAW) })
        : route.abort('failed'),
    });
    await page.goto('/');
    await waitLiveSettled(page);

    const src = page.locator('#source');
    await expect(src).toHaveAttribute('data-kind', 'error');
    await expect(src.locator('.src-sub')).toHaveText('Copia del Ministerio · ahora no responde, toca para reintentar');
    await expect(page.locator('.card')).toHaveCount(6);
    await expect(page.locator('.card .price .v').first()).toHaveText('1,209');

    liveOk = true;
    await src.click();
    await expect(src).toHaveAttribute('data-kind', 'live');
    await expect(page.locator('.card .price .v').first()).toHaveText('1,199');
  });

  test('si ya había directo y la consulta siguiente falla, lo dice y al reintentar vuelve', async ({ page }) => {
    let ok = true;
    await mockData(page, { live: (route) => (ok
      ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(RAW) })
      : route.abort('failed')) });
    await page.goto('/');
    await waitLiveSettled(page);
    const src = page.locator('#source');
    await expect(src).toHaveAttribute('data-kind', 'live');

    ok = false;
    await src.click();
    await expect(src).toHaveAttribute('data-kind', 'error');
    await expect(src.locator('.src-sub')).toHaveText('Ministerio · ahora no responde, toca para reintentar');
    // Los precios en directo que ya tenía se siguen viendo
    await expect(page.locator('.card .price .v').first()).toHaveText('1,199');

    ok = true;
    await src.click();
    await expect(src).toHaveAttribute('data-kind', 'live');
    await expect(src.locator('.src-sub')).toHaveText('En directo del Ministerio');
  });

  test('sin copia horaria, funciona solo con el directo', async ({ page }) => {
    await mockData(page, { snap: 'fail' });
    await page.goto('/');
    await waitLiveSettled(page);
    await expect(page.locator('#source')).toHaveAttribute('data-kind', 'live');
    await expect(page.locator('.card')).toHaveCount(6);
  });

  test('si fallan las dos fuentes, avisa al usuario', async ({ page }) => {
    await mockData(page, { snap: 'fail', live: 'fail' });
    await page.goto('/');
    await expect(page.locator('#status')).toContainText('No se han podido cargar los datos');
    await expect(page.locator('#source')).toContainText('Toca para reintentar');
    await expect(page.locator('.card')).toHaveCount(0);
  });

  test('una copia de ayer dice «ayer a las…»', async ({ page }) => {
    // Justo 24 h antes siempre es ayer, sea la hora que sea
    await mockData(page, { live: 'fail', snap: snapshot({ hoursAgo: 24 }) });
    await page.goto('/');
    await waitLiveSettled(page);
    await expect(page.locator('#source .src-main')).toHaveText(/^Actualizado ayer a las \d{2}:\d{2}$/);
  });

  test('una copia de hace días dice «el 2 dic a las 13:09», sin mezclar formatos', async ({ page }) => {
    await mockData(page, { live: 'fail', snap: snapshot({ hoursAgo: 24 * 6 + 3 }) });
    await page.goto('/');
    await waitLiveSettled(page);
    await expect(page.locator('#source .src-main')).toHaveText(/^Actualizado el \d{1,2} [a-z]{3,4} a las \d{2}:\d{2}$/);
  });

  test('con el Ministerio caído enseña los precios de preciosgasolina.es, lo dice y los cita', async ({ page }) => {
    const publicado = new Date(Date.now() - 7 * 3600_000); // hace 7 h
    const snap = { ...snapshot(), origen: 'preciosgasolina', fechaDatos: publicado.toISOString(), web: 'https://preciosgasolina.es/datos/' };
    await mockData(page, { live: 'fail', snap });
    await page.goto('/');
    await waitLiveSettled(page);

    const src = page.locator('#source');
    await expect(src).toHaveAttribute('data-kind', 'error');
    // La hora es la de los precios publicados, no la de la última comprobación
    await expect(src.locator('.src-main')).toHaveText(/^Actualizado (hoy|ayer) a las \d{2}:\d{2}$/);
    await expect(src.locator('.src-sub')).toHaveText('Desde preciosgasolina.es · el Ministerio no responde, toca para reintentar');
    const credit = page.locator('#credit');
    await expect(credit).toBeVisible();
    // Plegada en una sola línea para no ocupar pantalla en el móvil
    const resumen = credit.locator('summary');
    await expect(resumen).toHaveText('Fuente: Gasolina hoy (preciosgasolina.es)');
    expect((await credit.boundingBox()).height).toBeLessThanOrEqual(44);
    await expect(credit.locator('.credit-more')).toBeHidden();
    await resumen.click();
    await expect(credit.locator('.credit-more')).toBeVisible();
    await expect(credit).toContainText('Precios de Gasolina hoy (preciosgasolina.es), con datos del Ministerio para la Transición Ecológica y el Reto Demográfico (Geoportal de Gasolineras).');
    await expect(credit).toContainText(/Datos de (hoy|ayer) a las \d{2}:\d{2}\. Licencia CC BY 4\.0\./);
    const link = credit.getByRole('link', { name: 'Gasolina hoy (preciosgasolina.es)' });
    await expect(link).toHaveAttribute('href', 'https://preciosgasolina.es/datos/');
    await expect(link).toHaveAttribute('rel', 'noopener');
    await expect(page.locator('.card')).toHaveCount(6);
  });

  test('cuando el Ministerio vuelve, pasa solo al directo y quita la cita de preciosgasolina.es', async ({ page }) => {
    let liveOk = false;
    const snap = { ...snapshot(), origen: 'preciosgasolina', fechaDatos: new Date(Date.now() - 3600_000).toISOString(), web: 'https://preciosgasolina.es/datos/' };
    await mockData(page, {
      snap,
      live: (route) => liveOk
        ? route.fulfill({ status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(RAW) })
        : route.abort('failed'),
    });
    await page.goto('/');
    await waitLiveSettled(page);
    await expect(page.locator('#credit')).toBeVisible();

    liveOk = true;
    await page.locator('#source').click();
    await expect(page.locator('#source')).toHaveAttribute('data-kind', 'live');
    await expect(page.locator('#source .src-sub')).toHaveText('En directo del Ministerio');
    await expect(page.locator('#credit')).toBeHidden();
    await expect(page.locator('.card .price .v').first()).toHaveText('1,199');
  });
});

test.describe('filtros', () => {
  test.beforeEach(async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
  });

  test('cambiar de combustible reordena la lista', async ({ page }) => {
    await page.getByRole('radio', { name: 'Diésel', exact: true }).click();
    await expect.poll(() => cardPrices(page)).toEqual(['1,450', '1,589', '1,599', '1,659', '1,689', '1,729']);
    await page.getByRole('radio', { name: 'GLP / Autogás' }).click();
    await expect.poll(() => cardNames(page)).toEqual(['Petrem']);
  });

  test('combustible que solo vende una gasolinera restringida: sale con su etiqueta', async ({ page }) => {
    await page.getByRole('radio', { name: /Gasóleo B/ }).click();
    await expect(page.locator('.card')).toHaveCount(1);
    await expect(page.locator('.card')).toContainText('Restringida');
  });

  test('la venta restringida se incluye siempre y su casilla no se ve', async ({ page }) => {
    await expect(page.getByLabel('Incluir venta restringida')).toBeHidden();
    await expect(page.locator('.card')).toHaveCount(6);
    await expect(page.locator('.card').first()).toContainText('Cooperativa Agrícola');
    await expect(page.locator('.card').first()).toContainText('1,199');
  });

  test('filtrar por municipio', async ({ page }) => {
    await abrirZona(page);

    await page.getByLabel('Municipio').selectOption('Figueres');
    await expect.poll(() => cardNames(page)).toEqual(['Cooperativa Agrícola', 'Shell']);
    // El municipio está dentro de su comarca: para ir a otra comarca se vuelve a «Todas»
    await expect(page.getByLabel('Comarca', { exact: true })).toHaveValue('Alt Empordà');
    await abrirZona(page);

    await page.getByLabel('Comarca', { exact: true }).selectOption('');
    await abrirZona(page);

    await page.getByLabel('Municipio').selectOption('Girona');
    await expect.poll(() => cardNames(page)).toEqual(['Ballenoil', 'Repsol']);
    await abrirZona(page);

    await page.getByLabel('Provincia', { exact: true }).selectOption('');
    await expect(page.getByLabel('Municipio')).toHaveValue('');
    await expect(page.locator('.card')).toHaveCount(6);
  });

  test('buscar por marca o dirección, sin importar acentos ni mayúsculas', async ({ page }) => {
    const q = page.getByLabel('Buscar marca o dirección');
    await q.fill('REPSOL');
    await expect(page.locator('.card')).toHaveCount(1);
    await q.fill('dali');
    await expect.poll(() => cardNames(page)).toEqual(['Shell']);
    // Varias palabras en cualquier orden, y el apóstrofo curvo que escribe el iPhone
    await q.fill('girona repsol');
    await expect.poll(() => cardNames(page)).toEqual(['Repsol']);
    await q.fill('girona zzzz');
    await expect(page.locator('.card')).toHaveCount(0);
    await q.fill('zzzz');
    await expect(page.locator('.card')).toHaveCount(0);
    await q.fill('');
    await expect(page.locator('.card')).toHaveCount(6);
  });

  test('las preferencias (combustible y municipio) se recuerdan al volver', async ({ page }) => {
    await page.getByRole('radio', { name: 'Diésel', exact: true }).click();
    await abrirZona(page);

    await page.getByLabel('Municipio').selectOption('Girona');
    await page.reload();
    await waitLiveSettled(page);
    await expect(page.getByRole('radio', { name: 'Diésel', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByLabel('Provincia', { exact: true })).toHaveValue('17');
    await expect(page.getByLabel('Comarca', { exact: true })).toHaveValue('Gironès');
    await expect(page.getByLabel('Municipio')).toHaveValue('Girona');
    await expect.poll(() => cardPrices(page)).toEqual(['1,599', '1,689']);
  });
});

test.describe('cerca de mí', () => {
  test('ordena por precio dentro del radio y luego por distancia', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(GIRONA);
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);

    await page.getByRole('button', { name: 'Cerca de mí' }).click();
    await expect(page.getByRole('button', { name: 'Cerca de mí' })).toHaveAttribute('aria-pressed', 'true');
    for (const z of ['Provincia', 'Comarca', 'Municipio']) await expect(page.getByLabel(z, { exact: true })).toBeDisabled();

    // Radio 10 km por defecto: solo 3 gasolineras
    await expect.poll(() => cardNames(page)).toEqual(['Petrem', 'Ballenoil', 'Repsol']);
    await expect(page.locator('.card .meta').first()).toContainText('km');

    await page.getByLabel('Ordenar por').selectOption('dist');
    await expect.poll(() => cardNames(page)).toEqual(['Repsol', 'Ballenoil', 'Petrem']);

    await page.getByLabel('Radio').selectOption('50');
    await expect(page.locator('.card')).toHaveCount(6);

    // Desactivar vuelve al filtro por municipio
    await page.getByRole('button', { name: 'Cerca de mí' }).click();
    for (const z of ['Provincia', 'Comarca', 'Municipio']) await expect(page.getByLabel(z, { exact: true })).toBeEnabled();
    await expect(page.locator('#nearControls')).toBeHidden();
  });

  test('al volver a activarlo usa la ubicación nueva, no la de la primera vez', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(GIRONA);
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    const btn = page.getByRole('button', { name: 'Cerca de mí' });
    await btn.click();
    await expect.poll(() => cardNames(page)).toEqual(['Petrem', 'Ballenoil', 'Repsol']);
    await btn.click();
    await expect(page.locator('.card')).toHaveCount(6);

    await context.setGeolocation({ latitude: 42.2667, longitude: 2.9611 }); // Figueres
    await btn.click();
    await expect.poll(() => cardNames(page)).toEqual(['Cooperativa Agrícola', 'Shell']);
  });

  test('al volver a la app con «Cerca de mí» activo se actualiza; si falla, sigue con la última y lo dice', async ({ page }) => {
    await page.addInitScript(() => {
      window.__pos = { latitude: 41.9794, longitude: 2.8214 };
      navigator.geolocation.getCurrentPosition = (ok, ko) => setTimeout(() => (window.__pos
        ? ok({ coords: window.__pos }) : ko({ code: 3, message: 'timeout' })), 20);
    });
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    const volver = (pos) => page.evaluate((p) => { window.__pos = p; document.dispatchEvent(new Event('visibilitychange')); }, pos);
    await page.getByRole('button', { name: 'Cerca de mí' }).click();
    await expect.poll(() => cardNames(page)).toEqual(['Petrem', 'Ballenoil', 'Repsol']);

    await volver({ latitude: 42.2667, longitude: 2.9611 });
    await expect.poll(() => cardNames(page)).toEqual(['Cooperativa Agrícola', 'Shell']);

    await volver(null);
    await expect(page.locator('#status')).toContainText('No se ha podido actualizar tu ubicación');
    await expect(page.getByRole('button', { name: 'Cerca de mí' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.card')).toHaveCount(2);

    await volver({ latitude: 41.9794, longitude: 2.8214 });
    await expect(page.locator('#status')).toHaveText('');
    await expect.poll(() => cardNames(page)).toEqual(['Petrem', 'Ballenoil', 'Repsol']);
  });

  test('sin permiso de ubicación, explica qué pasa y no se queda bloqueado', async ({ page, context }) => {
    await context.clearPermissions();
    await page.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (_ok, ko) => setTimeout(() => ko({ code: 1, message: 'denied' }), 50);
    });
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.getByRole('button', { name: 'Cerca de mí' }).click();
    await expect(page.locator('#status')).toContainText('Permiso de ubicación denegado');
    await expect(page.getByRole('button', { name: 'Cerca de mí' })).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('.card')).toHaveCount(6);
  });
});

test.describe('ficha de gasolinera', () => {
  test.beforeEach(async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card', { hasText: 'Repsol' }).click();
  });

  test('muestra precios, horario y enlace para llegar', async ({ page }) => {
    const dlg = page.locator('#detail');
    await expect(dlg).toBeVisible();
    await expect(dlg.locator('#dTitle')).toHaveText('Repsol');
    await expect(dlg.locator('#dAddr')).toContainText('Carretera N-II Km. 710');
    await expect(dlg.locator('#dHours')).toContainText('06:00-22:00');
    await expect(dlg.locator('#dPrices .stat')).toHaveCount(4);
    await expect(dlg.getByRole('link', { name: 'Cómo llegar' }))
      .toHaveAttribute('href', 'https://www.google.com/maps/dir/?api=1&destination=41.99,2.82');
  });

  test('gráfico del histórico: líneas, leyenda, periodos y tooltip', async ({ page }) => {
    const chart = page.locator('#chart');
    await expect(chart.locator('svg path.line:not(.ref)')).toHaveCount(1);
    await expect(chart.locator('svg path.line.ref')).toHaveCount(1);
    await expect(chart.locator('.legend')).toContainText('Media provincia');

    for (const label of ['7 días', '90 días', '1 año', '30 días']) {
      await page.locator('#dRange').getByRole('radio', { name: label }).click();
      await expect(page.locator('#dRange').getByRole('radio', { name: label })).toHaveAttribute('aria-checked', 'true');
      await expect(chart.locator('svg path.line:not(.ref)')).toHaveAttribute('d', /^M/);
    }

    // La caja de «cuánto me ahorro» empuja el gráfico hacia abajo: se lleva a la vista antes de pasar el dedo
    await chart.locator('svg').scrollIntoViewIfNeeded();
    const box = await chart.locator('svg').boundingBox();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    await expect(chart.locator('.tip')).toBeVisible();
    await expect(chart.locator('.tip')).toContainText('€/L');
    await expect(chart.locator('.tip')).toContainText('Media');
    // El globo va en la franja de encima del gráfico: no tapa las líneas
    const tip = await chart.locator('.tip').boundingBox();
    expect(tip.y + tip.height).toBeLessThanOrEqual(box.y + 1);
    expect(tip.x).toBeGreaterThanOrEqual(box.x - 1);
    expect(tip.x + tip.width).toBeLessThanOrEqual(box.x + box.width + 1);

    // Cambiar de combustible en el gráfico
    await page.locator('#dFuelChips').getByRole('radio', { name: 'Diésel', exact: true }).click();
    await expect(page.locator('#dFuelChips').getByRole('radio', { name: 'Diésel', exact: true })).toHaveAttribute('aria-checked', 'true');
  });

  test('si el histórico de una ficha falla tarde, no borra el de la que está abierta', async ({ page }) => {
    await page.locator('#dClose').click();
    let fallar;
    const espera = new Promise((r) => { fallar = r; });
    const id = await page.locator('.card', { hasText: 'Shell' }).getAttribute('data-id');
    await page.route(`**/data/h/${id}.json*`, async (route) => { await espera; await route.abort('failed'); });
    await page.locator('.card', { hasText: 'Shell' }).click();
    await page.locator('#dClose').click();
    await page.locator('.card', { hasText: 'Repsol' }).click();
    // Sin histórico, la tabla se quedaría solo con el precio de hoy
    const filas = page.locator('#dTable tr');
    await expect.poll(() => filas.count()).toBeGreaterThan(5);
    const antes = await filas.count();
    const fallo = page.waitForEvent('requestfailed', (r) => r.url().includes(`/h/${id}.json`));
    fallar();
    await fallo;
    await page.waitForTimeout(100);
    expect(await filas.count()).toBe(antes);
  });

  test('tabla de cambios de precio como alternativa al gráfico', async ({ page }) => {
    await page.getByText('Ver cambios de precio en tabla').click();
    const rows = page.locator('#dTable tr');
    expect(await rows.count()).toBeGreaterThan(5);
    await expect(rows.nth(1)).toContainText('1,589 €');
  });

  test('la tabla sigue el periodo elegido, sin avisos de falta de datos', async ({ page }) => {
    // El histórico de prueba empieza hace 30 días
    await page.getByText('Ver cambios de precio en tabla').click();
    const rows = page.locator('#dTable tr');
    const range = page.locator('#dRange');
    await range.getByRole('radio', { name: '7 días' }).click();
    await expect(rows).toHaveCount(5); // cabecera + precio al empezar + 3 cambios
    await range.getByRole('radio', { name: '1 año' }).click();
    await expect(rows).toHaveCount(12);
    await expect(page.locator('#chart')).not.toContainText('Solo hay datos');
  });

  test('el eje de fechas abarca el periodo elegido aunque haya menos datos', async ({ page }) => {
    const labels = page.locator('#chart svg text.axis-label.month');
    const hace = (dias, opts) => new Date(Date.now() - dias * 86400_000)
      .toLocaleString('es-ES', { timeZone: 'Europe/Madrid', ...opts }).replace('.', '');
    // 7 días: el primer día rotulado es el de hace 7 días si de él queda al menos medio día
    // en el eje (antes de las 12:00 en Madrid) y, si no, el de hace 6 días
    await page.locator('#dRange').getByRole('radio', { name: '7 días' }).click();
    const primero = horaMadrid() <= 12 ? 7 : 6;
    await expect(labels.first()).toHaveText(new RegExp(` ${hace(primero, { day: 'numeric' })}$`));
    // 90 días: aparece el mes de hace 60 días, aunque el histórico de prueba sea más corto
    await page.locator('#dRange').getByRole('radio', { name: '90 días' }).click();
    await expect(labels.filter({ hasText: new RegExp(`^${hace(60, { month: 'short' }).slice(0, 3)}$`) })).toHaveCount(1);
  });

  test('con «1 año» el eje muestra todos los meses', async ({ page }) => {
    await page.locator('#dRange').getByRole('radio', { name: '1 año' }).click();
    const labels = page.locator('#chart svg text.axis-label.month');
    await expect.poll(() => labels.count()).toBeGreaterThanOrEqual(12);
    const mes = new Date(Date.now() - 180 * 86400_000)
      .toLocaleString('es-ES', { timeZone: 'Europe/Madrid', month: 'short' }).replace('.', '').slice(0, 3);
    await expect(labels.filter({ hasText: new RegExp(`^(${mes}|${mes[0].toUpperCase()})$`) })).toHaveCount(1);
  });

  test('con 7, 30 y 90 días el eje tiene cuadrícula y etiquetas como en «1 año»', async ({ page }) => {
    const chart = page.locator('#chart svg');
    const labels = chart.locator('text.axis-label.month');
    const verticales = async () => chart.locator('line.gridline').evaluateAll((ls) => ls.filter((l) => l.getAttribute('x1') === l.getAttribute('x2')).length);
    const hoy = new Date();
    const dia = (d) => d.toLocaleString('es-ES', { timeZone: 'Europe/Madrid', day: 'numeric' });

    // 7 días: una raya por día y «día de la semana + fecha»
    await page.locator('#dRange').getByRole('radio', { name: '7 días' }).click();
    await expect.poll(verticales).toBeGreaterThanOrEqual(6);
    await expect.poll(() => labels.count()).toBeGreaterThanOrEqual(6);
    // El día de hoy solo se rotula cuando ya ha pasado el 40 % del día (desde las 9:36 en Madrid);
    // antes, la última etiqueta es la de ayer
    const ultimo = horaMadrid() >= 24 * 0.4 ? hoy : new Date(hoy.getTime() - 86400_000);
    await expect(labels.last()).toHaveText(new RegExp(`^\\S+ ${dia(ultimo)}$`));

    // 30 días: una raya por semana y la fecha de cada semana
    await page.locator('#dRange').getByRole('radio', { name: '30 días' }).click();
    await expect.poll(verticales).toBeGreaterThanOrEqual(4);
    await expect.poll(verticales).toBeLessThanOrEqual(5);
    await expect.poll(() => labels.count()).toBeGreaterThanOrEqual(4);

    // 90 días: rayas por semana y los meses abajo
    await page.locator('#dRange').getByRole('radio', { name: '90 días' }).click();
    await expect.poll(verticales).toBeGreaterThanOrEqual(12);
    const mes = new Date(Date.now() - 45 * 86400_000)
      .toLocaleString('es-ES', { timeZone: 'Europe/Madrid', month: 'short' }).replace('.', '').slice(0, 3);
    await expect(labels.filter({ hasText: new RegExp(`^${mes}$`) })).toHaveCount(1);
  });

  test('se cierra con el botón, con Escape y tocando fuera', async ({ page }) => {
    const dlg = page.locator('#detail');
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await expect(dlg).toBeHidden();

    await page.locator('.card', { hasText: 'Repsol' }).click();
    await expect(dlg).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dlg).toBeHidden();

    await page.locator('.card', { hasText: 'Repsol' }).click();
    await expect(dlg).toBeVisible();
    await page.mouse.click(5, 5); // fondo del diálogo
    await expect(dlg).toBeHidden();
  });
});

test('gasolinera sin histórico guardado: avisa en vez de romper el gráfico', async ({ page }) => {
  await mockData(page);
  await page.route('**/data/h/*.json*', (route) => route.fulfill({ status: 404, body: '' }));
  await page.goto('/');
  await waitLiveSettled(page);
  await page.locator('.card', { hasText: 'Galp' }).click();
  // Sin histórico se dibuja solo el precio en directo y se explica
  await expect(page.locator('#chart')).toContainText(/histórico se acumula|Aún no hay histórico/);
});

test('un día sin dato del combustible no parte la línea del gráfico', async ({ page }) => {
  await mockData(page);
  const now = Math.floor(Date.now() / 1000);
  // Como la gasolinera 14152 el 17/11: un día el Ministerio no trae el precio (null) y al siguiente sí
  await page.route('**/data/h/*.json*', (route) => {
    const h = {};
    for (const k of ['g95', 'g98', 'gA', 'gAp', 'glp']) {
      h[k] = [[now - 20 * 86400, 1.299], [now - 12 * 86400, null], [now - 11 * 86400, 1.279], [now - 5 * 86400, 1.269]];
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(h) });
  });
  await page.goto('/');
  await waitLiveSettled(page);
  await page.locator('.card', { hasText: 'Galp' }).click();
  const d = await page.locator('#chart svg path.line:not(.ref)').getAttribute('d');
  expect((d.match(/M/g) || []).length, `una sola línea continua: ${d}`).toBe(1);
  // La tabla sigue diciendo la verdad: ese día no hubo dato
  await expect(page.locator('#dTable')).toContainText('No disponible');
});

test('flecha en cada tarjeta: si el precio ha subido o bajado en su último cambio', async ({ page }) => {
  const snap = snapshot();
  const ts = Math.floor(Date.now() / 1000) - 3 * 86400;
  snap.estaciones = snap.estaciones.map((s, i) => {
    const p = s.p.g95;
    if (p == null) return s;
    if (i === 0) return { ...s, c: { g95: [Math.round((p - 0.02) * 1000) / 1000, ts] } }; // ha subido
    if (i === 1) return { ...s, c: { g95: [Math.round((p + 0.015) * 1000) / 1000, ts] } }; // ha bajado
    return s;
  });
  await mockData(page, { snap, live: (route) => route.abort('failed') });
  await page.goto('/');
  await waitLiveSettled(page);
  await expect(page.locator('.card .trend.up')).toHaveCount(1);
  await expect(page.locator('.card .trend.down')).toHaveCount(1);
  await expect(page.locator('.card .trend.up')).toHaveAttribute('aria-label', /^Ha subido 2,0 cts\. desde el \d{1,2} \w+ \(antes \d,\d{3} €\/L\)$/);
  await expect(page.locator('.card .trend.down')).toHaveAttribute('aria-label', /^Ha bajado 1,5 cts\./);
  // En la ficha se ve en texto
  await page.locator('.card:has(.trend.up)').click();
  await expect(page.locator('#dPrices .chg.up')).toHaveText(/^▲ 2,0 cts\. el \d{1,2} \w+$/);
});

test('la cabecera se recoge al bajar, vuelve arriba del todo y se abre con la pestaña', async ({ page }) => {
  await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
  await page.goto('/');
  await waitLiveSettled(page);
  const top = page.locator('#top');
  const tab = page.locator('#topTab');
  await expect(tab).toBeHidden();
  await expect(page.locator('#q')).toBeVisible();
  // La página tiene que poder bajar lo suficiente
  await page.evaluate(() => { document.querySelector('main').style.minHeight = '3000px'; });
  const yCarta = () => page.locator('#list').evaluate((e) => Math.round(e.getBoundingClientRect().top + window.scrollY));
  // El hueco reservado arriba es la altura de la cabecera desplegada
  await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.body).paddingTop) - document.querySelector('#top').offsetHeight)).toBe(0);
  const antes = await yCarta();

  await page.evaluate(() => window.scrollBy(0, 400));
  await expect(top).toHaveClass(/recogida/);
  await expect(page.locator('#q')).toBeHidden();
  await expect(tab).toBeVisible();
  await expect(tab).toHaveAttribute('aria-expanded', 'false');
  await expect(tab).toContainText(/Gasolina 95 · Toda Cataluña/);
  expect((await top.boundingBox()).height).toBeLessThan(40);
  expect(await yCarta(), 'recoger la cabecera no mueve la lista').toBe(antes);

  // Con la pestaña se despliega aunque se esté abajo, y se puede usar
  await tab.click();
  await expect(top).not.toHaveClass(/recogida/);
  await expect(page.locator('#q')).toBeVisible();
  await expect(tab).toHaveAttribute('aria-expanded', 'true');
  await expect(tab).toContainText('Ocultar filtros');
  // Al seguir bajando se vuelve a recoger
  await page.evaluate(() => window.scrollBy(0, 200));
  await expect(top).toHaveClass(/recogida/);

  // Arriba del todo aparece sola y la pestaña desaparece
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(top).not.toHaveClass(/recogida/);
  await expect(page.locator('#q')).toBeVisible();
  await expect(tab).toBeHidden();
});

test.describe('toda Cataluña', () => {
  test('por defecto muestra las 4 provincias y pide al Ministerio toda la comunidad', async ({ page }) => {
    const urls = [];
    page.on('request', (r) => { if (/serviciosmin/.test(r.url())) urls.push(r.url()); });
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    await expect(page.locator('#source')).toHaveAttribute('data-kind', 'live');
    await expect(page.locator('#prov option:checked')).toHaveText('Toda Cataluña');
    await expect(page.locator('#comarca option:checked')).toHaveText('Todas');
    await expect(page.locator('#muni option:checked')).toHaveText('Todos');
    await expect(page.locator('.card')).toHaveCount(10);
    await expect(page.locator('.card').first()).toContainText('1,199');
    expect(urls.some((u) => /FiltroCCAA\/09$/.test(u))).toBe(true);
    // Las cuatro provincias, ordenadas por nombre
    expect(await page.locator('#prov option').allTextContents()).toEqual(['Toda Cataluña', 'Barcelona', 'Girona', 'Lleida', 'Tarragona']);
  });

  test('elegir una provincia filtra y solo pide en directo esa provincia', async ({ page }) => {
    const urls = [];
    page.on('request', (r) => { if (/serviciosmin/.test(r.url())) urls.push(r.url()); });
    await page.addInitScript(() => localStorage.setItem('gg.scope', '"25"'));
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    await expect(page.locator('#source')).toHaveAttribute('data-kind', 'live');
    await expect.poll(() => cardNames(page)).toEqual(['Petrocat']);
    expect(urls.filter((u) => /FiltroProvincia\/25$/.test(u)).length).toBeGreaterThan(0);
    expect(urls.some((u) => /FiltroCCAA/.test(u))).toBe(false);

    // Barcelona aún no está en directo: enseña la copia (1 céntimo más cara) y luego el directo
    await abrirZona(page);

    await page.getByLabel('Provincia', { exact: true }).selectOption('08');
    await expect.poll(() => cardPrices(page)).toEqual(['1,259', '1,659']);
    await waitLiveSettled(page);
    expect(urls.some((u) => /FiltroProvincia\/08$/.test(u))).toBe(true);
    await expect(page.locator('#summary')).toContainText('2');

    await abrirZona(page);

    await page.getByLabel('Provincia', { exact: true }).selectOption('Tarragona');
    await expect.poll(() => cardNames(page)).toEqual(['Galp']);
  });

  test('quien tenía guardado un municipio de Girona lo sigue viendo', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('gg.muni', '"Figueres"'));
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    await expect(page.getByLabel('Provincia', { exact: true })).toHaveValue('17');
    await expect(page.getByLabel('Comarca', { exact: true })).toHaveValue('Alt Empordà');
    await expect(page.getByLabel('Municipio')).toHaveValue('Figueres');
    await expect.poll(() => cardNames(page)).toEqual(['Cooperativa Agrícola', 'Shell']);
  });

  test('la zona ocupa una sola fila: un botón que despliega los tres desplegables', async ({ page }) => {
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    const btn = page.locator('#zonaBtn');
    await expect(btn).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#zonaPanel')).toBeHidden();
    await expect(btn).toContainText('Toda Cataluña');

    await btn.click();
    await expect(page.locator('#zonaPanel')).toBeVisible();
    await page.getByLabel('Provincia', { exact: true }).selectOption('Girona');
    await page.getByLabel('Comarca', { exact: true }).selectOption('Gironès');
    await expect(page.locator('#zonaPanel')).toBeVisible();
    await expect(btn).toContainText('Gironès');
    await expect(btn).toContainText('Girona');

    // Al elegir el municipio se recoge y el botón lo resume
    await page.getByLabel('Municipio').selectOption('Sarrià de Ter');
    await expect(page.locator('#zonaPanel')).toBeHidden();
    await expect(page.locator('#zonaMain')).toHaveText('Sarrià de Ter');
    await expect(page.locator('#zonaSub')).toHaveText('Gironès, Girona');
  });

  test('los desplegables de zona se recogen al bajar por la lista', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 500 });
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('#zonaBtn').click();
    await expect(page.locator('#zonaPanel')).toBeVisible();
    // WebKit móvil no admite la rueda del ratón: se desplaza la página directamente
    await page.evaluate(() => window.scrollBy(0, 300));
    await expect(page.locator('#zonaPanel')).toBeHidden();
    await expect(page.locator('#zonaBtn')).toHaveAttribute('aria-expanded', 'false');
  });

  test('se elige Provincia → Comarca → Municipio y cada lista solo ofrece lo de la anterior', async ({ page }) => {
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    const opts = (id) => page.locator(`${id} option`).allTextContents();
    // Sin provincia se ofrecen las comarcas de toda Cataluña
    expect(await opts('#comarca')).toEqual(['Todas', 'Alt Empordà', 'Barcelonès', 'Garrotxa', 'Gironès', 'Segrià', 'Tarragonès']);

    await abrirZona(page);

    await page.getByLabel('Provincia', { exact: true }).selectOption('Girona');
    expect(await opts('#comarca')).toEqual(['Todas', 'Alt Empordà', 'Garrotxa', 'Gironès']);
    expect(await opts('#muni')).toEqual(['Todos', 'Aiguaviva', 'Figueres', 'Girona', 'Olot', 'Sarrià de Ter']);

    await abrirZona(page);

    await page.getByLabel('Comarca', { exact: true }).selectOption('Gironès');
    expect(await opts('#muni')).toEqual(['Todos', 'Aiguaviva', 'Girona', 'Sarrià de Ter']);
    await expect(page.locator('.card')).toHaveCount(3); // la cuarta no vende Gasolina 95
    await expect(page.locator('#summary')).toHaveAttribute('aria-label', /Gironès/);

    await abrirZona(page);

    await page.getByLabel('Municipio').selectOption('Girona');
    await expect.poll(() => cardNames(page)).toEqual(['Ballenoil', 'Repsol']);

    // Cambiar de provincia vacía la comarca y el municipio
    await abrirZona(page);

    await page.getByLabel('Provincia', { exact: true }).selectOption('Lleida');
    await expect(page.getByLabel('Comarca', { exact: true })).toHaveValue('');
    await expect(page.getByLabel('Municipio')).toHaveValue('');
    await expect.poll(() => cardNames(page)).toEqual(['Petrocat']);

    // Elegir directamente una comarca o un municipio coloca también lo de arriba
    await abrirZona(page);

    await page.getByLabel('Provincia', { exact: true }).selectOption('');
    await abrirZona(page);

    await page.getByLabel('Comarca', { exact: true }).selectOption('Tarragonès');
    await expect(page.getByLabel('Provincia', { exact: true })).toHaveValue('43');
    await abrirZona(page);

    await page.getByLabel('Provincia', { exact: true }).selectOption('');
    await abrirZona(page);

    await page.getByLabel('Municipio').selectOption('Barcelona');
    await expect(page.getByLabel('Provincia', { exact: true })).toHaveValue('08');
    await expect(page.getByLabel('Comarca', { exact: true })).toHaveValue('Barcelonès');
    await expect(page.locator('.card')).toHaveCount(2);
  });

  test('la ficha compara con la media de su provincia', async ({ page }) => {
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    // Girona tiene media en los datos de prueba; Barcelona no
    await page.locator('.card', { hasText: 'Repsol' }).filter({ hasText: 'N-II' }).click();
    await expect(page.locator('#chart svg path.line.ref')).toHaveCount(1);
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await page.locator('.card', { hasText: 'Plenoil' }).click();
    await expect(page.locator('#chart svg path.line:not(.ref)')).toHaveCount(1);
    await expect(page.locator('#chart svg path.line.ref')).toHaveCount(0);
  });
});

test('gasolinera sin ubicar (0,0): «Cómo llegar» busca por la dirección', async ({ page }) => {
  const raw = JSON.parse(JSON.stringify(RAW_CAT));
  const e = raw.ListaEESSPrecio.find((x) => x.IDEESS === '2004');
  e.Latitud = '0,000000'; e['Longitud (WGS84)'] = '0,000000';
  await mockData(page, { snap: snapshot({ raw }), liveBody: raw });
  await page.goto('/');
  await waitLiveSettled(page);
  await page.locator('.card', { hasText: 'Galp' }).filter({ hasText: 'Catalunya' }).click();
  await expect(page.locator('#detail').getByRole('link', { name: 'Cómo llegar' }))
    .toHaveAttribute('href', 'https://www.google.com/maps/dir/?api=1&destination=Avinguda%20Catalunya%2C%203%2C%2043002%20Tarragona');
});


test.describe('favoritas', () => {
  test.beforeEach(async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
  });

  test('sin favoritas, el filtro explica cómo guardarlas', async ({ page }) => {
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await expect(page.locator('#favBtn')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.card')).toHaveCount(0);
    await expect(page.locator('#status')).toContainText('Aún no tienes favoritas');
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await expect(page.locator('.card')).toHaveCount(6);
  });

  test('guardar desde la ficha, verlas con la estrella y que se recuerden al volver', async ({ page }) => {
    for (const nombre of ['Repsol', 'Petrem']) {
      await page.locator('.card', { hasText: nombre }).click();
      const b = page.locator('#dFav');
      await expect(b).toHaveAttribute('aria-pressed', 'false');
      await b.click();
      await expect(b).toHaveAttribute('aria-pressed', 'true');
      await page.locator('#dClose').click();
    }
    // Estrella en las tarjetas guardadas, solo en esas
    await expect(page.locator('.card .fav-mark')).toHaveCount(2);
    await expect(page.locator('.card', { hasText: 'Repsol' }).getByRole('img', { name: 'Favorita' })).toBeVisible();

    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await expect.poll(() => cardNames(page)).toEqual(['Petrem', 'Repsol']);
    await expect(page.locator('#summary')).toHaveAttribute('aria-label', /en tus favoritas/);

    // Siguen ahí tras recargar
    await page.reload();
    await waitLiveSettled(page);
    await expect(page.locator('.card .fav-mark')).toHaveCount(2);
    await page.locator('.card', { hasText: 'Repsol' }).click();
    await expect(page.locator('#dFav')).toHaveAttribute('aria-pressed', 'true');
  });

  test('quitar una favorita desde la ficha la saca de la lista de favoritas', async ({ page }) => {
    await page.locator('.card', { hasText: 'Shell' }).click();
    await page.locator('#dFav').click();
    await page.locator('#dClose').click();
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await expect(page.locator('.card')).toHaveCount(1);
    await page.locator('.card').click();
    await page.locator('#dFav').click();
    await expect(page.locator('#dFav')).toHaveAttribute('aria-pressed', 'false');
    await page.locator('#dClose').click();
    await expect(page.locator('.card')).toHaveCount(0);
    await expect(page.locator('#status')).toContainText('Aún no tienes favoritas');
  });

  test('las favoritas se ven aunque estén fuera de la zona elegida; la zona queda en pausa', async ({ page }) => {
    await page.locator('.card', { hasText: 'Repsol' }).click();
    await page.locator('#dFav').click();
    await page.locator('#dClose').click();
    // Zona: Figueres (Repsol está en Girona)
    await mostrarFiltros(page);
    await abrirZona(page);
    await page.getByLabel('Municipio').selectOption('Figueres');
    await expect(page.locator('.card', { hasText: 'Repsol' })).toHaveCount(0);
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await expect.poll(() => cardNames(page)).toEqual(['Repsol']);
    await expect(page.locator('#zonaBtn')).toBeDisabled();
    // Al quitar el filtro vuelve la zona que había
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await expect(page.locator('#zonaBtn')).toBeEnabled();
    await expect(page.locator('.card', { hasText: 'Repsol' })).toHaveCount(0);
  });

  test('con favoritas, el buscador y el combustible siguen funcionando', async ({ page }) => {
    for (const nombre of ['Repsol', 'Ballenoil']) {
      await page.locator('.card', { hasText: nombre }).click();
      await page.locator('#dFav').click();
      await page.locator('#dClose').click();
    }
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await expect(page.locator('.card')).toHaveCount(2);
    await mostrarFiltros(page);
    await page.locator('#q').fill('repsol');
    await expect.poll(() => cardNames(page)).toEqual(['Repsol']);
    await page.locator('#q').fill('shell');
    await expect(page.locator('#status')).toContainText('Ninguna de tus favoritas');
  });
});

test('todos los precios llevan su unidad, €/L', async ({ page }) => {
  await mockData(page);
  await page.goto('/');
  await waitLiveSettled(page);
  // Resumen y tarjetas
  for (const v of await page.locator('#summary .stat').filter({ hasNotText: 'Gasolineras' }).locator('.v').allTextContents()) {
    expect(v).toMatch(/^\d,\d{3} €\/L$/);
  }
  for (const p of await page.locator('.card .price').allTextContents()) expect(p).toMatch(/\d,\d{3} €\/L/);
  // Ficha: precios por combustible, tabla y flecha de cambio
  await page.locator('.card', { hasText: 'Repsol' }).click();
  for (const v of await page.locator('#dPrices .stat .v').allTextContents()) expect(v).toMatch(/^\d,\d{3} €\/L$/);
  await page.locator('.table-view summary').click();
  for (const c of await page.locator('#dTable td:nth-child(2)').allTextContents()) expect(c).toMatch(/^(\d,\d{3} €\/L|No disponible)$/);
  await page.locator('#dClose').click();
  const flecha = page.locator('.card .trend').first();
  if (await flecha.count()) await expect(flecha).toHaveAttribute('aria-label', /antes \d,\d{3} €\/L/);
});

for (const scheme of ['light', 'dark']) {
  test(`precios baratos en verde de cartel y flecha de subida en rojo vivo (${scheme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: scheme });
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    const estilo = (loc) => loc.evaluate((el) => { const s = getComputedStyle(el); return { color: s.color, bg: s.backgroundColor }; });
    // Verde vivo #3ddc84 sobre fondo casi negro, en claro y en oscuro
    const barato = await estilo(page.locator('.card:has(.delta.below) .price .v').first());
    expect(barato).toEqual({ color: 'rgb(61, 220, 132)', bg: 'rgb(11, 13, 16)' });
    expect(await estilo(page.locator('#summary .stat').first().locator('.v'))).toEqual(barato);
    // Las tarjetas caras no llevan el fondo de cartel
    const caro = page.locator('.card:has(.delta.above) .price .v').first();
    if (await caro.count()) expect((await estilo(caro)).bg).toBe('rgba(0, 0, 0, 0)');
    const sube = page.locator('.card .trend.up').first();
    if (await sube.count()) expect((await estilo(sube)).color).toBe(scheme === 'light' ? 'rgb(220, 38, 38)' : 'rgb(255, 77, 77)');
  });
}

test.describe('ahorro, lo que compensa y mejor día', () => {
  test('la ficha dice cuánto te ahorras llenando y recuerda los litros elegidos', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    // La más barata de la lista siempre ahorra frente a la media
    await page.locator('.card').first().click();
    const caja = page.locator('#dAhorro');
    await expect(caja).toBeVisible();
    await expect(caja).toContainText(/Llenando 50 L de .+ aquí ahorras \d+,\d{2} € frente a la media de la lista \(\d,\d{3} €\/L\)\./);
    const a50 = Number((await caja.locator('b').innerText()).replace(/[^\d,]/g, '').replace(',', '.'));
    await caja.getByLabel('Litros que echas').selectOption('30');
    await expect(caja).toContainText('Llenando 30 L');
    const a30 = Number((await caja.locator('b').innerText()).replace(/[^\d,]/g, '').replace(',', '.'));
    expect(Math.abs(a30 - a50 * 30 / 50)).toBeLessThanOrEqual(0.011);
    // Se recuerda al volver a abrir otra ficha
    await page.locator('#dClose').click();
    await page.locator('.card').last().click();
    await expect(page.locator('#dAhorro')).toContainText('Llenando 30 L');
    // La más cara de la lista paga de más
    await expect(page.locator('#dAhorro')).toContainText(/pagas \d+,\d{2} € más que la media/);
  });

  test('cerca de mí: «Lo que compensa» suma el desvío y la ficha dice lo que cuesta ir', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(GIRONA);
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.getByRole('button', { name: 'Cerca de mí' }).click();
    await page.getByLabel('Radio').selectOption('50');
    await page.getByLabel('Ordenar por').selectOption('value');
    await expect(page.locator('#summary')).toHaveAttribute('aria-label', /ordenadas por lo que compensa/);
    // El orden coincide con precio × (1 + litros del desvío / 50 L), a 6 L/100 km
    const filas = await page.locator('.card').evaluateAll((cs) => cs.map((c) => ({
      p: Number(c.querySelector('.price .v').textContent.replace(',', '.')),
      km: (() => { const m = c.querySelector('.meta').textContent.match(/([\d,]+) (k?m)/); return m ? Number(m[1].replace(',', '.')) / (m[2] === 'm' ? 1000 : 1) : Infinity; })(),
    })));
    const ef = filas.map((f) => f.p * (1 + (2 * f.km * 6) / 100 / 50));
    for (let i = 1; i < ef.length; i++) expect(ef[i]).toBeGreaterThanOrEqual(ef[i - 1] - 0.0005);
    await page.locator('.card').first().click();
    await expect(page.locator('#dAhorro')).toContainText(/Ir hasta aquí \([\d,]+ k?m\) cuesta unos \d+,\d{2} € de ida y vuelta\./);
  });

  test('mejor día para repostar, según 6 meses de histórico', async ({ page }) => {
    await mockData(page);
    // Histórico de 30 semanas que baja cada martes y vuelve a subir el miércoles
    await page.route('**/data/h/*.json*', (route) => {
      const DIA = 86400, now = Math.floor(Date.now() / 1000);
      const lunes = Math.floor((now - 30 * 7 * DIA) / (7 * DIA)) * 7 * DIA + 4 * DIA; // 1/1/1970 fue jueves
      const serie = [];
      for (let t = lunes; t < now; t += 7 * DIA) serie.push([t, 1.45], [t + DIA, 1.40], [t + 2 * DIA, 1.45]);
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ g95: serie, gA: serie }) });
    });
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card').first().click();
    await expect(page.locator('#dDia')).toHaveText(/^Suele estar más barata los martes: 5,0 cts\.\/L menos que los [^ ]+ \(media de los últimos 6 meses\)\.$/);
  });

  test('con poco histórico no se inventa el mejor día', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card').first().click();
    await expect(page.locator('#chart svg')).toBeVisible();
    await expect(page.locator('#dDia')).toBeHidden();
  });
});

test.describe('podio: la más barata ahora', () => {
  const precio = (t) => Number(t.replace(/[^\d,]/g, '').replace(',', '.'));
  const listaOrdenada = (page) => page.locator('.card .price .v').evaluateAll((vs) => vs.map((v) => Number(v.textContent.replace(',', '.'))).sort((a, b) => a - b));

  test('enseña la 1.ª en grande y la 2.ª y 3.ª, del combustible y la lista que se ven', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    const podio = page.locator('#podio');
    await expect(podio).toBeVisible();
    await expect(podio.locator('.hero-lbl')).toHaveText(/La más barata ahora/);
    const orden = await listaOrdenada(page);
    expect(precio(await podio.locator('.hero-price .v').innerText())).toBe(orden[0]);
    const minis = await podio.locator('.mini .mini-price .v').allInnerTexts();
    expect(minis.map(precio)).toEqual(orden.slice(1, 3));
    await expect(podio.getByRole('img', { name: 'Segunda' })).toBeVisible();
    await expect(podio.getByRole('img', { name: 'Tercera' })).toBeVisible();
    // Ahorro frente a la media de la lista, con los litros elegidos (50 por defecto)
    await expect(podio.locator('.hero-delta')).toHaveText(/^\d+,\d cts\. por debajo de la media · llenar 50 L ahorra \d+,\d{2} €$/);
    await expect(podio.getByRole('link', { name: 'Cómo llegar' })).toHaveAttribute('href', /google\.com\/maps\/dir\/\?api=1&destination=/);
    await expect(podio.getByRole('link', { name: 'Cómo llegar' })).toHaveAttribute('rel', 'noopener');

    // Cambiar de combustible cambia el podio
    await page.locator('#fuelChips').getByRole('radio', { name: 'Diésel', exact: true }).click();
    const ordenD = await listaOrdenada(page);
    expect(precio(await podio.locator('.hero-price .v').innerText())).toBe(ordenD[0]);
    await expect(podio).toHaveAttribute('aria-label', /Diésel/);
  });

  test('sigue la zona y la búsqueda, y tocarla abre su ficha', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    const nombre = (await page.locator('.card .name').nth(2).innerText()).split('\n')[0].trim();
    await page.locator('#q').fill(nombre);
    await expect(page.locator('#podio .hero-name')).toHaveText(new RegExp(nombre, 'i'));
    const enPodio = await page.locator('#podio .hero-name').innerText();
    await page.locator('#podio .hero-main').click();
    await expect(page.locator('#detail')).toBeVisible();
    await expect(page.locator('#dTitle')).toHaveText(enPodio);
    await page.locator('#dClose').click();
    // Sin resultados, el podio desaparece
    await page.locator('#q').fill('zzzz-no-existe');
    await expect(page.locator('#podio')).toBeHidden();
  });

  test('los litros de la ficha cambian el ahorro del podio', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('#podio .hero-main').click();
    await page.locator('#dAhorro').getByLabel('Litros que echas').selectOption('30');
    await page.locator('#dClose').click();
    await expect(page.locator('#podio .hero-delta')).toContainText('llenar 30 L ahorra');
  });

  test('con «Lo que compensa» el podio es el de la que más compensa', async ({ page, context }) => {
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation(GIRONA);
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.getByRole('button', { name: 'Cerca de mí' }).click();
    await page.getByLabel('Radio').selectOption('50');
    await page.getByLabel('Ordenar por').selectOption('value');
    await expect(page.locator('#podio .hero-lbl')).toHaveText(/La que más compensa/);
    // La 1.ª del podio es la 1.ª de la lista, con su distancia
    const primera = (await page.locator('.card .name').first().innerText()).split('\n')[0].trim();
    await expect(page.locator('#podio .hero-name')).toHaveText(primera);
    await expect(page.locator('#podio .hero-addr')).toContainText(/ · [\d,]+ k?m$/);
  });
});
