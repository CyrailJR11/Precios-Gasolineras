# Cómo está organizado el código

El código está escrito con clases: herencia, abstracción, polimorfismo y encapsulamiento.
Está repartido en tres partes, y cada una tiene sus propias reglas, que vigilan las pruebas de arquitectura.

```
docs/        la web (GitHub Pages)
  modelo     transform · comarcas · calculos · formato · dominio · series   ← sin DOM ni red
  vistas     vistas.mjs                                                     ← pinta en la pantalla
  app.js     junta el modelo y las vistas, guarda las preferencias y pide los precios en directo
scripts/     el recolector (GitHub Actions, cada 30 min) y sus ayudantes
cloudflare/  el Worker: lanza el recolector y hace de puente al Ministerio
```

## Modelo (`docs/dominio.mjs`)

| Clase | Para qué |
|---|---|
| `Gasolinera` | Una gasolinera. Sus datos están en campos privados y solo se leen (`nombre`, `precio(k)`, `ultimoCambio(k)`, `distanciaA(pos)`, `urlMapa()`…). |
| `Criterio` *(abstracta)* | Un filtro de la lista. Cada subclase implementa `acepta(g)`: `PorCombustible`, `VentaRestringida`, `SoloFavoritas`, `PorZona`, `PorRadio` y `PorTexto`. |
| `Orden` *(abstracta)* | El orden de la lista. Cada subclase implementa `comparar(a, b, k)`: `OrdenPorPrecio`, `OrdenPorDistancia` y `OrdenPorLoQueCompensa`. Esta última también cambia el podio. |
| `Filtro` | Junta un combustible, varios criterios y un orden, y los aplica sin saber cuáles son (polimorfismo). |
| `Seleccion` | El resultado: las filas, `minimo`, `media` y `podio()`. |
| `Catalogo` | Todas las gasolineras. `seleccionar(filtro)` devuelve una `Seleccion`. |

## Vistas (`docs/vistas.mjs`)

`Vista` es abstracta. Cada parte de la pantalla es una subclase que implementa `pintar(modelo)` en su propio elemento:

- `VistaResumen`: la más barata, la media y el número de gasolineras.
- `VistaPodio`: la más barata o la que más compensa, con la 2.ª y la 3.ª.
- `VistaLista`: las tarjetas, con «Ver más».
- `VistaGrafico`: el gráfico de la ficha y la tabla de precios.

## Fuentes de precios (`scripts/fuentes.mjs`)

```
FuentePrecios (abstracta)            obtener() → { estaciones, fechaDatos }
├── FuenteMinisterio                 oficial, directo a la API del Ministerio
│   └── FuentePuenteCloudflare       oficial, la misma API a través del Worker (otra dirección y un token)
└── FuentePreciosGasolina            respaldo, solo si el Ministerio está caído
```

`CadenaOficial` prueba las fuentes oficiales en orden. El respaldo no se puede meter en esa cadena porque no es oficial.

## Worker (`cloudflare/worker.js`)

- `LanzadorTarea` lanza el recolector.
- `PuenteMinisterio` atiende `/ministerio/…` con el token y solo deja pasar las rutas de precios de Cataluña.

## Pruebas

| Orden | Qué comprueba |
|---|---|
| `npm run test:unit` | Cada función por separado. |
| `npm run test:integration` | El recolector y el servidor local con ficheros y HTTP de verdad. |
| `npm run test:arquitectura` | Las capas: el modelo no toca el DOM, la web no importa del recolector, nada se carga de fuera y no hay ciclos. También la POO: las clases abstractas no se pueden crear, las subclases implementan lo suyo y los datos son privados. |
| `npm run test:interfaz` | El contrato público de cada clase. También las API HTTP: el Worker, el servidor local y los ficheros `latest.json`, `avg.json` y `h/<id>.json` que lee la web. |
| `npm run test:contract` | La API real del Ministerio, entera. Hay que lanzarla desde España: incluye el permiso CORS y el servicio histórico. |
| `npm run test:contract:puente` | El formato de la API, también a través del puente de Cloudflare. Es la que usa el informe diario, porque GitHub no llega directamente. |
| `npm run test:e2e` | La web en Android y en iPhone: flujos, seguridad, accesibilidad y diseño. |

`npm test` lanza las cuatro primeras.
