import type { ApiProfile, ReasoningEffort } from '../types'
import { DEFAULT_STREAM_PARTIAL_IMAGES, REASONING_EFFORT_VALUES } from '../types'
import { supportsResponsesApi } from '../domain/image/modelCatalog'
import { DEFAULT_FAL_BASE_URL, getNativeImageProvider, getProfileOptions, isBuiltInProvider } from '../providers/providerOptions'
import { buildProfileApiUrl, normalizeBaseUrl, normalizeNewApiBaseUrl, shouldUseApiProxy } from './devProxy'

export function normalizeStreamPartialImages(value: unknown, fallback: number | undefined = DEFAULT_STREAM_PARTIAL_IMAGES): number {
  const fallbackValue = fallback ?? DEFAULT_STREAM_PARTIAL_IMAGES
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return fallbackValue
  return Math.min(3, Math.max(0, Math.trunc(numeric)))
}

export function normalizeReasoningEffort(value: unknown, fallback?: ReasoningEffort): ReasoningEffort | undefined {
  return typeof value === 'string' && REASONING_EFFORT_VALUES.includes(value as ReasoningEffort)
    ? value as ReasoningEffort
    : fallback
}

export function normalizeProfileBaseUrl(provider: string, value: string) {
  if (provider === 'new-api') return normalizeNewApiBaseUrl(value)
  if (provider === 'fal') return value.trim().replace(/\/+$/, '')
  return normalizeBaseUrl(value, getNativeImageProvider(provider)?.apiVersion ?? 'v1')
}

export function getFalProxyUrl(baseUrl: string) {
  const base = normalizeProfileBaseUrl('fal', baseUrl)
  return base && base !== DEFAULT_FAL_BASE_URL ? base : undefined
}

function getProfileEndpoint(provider: string, baseUrl: string) {
  if (provider !== 'fal') {
    return buildProfileApiUrl({ provider, baseUrl }, 'models', null, false, getNativeImageProvider(provider)?.apiVersion)
  }
  const proxy = getFalProxyUrl(baseUrl)
  if (!proxy) return null
  const url = new URL(proxy, globalThis.location?.href)
  url.hash = ''
  return url.href
}

export function hasSameProfileEndpoint(provider: string, a: string, b: string): boolean {
  if (a === b) return true
  try {
    return getProfileEndpoint(provider, a) === getProfileEndpoint(provider, b)
  } catch {
    return false
  }
}

export function hasSameProfileTarget(profile: ApiProfile, target: Partial<ApiProfile>, source: 'profile' | 'link' = 'profile'): boolean {
  if (target.provider !== undefined && target.provider !== profile.provider) return false
  const canProxy = !isBuiltInProvider(profile.provider) || supportsResponsesApi(profile.provider)
  const currentProxy = canProxy && shouldUseApiProxy(profile.apiProxy)
  const nextProxy = canProxy && !(source === 'link' && target.apiProxy === false) && shouldUseApiProxy(target.apiProxy ?? profile.apiProxy)
  if (currentProxy !== nextProxy) return false
  return currentProxy || target.baseUrl === undefined || hasSameProfileEndpoint(profile.provider, profile.baseUrl, target.baseUrl)
}

export function parseProfileQuery(params: URLSearchParams, provider: string): Partial<ApiProfile> {
  const options = getProfileOptions(provider)
  const patch: Partial<ApiProfile> = {}
  const apiUrl = params.get('apiUrl')
  if (apiUrl !== null) {
    patch.baseUrl = normalizeProfileBaseUrl(provider, apiUrl)
    patch.apiProxy = false
  }
  const apiKey = params.get('apiKey')
  if (apiKey !== null) patch.apiKey = apiKey.trim()
  const name = params.get('profileName')?.trim()
  if (name) patch.name = name
  const model = params.get('model')?.trim()
  if (model) patch.model = model
  const showInModelList = params.get('showInModelList')?.trim().toLowerCase()
  if (showInModelList === 'true' || showInModelList === 'false') patch.showInModelList = showInModelList === 'true'
  const timeout = Number(params.get('timeout'))
  if (Number.isFinite(timeout) && timeout > 0) patch.timeout = timeout
  const method = params.get('transparentBackgroundMethod')
  if (method === 'api' || method === 'local') patch.transparentBackgroundMethod = method

  if (options.supportsSvgModel) {
    const svgModel = params.get('svgModel')
    if (svgModel !== null) patch.svgModel = svgModel.trim() || undefined
  }
  if (options.supportsSvgOptions) {
    const effort = params.get('svgReasoningEffort')
    const normalized = normalizeReasoningEffort(effort)
    if (effort === '' || normalized) patch.svgReasoningEffort = normalized
  }
  if (options.responseFormatB64Json) {
    const base64 = params.get('responseFormatB64Json')?.trim().toLowerCase()
    if (base64 === '') patch.responseFormatB64Json = undefined
    else if (base64 === 'true' || base64 === 'false') patch.responseFormatB64Json = base64 === 'true'
  }
  if (options.codexCli && params.has('codexCli')) patch.codexCli = params.get('codexCli')!.trim().toLowerCase() === 'true'
  if (options.apiModes.includes('responses')) {
    const mode = params.get('apiMode')
    if (mode === 'images' || mode === 'responses') patch.apiMode = mode
    if (params.has('imageGenerationModel')) patch.imageGenerationModel = params.get('imageGenerationModel')!.trim()
  }
  if (options.reasoningEffort && params.has('reasoningEffort')) {
    patch.reasoningEffort = normalizeReasoningEffort(params.get('reasoningEffort'))
  }
  if (options.streaming && params.has('streamImages')) {
    patch.streamImages = params.get('streamImages')!.trim().toLowerCase() === 'true'
  }
  if (options.streamPartialImages && params.has('streamPartialImages')) {
    patch.streamPartialImages = normalizeStreamPartialImages(params.get('streamPartialImages'))
  }
  return patch
}

export function parseDefaultApiUrl(rawUrl: string): Partial<ApiProfile> & { baseUrl: string } {
  const url = rawUrl.trim()
  if (!url) return { baseUrl: '' }

  const query = url.split('#', 1)[0]
  const params = new URLSearchParams(query.includes('?') ? query.slice(query.indexOf('?') + 1) : '')
  const id = params.get('provider')
  if (id !== null && !isBuiltInProvider(id)) throw new Error(`部署地址中的 provider「${id}」无效，请填写内置服务商 ID`)
  const provider = id ?? 'openai'
  const patch = parseProfileQuery(params, provider)
  delete patch.apiProxy
  return { ...patch, ...(id && { provider: id }), baseUrl: patch.baseUrl ?? normalizeProfileBaseUrl(provider, url.split(/[?#]/, 1)[0]) }
}
