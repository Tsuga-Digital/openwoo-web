/**
 * Service Worker for OpenWoo PWA.
 * Caches static app shell only; never caches /wp-json/ API responses or authenticated requests.
 */

const CACHE_NAME = 'openwoo-shell-dev';
const SHELL_ASSETS = [
  './',
  './about',
  './setup',
  './privacy',
  './support',
  './app',
  './manifest.json',
  './css/styles.css',
  './css/site.css',
  './js/theme.js',
  './js/setup.js',
  './js/analytics.js',
  './js/analytics-config.js',
  './js/parser.js',
  './js/i18n.js',
  './js/api.js',
  './js/scanner.js',
  './js/app.js',
  './js/vendor/html5-qrcode.min.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
  ...['dashboard', 'orders', 'products', 'customers', 'settings', 'store', 'language', 'refresh', 'camera']
    .map((icon) => `./icons/ui/${icon}.svg`),
  ...[
    'en', 'zh-Hans', 'zh-Hant', 'ar', 'ru', 'fr', 'es', 'ja', 'vi', 'ko', 'bn', 'hi', 'fa', 'pt', 'it', 'uk', 'th',
    'de', 'id', 'tr', 'sw', 'nl', 'pl', 'ro', 'cs', 'sv', 'da', 'nb', 'fi', 'et', 'lv', 'lt', 'ms',
  ]
    .map((language) => `./js/locales/${language}.json`),
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL_ASSETS.map((asset) => new Request(asset, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('openwoo-shell-') && k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

const shellPaths = new Set(SHELL_ASSETS.map((asset) => new URL(asset, self.location.origin).pathname));

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const path = request.mode === 'navigate' ? url.pathname.replace(/\/$/, '') || '/' : url.pathname;
  if (!shellPaths.has(path)) return;

  event.respondWith((async () => {
    const cache = await caches.open(CACHE_NAME);
    const cached = await cache.match(path);
    if (request.mode !== 'navigate' && cached) return cached;

    try {
      const response = await fetch(request);
      if (response.ok && response.type === 'basic' && !response.redirected) {
        await cache.put(path, response.clone());
      }
      if (response.status >= 500 && cached) return cached;
      return response;
    } catch (error) {
      if (cached) return cached;
      throw error;
    }
  })());
});
