/* Service worker: rende l'app installabile e veloce da aprire.
   - pagine e file dell'app: prima la rete, la copia salvata solo se offline
   - dati (Supabase): MAI in cache, sempre freschi */
const CACHE = 'turni-v5';
const SHELL = ['./', 'index.html', 'app.css', 'app.js', 'config.js', 'manifest.webmanifest', 'icon-192.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;   // Supabase e CDN: nessuna cache
  e.respondWith(
    // 'no-cache': ogni apertura chiede al server se i file sono cambiati (risposta 304 leggerissima se uguali),
    // così l'app si apre sempre con l'ultima versione invece di una copia vecchia fino a 10 minuti
    fetch(e.request, { cache: 'no-cache' }).then(r => {
      if (r.ok) { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); }
      return r;
    }).catch(() => caches.match(e.request).then(r => r || caches.match('index.html')))
  );
});

/* Notifiche push */
self.addEventListener('push', e => {
  let d = {}; try { d = e.data.json(); } catch { d = { title: 'Balance', body: e.data && e.data.text() }; }
  e.waitUntil(self.registration.showNotification(d.title || 'Balance', {
    body: d.body || '', icon: 'icon-192.png', badge: 'favicon-32.png', tag: d.tag || undefined, data: d.link || {} }));
});
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL('./', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(cs => {
    const c = cs.find(x => x.url.startsWith(url));
    return c ? c.focus() : self.clients.openWindow(url);
  }));
});
