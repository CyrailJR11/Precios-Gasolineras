// Formato de precios, distancias, fechas y texto para la web. Sin DOM: lo usan las vistas y las pruebas.

// Todas las horas se muestran en hora de Girona (España), aunque el móvil esté en otra zona horaria
export const TZ = 'Europe/Madrid';

export const fmtPrice = (v) => v.toFixed(3).replace('.', ',');
// Precio con su unidad: en texto «1,199 €/L»; en HTML la unidad va aparte para poder hacerla más pequeña
export const fmtEurL = (v) => `${fmtPrice(v)} €/L`;
export const eurL = (v) => `${fmtPrice(v)} <span class="u">€/L</span>`;
export const fmtKm = (km) => (km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(km < 10 ? 1 : 0).replace('.', ',')} km`);
export const fmtCts = (cts) => cts.toFixed(1).replace('.', ',');
export const fmtEuros = (v) => Math.abs(v).toFixed(2).replace('.', ',') + ' €';
export const fmtDate = (d, opts) => d.toLocaleString('es-ES', { timeZone: TZ, ...opts });
export const dayKey = (d) => d.toLocaleDateString('es-ES', { timeZone: TZ });
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const norm = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Texto en palabras para buscar. Los apóstrofos (también el curvo del iPhone), comas y paréntesis separan. */
export const palabras = (s) => norm(s).split(/[\s'’‘ʼ´`,;()]+/u).filter(Boolean);

/** "hoy a las 22:28", "ayer a las 22:28" o "el 16 nov a las 22:28" (siempre hora de Girona) */
export function fmtWhen(date, ahora = new Date()) {
  const hhmm = fmtDate(date, { hour: '2-digit', minute: '2-digit' });
  const hoy = dayKey(ahora);
  if (dayKey(date) === hoy) return `hoy a las ${hhmm}`;
  if (dayKey(new Date(date.getTime() + 86400000)) === hoy) return `ayer a las ${hhmm}`;
  return `el ${fmtDate(date, { day: 'numeric', month: 'short' }).replace('.', '')} a las ${hhmm}`;
}
