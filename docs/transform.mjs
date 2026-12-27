// Conversión de la respuesta de la API del Ministerio al formato compacto de la app.
// Lo usan tanto el recolector horario (Node) como la web (navegador), para que ambos den lo mismo.

// Desde diciembre de 2026 la dirección antigua (sedeaplicaciones.minetur.gob.es) da 503: el servicio
// sigue igual en energia.serviciosmin.gob.es.
const API_ROOT = 'https://energia.serviciosmin.gob.es/ServiciosRESTCarburantes/PreciosCarburantes/EstacionesTerrestres/';
// Una provincia: API_BASE + '17'. Toda una comunidad autónoma: API_CCAA + '09'.
export const API_BASE = API_ROOT + 'FiltroProvincia/';
export const API_CCAA = API_ROOT + 'FiltroCCAA/';

// Cataluña (código de comunidad autónoma del Ministerio) y sus provincias
export const CCAA = '09';
export const PROVINCIAS = { '08': 'Barcelona', '17': 'Girona', '25': 'Lleida', '43': 'Tarragona' };

// Clave corta -> [nombre del campo en la API, etiqueta para la web]
export const FUELS = {
  g95:  ['Precio Gasolina 95 E5', 'Gasolina 95'],
  g95p: ['Precio Gasolina 95 E5 Premium', 'Gasolina 95 Premium'],
  g98:  ['Precio Gasolina 98 E5', 'Gasolina 98'],
  e10:  ['Precio Gasolina 95 E10', 'Gasolina 95 E10'],
  gA:   ['Precio Gasoleo A', 'Diésel'],
  gP:   ['Precio Gasoleo Premium', 'Diésel Premium'],
  gB:   ['Precio Gasoleo B', 'Gasóleo B (agrícola)'],
  hvo:  ['Precio Diésel Renovable', 'Diésel renovable (HVO)'],
  glp:  ['Precio Gases licuados del petróleo', 'GLP / Autogás'],
  gnc:  ['Precio Gas Natural Comprimido', 'GNC'],
  adb:  ['Precio Adblue', 'AdBlue'],
};

export const FUEL_LABELS = Object.fromEntries(Object.entries(FUELS).map(([k, [, label]]) => [k, label]));

const num = (s) => {
  if (s == null || s === '') return null;
  const n = parseFloat(String(s).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

const titleCase = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/(^|[\s\-/'(.])(\p{L})/gu, (_, a, b) => a + b.toUpperCase())
    // Carreteras y numerales en mayúsculas: "N-Ii" -> "N-II", "Ap7" -> "AP7", "Gi-555" -> "GI-555"
    .replace(/[\p{L}\d]+(?:-[\p{L}\d]+)*/gu, (w) =>
      /\d/.test(w) || /^(n|c|a|b|ap|gi|bv)-/i.test(w)
        ? w.toUpperCase()
        : w.replace(/\b[ivx]{2,}\b/gi, (r) => r.toUpperCase()))
    // Artículos y preposiciones en minúscula salvo al principio: "Sarria De Ter" -> "Sarria de Ter"
    .replace(/(?<=\s)(De|Del|La|Las|Les|Los|El|Els|I|Y)(?=\s)/gu, (w) => w.toLowerCase())
    .replace(/(?<=\s)([DL])'(?=\p{L})/gu, (w) => w.toLowerCase())
    .trim();

// "17/11/2026 21:05:28" (hora peninsular) -> "2026-11-17T21:05:28"
export function parseFechaMinisterio(f) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(f || '');
  return m ? `${m[3]}-${m[2]}-${m[1]}T${m[4]}:${m[5]}:${m[6]}` : null;
}

/** Nombre para enseñar: si el rótulo viene vacío, con un guion o «(Sin rótulo)», siempre «Sin rótulo». */
export function nombreRotulo(n) {
  const t = String(n || '').trim();
  return !/[\p{L}\p{N}]/u.test(t) || /^\(?\s*sin\s+(r[oó]tulo|asignar)\s*\)?$/iu.test(t) ? 'Sin rótulo' : t;
}

export function transform(raw) {
  return raw.ListaEESSPrecio.map((e) => {
    // Alguna estación llega con coordenadas 0,0 (sin ubicar): se tratan como desconocidas
    let lat = num(e['Latitud']), lon = num(e['Longitud (WGS84)']);
    if (!lat || !lon) lat = lon = null;
    const p = {};
    for (const [k, [field]] of Object.entries(FUELS)) {
      const v = num(e[field]);
      if (v != null && v > 0) p[k] = v;
    }
    return {
      id: e['IDEESS'],
      n: nombreRotulo(titleCase(e['Rótulo'])),
      d: titleCase(e['Dirección']),
      m: e['Municipio'],
      l: titleCase(e['Localidad']),
      cp: e['C.P.'],
      lat,
      lon,
      h: e['Horario'],
      // Tipo Venta: P = público, R = restringido (socios / flotas)
      r: e['Tipo Venta'] === 'R' ? 1 : 0,
      pr: e['IDProvincia'],
      p,
    };
  });
}

// Comprueba que la respuesta tiene la forma esperada
export function isValidResponse(json) {
  return !!json && Array.isArray(json.ListaEESSPrecio) && json.ListaEESSPrecio.length > 0;
}
