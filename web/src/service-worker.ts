import { self } from '$app/service-worker';
import { immutable, assets } from '$app/manifest';
import { version } from '$app/env';

const prefix = 'kantu-shell-';
const name = prefix + version;
const shell = '/caja';
const paths = new Set([...immutable, ...assets].map(file => new URL(file.path, self.location.href).pathname));

// /caja renders an empty shell. Account and business data load only in the browser.
self.addEventListener('install', event => {
  event.waitUntil(caches.open(name).then(cache => cache.addAll(
    [shell, ...paths].map(path => new Request(path, { credentials: 'omit', cache: 'reload' }))
  )));
});

// Wait for the previous build's clients to close before removing its chunks.
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== name) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  const navigation = request.mode === 'navigate' && url.pathname === shell;
  if (!navigation && !paths.has(url.pathname)) return;
  event.respondWith(caches.open(name).then(async cache =>
    await cache.match(url.pathname) ?? fetch(request)
  ));
});
