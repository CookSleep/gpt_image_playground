import { createFalClient } from '@fal-ai/client'
import type { CustomProviderDefinition, ApiProfile, FalApiResponse, TaskParams } from '../types'
import { DEFAULT_FAL_BASE_URL } from './profileConfig'
import { parseImageSearchGrounding } from '../lib/imageSearch'
import { apiFetch } from '../lib/platform'
import { parseImageDimensions } from '../lib/size'
import {
  prepareImageApiRequest,
  assertImageInputPayloadSize,
  assertMaskEditFileSize,
  type CallApiOptions,
  type CallApiResult,
  collectGeneratedImages,
  getDataUrlDecodedByteSize,
  getDataUrlEncodedByteSize,
  isDataUrl,
  isHttpUrl,
  mergeActualParams,
  MIME_MAP,
  normalizeBase64Image,
} from './imagePipeline'
import { fetchPaginatedModels } from './openai'

function mapFalEndpoint(model: string, isEdit: boolean): string {
  const normalized = model.trim().replace(/^\/+/, '').replace(/\/+$/, '') || 'openai/gpt-image-2'
  if (/(?:nano-banana[^/]*|grok-imagine-image(?:\/quality)?)\/edit$/.test(normalized)) return isEdit ? normalized : normalized.replace(/\/edit$/, '')
  if (normalized.endsWith('/edit')) return isEdit ? normalized : normalized.replace(/\/edit$/, '/text-to-image')
  if (normalized.endsWith('/text-to-image')) return isEdit ? normalized.replace(/\/text-to-image$/, '/edit') : normalized
  if (/gpt-image-\d+\.\d+\/|seedream\/v5\.5$|grok-imagine-image\/v2\.0$/.test(normalized)) {
    return `${normalized}/${isEdit ? 'edit' : 'text-to-image'}`
  }
  return isEdit ? `${normalized}/edit` : normalized
}

function createProfileFalClient(profile: ApiProfile) {
  const baseUrl = profile.baseUrl.trim().replace(/\/+$/, '') || DEFAULT_FAL_BASE_URL
  return createFalClient({
    credentials: profile.apiKey,
    suppressLocalCredentialsWarning: true,
    // fal 的类型要求接受 RequestInfo，但 SDK 内部只传字符串 URL
    fetch: apiFetch as typeof fetch,
    ...(baseUrl !== DEFAULT_FAL_BASE_URL ? { proxyUrl: baseUrl } : {}),
  })
}

function createFalRequestInput(opts: CallApiOptions, profile: ApiProfile, output: ReturnType<typeof prepareImageApiRequest>['output']): Record<string, unknown> {
  const isEdit = opts.inputImageDataUrls.length > 0
  const family = output.family
  if (family) {
    const params = opts.params
    const input: Record<string, unknown> = {
      prompt: opts.prompt,
      num_images: opts.params.n,
      output_format: opts.params.output_format,
      ...(isEdit ? { image_urls: opts.inputImageDataUrls } : {}),
    }
    if (family === 'seedream') {
      const size = params.size
      input.image_size = parseImageDimensions(size) ?? `auto_${size}`
      input.watermark = opts.params.watermark ?? false
      input.background = output.requestBackground
      return input
    }
    input.aspect_ratio = params.aspect_ratio
    if (params.resolution) input.resolution = family === 'grok' ? params.resolution.toLowerCase() : params.resolution === '512' ? '0.5K' : params.resolution
    if (output.choices.quality.value) input.quality = output.choices.quality.value
    if (family === 'gemini') {
      if (params.google_search !== undefined) input.enable_web_search = opts.params.google_search
      if (params.image_search !== undefined) input.enable_image_search = opts.params.image_search
      if (params.thinking_level) input.thinking_level = params.thinking_level
    }
    return input
  }
  const isSvg = opts.params.output_format === 'svg'
  const input: Record<string, unknown> = {
    prompt: opts.prompt,
    image_size: parseImageDimensions(opts.params.size) ?? opts.params.size,
    quality: output.choices.quality.value,
    num_images: opts.params.n,
    output_format: opts.params.output_format,
  }

  input.background = output.requestBackground

  // fal.ai 把 complexity 叫作 reasoning_effort；实测只接受 low / medium / high
  if (opts.params.complexity !== 'auto') input.reasoning_effort = opts.params.complexity
  if (opts.params.output_format === 'gif') {
    input.frame_count = opts.params.frame_count
    input.frame_duration_ms = opts.params.frame_duration_ms
  }
  if (isSvg && profile.svgModel?.trim()) input.svg_model = profile.svgModel.trim()

  if (isEdit) {
    input.image_urls = opts.inputImageDataUrls
  }

  if (opts.maskDataUrl) {
    input.mask_url = opts.maskDataUrl
  }
  if (opts.markupDataUrl) {
    input.markup_image_url = opts.markupDataUrl
  }

  return input
}

function readFalImageValue(value: unknown, fallbackMime: string): string | null {
  if (typeof value === 'string') {
    if (isHttpUrl(value) || isDataUrl(value)) return value
    return normalizeBase64Image(value, fallbackMime)
  }
  if (!value || typeof value !== 'object') return null

  const record = value as Record<string, unknown>
  if (isHttpUrl(record.url) || isDataUrl(record.url)) return record.url
  if (typeof record.b64_json === 'string') return normalizeBase64Image(record.b64_json, fallbackMime)
  if (typeof record.base64 === 'string') return normalizeBase64Image(record.base64, fallbackMime)
  if (typeof record.data === 'string') return normalizeBase64Image(record.data, fallbackMime)
  return null
}

function readFalImageSize(value: unknown): Partial<TaskParams> | undefined {
  if (!value || typeof value !== 'object') return undefined
  const record = value as Record<string, unknown>
  const width = typeof record.width === 'number' ? record.width : null
  const height = typeof record.height === 'number' ? record.height : null
  if (!width || !height || !Number.isFinite(width) || !Number.isFinite(height)) return undefined
  return { size: `${Math.round(width)}x${Math.round(height)}` }
}

async function parseFalResult(payload: FalApiResponse, params: TaskParams, customBaseUrlLabel: string | null, timeout: number, signal?: AbortSignal): Promise<CallApiResult> {
  const mime = MIME_MAP[params.output_format] || 'image/png'
  const candidates: unknown[] = []
  if (Array.isArray(payload.images)) candidates.push(...payload.images)
  if (payload.image) candidates.push(payload.image)
  if (payload.url) candidates.push(payload.url)
  const items = candidates.flatMap((candidate) => {
    const value = readFalImageValue(candidate, mime)
    return value ? [{ value, actualParams: readFalImageSize(candidate) }] : []
  })
  if (!items.length) {
    const err = new Error(
      customBaseUrlLabel
        ? `${customBaseUrlLabel} 没有返回可识别的图片数据，请查看原始响应内容确认实际返回的数据结构。如果当前接口与 fal.ai 格式不兼容，建议创建并使用「自定义服务商」配置。`
        : 'fal.ai 未返回可用图片数据',
    )
    if (customBaseUrlLabel) {
      Object.assign(err, { rawResponsePayload: JSON.stringify(payload, null, 2) })
    }
    throw err
  }
  const { downloaded, result } = await collectGeneratedImages(items, mime, signal, timeout)
  const searchGrounding = (Array.isArray(payload.grounding_metadata) ? payload.grounding_metadata : [])
    .flatMap((metadata) => {
      const grounding = parseImageSearchGrounding(metadata)
      return grounding ? [grounding] : []
    })
  return {
    ...result,
    actualParams: mergeActualParams(items[0].actualParams),
    actualParamsList: downloaded.map((item) => item.actualParams),
    revisedPrompts: downloaded.map(() => undefined),
    ...(searchGrounding.length ? { searchGrounding } : {}),
  }
}

export function getFalErrorMessage(err: unknown): string | null {
  const body = err && typeof err === 'object' && 'body' in err ? (err as { body?: unknown }).body : null
  if (!body || typeof body !== 'object') return null

  const detail = (body as Record<string, unknown>).detail
  if (typeof detail === 'string' && detail.trim()) return detail
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => {
        if (typeof item === 'string') return item
        if (item && typeof item === 'object') {
          const record = item as Record<string, unknown>
          if (typeof record.msg === 'string' && record.msg.trim()) return record.msg
          if (typeof record.message === 'string' && record.message.trim()) return record.message
        }
        return null
      })
      .filter((message): message is string => Boolean(message))
    if (messages.length) return messages.join('\n')
  }

  const message = (body as Record<string, unknown>).message
  return typeof message === 'string' && message.trim() ? message : null
}

function getFalCustomBaseUrlLabel(profile: ApiProfile): string | null {
  const base = profile.baseUrl.trim().replace(/\/+$/, '')
  if (!base || base === DEFAULT_FAL_BASE_URL) return null
  return base.replace(/^https?:\/\//, '')
}

export async function getFalQueuedImageResult(
  profile: ApiProfile,
  endpoint: string,
  requestId: string,
  params: TaskParams,
  signal?: AbortSignal,
): Promise<CallApiResult> {
  const client = createProfileFalClient(profile)
  await client.queue.subscribeToStatus(endpoint, { requestId, logs: true, abortSignal: signal })
  const result = await client.queue.result(endpoint, { requestId, abortSignal: signal })
  return parseFalResult(result.data as FalApiResponse, params, getFalCustomBaseUrlLabel(profile), profile.timeout, signal)
}

export async function callFalAiImageApi(opts: CallApiOptions, profile: ApiProfile, prepared = prepareImageApiRequest(opts.settings, profile, opts.params, opts.inputImageDataUrls.length, opts)): Promise<CallApiResult> {
  opts = { ...opts, params: prepared.params }
  try {
    if (opts.maskDataUrl) {
      assertMaskEditFileSize('遮罩主图文件', getDataUrlDecodedByteSize(opts.inputImageDataUrls[0] ?? ''))
      assertMaskEditFileSize('遮罩文件', getDataUrlDecodedByteSize(opts.maskDataUrl))
    }
    assertImageInputPayloadSize(
      opts.inputImageDataUrls.reduce((sum, dataUrl) => sum + getDataUrlEncodedByteSize(dataUrl), 0) +
        (opts.maskDataUrl ? getDataUrlEncodedByteSize(opts.maskDataUrl) : 0) +
        (opts.markupDataUrl ? getDataUrlEncodedByteSize(opts.markupDataUrl) : 0),
    )

    // 使用当前配置保存的 API Key，避免 fal SDK 额外输出前端凭据警告。
    const client = createProfileFalClient(profile)

    const isEdit = opts.inputImageDataUrls.length > 0
    const endpoint = mapFalEndpoint(profile.model, isEdit)
    const input = createFalRequestInput(opts, profile, prepared.output)
    const result = await client.subscribe(endpoint, {
      input,
      logs: true,
      abortSignal: opts.signal,
      onEnqueue: (requestId) => {
        opts.onFalRequestEnqueued?.({ requestId, endpoint })
      },
    })
    const payload = result.data as FalApiResponse
    opts.onFalRequestEnqueued?.({ requestId: result.requestId, endpoint })
    return parseFalResult(payload, opts.params, getFalCustomBaseUrlLabel(profile), profile.timeout, opts.signal)
  } catch (err) {
    const falMessage = getFalErrorMessage(err)
    if (falMessage) throw new Error(falMessage)
    throw err
  }
}

export async function fetchFalModels(profile: ApiProfile, signal: AbortSignal, mapping?: CustomProviderDefinition['modelList']): Promise<string[]> {
  const base = profile.baseUrl.trim()
  const useProxy = base && base.replace(/\/+$/, '') !== DEFAULT_FAL_BASE_URL
  const apiKey = profile.apiKey.trim()
  const headers: Record<string, string> = apiKey ? { Authorization: `Key ${apiKey}` } : {}
  return fetchPaginatedModels({
    endpoint: 'https://api.fal.ai/v1/models?limit=50',
    headers,
    listPath: mapping ? mapping.listPath : 'models',
    requireMappedId: Boolean(mapping),
    idPath: mapping ? mapping.idPath : 'endpoint_id',
    nextCursorPath: 'next_cursor',
    cursorParam: 'cursor',
    signal,
  }, useProxy ? (target, init) => apiFetch(base, { ...init, headers: { ...headers, 'x-fal-target-url': target } }) : apiFetch)
}
