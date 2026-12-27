// Petición real al Ministerio para las pruebas de contrato: directa y, si no se llega (GitHub, fuera de
// España), por el puente de Cloudflare cuando están MINISTERIO_PROXY_URL y MINISTERIO_PROXY_TOKEN.
import { pedirConPuente, proxyDesdeEntorno } from '../../scripts/fuentes.mjs';

export async function pedirMinisterio(url, ruta, timeoutMs) {
  const { res } = await pedirConPuente({
    url, ruta, proxy: proxyDesdeEntorno(),
    pedir: (u, headers) => fetch(u, { headers, signal: AbortSignal.timeout(timeoutMs) }),
  });
  return res;
}
