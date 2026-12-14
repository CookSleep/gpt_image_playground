export function isEnglishEntry() {
  return typeof document !== 'undefined' && document.documentElement.dataset.entryLocale === 'en'
}

export function getAppBase() {
  const base = isEnglishEntry()
    ? window.location.pathname.replace(/\/en(?:\/|\/index\.html)?$/, '/')
    : import.meta.env.BASE_URL
  return new URL(base, window.location.href).href
}
