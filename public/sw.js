/**
 * PWA Service Worker（オフライン動作＆高速起動キャッシュ）
 * Network-first 戦略で常に最新版を取得し、オフライン時はキャッシュから起動
 */

const CACHE_NAME = 'janri-mahjong-v23';
const CORE_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  './icon.svg',
  './src/ui/app.js',
  './src/ui/soloView.js',
  './src/ui/nanikiruView.js',
  './src/ui/studyView.js',
  './src/ui/match4View.js',
  './src/ui/tileSvg.js',
  './src/coach/coach.js',
  './src/engine/tiles.js',
  './src/engine/shanten.js',
  './src/engine/efficiency.js',
  './src/engine/scoring.js',
  './src/engine/defense.js',
  './src/engine/match4.js',
  './src/data/nanikiruProblems.js',
  './src/data/studyData.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      Promise.all(
        CORE_ASSETS.map((url) =>
          fetch(new Request(url, { cache: 'reload' }))
            .then((res) => (res && res.status === 200 ? cache.put(url, res) : null))
            .catch(() => null)
        )
      )
    )
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  // 外部API（Gemini API等）はキャッシュしない
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  event.respondWith(
    fetch(req, { cache: 'no-cache' })
      .then((res) => {
        if (res && res.status === 200) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
