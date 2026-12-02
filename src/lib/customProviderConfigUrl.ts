import { importCustomProviderSettingsFromJson } from '../providers/providerImport'
import { EMBEDDED_CONFIG_PREFIX, parseConfigUrl } from './importableConfigUrl'
import { readRuntimeEnv } from './runtimeEnv'

const DEFAULT_API_URL = readRuntimeEnv(import.meta.env?.VITE_DEFAULT_API_URL)
export { isImportableConfigUrl } from './importableConfigUrl'

export function getCustomProviderConfigUrl(defaultApiUrl = DEFAULT_API_URL): string {
  const url = defaultApiUrl.trim()
  return parseConfigUrl(url)?.searchParams.has('settings') ? url : ''
}

export function hasEmbeddedDefaultConfig(
  defaultApiUrl = DEFAULT_API_URL,
): boolean {
  const value = defaultApiUrl.trim()
  return value.startsWith(EMBEDDED_CONFIG_PREFIX)
}

export function loadEmbeddedDefaultConfig(defaultApiUrl = DEFAULT_API_URL) {
  const value = defaultApiUrl.trim()
  if (!value.startsWith(EMBEDDED_CONFIG_PREFIX)) return null

  const bytes = Uint8Array.from(atob(value.slice(EMBEDDED_CONFIG_PREFIX.length)), (char) => char.charCodeAt(0))
  return importCustomProviderSettingsFromJson(new TextDecoder().decode(bytes), [], { deploymentConfig: true })
}

export async function loadCustomProviderSettingsFromUrl(configUrl: string) {
  const raw = parseConfigUrl(configUrl.trim())?.searchParams.get('settings') ?? null
  return raw === null ? null : importCustomProviderSettingsFromJson(raw, [], { deploymentConfig: true })
}
