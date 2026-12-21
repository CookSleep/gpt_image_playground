const CACHE_NAME = 'gpt-image-playground-v0.10.7'
const APP_SHELL = ['./', './index.html', './en/index.html', './manifest.webmanifest', './pwa-icon.svg', './pwa-maskable-icon.svg', './color-mode.js']
const APP_SHELL_URLS = new Set(APP_SHELL.map((path) => new URL(path, self.registration.scope).href))
const EN_PATH = new URL('./en', self.registration.scope).pathname
const ASSETS_PATH = new URL('./assets/', self.registration.scope).pathname

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)),
  )
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))),
    ),
  )
  self.clients.claim()
})

self.addEventListener('fetch', (event) => {
  const { request } = event

  if (request.method !== 'GET') return

  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return

  // 只缓存顶层页面；公告卡片中的 iframe 也是导航请求，不能写进 index.html 的缓存
  if (request.mode === 'navigate' && request.destination === 'document') {
    const isEnglish = [EN_PATH, `${EN_PATH}/`, `${EN_PATH}/index.html`].includes(url.pathname)
    const entry = isEnglish ? './en/index.html' : './index.html'
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone()
            event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(entry, copy)))
          }
          return response
        })
        .catch(() => {
          // 离线时没有服务器补齐尾斜杠，子路径下的 ../assets/ 会指向上一级目录
          if (url.pathname === EN_PATH) {
            url.pathname += '/'
            return Response.redirect(url.href)
          }
          return caches.match(entry)
        }),
    )
    return
  }

  if (!APP_SHELL_URLS.has(url.href) && !url.pathname.startsWith(ASSETS_PATH)) return

  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached

      return fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone()
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy))
        }
        return response
      })
    }),
  )
})
