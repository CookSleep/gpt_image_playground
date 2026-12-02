import type { ApiProfile, ReasoningEffort } from '../types'
import { DEFAULT_STREAM_PARTIAL_IMAGES, REASONING_EFFORT_VALUES } from '../types'
import { getNativeImageProvider, getProfileOptions, isBuiltInProvider } from '../providers/providerOptions'
import { normalizeBaseUrl, normalizeNewApiBaseUrl } from './devProxy'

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

export function parseProfileQuery(params: URLSearchParams, provider: string): Partial<ApiProfile> {
  const options = getProfileOptions(provider)
  const patch: Partial<ApiProfile> = {}
  const apiUrl = params.get('apiUrl')
  if (apiUrl !== null) patch.baseUrl = normalizeProfileBaseUrl(provider, apiUrl)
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

  const svgModel = params.get('svgModel')
  if (svgModel !== null) patch.svgModel = svgModel.trim() || undefined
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
    if (params.has('reasoningEffort')) patch.reasoningEffort = normalizeReasoningEffort(params.get('reasoningEffort'))
    if (params.has('imageGenerationModel')) patch.imageGenerationModel = params.get('imageGenerationModel')!.trim()
  }
  if (options.streaming) {
    if (params.has('streamImages')) patch.streamImages = params.get('streamImages')!.trim().toLowerCase() === 'true'
    if (params.has('streamPartialImages')) patch.streamPartialImages = normalizeStreamPartialImages(params.get('streamPartialImages'))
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
  return { ...patch, ...(id && { provider: id }), baseUrl: patch.baseUrl ?? normalizeProfileBaseUrl(provider, url.split(/[?#]/, 1)[0]) }
}
