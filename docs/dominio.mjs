// Modelo de la app: gasolineras, filtros, órdenes y el catálogo que los junta.
// Sin DOM ni red: lo usan la web (navegador) y las pruebas (Node) por igual.
//
// - Gasolinera: guarda sus datos en campos privados y solo deja leerlos (encapsulamiento).
// - Criterio y Orden son clases abstractas: cada filtro y cada orden de la lista es una subclase
//   que implementa su propio acepta() o comparar() (herencia y polimorfismo). El Filtro los usa
//   sin saber cuáles son.
// - Catalogo reúne todas las gasolineras y devuelve una Seleccion con las filas, la más barata,
//   la media y el podio.

import { precioEfectivo, LITROS_DEFECTO } from './calculos.mjs';
import { palabras } from './formato.mjs';

/** Distancia en km entre dos puntos { lat, lon } (fórmula del semiverseno) */
export function haversine(a, b) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}

/** Lanza un error si se intenta crear directamente una clase abstracta */
function abstracta(target, clase) {
  if (target === clase) throw new TypeError(`${clase.name} es abstracta: usa una de sus subclases`);
}
const sinImplementar = (obj, metodo) => new TypeError(`${obj.constructor.name} debe implementar ${metodo}()`);

// ---------- Gasolinera ----------

export class Gasolinera {
  // Datos tal como vienen de latest.json o de transform() (formato compacto), solo lectura
  #datos;
  // Distancia en km al usuario, si se ha calculado («Cerca de mí»); null si no
  #distancia;

  constructor(datos, distancia = null) {
    if (!datos || datos.id == null || typeof datos.p !== 'object' || datos.p === null) {
      throw new TypeError('Gasolinera: faltan el id o los precios');
    }
    this.#datos = datos;
    this.#distancia = typeof distancia === 'number' ? distancia : null;
    Object.freeze(this);
  }

  /** Acepta tanto una Gasolinera como sus datos en crudo */
  static desde(x) { return x instanceof Gasolinera ? x : new Gasolinera(x); }

  get id() { return String(this.#datos.id); }
  get nombre() { return this.#datos.n || 'Sin rótulo'; }
  get direccion() { return this.#datos.d || ''; }
  get municipio() { return this.#datos.m || ''; }
  get localidad() { return this.#datos.l || ''; }
  /** Localidad o, si no la trae, el municipio: lo que se enseña en la tarjeta */
  get lugar() { return this.localidad || this.municipio; }
  get cp() { return this.#datos.cp || ''; }
  get horario() { return this.#datos.h || ''; }
  get provincia() { return this.#datos.pr || ''; }
  /** Venta restringida (socios o flotas) */
  get restringida() { return !!this.#datos.r; }
  get lat() { return this.#datos.lat ?? null; }
  get lon() { return this.#datos.lon ?? null; }
  get tieneUbicacion() { return this.lat != null && this.lon != null; }
  get distancia() { return this.#distancia; }
  get tieneDistancia() { return this.#distancia != null && Number.isFinite(this.#distancia); }

  /** Precio en €/L de un combustible, o null si no lo vende */
  precio(k) {
    const v = this.#datos.p[k];
    return typeof v === 'number' ? v : null;
  }
  vende(k) { return this.precio(k) != null; }
  /** Combustibles que vende, en el orden dado (o en el de sus datos) */
  combustibles(orden = Object.keys(this.#datos.p)) { return orden.filter((k) => this.vende(k)); }
  /** Copia de todos sus precios: { g95: 1.459, ... } */
  get precios() { return { ...this.#datos.p }; }

  /**
   * Último cambio del precio que se vende ahora, o null si no lo hay:
   * { antes, desde (Date), sube, cts } (cts siempre en positivo).
   */
  ultimoCambio(k) {
    const c = this.#datos.c && this.#datos.c[k];
    const v = this.precio(k);
    if (!c || v == null || c[0] == null || c[0] === v) return null;
    return { antes: c[0], desde: new Date(c[1] * 1000), sube: v > c[0], cts: Math.abs(v - c[0]) * 100 };
  }

  /** Distancia en km a un punto { lat, lon }; Infinity si la gasolinera no está ubicada */
  distanciaA(pos) { return this.tieneUbicacion ? haversine(pos, this) : Infinity; }
  /** La misma gasolinera con la distancia al usuario (no cambia la original) */
  conDistancia(km) { return new Gasolinera(this.#datos, km); }

  /**
   * ¿Aparecen todas las palabras del texto en su nombre, dirección, localidad o municipio? Da igual el
   * orden, las tildes y las mayúsculas: «la seu d'urgell» encuentra «Seu d'Urgell (La)».
   */
  coincideCon(texto) {
    const donde = palabras(`${this.nombre} ${this.direccion} ${this.localidad} ${this.municipio}`).join(' ');
    return palabras(texto).every((p) => donde.includes(p));
  }

  /** Enlace a Google Maps para llegar; sin coordenadas se busca por la dirección */
  urlMapa() {
    const dest = this.tieneUbicacion ? `${this.lat},${this.lon}` : encodeURIComponent(`${this.direccion}, ${this.cp} ${this.lugar}`);
    return `https://www.google.com/maps/dir/?api=1&destination=${dest}`;
  }

  /** Copia de sus datos en crudo (para guardarla o mandarla), sin la distancia */
  toJSON() { return structuredClone(this.#datos); }
}

// ---------- Criterios de filtro (abstracto + subclases) ----------

export class Criterio {
  constructor() { abstracta(new.target, Criterio); }
  /** ¿La gasolinera pasa este filtro? */
  acepta(_g) { throw sinImplementar(this, 'acepta'); }
}

export class PorCombustible extends Criterio {
  #k;
  constructor(k) { super(); this.#k = k; }
  acepta(g) { return g.vende(this.#k); }
}

export class VentaRestringida extends Criterio {
  #incluir;
  constructor(incluir = true) { super(); this.#incluir = !!incluir; }
  acepta(g) { return this.#incluir || !g.restringida; }
}

export class SoloFavoritas extends Criterio {
  #ids;
  constructor(ids) { super(); this.#ids = new Set(ids); }
  acepta(g) { return this.#ids.has(g.id); }
}

/** Provincia, comarca y municipio ('' en cada nivel = todos) */
export class PorZona extends Criterio {
  #zona; #comarcaDe;
  constructor({ pr = '', co = '', mu = '' } = {}, comarcaDe = () => '') {
    super();
    this.#zona = Object.freeze({ pr, co, mu });
    this.#comarcaDe = comarcaDe;
  }
  acepta(g) {
    const { pr, co, mu } = this.#zona;
    return (!pr || g.provincia === pr) && (!co || this.#comarcaDe(g.municipio) === co) && (!mu || g.municipio === mu);
  }
}

/** Solo las que están a menos de `km` (0 = sin límite). Necesita la distancia ya calculada. */
export class PorRadio extends Criterio {
  #km;
  constructor(km) { super(); this.#km = km; }
  acepta(g) { return !(this.#km > 0) || (g.distancia != null && g.distancia <= this.#km); }
}

export class PorTexto extends Criterio {
  #q;
  constructor(q) { super(); this.#q = q; }
  acepta(g) { return g.coincideCon(this.#q); }
}

// ---------- Órdenes de la lista (abstracto + subclases) ----------

export class Orden {
  constructor() { abstracta(new.target, Orden); }
  /** Negativo si `a` va antes que `b` para el combustible `k` */
  comparar(_a, _b, _k) { throw sinImplementar(this, 'comparar'); }
  /** ¿El podio muestra «la que más compensa» en vez de «la más barata»? */
  get compensaDistancia() { return false; }
  /** Las tres primeras del podio: por defecto, las tres más baratas */
  podio(filas, k) {
    return [...filas].sort((a, b) => a.precio(k) - b.precio(k) || (a.distancia ?? 0) - (b.distancia ?? 0)).slice(0, 3);
  }
}

export class OrdenPorPrecio extends Orden {
  comparar(a, b, k) { return a.precio(k) - b.precio(k) || (a.distancia ?? 0) - (b.distancia ?? 0); }
}

export class OrdenPorDistancia extends Orden {
  comparar(a, b, k) { return a.distancia - b.distancia || a.precio(k) - b.precio(k); }
}

/** Lo que compensa: precio + lo que cuesta el desvío de ida y vuelta, repartido entre los litros */
export class OrdenPorLoQueCompensa extends Orden {
  #litros;
  constructor(litros = LITROS_DEFECTO) { super(); this.#litros = litros; }
  get litros() { return this.#litros; }
  get compensaDistancia() { return true; }
  efectivo(g, k) { return precioEfectivo(g.precio(k), g.distancia, this.#litros); }
  comparar(a, b, k) { return this.efectivo(a, k) - this.efectivo(b, k) || a.precio(k) - b.precio(k); }
  // Aquí el podio es el principio de la lista, que ya va por lo que compensa
  podio(filas) { return filas.slice(0, 3); }
}

// ---------- Filtro, selección y catálogo ----------

export class Filtro {
  #combustible; #criterios; #origen; #orden;

  /**
   * @param combustible clave del combustible ('g95', 'gA'...)
   * @param criterios   lista de Criterio (todos deben aceptar la gasolinera)
   * @param origen      { lat, lon } del usuario para calcular distancias, o null
   * @param orden       un Orden (por defecto, por precio)
   */
  constructor({ combustible, criterios = [], origen = null, orden = new OrdenPorPrecio() }) {
    if (!combustible) throw new TypeError('Filtro: falta el combustible');
    if (!criterios.every((c) => c instanceof Criterio)) throw new TypeError('Filtro: cada criterio debe ser un Criterio');
    if (!(orden instanceof Orden)) throw new TypeError('Filtro: el orden debe ser un Orden');
    this.#combustible = combustible;
    // El combustible siempre se filtra, y antes que nada: así los demás ya tienen precio
    this.#criterios = Object.freeze([new PorCombustible(combustible), ...criterios]);
    this.#origen = origen;
    this.#orden = orden;
  }

  get combustible() { return this.#combustible; }
  get orden() { return this.#orden; }

  aplicar(gasolineras) {
    let filas = [...gasolineras];
    if (this.#origen) filas = filas.filter((g) => g.vende(this.#combustible)).map((g) => g.conDistancia(g.distanciaA(this.#origen)));
    filas = filas.filter((g) => this.#criterios.every((c) => c.acepta(g)));
    const k = this.#combustible;
    filas.sort((a, b) => this.#orden.comparar(a, b, k));
    return new Seleccion(filas, k, this.#orden);
  }
}

export class Seleccion {
  #filas; #k; #orden;

  constructor(filas, k, orden = new OrdenPorPrecio()) {
    this.#filas = Object.freeze([...filas]);
    this.#k = k;
    this.#orden = orden;
  }

  get filas() { return this.#filas; }
  get combustible() { return this.#k; }
  get length() { return this.#filas.length; }
  get vacia() { return this.#filas.length === 0; }
  get precios() { return this.#filas.map((g) => g.precio(this.#k)); }
  get minimo() { return this.vacia ? null : Math.min(...this.precios); }
  get media() { const p = this.precios; return p.length ? p.reduce((a, b) => a + b, 0) / p.length : null; }

  /** { compensa, top }: las tres del podio según el orden elegido */
  podio() { return { compensa: this.#orden.compensaDistancia, top: this.#orden.podio(this.#filas, this.#k) }; }
}

export class Catalogo {
  #porId;

  constructor(estaciones = []) {
    this.#porId = new Map();
    for (const e of estaciones) { const g = Gasolinera.desde(e); this.#porId.set(g.id, g); }
  }

  get tamano() { return this.#porId.size; }
  buscar(id) { return this.#porId.get(String(id)) || null; }
  todas() { return [...this.#porId.values()]; }
  /** Combustibles que vende al menos una gasolinera, en el orden dado */
  combustibles(orden) { return orden.filter((k) => this.todas().some((g) => g.vende(k))); }
  seleccionar(filtro) {
    if (!(filtro instanceof Filtro)) throw new TypeError('Catalogo: seleccionar() necesita un Filtro');
    return filtro.aplicar(this.todas());
  }
}
