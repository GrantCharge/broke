// broke's service worker. It makes the app installable and starts faster.
// It never stores pages or API answers (they hold your bank data): only build files and icons,
// which have hashed names and never change. With no network, a page shows a short offline note.
const CACHE = "broke-static-v1";
const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>broke</title>
<body style="font-family:system-ui;background:#f3f3f2;color:#141414;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center">
<div><p style="font-size:20px;margin:0 0 8px">You are offline.</p><p style="color:#6f6f6f;margin:0 0 20px">broke needs the internet to show your money.</p>
<button onclick="location.reload()" style="font:inherit;padding:10px 20px;border-radius:999px;border:1px solid #141414;background:none">Try again</button></div>`;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;

  if (req.mode === "navigate") {
    e.respondWith(fetch(req).catch(() => new Response(OFFLINE, { headers: { "Content-Type": "text/html; charset=utf-8" } })));
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/icons/")) {
    e.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
  }
});
