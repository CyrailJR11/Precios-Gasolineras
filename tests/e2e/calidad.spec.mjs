// Accesibilidad, diseño adaptable, temas, seguridad, PWA y funcionamiento sin conexión
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { mockData, waitLiveSettled, RAW, RAW_CAT, snapshot, mostrarFiltros } from './helpers.mjs';

const axe = (page) => new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
const serious = (r) => r.violations.filter((v) => ['serious', 'critical'].includes(v.impact));
const describe = (vs) => vs.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(' ')).slice(0, 3).join(' | ')}`).join('\n');

test.describe('accesibilidad (axe, WCAG 2.1 AA)', () => {
  for (const scheme of ['light', 'dark']) {
    test(`pantalla principal sin fallos graves (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockData(page);
      await page.goto('/');
      await waitLiveSettled(page);
      const v = serious(await axe(page).analyze());
      expect(v, describe(v)).toEqual([]);
    });

    test(`ficha con gráfico sin fallos graves (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockData(page);
      await page.goto('/');
      await waitLiveSettled(page);
      await page.locator('.card').first().click();
      await expect(page.locator('#chart svg')).toBeVisible();
      const v = serious(await axe(page).include('#detail').analyze());
      expect(v, describe(v)).toEqual([]);
    });

    test(`favoritas (botón pulsado, estrella en la tarjeta y ficha) sin fallos graves (${scheme})`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockData(page);
      await page.goto('/');
      await waitLiveSettled(page);
      await page.locator('.card').first().click();
      await page.locator('#dFav').click();
      await expect(page.locator('#dFav')).toHaveAttribute('aria-pressed', 'true');
      let v = serious(await axe(page).include('#detail').analyze());
      expect(v, describe(v)).toEqual([]);
      await page.locator('#dClose').click();
      await mostrarFiltros(page);
      await page.locator('#favBtn').click();
      await expect(page.locator('.card')).toHaveCount(1);
      v = serious(await axe(page).analyze());
      expect(v, describe(v)).toEqual([]);
    });
  }

  test('se puede usar con teclado: tarjetas enfocables y ficha con Enter', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card').first().focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('#detail')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#detail')).toBeHidden();
  });

  test('los botones táctiles tienen al menos 40 px de alto', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    for (const sel of ['#nearBtn', '#favBtn', '#zonaBtn', '#q', '#source', '.card']) {
      const box = await page.locator(sel).first().boundingBox();
      expect(box.height, sel).toBeGreaterThanOrEqual(40);
    }
    // La barra de actualizar es compacta pero se puede pulsar con el dedo
    const src = await page.locator('#source').boundingBox();
    expect(src.height).toBeGreaterThanOrEqual(44);
    expect(src.height).toBeLessThanOrEqual(56);
    // Botones de la ficha, también en el móvil más estrecho
    await page.setViewportSize({ width: 320, height: 700 });
    await page.locator('.card').first().click();
    for (const sel of ['#dFav', '#dMaps']) {
      const box = await page.locator(sel).boundingBox();
      expect(box.height, sel).toBeGreaterThanOrEqual(40);
      expect(box.height, `${sel} en una sola línea`).toBeLessThanOrEqual(48);
      expect(box.width, sel).toBeGreaterThanOrEqual(40);
    }
  });

  test('los botones de favoritas dicen si están activados (aria-pressed) y se usan con teclado', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    const fav = page.getByRole('button', { name: 'Solo favoritas' });
    await expect(fav).toHaveAttribute('aria-pressed', 'false');
    await page.locator('.card').first().focus();
    await page.keyboard.press('Enter');
    const dFav = page.locator('#detail').getByRole('button', { name: 'Favorita' });
    await dFav.focus();
    await page.keyboard.press('Enter');
    await expect(dFav).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Space');
    await expect(dFav).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    await expect(page.locator('#detail')).toBeHidden();
    await mostrarFiltros(page);
    await fav.focus();
    await page.keyboard.press('Enter');
    await expect(fav).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.card')).toHaveCount(1);
  });
});

test.describe('diseño adaptable', () => {
  test('a 320px la fila de zona, buscador, «Cerca de mí» y favoritas cabe con un sitio largo elegido', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('gg.zona', JSON.stringify({ pr: '17', co: 'Gironès', mu: 'Girona' })));
    await page.setViewportSize({ width: 320, height: 800 });
    await mockData(page, { snap: snapshot({ raw: RAW_CAT }), liveBody: RAW_CAT });
    await page.goto('/');
    await waitLiveSettled(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    const near = await page.locator('#nearBtn').boundingBox();
    const fav = await page.locator('#favBtn').boundingBox();
    expect(near.x + near.width).toBeLessThanOrEqual(fav.x);
    expect(fav.x + fav.width).toBeLessThanOrEqual(320 - 16 + 0.5);
    // El buscador sigue teniendo sitio para escribir
    expect((await page.locator('#q').boundingBox()).width).toBeGreaterThanOrEqual(56);
  });

  for (const width of [320, 340, 375]) {
    test(`a ${width}px «€/L» cabe en los recuadros del resumen, en la misma línea que el precio`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockData(page);
      await page.goto('/');
      await waitLiveSettled(page);
      const cajas = await page.locator('#summary .stat .v').evaluateAll((vs) => vs.filter((v) => v.querySelector('.u')).map((v) => {
        const c = v.getBoundingClientRect(), u = v.querySelector('.u').getBoundingClientRect(), t = v.parentElement.getBoundingClientRect();
        return { sobra: Math.max(u.right - c.right, c.right - t.right), alto: c.height };
      }));
      expect(cajas).toHaveLength(2);
      for (const c of cajas) {
        expect(c.sobra, 'no se sale').toBeLessThanOrEqual(0.5);
        expect(c.alto, 'una sola línea').toBeLessThan(36);
      }
    });
  }

  for (const width of [320, 375, 414, 768, 1280]) {
    test(`sin scroll horizontal a ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await mockData(page);
      await page.goto('/');
      await waitLiveSettled(page);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
      await page.locator('.card').first().click();
      const overflowDlg = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflowDlg).toBeLessThanOrEqual(0);
      // Con favoritas: ficha con el botón pulsado y lista filtrada
      await page.locator('#dFav').click();
      await page.locator('#dClose').click();
      await mostrarFiltros(page);
      await page.locator('#favBtn').click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      // Los recuadros del resumen (con «€/L») no se salen de la pantalla
      for (const box of await page.locator('#summary .stat').evaluateAll((els) => els.map((e) => e.getBoundingClientRect().right))) {
        expect(box).toBeLessThanOrEqual(width);
      }
    });
  }

  test('la cabecera se queda fija al hacer scroll', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    // Más contenido para que haya scroll incluso en pantallas grandes
    await page.evaluate(() => { document.querySelector('main').style.paddingBottom = '2000px'; window.scrollTo(0, 1500); });
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
    const top = await page.locator('header.top').boundingBox();
    expect(Math.round(top.y)).toBe(0);
  });
});

test.describe('temas claro y oscuro', () => {
  for (const [scheme, bg] of [['light', 'rgb(244, 243, 240)'], ['dark', 'rgb(18, 18, 17)']]) {
    test(`fondo correcto en modo ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      await mockData(page);
      await page.goto('/');
      await expect(page.locator('body')).toHaveCSS('background-color', bg);
    });
  }
});

test.describe('seguridad', () => {
  test('la política de seguridad (CSP) no bloquea nada de la web y prohíbe lo demás', async ({ page }) => {
    await page.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    });
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card').first().click();
    await expect(page.locator('#chart svg')).toBeVisible();
    expect(await page.evaluate(() => window.__csp)).toEqual([]);
    const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("object-src 'none'");
    // Un script inyectado en la página no se ejecuta
    const ran = await page.evaluate(() => new Promise((ok) => {
      window.__inline = false;
      document.addEventListener('securitypolicyviolation', () => ok(window.__inline), { once: true });
      const s = document.createElement('script');
      s.textContent = 'window.__inline = true';
      document.body.appendChild(s);
      setTimeout(() => ok(window.__inline), 1000);
    }));
    expect(ran).toBe(false);
  });

  test('textos del Ministerio con HTML se muestran como texto, sin ejecutarse', async ({ page }) => {
    const evil = JSON.parse(JSON.stringify(RAW));
    evil.ListaEESSPrecio[0]['Rótulo'] = '<img src=x onerror="window.__xss=1">';
    evil.ListaEESSPrecio[0]['Dirección'] = '<script>window.__xss=2</script>';
    evil.ListaEESSPrecio[0]['Horario'] = '"><b onmouseover=alert(1)>';
    await mockData(page, { liveBody: evil });
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card', { hasText: '<img' }).click();
    await expect(page.locator('#detail')).toBeVisible();
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    expect(await page.locator('.card img, .card script, #detail img, .card b').count()).toBe(0);
  });

  test('favoritas guardadas con valores manipulados no rompen la web ni ejecutan nada', async ({ page }) => {
    // Valores que no son una lista de ids: la web arranca igual, sin favoritas
    await mockData(page);
    for (const bad of ['"no es una lista"', '{"a":1}', 'no es json']) {
      await page.goto('/');
      await page.evaluate((v) => localStorage.setItem('gg.favs', v), bad);
      await page.reload();
      await waitLiveSettled(page);
      await expect(page.locator('.card')).toHaveCount(6);
      await mostrarFiltros(page);
      await page.locator('#favBtn').click();
      await expect(page.locator('#status')).toContainText('Aún no tienes favoritas');
    }
    await page.evaluate(() => localStorage.setItem('gg.favs', '["<img src=x onerror=window.__xss=1>", 7, null, "1001"]'));
    await page.reload();
    await waitLiveSettled(page);
    await expect(page.locator('.card')).toHaveCount(6);
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    // Solo cuenta el id válido que existe; lo demás se ignora sin pintarse
    await expect(page.locator('.card')).toHaveCount(1);
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
    expect(await page.locator('img').count()).toBe(0);
    // Al guardar otra favorita se limpian los valores que no son ids
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await page.locator('.card').nth(1).click();
    await page.locator('#dFav').click();
    const guardado = await page.evaluate(() => JSON.parse(localStorage.getItem('gg.favs')));
    expect(guardado.every((x) => typeof x === 'string')).toBe(true);
    expect(guardado).not.toContain(7);
  });

  test('las favoritas solo se guardan en el móvil: no se envían a ningún sitio', async ({ page }) => {
    const enviados = [];
    page.on('request', (r) => { if (r.method() !== 'GET' || /1001|1002|1003|1004|1005|1006/.test(new URL(r.url()).search)) enviados.push(r.url()); });
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card').first().click();
    await page.locator('#dFav').click();
    await page.locator('#dClose').click();
    await mostrarFiltros(page);
    await page.locator('#favBtn').click();
    await page.reload();
    await waitLiveSettled(page);
    expect(enviados).toEqual([]);
  });

  test('el enlace a Google Maps abre en otra pestaña sin acceso a la web (noopener)', async ({ page }) => {
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card').first().click();
    const link = page.locator('#detail').getByRole('link', { name: 'Cómo llegar' });
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
  });

  test('solo se hacen peticiones a la propia web y al Ministerio', async ({ page }) => {
    const hosts = new Set();
    page.on('request', (r) => hosts.add(new URL(r.url()).host));
    await mockData(page);
    await page.goto('/');
    await waitLiveSettled(page);
    await page.locator('.card').first().click();
    await expect(page.locator('#chart svg')).toBeVisible();
    expect([...hosts].sort()).toEqual(['energia.serviciosmin.gob.es', 'localhost:4173']);
  });
});

test.describe('app instalable (PWA)', () => {
  test('manifest válido con iconos accesibles', async ({ page, request }) => {
    await page.goto('/');
    const href = await page.locator('link[rel="manifest"]').getAttribute('href');
    const res = await request.get(href);
    expect(res.ok()).toBeTruthy();
    const m = await res.json();
    expect(m.name).toBe('Gasolina Cataluña');
    expect(m.display).toBe('standalone');
    expect(m.start_url).toBe('./');
    // Icono vectorial único (sirve para cualquier tamaño)
    expect(m.icons.some((i) => i.sizes === 'any' && i.type === 'image/svg+xml')).toBeTruthy();
    for (const icon of m.icons) expect((await request.get(icon.src)).ok(), icon.src).toBeTruthy();
  });

  test('icono para iPhone y metadatos de app', async ({ page, request }) => {
    await page.goto('/');
    const apple = await page.locator('link[rel="apple-touch-icon"]').getAttribute('href');
    expect((await request.get(apple)).ok()).toBeTruthy();
    await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /width=device-width/);
    await expect(page).toHaveTitle('Combustibles Cataluña');
  });
});

test.describe('sin conexión', () => {
  // El service worker solo se prueba en Chromium (en WebKit de Playwright no está soportado)
  test.use({ serviceWorkers: 'allow' });

  test('tras una visita, la web abre sin conexión con la última copia y lo indica', async ({ page, context, browserName }) => {
    test.skip(browserName !== 'chromium', 'Service worker solo en Chromium');
    // Sin page.route: con el service worker activo se usan los datos reales servidos en local
    await page.route(/energia\.serviciosmin\.gob\.es/, (route) => route.fulfill({
      status: 200, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(RAW),
    }));
    await page.goto('/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload(); // ahora la página está controlada por el service worker
    await waitLiveSettled(page);
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

    await context.setOffline(true);
    await page.route(/energia\.serviciosmin\.gob\.es/, (route) => route.abort('internetdisconnected'));
    await page.reload();
    await waitLiveSettled(page);
    await expect(page.locator('h1')).toHaveText('Combustibles de Cataluña');
    expect(await page.locator('.card').count()).toBeGreaterThan(0);
    await expect(page.locator('#source')).toHaveAttribute('data-kind', 'error');
    await expect(page.locator('#source')).toContainText('no responde');
    await context.setOffline(false);
  });
});

test.describe('hora de Girona', () => {
  // Un móvil configurado en Nueva York debe ver igualmente la hora de España
  test.use({ timezoneId: 'America/New_York' });

  test('las horas se muestran en hora de España aunque el móvil esté en otra zona', async ({ page }) => {
    const snap = { ...snapshot(), actualizado: '2026-11-17T22:39:00Z' }; // 23:39 en Girona, 17:39 en Nueva York
    await mockData(page, { live: 'fail', snap });
    await page.goto('/');
    await waitLiveSettled(page);
    const main = page.locator('#source .src-main');
    await expect(main).toContainText('23:39');
    await expect(main).not.toContainText('17:39');
  });
});
