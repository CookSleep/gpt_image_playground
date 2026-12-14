import type { CustomProviderDefinition, ApiProfile, TaskParams } from '../types'
import { isNanoBanana3 } from '../domain/image/modelCatalog'
import { alphaMaskToBinaryPngDataUrl } from '../lib/canvasImage'
import { buildApiUrl, readClientDevProxyConfig } from '../lib/devProxy'
import { parseImageSearchGrounding } from '../lib/imageSearch'
import { isRecord } from '../lib/isRecord'
import { t } from '../i18n'
import { apiFetch } from '../lib/platform'
import {
  assertImageInputPayloadSize, callConcurrentImageRequests, createTimedImageRequest,
  getApiErrorMessage, maybeAppendStreamingHint, prepareImageApiRequest, rethrowTimeoutOrAbortError,
  type CallApiOptions, type CallApiResult,
} from './imagePipeline'
import {
  buildGeminiEndpointUrl, cleanGeminiModel, consumeGeminiResponse, createGeminiHeaders,
  parseImageDataUrl,
} from './googleShared'
import { fetchPaginatedModels } from './openai'

function requireImageDataUrl(url: string, label: string) {
  const parsed = parseImageDataUrl(url)
  if (!parsed) throw new Error(t('runtimeErrors.invalidBase64Image', { label }))
  return parsed
}

function mimeToOutputFormat(mime: string): TaskParams['output_format'] | undefined {
  const normalized = mime.toLowerCase()
  if (normalized.startsWith('image/svg+xml')) return 'svg'
  if (normalized === 'image/jpeg') return 'jpeg'
  if (normalized === 'image/png') return 'png'
  if (normalized === 'image/webp') return 'webp'
  return undefined
}

function summarizeStreamEvent(event: Record<string, unknown>) {
  const candidates = Array.isArray(event.candidates)
    ? event.candidates.map((candidate) => {
      if (!isRecord(candidate)) return candidate
      const content = isRecord(candidate.content) ? candidate.content : undefined
      const parts = Array.isArray(content?.parts)
        ? content.parts.map((part) => {
          if (!isRecord(part)) return part
          const rawInline = part.inlineData ?? part.inline_data
          if (!isRecord(rawInline)) return part
          const mime = rawInline.mimeType ?? rawInline.mime_type
          return { ...(part.thought ? { thought: true } : {}), inlineData: { mimeType: mime, omitted: true } }
        })
        : undefined
      const finishReason = candidate.finishReason ?? candidate.finish_reason
      return {
        ...(finishReason !== undefined ? { finishReason } : {}),
        ...(parts ? { content: { parts } } : {}),
      }
    })
    : undefined
  const promptFeedback = event.promptFeedback ?? event.prompt_feedback
  return {
    ...(promptFeedback !== undefined ? { promptFeedback } : {}),
    ...(candidates ? { candidates } : {}),
    ...(event.error !== undefined ? { error: event.error } : {}),
  }
}

export async function callGoogleImageApi(
  opts: CallApiOptions,
  profile: ApiProfile,
  prepared = prepareImageApiRequest(opts.settings, profile, opts.params, opts.inputImageDataUrls.length, opts),
): Promise<CallApiResult> {
  opts = { ...opts, params: prepared.params }
  const requestBackground = prepared.output.requestBackground
  const model = cleanGeminiModel(profile.model)
  const useHardMask = isNanoBanana3(model) && prepared.params.output_format !== 'svg' && Boolean(opts.maskDataUrl) && opts.inputImageDataUrls.length > 0
  const binaryMaskDataUrl = useHardMask ? await alphaMaskToBinaryPngDataUrl(opts.maskDataUrl!) : undefined
  // generateContent 没有 n 参数，多张使用独立请求，不传多轮历史。
  const callSingle = (options: CallApiOptions) => callGoogleImageApiSingle(
    options,
    profile,
    !prepared.output.search.imageSearch,
    requestBackground,
    binaryMaskDataUrl,
  )
  return prepared.output.concurrent
    ? callConcurrentImageRequests(opts, callSingle)
    : callSingle(opts)
}

async function callGoogleImageApiSingle(
  opts: CallApiOptions,
  profile: ApiProfile,
  supportsSearchTypes: boolean,
  requestBackground?: TaskParams['background'],
  binaryMaskDataUrl?: string,
): Promise<CallApiResult> {
  const params = opts.params
  const model = cleanGeminiModel(profile.model)
  const nanoBanana3 = isNanoBanana3(model)
  const isSvg = nanoBanana3 && params.output_format === 'svg'
  const streaming = profile.streamImages === true && !isSvg
  const googleSearch = !isSvg && params.google_search
  const imageSearch = !isSvg && params.image_search
  const thinkingConfig = params.thinking_level || streaming
    ? {
      ...(params.thinking_level ? { thinkingLevel: params.thinking_level.toUpperCase() } : {}),
      ...(streaming ? { includeThoughts: true } : {}),
    }
    : undefined
  const tools = googleSearch || imageSearch ? [{ googleSearch: !supportsSearchTypes ? {} : {
    searchTypes: { ...(googleSearch ? { webSearch: {} } : {}), ...(imageSearch ? { imageSearch: {} } : {}) },
  } }] : undefined

  const useHardMask = Boolean(binaryMaskDataUrl) && opts.inputImageDataUrls.length > 0
  const parts: Array<Record<string, unknown>> = [{ text: opts.prompt }]
  for (const [idx, url] of opts.inputImageDataUrls.entries()) {
    const inlineData = requireImageDataUrl(url, t('runtimeErrors.referenceImage'))
    if (useHardMask && idx === 0) {
      parts.push({ inlineData, imageMetadata: { referenceType: 'BASE_IMAGE' } })
      parts.push({ inlineData: requireImageDataUrl(binaryMaskDataUrl!, t('common.mask')), imageMetadata: { referenceType: 'MASK' } })
      continue
    }
    parts.push({ inlineData })
  }
  assertImageInputPayloadSize(opts.inputImageDataUrls.reduce((sum, url) => sum + url.length, 0) + (binaryMaskDataUrl?.length ?? 0))

  const imageConfig: Record<string, unknown> = {
    ...(params.aspect_ratio === 'auto' ? {} : { aspectRatio: params.aspect_ratio }),
    ...(params.resolution ? { imageSize: params.resolution } : {}),
    ...(nanoBanana3 && !isSvg && requestBackground ? { background: requestBackground.toUpperCase() } : {}),
    ...(isSvg ? { task: 'SVG_LAYERING' } : {}),
  }
  const url = buildGeminiEndpointUrl(profile, streaming)
  const { controller, dispose } = createTimedImageRequest(profile.timeout, opts.signal)
  try {
    const response = await apiFetch(url, {
      method: 'POST',
      headers: createGeminiHeaders(profile),
      cache: 'no-store',
      body: JSON.stringify({ contents: [{ role: 'user', parts }], tools, generationConfig: { responseModalities: ['IMAGE'], imageConfig, thinkingConfig } }),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(maybeAppendStreamingHint(await getApiErrorMessage(response), response.status, streaming))

    const collectedImages: Array<{ mime: string; data: string }> = []
    let mergedSearchGrounding: NonNullable<CallApiResult['searchGrounding']>[number] | undefined
    let blockReason: string | undefined
    let finishReason: string | undefined
    let partialImageIndex = 0

    const collectPayload = (payload: unknown, emitThoughtPartials: boolean) => {
      if (!isRecord(payload)) return
      const promptFeedback = isRecord(payload.promptFeedback)
        ? payload.promptFeedback
        : isRecord(payload.prompt_feedback) ? payload.prompt_feedback : undefined
      const rawBlockReason = promptFeedback?.blockReason ?? promptFeedback?.block_reason
      if (!blockReason && typeof rawBlockReason === 'string' && rawBlockReason) {
        blockReason = rawBlockReason
      }
      for (const candidate of Array.isArray(payload.candidates) ? payload.candidates : []) {
        if (!isRecord(candidate)) continue
        const rawFinishReason = candidate.finishReason ?? candidate.finish_reason
        if (typeof rawFinishReason === 'string' && rawFinishReason
          && (!finishReason || rawFinishReason !== 'FINISH_REASON_UNSPECIFIED')) {
          finishReason = rawFinishReason
        }
        // 启用 Image Search 后仍可能只返回 web 来源或缺少 groundingMetadata，按实际响应展示，不能据此判定未执行图片搜索
        const grounding = parseImageSearchGrounding(candidate.groundingMetadata ?? candidate.grounding_metadata)
        if (grounding) {
          if (!mergedSearchGrounding) {
            mergedSearchGrounding = { renderedContent: grounding.renderedContent, sources: [...grounding.sources] }
          } else {
            if (grounding.renderedContent) mergedSearchGrounding.renderedContent = grounding.renderedContent
            for (const source of grounding.sources) {
              if (!mergedSearchGrounding.sources.some((item) => item.uri === source.uri)) {
                mergedSearchGrounding.sources.push(source)
              }
            }
          }
        }
        const content = isRecord(candidate.content) ? candidate.content : undefined
        for (const part of Array.isArray(content?.parts) ? content.parts : []) {
          if (!isRecord(part)) continue
          const rawInline = part.inlineData ?? part.inline_data
          if (!isRecord(rawInline)) continue
          const mime = rawInline.mimeType ?? rawInline.mime_type
          const data = rawInline.data
          if (typeof data !== 'string' || !data || typeof mime !== 'string' || !mime.toLowerCase().startsWith('image/')) continue
          if (part.thought) {
            if (emitThoughtPartials) {
              opts.onPartialImage?.({ image: `data:${mime};base64,${data}`, partialImageIndex, requestIndex: 0 })
              partialImageIndex += 1
            }
            continue
          }
          collectedImages.push({ mime, data })
        }
      }
    }

    let received = false
    const eventSummaries: Record<string, unknown>[] = []
    const consumed = await consumeGeminiResponse(response, (chunk, isStream) => {
      collectPayload(chunk, isStream)
      if (isStream && !received && collectedImages.length && finishReason === 'STOP' && !blockReason) {
        received = true
        opts.onResultReceived?.()
      }
      if (isStream && !collectedImages.length) eventSummaries.push(summarizeStreamEvent(chunk))
    }, {
      stream: streaming,
      signals: [controller.signal],
      errorFallback: t('runtimeErrors.googleImageRequestFailed'),
    }).catch((err) => {
      if (opts.signal?.aborted || !received) throw err
      return { isStream: true } as const
    })

    const svgImages = isSvg ? collectedImages.filter((item) => item.mime.toLowerCase().startsWith('image/svg+xml')) : []
    const selectedImages = svgImages.length ? svgImages : collectedImages
    if (!selectedImages.length) {
      const reason = blockReason ?? finishReason
      const summarizedPayload = consumed.isStream
        ? eventSummaries
        : Array.isArray(consumed.rawPayload)
          ? consumed.rawPayload.map((item) => isRecord(item) ? summarizeStreamEvent(item) : item)
          : isRecord(consumed.rawPayload) ? summarizeStreamEvent(consumed.rawPayload) : consumed.rawPayload
      const message = reason
        ? t('runtimeErrors.apiReturnedNoImageWithReason', { reason })
        : t('runtimeErrors.apiReturnedNoImage')
      throw Object.assign(new Error(message), { rawResponsePayload: JSON.stringify(summarizedPayload, null, 2) })
    }

    if (!received) opts.onResultReceived?.()
    const images: string[] = []
    const actualParamsList: NonNullable<CallApiResult['actualParamsList']> = []
    for (const item of selectedImages) {
      const outputFormat = mimeToOutputFormat(item.mime)
      const mime = outputFormat === 'svg' ? 'image/svg+xml' : item.mime
      images.push(`data:${mime};base64,${item.data}`)
      actualParamsList.push({
        aspect_ratio: params.aspect_ratio,
        ...(params.resolution ? { resolution: params.resolution } : {}),
        ...(outputFormat ? { output_format: outputFormat } : {}),
      })
    }
    return { images, actualParamsList, ...(mergedSearchGrounding ? { searchGrounding: [mergedSearchGrounding] } : {}) }
  } catch (err) {
    console.warn('Google 图像请求失败', err)
    rethrowTimeoutOrAbortError(err, controller, opts.signal)
  } finally {
    dispose()
  }
}

export async function fetchGoogleModels(profile: ApiProfile, useProxy: boolean, signal: AbortSignal, mapping?: CustomProviderDefinition['modelList']): Promise<string[]> {
  const base = profile.baseUrl.trim()
  if (!useProxy && !base) throw new Error('请先填写 API URL')
  const apiKey = profile.apiKey.trim()
  const endpoint = buildApiUrl(base, mapping?.path ?? 'models', readClientDevProxyConfig(), useProxy, 'v1beta')
  return fetchPaginatedModels({
    endpoint,
    query: { pageSize: '1000' },
    headers: apiKey ? { 'x-goog-api-key': apiKey } : {},
    listPath: mapping ? mapping.listPath : 'models',
    requireMappedId: Boolean(mapping),
    idPath: mapping ? mapping.idPath : 'name',
    nextCursorPath: 'nextPageToken',
    cursorParam: 'pageToken',
    stripModelPrefix: true,
    signal,
  })
}
