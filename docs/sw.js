/* Service worker – offline režim a rychlé načítání.
 *
 * Stránka, manifest, skripty a styly: vždy nejdřív ze sítě (aby se nová verze projevila
 * hned), z cache jen offline. Ikony a písma: z cache, na pozadí aktualizovat.
 * Při změně souborů aplikace zvyš VERSION. */
const VERSION = 'v3.6.0';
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
  // cache: 'reload' = obejít HTTP cache prohlížeče, ať se uloží opravdu nové soubory
  event.waitUntil(
    caches.open(SHELL)
      .then((c) => c.addAll(SHELL_FILES.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, DATA, IMAGES]);
    let upgraded = false;
    for (const key of await caches.keys()) {
      if (!keep.has(key)) {
        upgraded = upgraded || key.startsWith('shell-');
        await caches.delete(key);
      }
    }
    await self.clients.claim();
    // Aktualizace ze starší verze: otevřená okna znovu načteme, ať se hned ukáže
    // nový vzhled, název i manifest (i u verzí, které si to neumí obnovit samy).
    if (upgraded) {
      for (const client of await self.clients.matchAll({ type: 'window' })) {
        client.navigate(client.url).catch(() => {});
      }
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin !== location.origin) {
    // Obrázky her z CDN obchodů: cache-first.
    if (req.destination === 'image') event.respondWith(cacheFirstImage(req));
    return;
  }

  // Data: síť, offline poslední uložená verze.
  if (url.pathname.endsWith('/data/giveaways.json')) {
    event.respondWith(networkFirst(req, DATA, url.origin + url.pathname));
    return;
  }

  // Ikony a písma se mění zřídka → rychle z cache.
  if (/\/(icons|fonts)\//.test(url.pathname)) {
    event.respondWith(staleWhileRevalidate(req));
    return;
  }

  // Stránka, manifest, app.js, style.css → vždy čerstvé ze sítě.
  event.respondWith(networkFirst(req, SHELL, null));
});

async function networkFirst(req, cacheName, key) {
  const cache = await caches.open(cacheName);
  try {
    const res = await fetch(req, { cache: 'no-cache' });
    if (res.ok) cache.put(key || stripSearch(req.url), res.clone());
    return res;
  } catch {
    const cached = await cache.match(key || stripSearch(req.url)) ||
                   (req.mode === 'navigate' ? await cache.match('./') : null);
    if (cached) return cached;
    return Response.error();
  }
}

function stripSearch(u) {
  const url = new URL(u);
  url.search = '';
  return url.href;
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
