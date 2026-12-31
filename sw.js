/* Network first, so a new release shows up on the next load. The cached copy is used when offline or the network is slow. */
var PREFIX = 'fd-shell-';
var CACHE = PREFIX + 'v1'; // no need to change this for each release
var SHELL = ['./', 'index.html', 'style.css', 'standalone.css', 'app.js', 'local-api.js', 'settings.js',
  'manifest.webmanifest', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png'];
var WAIT_MS = 4000;

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) {
    return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); }));
  }).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  // Only remove our own old caches: other sites on the same domain share this storage.
  e.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (k) { return k.indexOf(PREFIX) === 0 && k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
// Same-site files are handled here; weather and calendar requests go straight to the network.
self.addEventListener('fetch', function (e) {
  var r = e.request;
  if (r.method !== 'GET' || new URL(r.url).origin !== self.location.origin) return;
  var opened = caches.open(CACHE);
  // 'no-cache' makes the browser check with the server instead of trusting its own HTTP cache.
  var network = fetch(r.url, { cache: 'no-cache', credentials: 'same-origin' }).then(function (res) {
    if (!res.ok) return res;
    var copy = res.clone();
    return opened.then(function (c) { return c.put(r, copy); }).catch(function () {}).then(function () { return res; });
  });
  e.waitUntil(network.catch(function () {})); // let a slow download finish and update the cache
  e.respondWith(opened.then(function (c) { return c.match(r, { ignoreSearch: true }); }).then(function (hit) {
    if (!hit) return network;
    return new Promise(function (resolve) {
      var timer = setTimeout(function () { resolve(hit); }, WAIT_MS);
      network.then(function (res) { clearTimeout(timer); resolve(res.ok ? res : hit); },
        function () { clearTimeout(timer); resolve(hit); });
    });
  }));
});
