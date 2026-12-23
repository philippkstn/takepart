/*
 * Service Worker von TakePart. Er macht die App installierbar und lässt Verwaltung, Steuerpult und Beamer auch
 * ohne Netz aufgehen – mit dem Programm und den Folienbildern, die der Browser der Moderation vorher abgelegt hat
 * (`src/lib/offlineStore.ts`). Selbst speichert er nichts: Handys der Teilnehmenden laden dadurch nichts zusätzlich,
 * und API, WebSocket und Seiten kommen immer frisch vom Server, solange er erreichbar ist.
 */
const OFFLINE = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>TakePart – keine Verbindung</title><style>body{margin:0;min-height:100dvh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#F6F4EF;color:#16181b}
@media (prefers-color-scheme:dark){body{background:#111315;color:#eceae6}}main{max-width:22rem;padding:24px;text-align:center}h1{font-size:1.3rem}p{opacity:.75;line-height:1.5}
button{margin-top:12px;padding:10px 18px;border-radius:8px;border:0;background:#cc4521;color:#fff;font:inherit;font-weight:600;cursor:pointer}</style></head>
<body><main><h1>Keine Verbindung</h1><p>Diese Seite braucht eine Internetverbindung. Sobald du wieder online bist, geht es weiter.</p>
<button onclick="location.reload()">Erneut versuchen</button><!--saved--></main></body></html>`;
const SAVED_LINK = '<p><a href="/admin" style="color:inherit">Gespeicherte Präsentationen öffnen</a></p>';

/** Langsamer als so gilt das Netz beim Öffnen einer Seite als weg – aber nur, wenn das Programm gespeichert ist */
const PAGE_TIMEOUT_MS = 4000;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') event.respondWith(page(request, url));
  // Diese Adressen ändern ihren Inhalt nie (Hash im Namen bzw. zufällige Kennung)
  else if (/^\/assets\/|^\/api\/assets\/[^/]+(\/thumb)?$|^\/api\/brands\/\d+\/logo$/.test(url.pathname)) event.respondWith(stored(request));
});

async function stored(request) {
  return (await caches.match(request, { ignoreVary: true })) ?? fetch(request);
}

/** Neueste vollständig gespeicherte Fassung des Programms */
async function shell() {
  const names = (await caches.keys()).filter((n) => n.startsWith('takepart-shell-'));
  for (const name of names.reverse()) {
    const hit = await (await caches.open(name)).match('/__shell');
    if (hit) return hit;
  }
  return null;
}

/** Seite, die es ohne Netz nicht gibt: Sind hier Präsentationen gespeichert, führt die Startseite gleich dorthin */
async function unavailable(url) {
  const saved = (await caches.has('takepart-images')) && !!(await shell());
  if (saved && url.pathname === '/') return Response.redirect('/admin', 302);
  return new Response(OFFLINE.replace('<!--saved-->', saved ? SAVED_LINK : ''), {
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

async function page(request, url) {
  const app = /^\/(admin|d|login)(\/|$)/.test(url.pathname) ? await shell() : null;
  const online = fetch(request);
  if (!app) return online.catch(() => unavailable(url));
  const late = new Promise((resolve) => setTimeout(() => resolve(null), PAGE_TIMEOUT_MS));
  const res = await Promise.race([online, late]).catch(() => null);
  return res && res.status < 502 ? res : app;
}
