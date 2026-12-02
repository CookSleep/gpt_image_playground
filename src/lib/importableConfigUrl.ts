export const EMBEDDED_CONFIG_PREFIX = 'embedded-config:'

export function parseConfigUrl(value: string) {
  try {
    return new URL(value, value.startsWith('?') ? 'https://localhost/' : undefined)
  } catch {
    return null
  }
}

export function isImportableConfigUrl(value: string): boolean {
  const source = value.trim()
  if (source.startsWith(EMBEDDED_CONFIG_PREFIX)) return true
  const url = parseConfigUrl(source)
  return Boolean(url && (url.searchParams.has('settings') || url.pathname.toLowerCase().endsWith('.json')))
}
