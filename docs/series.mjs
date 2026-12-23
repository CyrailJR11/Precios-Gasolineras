// Series escalonadas de precios para el gráfico de la ficha: [[ts, precio|null], ...] ordenadas por ts.
// Sin DOM: lo usan la vista del gráfico y las pruebas.

import { FUEL_LABELS } from './transform.mjs';

/** Valor de una serie escalonada en el instante t */
export function stepAt(series, t) {
  let v = null;
  for (const [ts, val] of series) { if (ts <= t) v = val; else break; }
  return v;
}

/**
 * Quita los huecos (null) que van seguidos de otro precio: son días en que el Ministerio no
 * publicó ese combustible para la gasolinera, no que dejara de venderse. Así la línea no se
 * parte y se mantiene el último precio conocido. Si el último dato es null, se respeta.
 */
export function puentear(series) {
  if (!series || !series.length) return [];
  const out = [];
  let ultimoConPrecio = -1;
  for (let i = series.length - 1; i >= 0; i--) if (series[i][1] != null) { ultimoConPrecio = i; break; }
  series.forEach((p, i) => { if (p[1] != null || i > ultimoConPrecio) out.push(p); });
  return out;
}

/** Recorta una serie escalonada a [t0, t1] y la convierte en puntos de escalón */
export function clip(series, t0, t1) {
  if (!series || !series.length) return [];
  const pts = [];
  const start = stepAt(series, t0);
  if (start != null) pts.push([t0, start]);
  for (const [ts, v] of series) if (ts > t0 && ts <= t1) pts.push([ts, v]);
  if (pts.length) pts.push([t1, pts[pts.length - 1][1]]);
  return pts;
}

/** Paso «redondo» del eje de precios para que salgan unas 5 rayas */
export function niceStep(range) {
  const steps = [0.005, 0.01, 0.02, 0.025, 0.05, 0.1, 0.2, 0.5];
  return steps.find((s) => range / s <= 5) || 1;
}

/** avg.json guarda una media por provincia: { '17': { g95: [...] } }. El formato antiguo (solo Girona) era { g95: [...] }. */
export function normAvg(a) {
  return Object.keys(a).some((k) => k in FUEL_LABELS) ? { 17: a } : a;
}
