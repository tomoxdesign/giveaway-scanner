/* Service worker – offline režim a rychlé načítání.
 * Při změně souborů aplikace zvyš VERSION, aby si klienti stáhli novou verzi. */
const VERSION = 'v3.4.0';
const SHELL = `shell-${VERSION}`;
const DATA = 'data';
const IMAGES = 'images';
const MAX_IMAGES = 200;

const SHELL_FILES = [
  './', 'index.html', 'style.css', 'app.js', 'manifest.webmanifest',
  'icons/sprite.svg', 'icons/app.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'icons/icon-maskable-512.png', 'icons/apple-touch-icon.png',
  'fonts/oxanium-latin.woff2', 'fonts/oxanium-latin-ext.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(SHELL_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, DATA, IMAGES]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  // Data: vždy zkus síť, offline vrať poslední uloženou verzi.
  if (url.origin === location.origin && url.pathname.endsWith('/data/giveaways.json')) {
    event.respondWith(networkFirst(req, DATA, url.origin + url.pathname));
    return;
  }

  // Obrázky her z CDN obchodů: cache-first.
  if (req.destination === 'image' && url.origin !== location.origin) {
    event.respondWith(cacheFirstImage(req));
    return;
  }

  // Soubory aplikace: okamžitě z cache, na pozadí aktualizovat.
  if (url.origin === location.origin) {
    event.respondWith(staleWhileRevalidate(req));
  }
});

async function networkFirst(req, cacheName, key) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req);
    if (res.ok) cache.put(key, res.clone());
    return res;
  } catch {
    const cached = await cache.match(key);
    if (cached) return cached;
    throw new Error('offline');
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(SHELL);
  const cached = await cache.match(req, { ignoreSearch: true });
  const network = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  }).catch(() => cached);
  return cached || network;
}

async function cacheFirstImage(req) {
  const cache = await caches.open(IMAGES);
  const cached = await cache.match(req);
  if (cached) return cached;
  try {
    const res = await fetch(req, { mode: 'no-cors' });
    cache.put(req, res.clone());
    const keys = await cache.keys();
    for (let i = 0; i < keys.length - MAX_IMAGES; i++) await cache.delete(keys[i]);
    return res;
  } catch {
    return Response.error();
  }
}
