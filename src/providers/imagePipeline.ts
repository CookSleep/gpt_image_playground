import { DEFAULT_STREAM_PARTIAL_IMAGES, type ApiProfile, type AppSettings, type ImageSearchGrounding, type ResponsesOutputItem, type TaskParams, type TaskRecord } from '../types'
import { DEFAULT_API_TIMEOUT } from './profileConfig'
import { blobToDataUrl, IMAGE_MIME_BY_EXTENSION } from '../lib/dataUrl'
import { DEFAULT_SVG_MODEL, getImageGenerationModel, getProviderOutputFormat, isVectorOrAnimatedFormat, prepareImageRequest, supportsImageMarkup, usesNativeGeminiApi } from '../domain/image'
import { apiFetch, isTauri } from '../lib/platform'
import { prependCodexCliSizePrompt } from '../lib/size'
import { composeMarkupDataUrl, toApiInputImageDataUrl } from '../lib/canvasImage'
import { isRecord } from '../lib/isRecord'
import { t } from '../i18n'
import { throwIfAborted } from '../lib/serverSentEvents'

export { IMAGE_MIME_BY_EXTENSION as MIME_MAP }

type ImageOutputOptions = ReturnType<typeof prepareImageRequest>['output']

export function getSvgOptions(profile: ApiProfile, tool = false) {
  const model = profile.svgModel?.trim() || (tool ? undefined : DEFAULT_SVG_MODEL)
  if (model || profile.svgReasoningEffort) return {
    ...(model ? { model } : {}),
    ...(profile.svgReasoningEffort ? { reasoning: { effort: profile.svgReasoningEffort } } : {}),
  }
}

export function getGptImageFields(params: TaskParams, profile: ApiProfile, output: ImageOutputOptions, tool = false): Record<string, unknown> {
  const fields: Record<string, unknown> = {
    size: output.requestData.size,
    quality: output.choices.quality.value,
    moderation: output.choices.moderation.value,
    output_format: params.output_format,
    output_compression: params.output_compression ?? undefined,
    complexity: params.complexity !== 'auto' ? params.complexity : undefined,
  }
  if (params.output_format === 'svg') fields.svg = getSvgOptions(profile, tool)
  if (params.output_format === 'gif') {
    fields.frame_count = params.frame_count
    fields.frame_duration_ms = params.frame_duration_ms
  }
  return fields
}

export function createResponsesImageTool(params: TaskParams, profile: ApiProfile, output: ImageOutputOptions, action: 'auto' | 'generate' | 'edit', maskDataUrl?: string): Record<string, unknown> {
  return {
    type: 'image_generation',
    action,
    model: getImageGenerationModel(profile) || undefined,
    ...getGptImageFields(params, profile, output, true),
    background: output.requestBackground,
    partial_images: profile.streamImages && !isVectorOrAnimatedFormat(params.output_format) ? profile.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES : undefined,
    input_image_mask: maskDataUrl ? { image_url: maskDataUrl } : undefined,
  }
}

export const MAX_MASK_EDIT_FILE_BYTES = 50 * 1024 * 1024
export const MAX_IMAGE_INPUT_PAYLOAD_BYTES = 512 * 1024 * 1024
export const PROMPT_REWRITE_GUARD_PREFIX = 'Please use the following text as the complete prompt for the image tool. Keep its wording, details, and any requested dimensions.'

export interface CallApiOptions {
  prepared?: ReturnType<typeof prepareImageRequest>
  signal?: AbortSignal
  settings: AppSettings
  prompt: string
  params: TaskParams
  nativeTransparentBackground?: boolean
  /** 输入图片的 data URL 列表 */
  inputImageDataUrls: string[]
  /** 与 inputImageDataUrls 按索引对齐的原链接，不是通过链接添加的为 null */
  inputImageUrls?: (string | null)[]
  maskDataUrl?: string
  /** 第一张输入图上的透明标注层，仅 Images API 编辑接口原生支持 */
  markupDataUrl?: string
  agent?: boolean
  onPromptHintsPrepared?: (hints: TaskRecord['promptHints']) => void
  onFalRequestEnqueued?: (request: { requestId: string; endpoint: string }) => void
  onCustomTaskEnqueued?: (task: { taskId: string }) => void
  /** 已收到最终生成响应，后续下载使用请求自身的超时 */
  onResultReceived?: () => void
  onPartialImage?: (partial: { image: string; partialImageIndex?: number; requestIndex?: number }) => void
}

export function prepareImageApiRequest(settings: AppSettings, profile: ApiProfile, params: TaskParams, referenceCount: number, options: Pick<CallApiOptions, 'agent' | 'maskDataUrl' | 'nativeTransparentBackground' | 'prepared'>) {
  const prepared = options.prepared ?? prepareImageRequest(settings, profile, params, referenceCount, options.agent, options.nativeTransparentBackground, Boolean(options.maskDataUrl))
  if (prepared.error) throw new Error(prepared.error)
  return prepared
}

export interface CallApiResult {
  searchGrounding?: ImageSearchGrounding[]
  /** base64 data URL 列表 */
  images: string[]
  downloadedImageUrls?: (string | null)[]
  remoteOutputs?: TaskRecord['remoteOutputs']
  /** API 返回的实际生效参数 */
  actualParams?: Partial<TaskParams>
  /** 每张图片对应的实际生效参数 */
  actualParamsList?: Array<Partial<TaskParams> | undefined>
  /** 每张图片对应的 API 改写提示词 */
  revisedPrompts?: Array<string | undefined>
  /** API 返回的原始图片 HTTP URL（非 base64 时记录） */
  rawImageUrls?: string[]
  /** 并发多图请求中失败的单张请求 */
  failedRequests?: Array<{ requestIndex: number; error: string }>
}

export function isHttpUrl(value: unknown): value is string {
  return typeof value === 'string' && /^https?:\/\//i.test(value)
}

export function isDataUrl(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('data:')
}

export function getImageResponseMime(profile: ApiProfile, params: TaskParams) {
  return IMAGE_MIME_BY_EXTENSION[getProviderOutputFormat(profile) ?? params.output_format] || 'image/png'
}

export function normalizeBase64Image(value: string, fallbackMime: string): string {
  if (value.startsWith('data:')) return value
  const mime = value.startsWith('/9j/') ? 'image/jpeg' : value.startsWith('iVBORw0KGgo') ? 'image/png' : value.startsWith('UklGR') ? 'image/webp' : fallbackMime
  return `data:${mime};base64,${value}`
}

export function getResponsesImageResult(result: ResponsesOutputItem['result']): string | undefined {
  if (typeof result === 'string') return result.trim() || undefined
  if (!result || typeof result !== 'object') return undefined
  return [result.b64_json, result.base64, result.image, result.data].find((value) => typeof value === 'string' && value.trim())
    ?? ('url' in result && isHttpUrl(result.url) ? result.url : undefined)
}

function formatMiB(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`
}

export function getDataUrlEncodedByteSize(dataUrl: string): number {
  return dataUrl.length
}

export function getDataUrlDecodedByteSize(dataUrl: string): number {
  const commaIndex = dataUrl.indexOf(',')
  if (commaIndex < 0) return dataUrl.length

  const meta = dataUrl.slice(0, commaIndex)
  const payload = dataUrl.slice(commaIndex + 1)
  if (!/;base64/i.test(meta)) return new TextEncoder().encode(payload.replace(/%[0-9a-f]{2}/gi, '_')).byteLength

  const normalized = payload.replace(/\s/g, '')
  const padding = normalized.endsWith('==') ? 2 : normalized.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((normalized.length * 3) / 4) - padding)
}

const MAX_BYTES_LABEL_KEYS: Record<string, 'runtimeErrors.imageInputPayloadSize' | 'runtimeErrors.maskBaseImageFile' | 'runtimeErrors.maskFile' | 'runtimeErrors.annotationFile'> = {
  '图像输入有效负载总大小': 'runtimeErrors.imageInputPayloadSize',
  '遮罩主图文件': 'runtimeErrors.maskBaseImageFile',
  '遮罩文件': 'runtimeErrors.maskFile',
  '标注文件': 'runtimeErrors.annotationFile',
}

function assertMaxBytes(label: string, bytes: number, maxBytes: number) {
  if (bytes > maxBytes) {
    const key = MAX_BYTES_LABEL_KEYS[label]
    throw new Error(t('runtimeErrors.payloadTooLarge', {
      label: key ? t(key) : label,
      size: formatMiB(bytes),
      maxSize: formatMiB(maxBytes),
    }))
  }
}

export function assertImageInputPayloadSize(bytes: number) {
  assertMaxBytes('图像输入有效负载总大小', bytes, MAX_IMAGE_INPUT_PAYLOAD_BYTES)
}

export function assertMaskEditFileSize(label: string, bytes: number) {
  assertMaxBytes(label, bytes, MAX_MASK_EDIT_FILE_BYTES)
}

const IMAGE_TOOL_DROPPED_ERROR = /Tool choice 'required' must be specified with 'tools' parameter\./i
export const IMAGE_TOOL_DROPPED_HINT = '提示：当前使用的 API 可能未正确转发图像生成工具，请尝试更换支持该工具的接口或模型。'
export const IMAGE_FETCH_CORS_HINT = ' 可点链接按钮复制结果链接，或尝试开启「返回 Base64 图片数据」避免此问题。'
export const STREAMING_UNSUPPORTED_HINT = '提示：当前使用的 API 可能不支持流式传输，请尝试关闭「流式传输」功能。'
export const STREAMING_FORMAT_HINT = '提示：API 返回了无法解析的流式数据格式，请尝试关闭「流式传输」功能。'
export const TRANSPARENT_BACKGROUND_UNSUPPORTED_HINT = '提示：当前使用的 API 不支持为该模型使用原生透明背景，请将「透明背景实现方式」切换为「本地后处理」。'

export function appendStreamingUnsupportedHint(message: string): string {
  return message ? `${message}\n${STREAMING_UNSUPPORTED_HINT}` : STREAMING_UNSUPPORTED_HINT
}

export function appendStreamingFormatHint(message: string): string {
  return message ? `${message}\n${STREAMING_FORMAT_HINT}` : STREAMING_FORMAT_HINT
}

export function maybeAppendTransparentBackgroundHint(message: string): string {
  if (!/transparent background is not supported for this model\.?/i.test(message)) return message
  return `${message}\n${TRANSPARENT_BACKGROUND_UNSUPPORTED_HINT}`
}

/** 部分 API 转发 Responses 请求时会丢弃 image_generation 工具，却保留 tool_choice，服务端因此报错 */
export function maybeAppendImageToolDroppedHint(message: string): string {
  if (!IMAGE_TOOL_DROPPED_ERROR.test(message)) return message
  return `${message}\n${IMAGE_TOOL_DROPPED_HINT}`
}

/** 请求超时中止时使用的原因，替代浏览器默认的英文“signal is aborted without reason”；仍为 AbortError，不改变错误分类 */
export function createRequestTimeoutError(timeoutSeconds: number) {
  return new DOMException(`请求超时：超过 ${timeoutSeconds} 秒仍未完成，请稍后重试或提高超时时间。`, 'AbortError')
}

export function createTimedImageRequest(timeoutSeconds: number, signal?: AbortSignal) {
  const controller = new AbortController()
  const abort = () => controller.abort(signal?.reason)
  if (signal?.aborted) abort()
  else signal?.addEventListener('abort', abort, { once: true })
  const timer = setTimeout(() => controller.abort(createRequestTimeoutError(timeoutSeconds)), timeoutSeconds * 1000)
  const dispose = () => {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
  return { controller, timer, dispose }
}

export function rethrowTimeoutOrAbortError(err: unknown, controller: AbortController, callerSignal?: AbortSignal): never {
  if (callerSignal?.aborted) throwIfAborted(callerSignal)
  if (err instanceof Error && err.name === 'AbortError' && controller.signal.aborted && controller.signal.reason instanceof Error) {
    throw controller.signal.reason
  }
  throw err
}

/** 排除明确与流式无关的状态码后追加提示 */
export function maybeAppendStreamingHint(message: string, status: number, streamImages?: boolean): string {
  const transparentMessage = maybeAppendTransparentBackgroundHint(message)
  if (transparentMessage !== message) return transparentMessage
  if (IMAGE_TOOL_DROPPED_ERROR.test(message)) return message
  if (/hosted image_generation cannot be forced/i.test(message)) return message
  if (!streamImages) return message
  if (status === 401 || status === 403 || status === 404 || status === 408 || status === 429 || status >= 500) {
    return message
  }
  return appendStreamingUnsupportedHint(message)
}

export async function collectGeneratedImages<T extends { value: string; url?: string; actualParams?: Partial<TaskParams>; revisedPrompt?: string }>(
  items: T[], mime: string, signal?: AbortSignal, timeoutSeconds = DEFAULT_API_TIMEOUT,
) {
  const downloaded: T[] = []
  const images: string[] = []
  const remoteOutputs: NonNullable<CallApiResult['remoteOutputs']> = []
  const rawImageUrls = items.map((item) => item.url ?? item.value).filter(isHttpUrl)
  for (const [requestIndex, item] of items.entries()) {
    if (signal?.aborted) throw signal.reason
    if (isHttpUrl(item.value)) {
      const request = createTimedImageRequest(timeoutSeconds, signal)
      try {
        const response = await apiFetch(item.value, { cache: 'no-store', signal: request.controller.signal })
        if (!response.ok) {
          void response.body?.cancel().catch(() => undefined)
          throw new Error(`图片 URL 下载失败：HTTP ${response.status}`)
        }
        const blob = await response.blob()
        if (!blob.size) throw new Error('图片链接返回了空内容。')
        if (blob.type.startsWith('text/html') || /^\s*(?:<!doctype\s+html|<html\b)/i.test(await blob.slice(0, 256).text())) {
          throw new Error('图片链接返回了 HTML 页面。')
        }
        images.push(await blobToDataUrl(blob, mime))
      } catch (err) {
        if (signal?.aborted) throw signal.reason
        const cause = request.controller.signal.aborted ? request.controller.signal.reason : err
        let reason = cause instanceof Error ? cause.message : String(cause)
        if (cause instanceof TypeError) {
          if (typeof navigator !== 'undefined' && navigator.onLine === false) reason = '图片链接下载失败（网络不可用）。'
          else if (isTauri) reason = '图片链接下载失败（可能因链接过期或网络异常）。'
          else reason = '图片链接下载失败（可能因跨域限制、链接过期或网络异常）。'
        }
        remoteOutputs.push({
          requestIndex, url: item.value, downloadError: reason + IMAGE_FETCH_CORS_HINT,
          actualParams: item.actualParams, revisedPrompt: item.revisedPrompt,
        })
        continue
      } finally {
        request.dispose()
      }
    } else {
      images.push(item.value)
    }
    downloaded.push(item)
  }
  if (signal?.aborted) throw signal.reason
  const downloadedImageUrls = downloaded.map((item) => isHttpUrl(item.url) ? item.url : isHttpUrl(item.value) ? item.value : null)
  return {
    downloaded,
    result: {
      images,
      ...(downloadedImageUrls.some(Boolean) ? { downloadedImageUrls } : {}),
      ...(remoteOutputs.length ? { remoteOutputs } : {}),
      ...(rawImageUrls.length ? { rawImageUrls } : {}),
    },
  }
}

const MODERATION_STAGE_KEYS: Record<string, 'runtimeErrors.moderationStageInput' | 'runtimeErrors.moderationStageOutput'> = {
  input: 'runtimeErrors.moderationStageInput',
  output: 'runtimeErrors.moderationStageOutput',
}

/** moderation_blocked 错误可能附带拦截阶段和粗粒度类别 */
export function appendModerationDetails(message: string, details: unknown): string {
  if (!isRecord(details)) return message
  const stageKey = typeof details.moderation_stage === 'string' ? MODERATION_STAGE_KEYS[details.moderation_stage] : undefined
  const categories = Array.isArray(details.categories)
    ? details.categories.filter((item): item is string => typeof item === 'string' && Boolean(item))
    : []
  const parts = [
    stageKey ? t('runtimeErrors.moderationBlockedAt', { stage: t(stageKey) }) : '',
    categories.length ? t('runtimeErrors.moderationCategories', { categories: categories.join(t('common.separator')) }) : '',
  ].filter(Boolean)
  return parts.length ? `${message}\n${parts.join(t('runtimeErrors.moderationSeparator'))}` : message
}

export async function getApiErrorMessage(response: Response): Promise<string> {
  let errorMsg = `HTTP ${response.status}`
  const textResponse = response.clone()
  try {
    const errJson = await response.json()
    if (errJson.error?.message) errorMsg = appendModerationDetails(errJson.error.message, errJson.error.moderation_details)
    else if (typeof errJson.detail === 'string') errorMsg = errJson.detail
    else if (Array.isArray(errJson.detail)) errorMsg = errJson.detail.map((item: unknown) => typeof item === 'string' ? item : JSON.stringify(item)).join('\n')
    else if (typeof errJson.error === 'string') errorMsg = errJson.error
    else if (errJson.message) errorMsg = errJson.message
  } catch {
    try {
      errorMsg = await textResponse.text()
    } catch {
      /* ignore */
    }
  }
  return errorMsg
}

export function mergeActualParams(...sources: Array<Partial<TaskParams> | undefined>): Partial<TaskParams> | undefined {
  const merged = Object.assign({}, ...sources.filter((source) => source && Object.keys(source).length))
  return Object.keys(merged).length ? merged : undefined
}

function mergeConcurrentApiResults(results: PromiseSettledResult<CallApiResult>[]): CallApiResult {
  const successfulResults = results
    .filter((result): result is PromiseFulfilledResult<CallApiResult> => result.status === 'fulfilled')
    .map((result) => result.value)
  if (!successfulResults.length) {
    const firstError = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')!
    throw firstError.reason
  }

  const images = successfulResults.flatMap((result) => result.images)
  const actualParamsList = successfulResults.flatMap((result) =>
    result.actualParamsList?.length ? result.actualParamsList : result.images.map(() => result.actualParams),
  )
  const revisedPrompts = successfulResults.flatMap((result) =>
    result.revisedPrompts?.length ? result.revisedPrompts : result.images.map(() => undefined),
  )
  const rawImageUrls = successfulResults.flatMap((result) => result.rawImageUrls ?? [])
  const searchGrounding = successfulResults.flatMap((result) => result.searchGrounding ?? [])
  const downloadedImageUrls = successfulResults.flatMap((result) => result.downloadedImageUrls ?? result.images.map(() => null))
  // 整个子请求失败时占用原请求序号，其他位置按服务商返回顺序填入。
  const slots = successfulResults.flatMap((result) => {
    const count = result.images.length + (result.remoteOutputs?.length ?? 0) + (result.failedRequests?.length ?? 0)
    const outputs = Array<NonNullable<CallApiResult['remoteOutputs']>[number] | string | undefined>(count).fill(undefined)
    for (const output of result.remoteOutputs ?? []) outputs[output.requestIndex] = output
    for (const failed of result.failedRequests ?? []) outputs[failed.requestIndex] = failed.error
    return outputs
  })
  results.forEach((request, index) => {
    if (request.status === 'rejected') slots.splice(index, 0, request.reason instanceof Error ? request.reason.message : String(request.reason))
  })
  const failedRequests = slots.flatMap((slot, requestIndex) => typeof slot === 'string' ? [{ requestIndex, error: slot }] : [])
  const remoteOutputs = slots.flatMap((slot, requestIndex) => typeof slot === 'object' ? [{ ...slot, requestIndex }] : [])

  return {
    images,
    actualParams: mergeActualParams(successfulResults[0].actualParams ?? {}, { n: images.length + remoteOutputs.length }),
    actualParamsList,
    revisedPrompts,
    ...(rawImageUrls.length ? { rawImageUrls } : {}),
    ...(downloadedImageUrls.some(Boolean) ? { downloadedImageUrls } : {}),
    ...(searchGrounding.length ? { searchGrounding } : {}),
    ...(remoteOutputs.length ? { remoteOutputs } : {}),
    ...(failedRequests.length ? { failedRequests } : {}),
  }
}

export async function callConcurrentImageRequests(opts: CallApiOptions, callSingle: (options: CallApiOptions) => Promise<CallApiResult>) {
  const results = await Promise.allSettled(Array.from({ length: opts.params.n }, (_, requestIndex) => callSingle({
    ...opts,
    params: { ...opts.params, n: 1 },
    onPartialImage: opts.onPartialImage
      ? (partial) => opts.onPartialImage?.({ ...partial, requestIndex })
      : undefined,
  })))
  if (opts.signal?.aborted) throw opts.signal.reason
  return mergeConcurrentApiResults(results)
}

export async function prepareImagePipelineRequest(
  opts: CallApiOptions, settings: AppSettings, profile: ApiProfile, prepared: ReturnType<typeof prepareImageApiRequest>,
) {
  const inputImageDataUrls = await Promise.all(opts.inputImageDataUrls.map(toApiInputImageDataUrl))
  const inputImageUrls = opts.inputImageUrls ? [...opts.inputImageUrls] : undefined
  let markupDataUrl = opts.markupDataUrl
  // 接口不支持 markup，或已有遮罩（两者不能同时使用）时，把标注直接画进第一张图
  if (markupDataUrl && inputImageDataUrls.length && (opts.maskDataUrl || !supportsImageMarkup(profile))) {
    inputImageDataUrls[0] = await composeMarkupDataUrl(inputImageDataUrls[0], markupDataUrl)
    if (inputImageUrls) inputImageUrls[0] = null
    markupDataUrl = undefined
  }
  const prefix = settings.imagePromptHints && usesNativeGeminiApi(profile) ? '生成图像：' : ''
  const suffix = settings.imagePromptHints ? [
    prepared.params.google_search ? '请使用 google:search 搜索相关信息。' : '',
    prepared.params.image_search ? '请使用 google:image_search 搜索图片，作为生成图像的参考。' : '',
  ].filter(Boolean).join('\n') : ''
  opts.onPromptHintsPrepared?.(prefix || suffix ? { prefix, suffix } : undefined)
  const hintedPrompt = `${prefix ? `${prefix}\n` : ''}${opts.prompt}${suffix ? `\n${suffix}` : ''}`
  const size = prepared.output.promptSize
  const prompt = size && (!opts.agent || settings.agentApiConfigMode === 'hybrid') ? prependCodexCliSizePrompt(hintedPrompt, size) : hintedPrompt
  return { ...opts, settings, params: prepared.params, prompt, inputImageDataUrls, inputImageUrls, markupDataUrl }
}
