// Permiso CORS de la API real del Ministerio: sin él, la web no puede pedir los precios en directo.
// Solo tiene sentido en una petición directa (el puente de Cloudflare no lo trae), así que hay que
// lanzarla desde España: npm run test:contract
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { API_BASE, API_CCAA, CCAA } from '../../docs/transform.mjs';

const WEB = 'https://cyrailjr11.github.io';

for (const [nombre, url] of [['Girona', API_BASE + '17'], ['Cataluña', API_CCAA + CCAA]]) {
  test(`${nombre}: permite llamadas desde el navegador (CORS), necesario para el modo en directo`, async () => {
    const res = await fetch(url, { headers: { Origin: WEB }, signal: AbortSignal.timeout(90000) });
    assert.equal(res.status, 200);
    const allow = res.headers.get('access-control-allow-origin');
    assert.ok(allow === '*' || allow === WEB, `Access-Control-Allow-Origin: ${allow}`);
    await res.body?.cancel();
  });
}
