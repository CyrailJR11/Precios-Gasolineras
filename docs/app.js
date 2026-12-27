import { API_BASE, API_CCAA, CCAA, PROVINCIAS, FUEL_LABELS, transform, isValidResponse } from './transform.mjs';
import { comarcaDe } from './comarcas.mjs';
import { ahorro, costeDesvio, mejorDia, DIAS, LITROS_DEFECTO } from './calculos.mjs';
import { esc, eurL, fmtCts, fmtDate, fmtEurL, fmtEuros, fmtKm, fmtWhen } from './formato.mjs';
import {
  Catalogo, Filtro, OrdenPorDistancia, OrdenPorLoQueCompensa, OrdenPorPrecio,
  PorRadio, PorTexto, PorZona, SoloFavoritas, VentaRestringida,
} from './dominio.mjs';
import { normAvg } from './series.mjs';
import { VistaGrafico, VistaLista, VistaPodio, VistaResumen } from './vistas.mjs';

const $ =(s) => document.querySelector(s);
const FUEL_ORDER = ['g95', 'gA', 'g98', 'gP', 'g95p', 'e10', 'glp', 'hvo', 'gB', 'gnc', 'adb'];
const PAGE = 50;
const ZONA_IDS = ['#zonaBtn', '#prov', '#comarca', '#muni'];

const store = {
  get(k, d) { try { const v = localStorage.getItem('gg.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('gg.' + k, JSON.stringify(v)); } catch { /* sin almacenamiento */ } },
};

// Zona elegida: provincia ('08'), comarca y municipio; '' en cada nivel = todos
function initialZona() {
  const z = store.get('zona', null);
  const ok = (v) => typeof v === 'string';
  if (z && ok(z.pr) && ok(z.co) && ok(z.mu)) return { pr: z.pr, co: z.co, mu: z.mu };
  // Versiones anteriores: 'scope' ('' / '08' / '08|Badalona') y, antes aún (solo Girona), 'muni'
  let s = store.get('scope', null);
  if (!ok(s)) { const old = store.get('muni', null); s = ok(old) ? (old ? `17|${old}` : '17') : ''; }
  const mu = s.slice(3);
  return { pr: s.slice(0, 2), co: mu ? comarcaDe(mu) || SIN_COMARCA : '', mu };
}

// Comarca de cada municipio (se calcula una vez por nombre)
const SIN_COMARCA = 'Otros municipios';
const comarcas = new Map();
function comarcaOf(m) {
  let c = comarcas.get(m);
  if (c === undefined) { c = comarcaDe(m) || SIN_COMARCA; comarcas.set(m, c); }
  return c;
}

const state = {
  data: null,
  fuel: store.get('fuel', 'g95'),
  zona: initialZona(),
  near: false,
  pos: null,
  radius: store.get('radius', 10),
  sort: store.get('sort', 'price'),
  q: '',
  // La casilla «Incluir venta restringida» está oculta: siempre se incluyen (salen con la etiqueta «Restringida»)
  restricted: true,
  shown: PAGE,
  // Ver solo las gasolineras guardadas como favoritas (de toda Cataluña)
  soloFavs: false,
  // Litros que se suelen echar: para «cuánto me ahorro» y para ordenar por lo que compensa
  litros: [30, 40, 50, 60, 70].includes(store.get('litros', LITROS_DEFECTO)) ? store.get('litros', LITROS_DEFECTO) : LITROS_DEFECTO,
};

// Favoritas: ids de gasolinera guardados en el dispositivo
const favs = new Set((() => { const v = store.get('favs', []); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; })());
const esFav = (id) => favs.has(id);
function toggleFav(id) {
  if (favs.has(id)) favs.delete(id); else favs.add(id);
  store.set('favs', [...favs]);
}

// ---------- Carga ----------
// 1) Se muestra al instante la copia guardada por la tarea programada (data/latest.json, toda Cataluña).
// 2) En paralelo se piden los precios en directo al Ministerio y, si llegan, sustituyen a la copia.
//    Para no descargar toda Cataluña en el móvil sin necesidad, solo se pide la provincia elegida
//    (o toda la comunidad si la zona es «Toda Cataluña»).
const LIVE_TIMEOUT = 25000;      // una provincia
const LIVE_TIMEOUT_CCAA = 45000; // toda Cataluña: respuesta bastante más grande
const ALL_PROVS = Object.keys(PROVINCIAS);

// Copia guardada y precios en directo por provincia: { '17': { at: Date, estaciones: [...] } }
const src = { snap: null, live: {} };
const inFlight = new Map();

const scopeProv = () => state.zona.pr;

async function fetchSnapshot() {
  const res = await fetch('data/latest.json', { cache: 'no-cache' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const d = await res.json();
  // Copias antiguas (solo Girona) no traen la provincia de cada gasolinera
  for (const s of d.estaciones) s.pr ||= d.provincia || '17';
  return d;
}

async function fetchLive(pr) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), pr ? LIVE_TIMEOUT : LIVE_TIMEOUT_CCAA);
  try {
    const res = await fetch(pr ? API_BASE + pr : API_CCAA + CCAA, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const raw = await res.json();
    if (!isValidResponse(raw)) throw new Error('Respuesta sin estaciones');
    return transform(raw).filter((s) => s.pr in PROVINCIAS);
  } finally {
    clearTimeout(timer);
  }
}

// Estado de la última actualización, para la barra de origen
const meta = {
  liveError: false, // la última consulta en directo falló
};
const isLoading = () => inFlight.size > 0;

// De dónde salen los precios de la zona elegida: en directo si todas sus provincias lo están
function source() {
  const need = scopeProv() ? [scopeProv()] : ALL_PROVS;
  const lv = need.map((p) => src.live[p]);
  if (lv.every(Boolean)) return { live: true, at: new Date(Math.min(...lv.map((x) => x.at))) };
  // Copia guardada: la hora es la de los precios (en el respaldo, cuando los publicó preciosgasolina.es)
  if (src.snap) return { live: false, at: new Date(src.snap.fechaDatos || src.snap.actualizado), respaldo: src.snap.origen === 'preciosgasolina' };
  const any = Object.values(src.live);
  return any.length ? { live: true, at: new Date(Math.min(...any.map((x) => x.at))) } : null;
}

function refreshLive() {
  const pr = scopeProv();
  const key = pr || CCAA;
  if (inFlight.has(key)) return inFlight.get(key);
  const p = fetchLive(pr)
    .then((list) => {
      const at = new Date();
      for (const prov of pr ? [pr] : ALL_PROVS) src.live[prov] = { at, estaciones: list.filter((s) => s.pr === prov) };
      meta.liveError = false;
      return true;
    })
    .catch(() => { meta.liveError = true; return false; })
    .finally(() => { inFlight.delete(key); update(); });
  inFlight.set(key, p);
  renderSource();
  return p;
}

// Barra bajo el título: cuándo se actualizó por última vez y de dónde salen los precios
function renderSource() {
  const el = $('#source');
  const d = source();
  const loading = isLoading();
  let kind, main, sub;
  if (!d) {
    kind = loading ? 'loading' : 'error';
    main = loading ? 'Consultando precios al Ministerio…' : 'Sin datos';
    sub = loading ? '' : 'No se ha podido conectar · Toca para reintentar';
  } else {
    const at = d.at;
    // Si la última consulta ha fallado se avisa siempre, aunque ya hubiera precios en directo de antes
    kind = meta.liveError ? 'error' : d.live ? 'live' : 'saved';
    // Una sola línea en el móvil: la fecha ya dice lo viejos que son los precios
    main = `Actualizado ${fmtWhen(at)}`;
    // Primero de dónde salen los precios y luego qué pasa con el Ministerio
    const origin = d.live ? (meta.liveError && !loading ? 'Ministerio' : 'En directo del Ministerio') : d.respaldo ? 'Desde preciosgasolina.es' : 'Copia del Ministerio';
    let extra;
    if (loading) extra = 'consultando al Ministerio…';
    else if (meta.liveError) extra = d.respaldo ? 'el Ministerio no responde, toca para reintentar' : 'ahora no responde, toca para reintentar';
    else if (d.live) extra = '';
    else extra = 'toca para ver en directo';
    sub = extra ? `${origin} · ${extra}` : origin;
  }
  renderCredit(d);
  el.dataset.kind = kind;
  // Icono de actualizar a la derecha: deja claro que la barra se puede tocar
  el.innerHTML = `<span class="src-dot" aria-hidden="true"></span><span class="src-text"><span class="src-main">${esc(main)}</span>${sub ? `<span class="src-sub">${esc(sub)}</span>` : ''}</span>`
    + '<svg class="src-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v5h-5"/></svg>';
  el.setAttribute('aria-busy', String(loading));
}

// Atribución obligatoria (CC BY 4.0) mientras se enseñan precios de preciosgasolina.es
function renderCredit(d) {
  const el = $('#credit');
  if (!el) return;
  const on = !!(d && !d.live && d.respaldo);
  el.hidden = !on;
  if (!on) { el.open = false; return; }
  const web = /^https:\/\/preciosgasolina\.es\//.test(src.snap.web || '') ? src.snap.web : 'https://preciosgasolina.es/datos/';
  const when = fmtWhen(d.at); // «hoy a las…», «ayer a las…» o «el 2 dic a las…»
  // Plegada en una línea para no ocupar pantalla; al tocarla se ve la atribución completa
  el.querySelector('.credit-more').innerHTML = `Precios de <a href="${esc(web)}" target="_blank" rel="noopener">Gasolina hoy (preciosgasolina.es)</a>, `
    + 'con datos del Ministerio para la Transición Ecológica y el Reto Demográfico (Geoportal de Gasolineras). '
    + `Datos ${esc(when.startsWith('el ') ? 'd' + when : 'de ' + when)}. Licencia CC BY 4.0.`;
}

// Las gasolineras en directo no traen el último cambio de precio: se toma de la copia guardada y,
// si el precio en directo ya es otro, el cambio es respecto a la copia.
function conCambios(s) {
  if (!src.snap) return s;
  if (src.byIdDe !== src.snap) { src.byIdDe = src.snap; src.byId = new Map(src.snap.estaciones.map((x) => [String(x.id), x])); }
  const g = src.byId.get(String(s.id));
  if (!g) return s;
  const c = {};
  const nowTs = Math.floor(Date.now() / 1000);
  for (const [k, v] of Object.entries(s.p)) {
    if (v == null || g.p[k] == null) continue;
    if (v !== g.p[k]) c[k] = [g.p[k], nowTs];
    else if (g.c && g.c[k]) c[k] = g.c[k];
  }
  return { ...s, c };
}

// En la ficha, el último cambio de cada combustible en texto: «▼ 2,0 cts. el 18 nov»
function cambioHtml(g, k) {
  const c = g.ultimoCambio(k);
  if (!c) return '';
  const cuando = fmtDate(c.desde, { day: 'numeric', month: 'short' }).replace('.', '');
  return `<div class="chg ${c.sube ? 'up' : 'down'}">${c.sube ? '▲' : '▼'} ${fmtCts(c.cts)} cts. el ${esc(cuando)}</div>`;
}

// Junta la copia guardada con lo que haya en directo (el directo manda en su provincia) y repinta
function update() {
  if (!src.snap && !Object.keys(src.live).length) { renderSource(); return; }
  const liveProvs = new Set(Object.keys(src.live));
  const d = state.data = {
    fuels: src.snap?.fuels || FUEL_LABELS,
    catalogo: new Catalogo([
      ...(src.snap ? src.snap.estaciones.filter((s) => !liveProvs.has(s.pr)) : []),
      ...Object.values(src.live).flatMap((x) => x.estaciones).map(conCambios),
    ]),
  };

  // Combustibles disponibles en Cataluña
  const present = d.catalogo.combustibles(FUEL_ORDER);
  if (!present.includes(state.fuel)) state.fuel = present[0];
  renderChips($('#fuelChips'), present.map((k) => [k, d.fuels[k]]), state.fuel, (k) => {
    state.fuel = k; store.set('fuel', k); state.shown = PAGE; render();
  });

  renderZona();

  renderSource();
  render();
}

async function load() {
  const live = refreshLive();
  try {
    src.snap = await fetchSnapshot();
    update();
  } catch { /* sin copia guardada: se espera al directo */ }
  const ok = await live;
  if (!ok && !state.data) {
    $('#status').textContent = 'No se han podido cargar los datos. Revisa la conexión y vuelve a intentarlo.';
  }
  renderSource();
  // Cada minuto, para que «hoy» pase a «ayer» al cambiar de día
  setInterval(renderSource, 60000);
}

function renderChips(container, items, current, onPick) {
  container.innerHTML = '';
  for (const [k, label] of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(k === current));
    b.dataset.k = k;
    b.textContent = label;
    b.addEventListener('click', () => {
      container.querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
      onPick(k);
    });
    container.appendChild(b);
  }
}

// ---------- Zona: Provincia → Comarca → Municipio ----------
const optSigs = new WeakMap();
function fillSelect(sel, opts, value) {
  const sig = JSON.stringify(opts);
  if (optSigs.get(sel) !== sig) {
    optSigs.set(sel, sig);
    sel.replaceChildren(...opts.map(([v, t]) => new Option(t, v)));
  }
  sel.value = value;
}

const byName = (a, b) => a.localeCompare(b, 'es');

// Cada desplegable solo ofrece lo que hay dentro del nivel anterior
function renderZona() {
  const z = state.zona, est = state.data.catalogo.todas();
  const provs = [...new Set(est.map((g) => g.provincia))].filter((p) => p in PROVINCIAS)
    .sort((a, b) => byName(PROVINCIAS[a], PROVINCIAS[b]));
  if (z.pr && !provs.includes(z.pr)) z.pr = z.co = z.mu = '';
  const inPr = z.pr ? est.filter((g) => g.provincia === z.pr) : est;
  const coms = [...new Set(inPr.map((g) => comarcaOf(g.municipio)))]
    .sort((a, b) => (a === SIN_COMARCA) - (b === SIN_COMARCA) || byName(a, b));
  if (z.co && !coms.includes(z.co)) z.co = z.mu = '';
  const inCo = z.co ? inPr.filter((g) => comarcaOf(g.municipio) === z.co) : inPr;
  const munis = [...new Set(inCo.map((g) => g.municipio))].sort(byName);
  if (z.mu && !munis.includes(z.mu)) z.mu = '';
  fillSelect($('#prov'), [['', 'Toda Cataluña'], ...provs.map((p) => [p, PROVINCIAS[p]])], z.pr);
  fillSelect($('#comarca'), [['', 'Todas'], ...coms.map((c) => [c, c])], z.co);
  fillSelect($('#muni'), [['', 'Todos'], ...munis.map((m) => [m, m])], z.mu);
  // Resumen en el botón: lo más concreto delante y el resto en pequeño
  const parts = [z.mu, z.co, z.pr && PROVINCIAS[z.pr]].filter(Boolean);
  $('#zonaMain').textContent = parts[0] || 'Toda Cataluña';
  $('#zonaSub').textContent = parts.slice(1).join(', ');
}

let zonaScrollY = 0;
function toggleZona(open = $('#zonaPanel').hidden) {
  $('#zonaPanel').hidden = !open;
  $('#zonaBtn').setAttribute('aria-expanded', String(open));
  zonaScrollY = window.scrollY;
}

// Al bajar por la lista los desplegables se recogen solos y la cabecera vuelve a ser compacta
window.addEventListener('scroll', () => {
  if (!$('#zonaPanel').hidden && Math.abs(window.scrollY - zonaScrollY) > 40) toggleZona(false);
}, { passive: true });

// ---------- Cabecera que se recoge ----------
// Al bajar por la lista se recoge en una pestaña («Gasolina 95 · Toda Cataluña ▾») para dejar
// más pantalla; al volver arriba del todo se despliega sola. La pestaña la abre y la cierra a mano.
// La cabecera es fija y el cuerpo reserva su altura, así recogerla no mueve la lista.
const cab = { recogida: false, manual: false, desde: 0 };
const ARRIBA = 4, RECOGER = 80, VOLVER_A_RECOGER = 60;

function setRecogida(on) {
  cab.recogida = on;
  $('#top').classList.toggle('recogida', on);
  const body = $('#topBody');
  if (on) body.setAttribute('inert', ''); else body.removeAttribute('inert');
  if (on && !$('#zonaPanel').hidden) toggleZona(false);
  pintaPestana();
}

function pintaPestana() {
  const tab = $('#topTab');
  tab.hidden = window.scrollY <= ARRIBA && !cab.recogida;
  tab.setAttribute('aria-expanded', String(!cab.recogida));
  const fuel = state.data ? state.data.fuels[state.fuel] : '';
  $('#topTabTxt').textContent = cab.recogida
    ? [fuel, state.soloFavs ? 'Favoritas' : $('#zonaMain').textContent].filter(Boolean).join(' · ')
    : 'Ocultar filtros';
  tab.setAttribute('aria-label', cab.recogida ? `Mostrar filtros (${$('#topTabTxt').textContent})` : 'Ocultar filtros');
}

function enCabecera() {
  const a = document.activeElement;
  return a && $('#topBody').contains(a) && /^(INPUT|SELECT)$/.test(a.tagName);
}

window.addEventListener('scroll', () => {
  const y = window.scrollY;
  if (y <= ARRIBA) { cab.manual = false; if (cab.recogida) setRecogida(false); }
  else if (!cab.recogida && !enCabecera()
    && (cab.manual ? y - cab.desde > VOLVER_A_RECOGER : y > RECOGER)) { cab.manual = false; setRecogida(true); }
  pintaPestana();
}, { passive: true });

$('#topTab').addEventListener('click', () => {
  if (cab.recogida) { cab.manual = true; cab.desde = window.scrollY; setRecogida(false); }
  else { cab.manual = false; setRecogida(true); }
});

// El cuerpo de la página deja hueco a la cabecera desplegada; mientras está recogida se mantiene
// ese hueco, así la lista no se mueve. La pestaña cuelga por debajo y no cuenta.
const inner = $('#top .top-inner');
new ResizeObserver(() => {
  // Solo con la cabecera desplegada del todo (ni recogida ni a medio animar)
  if (cab.recogida || inner.scrollHeight > inner.offsetHeight + 1) return;
  document.documentElement.style.setProperty('--top-h', `${$('#top').offsetHeight}px`);
}).observe(inner);

function setZona(change) {
  const z = state.zona;
  Object.assign(z, change);
  const est = state.data.catalogo.todas();
  if ('mu' in change && z.mu) {
    // Al elegir un municipio se colocan también su provincia y su comarca
    const g = est.find((x) => x.municipio === z.mu);
    if (g) { z.pr = g.provincia; z.co = comarcaOf(g.municipio); }
  } else if ('co' in change && z.co && !z.pr) {
    // Una comarca que está entera en una provincia fija también la provincia
    const provs = new Set(est.filter((x) => comarcaOf(x.municipio) === z.co).map((x) => x.provincia));
    if (provs.size === 1) z.pr = [...provs][0];
  }
  store.set('zona', { ...z });
  // Elegido un municipio ya no hace falta ver los desplegables
  if (z.mu) toggleZona(false);
  state.shown = PAGE;
  renderZona();
  render();
  // Si la provincia nueva aún no tiene precios en directo, se piden
  if (!source()?.live) refreshLive(); else renderSource();
}

// ---------- Lista ----------
// Las gasolineras que se ven, según los filtros elegidos (combustible, zona, «Cerca de mí»,
// favoritas y búsqueda), en el orden elegido. Devuelve una Seleccion.
function filtroActual(fuel = state.fuel) {
  const { near, pos, radius, q, restricted, soloFavs, sort, litros, zona } = state;
  const cerca = !!(near && pos);
  const criterios = [new VentaRestringida(restricted)];
  // Las favoritas se ven siempre, estén en la zona elegida o no
  if (soloFavs) criterios.push(new SoloFavoritas(favs));
  if (cerca) criterios.push(new PorRadio(radius));
  else if (!soloFavs && (zona.pr || zona.co || zona.mu)) criterios.push(new PorZona(zona, comarcaOf));
  if (q) criterios.push(new PorTexto(q));
  const orden = !cerca ? new OrdenPorPrecio()
    : sort === 'value' ? new OrdenPorLoQueCompensa(litros)
    : sort === 'dist' ? new OrdenPorDistancia() : new OrdenPorPrecio();
  return new Filtro({ combustible: fuel, criterios, origen: cerca ? pos : null, orden });
}
const seleccion = (fuel) => state.data.catalogo.seleccionar(filtroActual(fuel));

// Cada parte de la pantalla es una vista (ver vistas.mjs)
const vistas = {
  resumen: new VistaResumen($('#summary')),
  podio: new VistaPodio($('#podio')),
  lista: new VistaLista($('#list')),
  grafico: new VistaGrafico($('#chart'), $('#dTable')),
};

function render() {
  pintaPestana();
  if (!state.data) return;
  const sel = seleccion();
  const fuel = state.fuel;
  const nombre = state.data.fuels[fuel];

  const scope = state.soloFavs ? 'en tus favoritas' : state.near && state.pos
    ? (state.sort === 'value' ? 'ordenadas por lo que compensa (precio y desvío)' : state.radius > 0 ? `a menos de ${state.radius} km` : 'por distancia')
    : (state.zona.mu || (state.zona.co && state.zona.co !== SIN_COMARCA ? `en la comarca ${state.zona.co}`
      : scopeProv() ? `en la provincia de ${PROVINCIAS[scopeProv()]}` : 'en Cataluña'));
  vistas.resumen.pintar({ seleccion: sel, etiqueta: `${nombre} ${scope}` });
  vistas.podio.pintar({ seleccion: sel, nombreCombustible: nombre, litros: state.litros });

  $('#status').textContent = sel.length ? (state.near && state.posAntigua ? POS_ANTIGUA : '') : (state.soloFavs
    ? (favs.size ? 'Ninguna de tus favoritas tiene este combustible o coincide con la búsqueda.'
      : 'Aún no tienes favoritas. Abre una gasolinera y toca la estrella «Favorita».')
    : state.near && !state.pos
    ? 'Obteniendo tu ubicación…'
    : 'No hay gasolineras con este combustible para el filtro elegido.');

  vistas.lista.pintar({ seleccion: sel, mostradas: state.shown, esFav, alVerMas: () => { state.shown += PAGE; render(); } });
}

// ---------- Cerca de mí ----------
const POS_ANTIGUA = 'No se ha podido actualizar tu ubicación: las distancias son desde la última conocida.';

function toggleNear() {
  state.near = !state.near;
  $('#nearBtn').setAttribute('aria-pressed', String(state.near));
  $('#nearControls').hidden = !state.near;
  for (const id of ZONA_IDS) $(id).disabled = state.near || state.soloFavs;
  if (state.near) toggleZona(false);
  state.shown = PAGE;
  // Se pide cada vez: desde la última vez la persona puede haberse movido. Mientras llega se usa la anterior.
  if (state.near) locate();
  render();
}

function locate() {
  if (!('geolocation' in navigator)) {
    $('#status').textContent = 'Tu navegador no permite obtener la ubicación.';
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (p) => { state.pos = { lat: p.coords.latitude, lon: p.coords.longitude }; state.posAntigua = false; render(); },
    (err) => {
      if (!state.near) return; // ya la ha desactivado: no hay nada que avisar
      // Fallo pasajero con una ubicación anterior: se sigue usando, pero se dice
      if (err.code !== 1 && state.pos) { state.posAntigua = true; render(); return; }
      state.pos = null;
      state.near = false;
      $('#nearBtn').setAttribute('aria-pressed', 'false');
      $('#nearControls').hidden = true;
      for (const id of ZONA_IDS) $(id).disabled = state.soloFavs;
      render();
      $('#status').textContent = err.code === 1
        ? 'Permiso de ubicación denegado. Actívalo en los ajustes del navegador para usar «Cerca de mí».'
        : 'No se ha podido obtener tu ubicación.';
    },
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 0 },
  );
}

// ---------- Ficha y gráfico ----------
let avgCache = null;
const detail = { st: null, hist: null, fuel: null, days: 30 };

async function openDetail(id) {
  const g = state.data.catalogo.buscar(id);
  if (!g) return;
  detail.st = g;
  detail.hist = null;
  $('#dTitle').textContent = g.nombre;
  $('#dAddr').textContent = `${g.direccion} · ${g.cp} ${g.lugar}`;
  $('#dHours').textContent = g.horario ? 'Horario: ' + g.horario + (g.restringida ? ' · Venta restringida' : '') : '';
  $('#dMaps').href = g.urlMapa();
  const fuels = g.combustibles(FUEL_ORDER);
  $('#dPrices').innerHTML = fuels.map((k) =>
    `<div class="stat" data-k="${esc(k)}"><div class="k">${esc(state.data.fuels[k])}</div><div class="v">${eurL(g.precio(k))}</div>${cambioHtml(g, k)}</div>`).join('');
  pintaFav();
  detail.fuel = fuels.includes(state.fuel) ? state.fuel : fuels[0];
  renderChips($('#dFuelChips'), fuels.map((k) => [k, state.data.fuels[k]]), detail.fuel, (k) => { detail.fuel = k; pintaAhorro(); drawChart(); });
  pintaAhorro();
  $('#dDia').hidden = true;
  $('#chart').innerHTML = '<div class="empty-chart">Cargando histórico…</div>';
  $('#detail').showModal();

  try {
    const [h, a] = await Promise.all([
      fetch(`data/h/${encodeURIComponent(id)}.json`, { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})),
      avgCache || fetch('data/avg.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : {})).then(normAvg),
    ]);
    if (detail.st !== g) return;
    avgCache = a;
    detail.hist = h;
  } catch {
    // Si mientras tanto se ha abierto otra ficha, este fallo no debe borrar su histórico
    if (detail.st !== g) return;
    detail.hist = {};
  }
  drawChart();
}

// «Cuánto me ahorro»: llenar aquí frente a la media de las gasolineras de la lista (misma zona o radio)
function pintaAhorro() {
  const box = $('#dAhorro');
  const g = detail.st, k = detail.fuel;
  const sel = seleccion(k);
  const media = sel.length > 1 ? sel.media : null;
  const e = ahorro(g?.precio(k), media, state.litros);
  const desvio = state.pos && g?.tieneUbicacion ? g.distanciaA(state.pos) : null;
  if (e == null) { box.hidden = true; return; }
  box.hidden = false;
  const resultado = Math.abs(e) < 0.01 ? 'pagas lo mismo que' : e > 0 ? `ahorras <b class="good">${fmtEuros(e)}</b> frente a` : `pagas <b class="bad">${fmtEuros(e)}</b> más que`;
  const opciones = [30, 40, 50, 60, 70].map((l) => `<option value="${l}"${l === state.litros ? ' selected' : ''}>${l} L</option>`).join('');
  box.innerHTML = `<label class="litros"><span class="sr-only">Litros que echas</span><select id="dLitros">${opciones}</select></label>
    <p>Llenando ${esc(String(state.litros))} L de ${esc(state.data.fuels[k])} aquí ${resultado} la media de la lista (${fmtEurL(media)}).${
      desvio != null ? ` Ir hasta aquí (${fmtKm(desvio)}) cuesta unos ${fmtEuros(costeDesvio(g.precio(k), desvio))} de ida y vuelta.` : ''}</p>`;
  $('#dLitros').addEventListener('change', (ev) => { state.litros = +ev.target.value; store.set('litros', state.litros); pintaAhorro(); render(); });
}

// sábado → sábados, domingo → domingos; los demás no cambian
const plural = (d) => (/[ao]$/.test(d) ? d + 's' : d);

// «Mejor día para repostar», según el histórico de los últimos 6 meses
function pintaDia(serie) {
  const el = $('#dDia');
  const r = mejorDia(serie);
  if (!r) { el.hidden = true; return; }
  el.hidden = false;
  const cts = fmtCts(r.diferencia * 100);
  el.textContent = r.diferencia < 0.001
    ? 'Su precio no suele cambiar según el día de la semana (últimos 6 meses).'
    : `Suele estar más barata los ${plural(DIAS[r.mejor])}: ${cts} cts./L menos que los ${plural(DIAS[r.peor])} (media de los últimos 6 meses).`;
}

// Botón «Guardar en favoritas» de la ficha
function pintaFav() {
  const on = !!detail.st && esFav(detail.st.id);
  const b = $('#dFav');
  b.setAttribute('aria-pressed', String(on));
  b.title = on ? 'Toca para quitarla de favoritas' : 'Guardar esta gasolinera en favoritas';
}

function drawChart() {
  if (!detail.hist) return;
  const serie = vistas.grafico.pintar({
    historico: detail.hist, gasolinera: detail.st, combustible: detail.fuel, dias: detail.days,
    medias: avgCache, nombreCombustible: state.data.fuels[detail.fuel],
  });
  pintaDia(serie);
}

// ---------- Eventos ----------
$('#zonaBtn').addEventListener('click', () => toggleZona());
$('#prov').addEventListener('change', (e) => setZona({ pr: e.target.value, co: '', mu: '' }));
$('#comarca').addEventListener('change', (e) => setZona({ co: e.target.value, mu: '' }));
$('#muni').addEventListener('change', (e) => setZona({ mu: e.target.value }));
$('#nearBtn').addEventListener('click', toggleNear);
$('#favBtn').addEventListener('click', () => {
  state.soloFavs = !state.soloFavs;
  $('#favBtn').setAttribute('aria-pressed', String(state.soloFavs));
  // Con las favoritas la zona no se aplica: se ven estén donde estén
  for (const id of ZONA_IDS) $(id).disabled = state.soloFavs || state.near;
  if (state.soloFavs) toggleZona(false);
  state.shown = PAGE;
  render();
});
$('#dFav').addEventListener('click', () => {
  if (!detail.st) return;
  toggleFav(detail.st.id);
  pintaFav();
  render();
});
$('#radius').value = String(state.radius);
$('#radius').addEventListener('change', (e) => { state.radius = +e.target.value; store.set('radius', state.radius); render(); });
$('#sort').value = state.sort;
$('#sort').addEventListener('change', (e) => { state.sort = e.target.value; store.set('sort', state.sort); render(); });
let qTimer;
$('#q').addEventListener('input', (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { state.q = e.target.value; state.shown = PAGE; render(); }, 150); });
$('#showRestricted').checked = state.restricted;
$('#showRestricted').addEventListener('change', (e) => { state.restricted = e.target.checked; store.set('restricted', state.restricted); render(); });
vistas.lista.alElegir(openDetail, '.card');
vistas.podio.alElegir(openDetail);
$('#dClose').addEventListener('click', () => $('#detail').close());
$('#detail').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
$('#dRange').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  $('#dRange').querySelectorAll('button').forEach((x) => x.setAttribute('aria-checked', String(x === b)));
  detail.days = +b.dataset.days; drawChart();
});
let rz; window.addEventListener('resize', () => { clearTimeout(rz); rz = setTimeout(() => { if ($('#detail').open) drawChart(); }, 150); });
document.addEventListener('visibilitychange', () => {
  // Al volver a la app tras más de 5 minutos, pide de nuevo los precios en directo
  const d = source();
  if (document.visibilityState === 'visible' && d && Date.now() - d.at > 5 * 60 * 1000) refreshLive();
  // Y con «Cerca de mí» activo, también la ubicación: al volver suele ser desde otro sitio
  if (document.visibilityState === 'visible' && state.near) locate();
});
$('#source').addEventListener('click', () => refreshLive());

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
}

load();
