// Vistas de la web: cada parte de la pantalla es una clase que sabe pintarse en su elemento.
// Vista es abstracta (herencia): las subclases implementan pintar() cada una a su manera
// (polimorfismo) y guardan su elemento en un campo privado (encapsulamiento).
// Es el único módulo, junto con app.js, que toca el DOM.

import { ahorro } from './calculos.mjs';
import { esc, eurL, fmtCts, fmtDate, fmtEurL, fmtEuros, fmtKm, fmtPrice, TZ } from './formato.mjs';
import { clip, niceStep, puentear, stepAt } from './series.mjs';

export const STAR = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"><path d="M12 3.2l2.7 5.5 6 .9-4.35 4.25 1.03 6L12 17l-5.38 2.85 1.03-6L3.3 9.6l6-.9z"/></svg>';

export class Vista {
  #el;

  constructor(el) {
    if (new.target === Vista) throw new TypeError('Vista es abstracta: usa una de sus subclases');
    if (!el || typeof el.addEventListener !== 'function') throw new TypeError(`${new.target.name}: falta el elemento donde pintar`);
    this.#el = el;
  }

  get el() { return this.#el; }
  /** Pinta el modelo en su elemento. Cada vista lo implementa a su manera. */
  pintar(_modelo) { throw new TypeError(`${this.constructor.name} debe implementar pintar()`); }
  mostrar() { this.#el.hidden = false; }
  ocultar() { this.#el.hidden = true; }

  /** Llama a `fn(id)` al tocar cualquier botón con data-id dentro de la vista */
  alElegir(fn, selector = 'button[data-id]') {
    this.#el.addEventListener('click', (e) => {
      const b = e.target.closest(selector);
      if (b && this.#el.contains(b)) fn(b.dataset.id);
    });
  }
}

/** Tres recuadros: la más barata, la media y cuántas gasolineras hay */
export class VistaResumen extends Vista {
  pintar({ seleccion, etiqueta }) {
    this.el.innerHTML = seleccion.vacia ? '' : `
    <div class="stat"><div class="k">Más barata</div><div class="v">${eurL(seleccion.minimo)}</div></div>
    <div class="stat"><div class="k">Media</div><div class="v">${eurL(seleccion.media)}</div></div>
    <div class="stat"><div class="k">Gasolineras</div><div class="v">${seleccion.length}</div></div>`;
    this.el.setAttribute('aria-label', etiqueta);
  }
}

const MEDALLAS = [['🥇', 'Primera'], ['🥈', 'Segunda'], ['🥉', 'Tercera']];
const lejos = (g) => (g.tieneDistancia ? ' · ' + fmtKm(g.distancia) : '');

/** Podio: la más barata (o la que más compensa) en grande y las dos siguientes al lado */
export class VistaPodio extends Vista {
  pintar({ seleccion, nombreCombustible, litros }) {
    if (seleccion.vacia) { this.ocultar(); this.el.innerHTML = ''; return; }
    const k = seleccion.combustible, n = seleccion.length, media = seleccion.media;
    const { compensa, top: [g1, ...resto] } = seleccion.podio();
    const v = g1.precio(k);
    const dc = (media - v) * 100;
    const e = n > 1 ? ahorro(v, media, litros) : null;
    const delta = n > 1 && dc >= 0.05
      ? `${fmtCts(dc)} cts. por debajo de la media${e != null && e >= 0.01 ? ` · llenar ${litros} L ahorra ${fmtEuros(e)}` : ''}`
      : n > 1 && dc <= -0.05 ? `${fmtCts(Math.abs(dc))} cts. por encima de la media, pero compensa por la distancia` : '';
    const titulo = compensa ? 'La que más compensa' : 'La más barata ahora';
    this.mostrar();
    this.el.setAttribute('aria-label', `${titulo}: ${nombreCombustible}`);
    this.el.innerHTML = `
    <div class="hero">
      <button class="hero-main" type="button" data-id="${esc(g1.id)}">
        <span class="hero-lbl"><span aria-hidden="true">🥇</span> ${titulo}</span>
        <span class="hero-name">${esc(g1.nombre)}</span>
        <span class="hero-addr">${esc(g1.direccion)} · ${esc(g1.lugar)}${lejos(g1)}</span>
        <span class="hero-price"><span class="v">${fmtPrice(v)}</span> <span class="u">€/L</span></span>
        ${delta ? `<span class="hero-delta">${delta}</span>` : ''}
      </button>
      <a class="btn primary hero-go" href="${esc(g1.urlMapa())}" target="_blank" rel="noopener">Cómo llegar</a>
    </div>
    ${resto.length ? `<div class="duo">${resto.map((g, i) => `
      <button class="mini" type="button" data-id="${esc(g.id)}">
        <span class="mini-name"><span role="img" aria-label="${MEDALLAS[i + 1][1]}">${MEDALLAS[i + 1][0]}</span> ${esc(g.nombre)}</span>
        <span class="mini-price"><span class="v">${fmtPrice(g.precio(k))}</span> <span class="u">€/L</span></span>
        <span class="mini-meta">${esc(g.lugar)}${lejos(g)}</span>
      </button>`).join('')}</div>` : ''}`;
  }
}

/** Lista de tarjetas, de 50 en 50 con «Ver más» */
export class VistaLista extends Vista {
  // Flecha de la tarjeta: ¿el precio que se muestra ha subido o bajado en su último cambio?
  #flecha(g, k) {
    const c = g.ultimoCambio(k);
    if (!c) return '';
    const cuando = fmtDate(c.desde, { day: 'numeric', month: 'short' }).replace('.', '');
    const label = `${c.sube ? 'Ha subido' : 'Ha bajado'} ${fmtCts(c.cts)} cts. desde el ${cuando} (antes ${fmtEurL(c.antes)})`;
    return `<span class="trend ${c.sube ? 'up' : 'down'}" role="img" aria-label="${esc(label)}" title="${esc(label)}">`
      + '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 3v10M3.5 8.5 8 13l4.5-4.5"/></svg></span>';
  }

  pintar({ seleccion, mostradas, esFav = () => false, alVerMas = () => {} }) {
    const k = seleccion.combustible, filas = seleccion.filas, n = filas.length;
    const min = seleccion.minimo, media = seleccion.media;
    const doc = this.el.ownerDocument;
    this.el.innerHTML = '';
    const frag = doc.createDocumentFragment();
    for (const g of filas.slice(0, mostradas)) {
      const v = g.precio(k);
      const dc = (v - media) * 100; // céntimos
      const li = doc.createElement('li');
      const deltaTxt = n > 1 && Math.abs(dc) >= 0.05
        ? `<div class="delta ${dc < 0 ? 'below' : 'above'}">${dc < 0 ? '−' : '+'}${fmtCts(Math.abs(dc))} cts. vs. media</div>` : '';
      const badges = [
        v === min && n > 1 ? '<span class="badge">Más barata</span>' : '',
        g.restringida ? '<span class="badge neutral">Restringida</span>' : '',
      ].join('');
      li.innerHTML = `
      <button class="card" type="button" data-id="${esc(g.id)}">
        <span class="name">${esFav(g.id) ? `<span class="fav-mark" role="img" aria-label="Favorita">${STAR}</span>` : ''}${esc(g.nombre)} ${badges}</span>
        <span class="price">${this.#flecha(g, k)}<span class="v">${fmtPrice(v)}</span> <span class="u">€/L</span>${deltaTxt}</span>
        <span class="addr">${esc(g.direccion)}</span>
        <span class="meta">${esc(g.lugar)}${lejos(g)}${g.horario ? ' · ' + esc(g.horario) : ''}</span>
      </button>`;
      frag.appendChild(li);
    }
    this.el.appendChild(frag);
    if (n > mostradas) {
      const li = doc.createElement('li');
      li.innerHTML = `<button class="btn more" type="button">Ver más (${n - mostradas})</button>`;
      li.querySelector('button').addEventListener('click', alVerMas);
      this.el.appendChild(li);
    }
  }
}

/** Gráfico de la ficha (SVG) con la media de la provincia y la tabla de cambios de precio */
export class VistaGrafico extends Vista {
  #tabla;

  constructor(el, tabla) {
    super(el);
    this.#tabla = tabla;
  }

  /**
   * @param historico  { g95: [[ts, precio|null], ...] } de la gasolinera
   * @param gasolinera la Gasolinera de la ficha
   * @param combustible clave del combustible
   * @param dias       periodo (0 = todo)
   * @param medias     avg.json normalizado ({ '17': { g95: [...] } }) o null
   * @param nombreCombustible etiqueta para el lector de pantalla
   * @returns la serie completa sin huecos (para «Mejor día para repostar»)
   */
  pintar({ historico, gasolinera, combustible: k, dias, medias, nombreCombustible }) {
    const box = this.el;
    const nowTs = Math.floor(Date.now() / 1000);
    const full = (historico[k] || []).slice();
    // Si el precio en directo es más nuevo que el último guardado, se añade al final
    const cur = gasolinera.precio(k);
    if (cur != null && (!full.length || full[full.length - 1][1] !== cur)) {
      full.push([Math.max(nowTs - 60, full.length ? full[full.length - 1][0] + 1 : 0), cur]);
    }
    const firstTs = full.length ? full[0][0] : nowTs;
    const t1 = nowTs;
    // El eje abarca siempre el periodo elegido, aunque los datos empiecen más tarde
    const t0 = dias ? t1 - dias * 86400 : firstTs;

    // Tabla (cambios de precio del periodo elegido, más reciente primero; incluye el precio con el que empieza)
    let from = 0;
    while (from + 1 < full.length && full[from + 1][0] <= t0) from++;
    this.#tabla.innerHTML = '<tr><th>Fecha</th><th>Precio</th></tr>' + full.slice(from).reverse().map(([ts, v]) =>
      `<tr><td>${fmtDate(new Date(ts * 1000), { dateStyle: 'short', timeStyle: 'short' })}</td><td>${v == null ? 'No disponible' : fmtEurL(v)}</td></tr>`).join('');

    const serie = puentear(full);
    const st = clip(serie, t0, t1);
    const ref = clip(puentear((medias && medias[gasolinera.provincia] && medias[gasolinera.provincia][k]) || []), t0, t1);
    const since = fmtDate(new Date(firstTs * 1000), { day: 'numeric', month: 'long', year: 'numeric' });

    if (!st.length) { box.innerHTML = '<div class="empty-chart">Aún no hay histórico para este combustible.</div>'; return serie; }

    const W = Math.max(280, box.clientWidth || 320), H = 220;
    const m = { l: 44, r: 12, t: 10, b: 26 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const vals = [...st, ...ref].map((p) => p[1]).filter((v) => v != null);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 0.02) { const c = (hi + lo) / 2; lo = c - 0.01; hi = c + 0.01; }
    const step = niceStep(hi - lo);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const span = Math.max(1, t1 - t0);
    const x = (t) => m.l + ((t - t0) / span) * iw;
    const y = (v) => m.t + (1 - (v - lo) / (hi - lo)) * ih;

    const path = (pts) => {
      let d = '', prev = null;
      for (const [t, v] of pts) {
        if (v == null) { prev = null; continue; }
        if (prev == null) d += `M${x(t).toFixed(1)},${y(v).toFixed(1)}`;
        else d += `H${x(t).toFixed(1)}V${y(v).toFixed(1)}`;
        prev = v;
      }
      return d;
    };

    let grid = '';
    for (let v = lo; v <= hi + 1e-9; v += step) {
      grid += `<line class="gridline" x1="${m.l}" x2="${W - m.r}" y1="${y(v)}" y2="${y(v)}"/>`;
      grid += `<text class="axis-label" x="${m.l - 6}" y="${y(v) + 4}" text-anchor="end">${v.toFixed(step < 0.01 ? 3 : 2).replace('.', ',')}</text>`;
    }
    // Eje de tiempo: rayas verticales y etiquetas centradas en cada tramo, igual en todos los periodos.
    // 1 año: rayas y etiquetas por mes. 90 días: rayas por semana y etiquetas por mes.
    // 30 días: rayas y etiquetas por semana. 7 días: rayas por día y etiqueta «lun 17».
    const DAY = 86400;
    const ymd = (t) => fmtDate(new Date(t * 1000), { year: 'numeric', month: 'numeric', day: 'numeric' }).split('/').map(Number);
    // Medianoche de Madrid de un día dado (corrige el horario de verano)
    const midnight = (yy, mm, dd) => {
      let g = Date.UTC(yy, mm - 1, dd) / 1000 - 3600;
      if (+fmtDate(new Date(g * 1000), { hour: 'numeric', hourCycle: 'h23' }) !== 0) g -= 3600;
      return g;
    };
    const dayStart = (t) => { const [d, mo, yr] = ymd(t); return midnight(yr, mo, d); };
    const addDays = (t, n) => dayStart(t + n * DAY + 12 * 3600);
    const monthStarts = () => {
      const out = []; let [, mo, yr] = ymd(t0);
      for (let a = midnight(yr, mo, 1); a < t1;) {
        out.push(a);
        if (mo === 12) { mo = 1; yr++; } else mo++;
        a = midnight(yr, mo, 1);
      }
      return out;
    };
    const weekStarts = () => {
      // Semanas de lunes a domingo
      const wd = (new Date(t0 * 1000).toLocaleString('en-GB', { timeZone: TZ, weekday: 'short' }));
      const back = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd);
      const out = [];
      for (let a = addDays(dayStart(t0), -back); a < t1; a = addDays(a, 7)) out.push(a);
      return out;
    };
    const dayStarts = () => { const out = []; for (let a = dayStart(t0); a < t1; a = addDays(a, 1)) out.push(a); return out; };
    const rayas = (starts) => {
      for (const a of starts) if (a > t0) grid += `<line class="gridline" x1="${x(a)}" x2="${x(a)}" y1="${m.t}" y2="${H - m.b}"/>`;
    };
    // Cada tramo se rotula en su centro. El tramo en curso, si va por la mitad o menos, se alinea
    // al borde derecho para no pisar al anterior; un tramo muy corto no se rotula.
    const etiquetas = (starts, fullSecs, label) => {
      const fullW = (fullSecs / span) * iw;
      starts.forEach((a, i) => {
        const b = i + 1 < starts.length ? starts[i + 1] : a + fullSecs;
        const s0 = Math.max(a, t0), s1 = Math.min(b, t1);
        const w = x(s1) - x(s0), last = b >= t1;
        if (w < fullW * (last ? 0.4 : 0.5)) return;
        const atEnd = last && w < fullW * 0.75;
        grid += `<text class="axis-label month" x="${atEnd ? W - 1 : (x(s0) + x(s1)) / 2}" y="${H - 6}" text-anchor="${atEnd ? 'end' : 'middle'}">${label(a, fullW)}</text>`;
      });
    };
    const mes = (a, fullW) => {
      const l = fmtDate(new Date((a + 15 * DAY) * 1000), { month: 'short' }).replace('.', '').slice(0, 3);
      return fullW >= 19 ? l : l.charAt(0).toUpperCase();
    };
    if (span > 120 * DAY) {
      const ms = monthStarts(); rayas(ms); etiquetas(ms, 30.4 * DAY, mes);
    } else if (span > 45 * DAY) {
      rayas(weekStarts()); etiquetas(monthStarts(), 30.4 * DAY, mes);
    } else if (span > 10 * DAY) {
      const ws = weekStarts(); rayas(ws);
      etiquetas(ws, 7 * DAY, (a) => fmtDate(new Date(a * 1000), { day: 'numeric', month: 'short' }).replace('.', ''));
    } else {
      const ds = dayStarts(); rayas(ds);
      etiquetas(ds, DAY, (a, fullW) => {
        const wd = fmtDate(new Date((a + 12 * 3600) * 1000), { weekday: 'short' }).replace('.', '');
        const d = fmtDate(new Date((a + 12 * 3600) * 1000), { day: 'numeric' });
        // Si no cabe «lun 17», la inicial (X para el miércoles, como en los calendarios)
        return fullW >= 38 ? `${wd} ${d}` : `${wd === 'mié' ? 'X' : wd.charAt(0).toUpperCase()} ${d}`;
      });
    }

    const hasRef = ref.length > 0;
    const lastV = st[st.length - 1][1];
    box.innerHTML = `
    <div class="chart-head">${hasRef ? `<div class="legend"><span><i></i>Esta gasolinera</span><span><i class="ref"></i>Media provincia</span></div>` : ''}</div>
    <svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Evolución del precio de ${esc(nombreCombustible)}">
      ${grid}
      ${hasRef ? `<path class="line ref" d="${path(ref)}"/>` : ''}
      <path class="line" d="${path(st)}"/>
      ${lastV != null ? `<circle class="dot" cx="${x(t1)}" cy="${y(lastV)}" r="4"/>` : ''}
      <line class="cross" y1="${m.t}" y2="${m.t + ih}" visibility="hidden"/>
      <circle class="dot hover" r="5" visibility="hidden"/>
      <rect x="${m.l}" y="0" width="${iw}" height="${H}" fill="transparent"/>
    </svg>
    <div class="tip" hidden></div>
    ${full.length <= 1 ? `<p class="small muted">El histórico se acumula desde el ${since}; el gráfico irá mostrando los cambios de precio.</p>` : ''}`;

    const svg = box.querySelector('svg');
    const cross = svg.querySelector('.cross');
    const hdot = svg.querySelector('.dot.hover');
    const tip = box.querySelector('.tip');
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W;
      const t = Math.min(t1, Math.max(t0, t0 + ((px - m.l) / iw) * span));
      const v = stepAt(st, t);
      const a = hasRef ? stepAt(ref, t) : null;
      cross.setAttribute('x1', x(t)); cross.setAttribute('x2', x(t)); cross.setAttribute('visibility', 'visible');
      if (v != null) { hdot.setAttribute('cx', x(t)); hdot.setAttribute('cy', y(v)); hdot.setAttribute('visibility', 'visible'); }
      tip.hidden = false;
      // Globo en una sola línea, en la franja de encima del gráfico, para no tapar nunca las líneas
      tip.innerHTML = `${fmtDate(new Date(t * 1000), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
      · <b>${v == null ? '—' : fmtEurL(v)}</b>${a != null ? ` · <span class="muted">Media ${fmtEurL(a)}</span>` : ''}`;
      const sx = (x(t) / W) * r.width;
      const tw = tip.offsetWidth;
      tip.style.left = Math.max(0, Math.min(r.width - tw, sx - tw / 2)) + 'px';
    };
    const leave = () => { cross.setAttribute('visibility', 'hidden'); hdot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', leave);
    return serie;
  }
}
