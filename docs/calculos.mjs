// Cálculos para la ficha y «Cerca de mí»: ahorro al llenar, lo que compensa ir y el mejor día para repostar.
// Sin dependencias: lo usan la web y las pruebas unitarias.

/** Litros que se suelen echar y consumo medio de un turismo (L/100 km) */
export const LITROS_DEFECTO = 50;
export const CONSUMO_DEFECTO = 6;

/**
 * Lo que se ahorra (positivo) o se paga de más (negativo) llenando `litros` a `precio`
 * frente a `media`, en euros redondeados a céntimos. null si falta algún dato.
 */
export function ahorro(precio, media, litros = LITROS_DEFECTO) {
  if (![precio, media, litros].every((v) => typeof v === 'number' && isFinite(v)) || litros <= 0) return null;
  return Math.round((media - precio) * litros * 100) / 100;
}

/**
 * Precio por litro «de verdad» si vas hasta la gasolinera: suma lo que gastas en el
 * desvío de ida y vuelta (2 × distancia) repartido entre los litros que echas.
 * Sirve para ordenar por lo que compensa: más barato no siempre es mejor si está lejos.
 */
export function precioEfectivo(precio, distKm, litros = LITROS_DEFECTO, consumo = CONSUMO_DEFECTO) {
  if (!isFinite(distKm)) return Infinity;
  const litrosDesvio = (2 * distKm * consumo) / 100;
  return precio * (1 + litrosDesvio / litros);
}

/** Lo que cuesta en euros el desvío de ida y vuelta hasta la gasolinera */
export function costeDesvio(precio, distKm, consumo = CONSUMO_DEFECTO) {
  return Math.round(((2 * distKm * consumo) / 100) * precio * 100) / 100;
}

export const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

const diaMadrid = (() => {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Madrid', weekday: 'short' });
  const idx = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  return (ts) => idx[f.format(new Date(ts * 1000))];
})();

/**
 * Mejor día de la semana para repostar según el histórico (serie escalonada [[ts, precio|null], …]).
 * Toma el precio vigente a las 12:00 (hora de Madrid, aprox.) de cada día de las últimas `semanas`
 * y hace la media por día de la semana.
 * Devuelve null si hay menos de `minSemanas` de datos; si no, { mejor, peor, diferencia (€/L), medias[7] }.
 * diferencia 0 quiere decir que el día no importa.
 */
export function mejorDia(serie, ahora = Math.floor(Date.now() / 1000), semanas = 26, minSemanas = 6) {
  const datos = (serie || []).filter((p) => Array.isArray(p) && typeof p[0] === 'number').sort((a, b) => a[0] - b[0]);
  if (!datos.length) return null;
  const desde = Math.max(datos[0][0], ahora - semanas * 7 * 86400);
  if (ahora - desde < minSemanas * 7 * 86400) return null;
  const suma = Array(7).fill(0), n = Array(7).fill(0);
  let i = 0, vigente = null;
  // Mediodía UTC ≈ 12:00–13:00 en Madrid: el mismo día de la semana en las dos horas
  for (let t = Math.ceil(desde / 86400) * 86400 + 11 * 3600; t <= ahora; t += 86400) {
    while (i < datos.length && datos[i][0] <= t) vigente = datos[i++][1];
    if (typeof vigente !== 'number') continue;
    const d = diaMadrid(t);
    suma[d] += vigente; n[d]++;
  }
  if (n.some((c) => c < minSemanas)) return null;
  const medias = suma.map((s, d) => s / n[d]);
  const orden = [0, 1, 2, 3, 4, 5, 6].sort((a, b) => medias[a] - medias[b] || a - b);
  const diferencia = Math.round((medias[orden[6]] - medias[orden[0]]) * 10000) / 10000;
  return { mejor: orden[0], peor: orden[6], diferencia, medias };
}
