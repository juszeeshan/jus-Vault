/* InstaVault service worker.
 * Caches ONLY the app shell (its own HTML/CSS/JS/icons) so the app opens offline.
 * Archive content (photos, videos, messages) is never fetched through the network, so it is never
 * touched or cached here: it lives in IndexedDB (index + thumbnails) and in your original files.
 * All paths are relative, so it works under a GitHub Pages sub-path like /instavault/.
 */
const VERSION = 'v2.4.0';
const CACHE = `instavault-shell-${VERSION}`;
const SHELL = [
  './', 'index.html', 'styles.css', 'app.js', 'config.js', 'manifest.json',
  'util.js', 'db.js', 'zip.js', 'sources.js', 'parser.js', 'state.js', 'viewer.js', 'views.js', 'snap-views.js', 'snap-parser.js', 'snap-files.js', 'wa-parser.js', 'player.js', 'wa-views.js', 'platforms.js', 'hub-views.js', 'drive.js', 'google.js', 'tracker.js', 'marks.js',
  'icon.svg', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('instavault-shell-') && k !== CACHE) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  // Only handle same-origin GETs for the app's own files. Everything else (Google APIs, blob: URLs) passes straight through.
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      try {
        const fresh = await fetch(req);
        return fresh;
      } catch {
        return (await cache.match('index.html', { ignoreSearch: true })) || offlineResponse();
      }
    }
    const hit = await cache.match(req, { ignoreSearch: true });
    if (hit) {
      // stale-while-revalidate for shell files only
      event.waitUntil(fetch(req).then((r) => { if (r && r.ok && isShell(url)) return cache.put(req, r.clone()); }).catch(() => {}));
      return hit;
    }
    try { return await fetch(req); }
    catch { return offlineResponse(); }
  })());
});

function isShell(url) {
  const base = new URL('./', self.location).pathname;
  const rel = url.pathname.startsWith(base) ? url.pathname.slice(base.length) : url.pathname;
  return SHELL.includes(rel) || rel === '';
}

function offlineResponse() {
  return new Response('You are offline and this file is not available offline. Reconnect to the internet or pick the file again from your device.', {
    status: 503, statusText: 'Offline', headers: { 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
