// Pruebas de arquitectura: comprueban la estructura del código, no lo que hace.
//   - Capas: el modelo (dominio) no toca el DOM ni la red, la web no importa nada del recolector,
//     nada se carga de fuera y no hay ciclos entre módulos.
//   - POO: las clases abstractas no se pueden crear, sus subclases implementan lo que les toca y
//     los datos de cada objeto quedan en campos privados.
//   - La app sin conexión (service worker) guarda todos los módulos que necesita la web.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import * as dominio from '../../docs/dominio.mjs';
import * as vistas from '../../docs/vistas.mjs';
import * as fuentes from '../../scripts/fuentes.mjs';
import * as worker from '../../cloudflare/worker.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rel = (p) => relative(ROOT, p).replaceAll('\\', '/');
const leer = (p) => readFileSync(join(ROOT, p), 'utf8');

// Módulos de cada capa
const WEB = readdirSync(join(ROOT, 'docs')).filter((f) => /\.(m?js)$/.test(f) && f !== 'sw.js').map((f) => `docs/${f}`);
const SCRIPTS = readdirSync(join(ROOT, 'scripts')).filter((f) => f.endsWith('.mjs')).map((f) => `scripts/${f}`);
const WORKER = ['cloudflare/worker.js'];
// El modelo: sin DOM, sin red y sin estado del navegador. Lo usan la web, el recolector y las pruebas.
const DOMINIO = ['docs/transform.mjs', 'docs/comarcas.mjs', 'docs/calculos.mjs', 'docs/formato.mjs', 'docs/dominio.mjs', 'docs/series.mjs'];
// Las únicas que pueden tocar el DOM
const PRESENTACION = ['docs/vistas.mjs', 'docs/app.js'];

/** Importaciones estáticas y dinámicas de un fichero: ['./x.mjs', 'node:fs', ...] */
function importaciones(file) {
  const src = leer(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const out = [];
  for (const m of src.matchAll(/(?:^|\n)\s*(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  for (const m of src.matchAll(/(?:^|\n)\s*import\s*['"]([^'"]+)['"]/g)) out.push(m[1]);
  for (const m of src.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]);
  return out;
}
const resolver = (file, spec) => (spec.startsWith('.') ? rel(resolve(ROOT, dirname(file), spec)) : spec);
const grafo = Object.fromEntries([...WEB, ...SCRIPTS, ...WORKER].map((f) => [f, importaciones(f).map((s) => resolver(f, s))]));

test('todos los módulos de cada capa existen y se han encontrado', () => {
  for (const f of [...DOMINIO, ...PRESENTACION]) assert.ok(WEB.includes(f), `${f} debería estar en docs/`);
  assert.ok(SCRIPTS.includes('scripts/fuentes.mjs'));
  for (const [f, deps] of Object.entries(grafo)) {
    for (const d of deps) if (!d.includes(':') && !d.startsWith('@')) assert.ok(existsSync(join(ROOT, d)), `${f} importa ${d}, que no existe`);
  }
});

test('nada se carga de fuera: ni URLs ni paquetes de npm en el código', () => {
  for (const [f, deps] of Object.entries(grafo)) {
    for (const d of deps) {
      assert.doesNotMatch(d, /^(https?:)?\/\//, `${f} importa algo de fuera: ${d}`);
      if (!d.startsWith('node:')) assert.ok(existsSync(join(ROOT, d)), `${f} importa un paquete: ${d}`);
    }
  }
});

test('la web (docs/) solo importa de docs/: nada del recolector, del Worker ni de Node', () => {
  for (const f of WEB) {
    for (const d of grafo[f]) assert.ok(d.startsWith('docs/'), `${f} importa ${d}`);
  }
});

test('el modelo solo depende del modelo (no de las vistas ni de app.js)', () => {
  for (const f of DOMINIO) {
    for (const d of grafo[f]) assert.ok(DOMINIO.includes(d), `${f} (modelo) importa ${d}`);
  }
});

test('nadie importa app.js, y las vistas no importan app.js', () => {
  for (const [f, deps] of Object.entries(grafo)) assert.ok(!deps.includes('docs/app.js'), `${f} importa app.js`);
});

test('el modelo no toca el DOM, la red ni el almacenamiento del navegador', () => {
  const prohibido = /\b(document|window|localStorage|sessionStorage|navigator|location|fetch|XMLHttpRequest|HTMLElement)\b/;
  for (const f of DOMINIO) {
    const src = leer(f).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""');
    const m = src.match(prohibido);
    assert.equal(m, null, `${f} usa «${m?.[0]}»`);
  }
});

test('el Worker de Cloudflare es un solo fichero sin importaciones', () => {
  assert.deepEqual(grafo['cloudflare/worker.js'], []);
});

test('el recolector solo usa de la web el modelo (nunca las vistas ni app.js)', () => {
  for (const f of SCRIPTS) {
    for (const d of grafo[f]) if (d.startsWith('docs/')) assert.ok(DOMINIO.includes(d), `${f} importa ${d}`);
  }
});

test('no hay importaciones circulares', () => {
  const estado = new Map();
  const visitar = (f, camino) => {
    if (estado.get(f) === 'hecho') return;
    assert.notEqual(estado.get(f), 'en curso', `ciclo: ${[...camino, f].join(' → ')}`);
    estado.set(f, 'en curso');
    for (const d of grafo[f] || []) if (grafo[d]) visitar(d, [...camino, f]);
    estado.set(f, 'hecho');
  };
  for (const f of Object.keys(grafo)) visitar(f, []);
});

test('el modelo se puede cargar en Node, sin navegador', async () => {
  for (const f of DOMINIO) await import(join(ROOT, f));
});

// ---------- POO: abstracción, herencia, polimorfismo y encapsulamiento ----------

const elementoFalso = () => ({ addEventListener() {}, hidden: false });

const JERARQUIAS = [
  { base: dominio.Criterio, modulo: dominio, metodos: ['acepta'], crear: (C) => new C() },
  { base: dominio.Orden, modulo: dominio, metodos: ['comparar'], crear: (C) => new C() },
  { base: vistas.Vista, modulo: vistas, metodos: ['pintar'], crear: (C) => new C(elementoFalso()) },
  { base: fuentes.FuentePrecios, modulo: fuentes, metodos: ['obtener', 'nombre'], crear: (C) => new C({}) },
];

const subclasesDe = (base, modulo) => Object.values(modulo).filter((v) => typeof v === 'function' && v.prototype instanceof base);
/** ¿La clase (o una intermedia, sin contar la base) implementa el método o getter? */
function implementa(C, base, nombre) {
  for (let p = C.prototype; p && p !== base.prototype; p = Object.getPrototypeOf(p)) {
    if (Object.prototype.hasOwnProperty.call(p, nombre)) return true;
  }
  return false;
}

for (const { base, modulo, metodos, crear } of JERARQUIAS) {
  test(`${base.name} es abstracta: no se puede crear directamente`, () => {
    assert.throws(() => crear(base), /abstracta/);
  });

  test(`cada subclase de ${base.name} implementa ${metodos.join(' y ')}`, () => {
    const subs = subclasesDe(base, modulo);
    assert.ok(subs.length >= 2, `${base.name} debería tener al menos dos subclases (hay ${subs.length})`);
    for (const C of subs) for (const m of metodos) assert.ok(implementa(C, base, m), `${C.name} no implementa ${m}`);
  });
}

test('hay herencia de más de un nivel: el puente de Cloudflare es un Ministerio, y este una FuentePrecios', () => {
  const p = new fuentes.FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 't' } });
  assert.ok(p instanceof fuentes.FuenteMinisterio);
  assert.ok(p instanceof fuentes.FuentePrecios);
  assert.equal(p.oficial, true, 'hereda que es oficial');
  assert.notEqual(p.url(), new fuentes.FuenteMinisterio().url(), 'pero cambia adónde pide');
});

test('una subclase que olvida implementar el método abstracto falla al usarse, con un mensaje claro', async () => {
  class SinAcepta extends dominio.Criterio {}
  class SinComparar extends dominio.Orden {}
  class SinPintar extends vistas.Vista {}
  class SinObtener extends fuentes.FuentePrecios {}
  assert.throws(() => new SinAcepta().acepta({}), /SinAcepta debe implementar acepta/);
  assert.throws(() => new SinComparar().comparar({}, {}, 'g95'), /SinComparar debe implementar comparar/);
  assert.throws(() => new SinPintar(elementoFalso()).pintar({}), /SinPintar debe implementar pintar/);
  await assert.rejects(new SinObtener({}).obtener(), /SinObtener debe implementar obtener/);
});

const g = new dominio.Gasolinera({ id: '1', n: 'A', p: { g95: 1.5 } });
const OBJETOS = {
  Gasolinera: g,
  Catalogo: new dominio.Catalogo([{ id: '1', n: 'A', p: { g95: 1.5 } }]),
  Filtro: new dominio.Filtro({ combustible: 'g95' }),
  Seleccion: new dominio.Filtro({ combustible: 'g95' }).aplicar([g]),
  PorZona: new dominio.PorZona({ pr: '17' }),
  OrdenPorLoQueCompensa: new dominio.OrdenPorLoQueCompensa(40),
  VistaGrafico: new vistas.VistaGrafico(elementoFalso(), {}),
  FuenteMinisterio: new fuentes.FuenteMinisterio(),
  FuentePuenteCloudflare: new fuentes.FuentePuenteCloudflare({ proxy: { url: 'https://w.example', token: 'secreto' } }),
  FuentePreciosGasolina: new fuentes.FuentePreciosGasolina(),
  CadenaOficial: new fuentes.CadenaOficial([new fuentes.FuenteMinisterio()]),
  LanzadorTarea: new worker.LanzadorTarea('secreto'),
  PuenteMinisterio: new worker.PuenteMinisterio('secreto'),
};

for (const [nombre, obj] of Object.entries(OBJETOS)) {
  test(`encapsulamiento: ${nombre} no expone sus datos como propiedades`, () => {
    assert.deepEqual(Object.keys(obj), [], 'sin propiedades propias visibles');
    assert.deepEqual(Object.getOwnPropertyNames(obj), [], 'ni ocultas');
    assert.equal(JSON.stringify(obj).includes('secreto'), false, 'los tokens no salen al convertirlo en texto');
  });
}

test('encapsulamiento: una Gasolinera no se puede modificar desde fuera', () => {
  const datos = { id: '7', n: 'Repsol', p: { g95: 1.5 } };
  const x = new dominio.Gasolinera(datos);
  assert.ok(Object.isFrozen(x));
  assert.throws(() => { 'use strict'; x.nombre = 'Otra'; }, TypeError);
  const precios = x.precios;
  precios.g95 = 0.1;
  assert.equal(x.precio('g95'), 1.5, 'la copia de los precios no cambia la gasolinera');
  const json = x.toJSON();
  json.p.g95 = 0.2;
  assert.equal(x.precio('g95'), 1.5, 'toJSON devuelve una copia');
  assert.equal(x.conDistancia(3).distancia, 3);
  assert.equal(x.distancia, null, 'conDistancia no cambia la original');
});

test('las listas que devuelven Seleccion y Filtro no se pueden cambiar desde fuera', () => {
  const sel = OBJETOS.Seleccion;
  assert.ok(Object.isFrozen(sel.filas));
  assert.throws(() => sel.filas.push(g), TypeError);
});

// ---------- La app sin conexión ----------

test('el service worker guarda todos los módulos que carga la web', () => {
  const sw = leer('docs/sw.js');
  const shell = JSON.parse(sw.match(/const SHELL = (\[[^\]]*\])/)[1].replace(/'/g, '"'));
  for (const f of shell.filter((x) => x !== './')) assert.ok(existsSync(join(ROOT, 'docs', f)), `sw.js guarda ${f}, que no existe`);
  // app.js y todo lo que importa, directa o indirectamente
  const necesarios = new Set();
  const recorrer = (f) => { if (necesarios.has(f)) return; necesarios.add(f); for (const d of grafo[f] || []) recorrer(d); };
  recorrer('docs/app.js');
  for (const f of necesarios) assert.ok(shell.includes(f.replace('docs/', '')), `sw.js no guarda ${f}: la app no abriría sin conexión`);
});
