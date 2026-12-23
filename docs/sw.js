// Service worker: la interfaz funciona sin conexión y los datos se piden siempre a la red primero.
const CACHE = 'gg-v26';
const SHELL = ['./', 'index.html', 'style.css', 'app.js', 'transform.mjs', 'comarcas.mjs', 'calculos.mjs', 'formato.mjs', 'dominio.mjs', 'series.mjs', 'vistas.mjs', 'manifest.webmanifest', 'icon.svg', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  // Red primero (saltándose la caché HTTP de 10 min de GitHub Pages); si no hay conexión, lo último guardado
  e.respondWith(
    fetch(e.request, { cache: 'no-cache' })
      .then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
        return res;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })),
  );
});
