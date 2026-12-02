import { shouldReturnBase64 } from './apiProfiles'
import { DEFAULT_STREAM_PARTIAL_IMAGES, type ApiProfile, type CustomProviderDefinition, type CustomProviderPollMapping, type CustomProviderResultMapping, type CustomProviderSubmitMapping, type ImageApiResponse, type ImageResponseItem, type ResponsesApiResponse, type ResponsesOutputItem, type TaskParams } from '../types'
import { dataUrlToBlob, imageDataUrlToPngBlob, maskDataUrlToPngBlob } from './canvasImage'
import { buildApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from './devProxy'
import {
  createResponsesImageTool,
  getGptImageFields,
  getSvgOptions,
  assertImageInputPayloadSize,
  assertMaskEditFileSize,
  appendStreamingFormatHint,
  createTimedImageRequest,
  maybeAppendStreamingHint,
  type CallApiOptions,
  type CallApiResult,
  collectGeneratedImages,
  getApiErrorMessage,
  getDataUrlDecodedByteSize,
  getDataUrlEncodedByteSize,
  getResponsesImageResult,
  isDataUrl,
  isHttpUrl,
  mergeActualParams,
  callConcurrentImageRequests,
  maybeAppendTransparentBackgroundHint,
  maybeAppendImageToolDroppedHint,
  MIME_MAP,
  normalizeBase64Image,
  pickActualParams,
  PROMPT_REWRITE_GUARD_PREFIX,
} from './imageApiShared'
import { getProviderOutputFormat, isVectorOrAnimatedFormat } from './imageModels'
import { getByPath, OPENAI_IMAGE_TASK_PROVIDER, resolveCustomProviderModel } from './imageProviderMappings'
import type { resolveImageParameters } from './paramCompatibility'
import { apiFetch, FetchConnectError } from './platform'
import { isEventStreamResponse, readJsonServerSentEvents } from './serverSentEvents'
import { prependCodexCliSizePrompt } from './size'

type ImageOutputOptions = ReturnType<typeof resolveImageParameters>['output']

function getStreamPartialImages(profile: ApiProfile): number {
  return profile.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES
}

function appendQuery(path: string, query?: Record<string, string>): string {
  if (!query || !Object.keys(query).length) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) params.set(key, value)
  return `${path}${path.includes('?') ? '&' : '?'}${params.toString()}`
}

function createOpenAICompatiblePaths() {
  return {
    generationPath: 'images/generations',
    editPath: 'images/edits',
  }
}

function getAllByPath(source: unknown, path: string | undefined): unknown[] {
  if (!path) return [source]
  const parts = path.split('.').filter(Boolean)
  let current: unknown[] = [source]

  for (const key of parts) {
    const next: unknown[] = []
    for (let item of current) {
      if (item == null) continue
      // 部分任务接口把结果对象编码成 JSON 字符串。
      if (typeof item === 'string' && /^[\[{]/.test(item.trim())) {
        try { item = JSON.parse(item) } catch { continue }
      }
      if (key === '*') {
        if (Array.isArray(item)) next.push(...item)
        else if (typeof item === 'object') next.push(...Object.values(item as Record<string, unknown>))
        continue
      }
      if (/^\d+$/.test(key) && Array.isArray(item)) {
        next.push(item[Number(key)])
        continue
      }
      if (typeof item === 'object') next.push((item as Record<string, unknown>)[key])
    }
    current = next
  }

  return current.flatMap((item) => Array.isArray(item) ? item : [item]).filter((item) => item != null)
}

function normalizeImageApiPayload(value: unknown): ImageApiResponse {
  if (Array.isArray(value)) return { data: value as ImageApiResponse['data'] }
  if (value && typeof value === 'object') return value as ImageApiResponse
  return { data: [] }
}

function createRequestHeaders(profile: ApiProfile): Record<string, string> {
  return {
    Authorization: `Bearer ${profile.apiKey}`,
  }
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function getStringValue(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function getNumberValue(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function getStreamEventErrorMessage(event: Record<string, unknown>): string | null {
  const error = event.error
  if (isRecordValue(error)) {
    const message = getStringValue(error, 'message')
    if (message) return message
  }
  if (typeof error === 'string' && error.trim()) return error

  const type = getStringValue(event, 'type')
  if (type?.endsWith('.failed')) {
    return getStringValue(event, 'message') ?? '流式请求失败'
  }
  return null
}

function createResponsesInput(prompt: string, inputImageDataUrls: string[], allowPromptRewrite: boolean): unknown {
  const text = allowPromptRewrite ? prompt : `${PROMPT_REWRITE_GUARD_PREFIX}\n${prompt}`
  if (!inputImageDataUrls.length) return text

  return [
    {
      role: 'user',
      content: [
        { type: 'input_text', text },
        ...inputImageDataUrls.map((dataUrl) => ({
          type: 'input_image',
          image_url: dataUrl,
        })),
      ],
    },
  ]
}

async function parseResponsesImageResults(payload: ResponsesApiResponse, mime: string, signal: AbortSignal | undefined, timeout: number): Promise<CallApiResult> {
  const output = payload.output
  if (!Array.isArray(output) || !output.length) {
    const err = new Error('接口未返回图片数据')
    ;(err as any).rawResponsePayload = JSON.stringify(payload, null, 2)
    throw err
  }

  const items = output.flatMap((item) => {
    const value = item?.type === 'image_generation_call' ? getResponsesImageResult(item.result) : undefined
    return value ? [{
      value: isHttpUrl(value) ? value : normalizeBase64Image(value, mime),
      actualParams: mergeActualParams(pickActualParams(item)),
      revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined,
    }] : []
  })
  if (!items.length) {
    const err = new Error('接口没有返回可识别的图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。')
    ;(err as any).rawResponsePayload = JSON.stringify(payload, null, 2)
    throw err
  }

  const { downloaded, result } = await collectGeneratedImages(items, mime, signal, timeout)
  return {
    ...result,
    actualParams: items[0].actualParams,
    actualParamsList: downloaded.map((item) => item.actualParams),
    revisedPrompts: downloaded.map((item) => item.revisedPrompt),
  }
}

async function parseImagesApiResponse(payload: ImageApiResponse, mime: string, signal: AbortSignal | undefined, timeout: number): Promise<CallApiResult> {
  const data = payload.data
  if (!Array.isArray(data) || !data.length) {
    const err = new Error('接口没有返回图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。')
    ;(err as any).rawResponsePayload = JSON.stringify(payload, null, 2)
    throw err
  }

  const actualParams = mergeActualParams(pickActualParams(payload))
  const items = await collectImageResponseItems(data, mime, signal, timeout, actualParams)
  if (!items.result.images.length && !items.result.remoteOutputs?.length) {
    const err = new Error('接口没有返回可识别的图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。')
    ;(err as any).rawResponsePayload = JSON.stringify(payload, null, 2)
    throw err
  }

  return {
    ...items.result,
    actualParams,
    actualParamsList: items.downloaded.map((item) => item.actualParams),
    revisedPrompts: items.downloaded.map((item) => item.revisedPrompt),
  }
}

function collectImageResponseItems(data: ImageResponseItem[], mime: string, signal: AbortSignal | undefined, timeout: number, actualParams?: Partial<TaskParams>) {
  const items = data.flatMap((item) => {
    const value = item.b64_json ? normalizeBase64Image(item.b64_json, mime) : item.url
    if (!isDataUrl(value) && !isHttpUrl(value)) return []
    return [{ value, url: item.url, actualParams: mergeActualParams(actualParams, pickActualParams(item)), revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined }]
  })
  return collectGeneratedImages(items, mime, signal, timeout)
}

function eventToImageResponseItem(event: Record<string, unknown>): ImageResponseItem {
  return {
    b64_json: getStringValue(event, 'b64_json'),
    url: getStringValue(event, 'url'),
    revised_prompt: getStringValue(event, 'revised_prompt'),
    size: getStringValue(event, 'size'),
    quality: getStringValue(event, 'quality'),
    output_format: getStringValue(event, 'output_format'),
    output_compression: getNumberValue(event, 'output_compression'),
    moderation: getStringValue(event, 'moderation'),
  }
}

type ImageStreamOptions = Pick<CallApiOptions, 'signal' | 'onPartialImage' | 'onResultReceived'>

async function readImageResultStream(response: Response, opts: ImageStreamOptions, signal: AbortSignal, onEvent: (event: Record<string, unknown>) => boolean | 'complete' | void) {
  let received = false
  let complete = false
  let failure: string | null = null
  try {
    await readJsonServerSentEvents(response, (event) => {
      const result = onEvent(event)
      complete = result === 'complete'
      if (result && !received) {
        received = true
        opts.onResultReceived?.()
      }
    }, {
      signals: [signal],
      isComplete: () => complete,
      formatErrorMessage: appendStreamingFormatHint,
      getEventErrorMessage: (event) => {
        failure = getStreamEventErrorMessage(event)
        return failure
      },
    })
  } catch (err) {
    if (opts.signal?.aborted) throw opts.signal.reason
    if (!received) throw err
  }
  return failure as string | null
}

async function parseImagesApiStreamResponse(
  response: Response,
  mime: string,
  opts: ImageStreamOptions, signal: AbortSignal, timeout: number,
): Promise<CallApiResult> {
  const completedItems: ImageResponseItem[] = []
  let resultPayload: ImageApiResponse | null = null

  const failure = await readImageResultStream(response, opts, signal, (event) => {
    const type = getStringValue(event, 'type')
    const object = getStringValue(event, 'object')
    if (type === 'image_generation.partial_image' || type === 'image_edit.partial_image') {
      const b64 = getStringValue(event, 'b64_json')
      if (b64) {
        opts.onPartialImage?.({
          image: normalizeBase64Image(b64, mime),
          partialImageIndex: getNumberValue(event, 'partial_image_index'),
        })
      }
      return
    }

    if (object === 'image.generation.result' || object === 'image.edit.result') {
      const payload = normalizeImageApiPayload(event)
      if (payload.data?.some((item) => item?.b64_json || isHttpUrl(item?.url) || isDataUrl(item?.url))) {
        resultPayload = payload
        return 'complete'
      }
      return
    }

    if (type === 'image_generation.completed' || type === 'image_edit.completed') {
      const item = eventToImageResponseItem(event)
      if (item.b64_json || isHttpUrl(item.url) || isDataUrl(item.url)) {
        completedItems.push(item)
        return true
      }
    }
  })

  if (resultPayload) {
    const result = await parseImagesApiResponse(resultPayload, mime, opts.signal, timeout)
    if (failure) result.failedRequests = [{ requestIndex: result.images.length + (result.remoteOutputs?.length ?? 0), error: failure }]
    return result
  }

  if (!completedItems.length) {
    throw new Error('流式接口未返回最终图片数据')
  }

  const { downloaded, result } = await collectImageResponseItems(completedItems, mime, opts.signal, timeout)
  const count = result.images.length + (result.remoteOutputs?.length ?? 0)
  if (!count) throw new Error('流式接口未返回可用图片数据')

  const actualParamsList = downloaded.map((item) => item.actualParams)
  return {
    ...result,
    ...(failure ? { failedRequests: [{ requestIndex: count, error: failure }] } : {}),
    actualParams: mergeActualParams(pickActualParams(completedItems[0]), count > 1 ? { n: count } : undefined),
    actualParamsList,
    revisedPrompts: downloaded.map((item) => item.revisedPrompt),
  }
}

function getResponsesStreamPayload(event: Record<string, unknown>): ResponsesApiResponse | null {
  const response = event.response
  if (isRecordValue(response)) return response as ResponsesApiResponse

  const item = event.item
  if (isRecordValue(item) && item.type === 'image_generation_call') {
    return { output: [item as ResponsesOutputItem] }
  }

  return null
}

async function parseResponsesApiStreamResponse(
  response: Response,
  mime: string,
  opts: ImageStreamOptions, signal: AbortSignal, timeout: number,
): Promise<CallApiResult> {
  let completedPayload: ResponsesApiResponse | null = null
  const outputItems: ResponsesOutputItem[] = []

  const failure = await readImageResultStream(response, opts, signal, (event) => {
    const type = getStringValue(event, 'type')
    if (type === 'response.image_generation_call.partial_image') {
      const b64 = getStringValue(event, 'partial_image_b64')
      if (b64) {
        opts.onPartialImage?.({
          image: normalizeBase64Image(b64, mime),
          partialImageIndex: getNumberValue(event, 'partial_image_index'),
        })
      }
      return
    }

    const payload = getResponsesStreamPayload(event)
    if (!payload) return

    if (type === 'response.output_item.done' && Array.isArray(payload.output)) {
      outputItems.push(...payload.output)
      return payload.output.some((item) => item.type === 'image_generation_call' && getResponsesImageResult(item.result))
    }

    completedPayload = payload
    const hasImages = payload.output?.some((item) => item.type === 'image_generation_call' && getResponsesImageResult(item.result))
    if (type === 'response.completed' && (hasImages || outputItems.some((item) => getResponsesImageResult(item.result)))) return 'complete'
    return hasImages
  })

  const payload = completedPayload as ResponsesApiResponse | null
  if (!payload && !outputItems.length) throw new Error('流式接口未返回最终图片数据')
  const pending = outputItems.filter((item) => item.type === 'image_generation_call' && getResponsesImageResult(item.result))
  const output = (payload?.output ?? []).map((item) => {
    if (item.type !== 'image_generation_call') return item
    const value = getResponsesImageResult(item.result)
    const idx = pending.findIndex((other) => item.id && other.id ? item.id === other.id : !value || getResponsesImageResult(other.result) === value)
    if (idx < 0) return item
    const [done] = pending.splice(idx, 1)
    return { ...done, ...item, result: value ? item.result : done.result }
  })
  const result = await parseResponsesImageResults({ ...payload, output: [...output, ...pending] }, mime, opts.signal, timeout)
  if (failure) result.failedRequests = [{ requestIndex: result.images.length + (result.remoteOutputs?.length ?? 0), error: failure }]
  return result
}

export async function callOpenAICompatibleImageApi(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions): Promise<CallApiResult> {
  if (output.promptSize && (!opts.agent || opts.settings.agentApiConfigMode === 'hybrid')) {
    opts = { ...opts, prompt: prependCodexCliSizePrompt(opts.prompt, output.promptSize) }
  }
  const family = output.family
  const request = output.request
  let callSingle: (options: CallApiOptions) => Promise<CallApiResult>
  if (request) {
    callSingle = (options) => callCustomHttpImageApi(options, profile, request, createCustomProviderContext(options, profile, output))
  } else if (family) {
    callSingle = (options) => callModelImagesApi(options, profile, output)
  } else if (profile.apiMode === 'responses') {
    // Responses 的 GIF 可流式返回生命周期事件，但不请求中间图。
    const requestProfile = opts.params.output_format === 'svg' ? { ...profile, streamImages: false } : profile
    callSingle = (options) => callResponsesImageApiSingle(options, requestProfile, output)
  } else {
    const requestProfile = isVectorOrAnimatedFormat(opts.params.output_format) ? { ...profile, streamImages: false } : profile
    callSingle = (options) => callImagesApiSingle(options, requestProfile, output)
  }
  return output.concurrent ? callConcurrentImageRequests(opts, callSingle) : callSingle(opts)
}

async function callModelImagesApi(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions): Promise<CallApiResult> {
  const family = output.family
  const params = opts.params
  const isEdit = opts.inputImageDataUrls.length > 0
  const body: Record<string, unknown> = { model: profile.model, prompt: opts.prompt, n: params.n }
  if (family === 'seedream') {
    if (profile.provider === 'bytedance') delete body.n
    body.watermark = opts.params.watermark ?? false
    body.size = params.size
    body.background = output.requestBackground
    body.output_format = params.output_format
    if (isEdit) body.image = opts.inputImageDataUrls
  } else if (family === 'gemini') {
    body.size = params.aspect_ratio
    body.resolution = params.resolution
    if (isEdit) body.image_urls = opts.inputImageDataUrls
  } else {
    if (params.aspect_ratio !== 'auto') body.aspect_ratio = params.aspect_ratio
    body.resolution = params.resolution?.toLowerCase()
    body.quality = output.choices.quality.value
    const images = opts.inputImageDataUrls.map((url) => ({ type: 'image_url', url }))
    if (images.length === 1) body.image = images[0]
    if (images.length > 1) body.images = images
  }
  if (shouldReturnBase64(profile)) body.response_format = 'b64_json'
  assertImageInputPayloadSize(opts.inputImageDataUrls.reduce((sum, url) => sum + url.length, 0))
  const proxyConfig = readClientDevProxyConfig()
  const { controller, timer: timeoutId, dispose } = createTimedImageRequest(profile.timeout, opts.signal)
  try {
    const response = await apiFetch(buildApiUrl(profile.baseUrl, family === 'grok' && isEdit ? 'images/edits' : 'images/generations', proxyConfig, profile.provider === 'openai' && shouldUseApiProxy(profile.apiProxy, proxyConfig), profile.provider === 'bytedance' ? 'v3' : 'v1'), {
      method: 'POST',
      headers: { ...createRequestHeaders(profile), 'Content-Type': 'application/json' },
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(await getApiErrorMessage(response))
    const payload = await response.json()
    const taskId = getByPath(payload, 'data.0.task_id') ?? (getByPath(payload, 'data.object') === 'generation.task' ? getByPath(payload, 'data.id') : undefined)
    const mime = MIME_MAP[getProviderOutputFormat(profile) ?? params.output_format]
    if (typeof taskId === 'string' && taskId.trim()) {
      clearTimeout(timeoutId)
      opts.onCustomTaskEnqueued?.({ taskId })
      return await pollCustomTaskResult(profile, OPENAI_IMAGE_TASK_PROVIDER.poll!, taskId, mime, controller.signal)
    }
    clearTimeout(timeoutId)
    opts.onResultReceived?.()
    return await parseImagesApiResponse(payload, mime, opts.signal, profile.timeout)
  } catch (err) {
    console.warn('图像请求失败', err)
    throw err
  } finally {
    dispose()
  }
}

async function callImagesApiSingle(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions): Promise<CallApiResult> {
  const { params, inputImageDataUrls } = opts
  const prompt = profile.codexCli && !opts.settings.allowPromptRewrite
    ? `${PROMPT_REWRITE_GUARD_PREFIX}\n${opts.prompt}`
    : opts.prompt
  const isEdit = inputImageDataUrls.length > 0
  const mime = MIME_MAP[params.output_format] || 'image/png'
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig)
  const requestHeaders = createRequestHeaders(profile)
  const paths = createOpenAICompatiblePaths()

  const { controller, timer: timeoutId, dispose } = createTimedImageRequest(profile.timeout, opts.signal)

  try {
    let response: Response

    if (isEdit) {
      const formData = new FormData()
      formData.append('model', profile.model)
      formData.append('prompt', prompt)
      const fields = getGptImageFields(params, profile, output)
      fields.background = output.requestBackground
      // 表单只能传字符串，嵌套的 svg 字段展开为 svg[model]、svg[reasoning][effort]
      const appendField = (key: string, value: unknown) => {
        if (value && typeof value === 'object') {
          for (const [name, item] of Object.entries(value)) appendField(`${key}[${name}]`, item)
        } else if (value !== undefined) {
          formData.append(key, String(value))
        }
      }
      for (const [key, value] of Object.entries(fields)) appendField(key, value)

      if (params.n > 1) {
        formData.append('n', String(params.n))
      }
      if (shouldReturnBase64(profile)) {
        formData.append('response_format', 'b64_json')
      }
      if (profile.streamImages) {
        formData.append('stream', 'true')
        formData.append('partial_images', String(getStreamPartialImages(profile)))
      }

      const imageBlobs: Blob[] = []
      for (let i = 0; i < inputImageDataUrls.length; i++) {
        const dataUrl = inputImageDataUrls[i]
        const blob = opts.maskDataUrl && i === 0
          ? await imageDataUrlToPngBlob(dataUrl)
          : await dataUrlToBlob(dataUrl)
        imageBlobs.push(blob)
      }

      const maskBlob = opts.maskDataUrl ? await maskDataUrlToPngBlob(opts.maskDataUrl) : null
      if (opts.maskDataUrl) {
        assertMaskEditFileSize('遮罩主图文件', imageBlobs[0]?.size ?? 0)
        assertMaskEditFileSize('遮罩文件', maskBlob?.size ?? 0)
      }
      const markupBlob = opts.markupDataUrl ? await dataUrlToBlob(opts.markupDataUrl, 'image/png') : null
      if (markupBlob) assertMaskEditFileSize('标注文件', markupBlob.size)
      assertImageInputPayloadSize(
        imageBlobs.reduce((sum, blob) => sum + blob.size, 0) + (maskBlob?.size ?? 0) + (markupBlob?.size ?? 0),
      )

      for (let i = 0; i < imageBlobs.length; i++) {
        const blob = imageBlobs[i]
        const ext = blob.type.split('/')[1] || 'png'
        formData.append('image[]', blob, `input-${i + 1}.${ext}`)
      }

      if (maskBlob) {
        formData.append('mask', maskBlob, 'mask.png')
      }
      if (markupBlob) {
        formData.append('markup', markupBlob, 'markup.png')
      }

      response = await apiFetch(buildApiUrl(profile.baseUrl, paths.editPath, proxyConfig, useApiProxy), {
        method: 'POST',
        headers: requestHeaders,
        cache: 'no-store',
        body: formData,
        signal: controller.signal,
      })
    } else {
      const body: Record<string, unknown> = {
        model: profile.model,
        prompt,
        ...getGptImageFields(params, profile, output),
        background: output.requestBackground,
      }
      if (params.n > 1) {
        body.n = params.n
      }
      if (shouldReturnBase64(profile)) {
        body.response_format = 'b64_json'
      }
      if (profile.streamImages) {
        body.stream = true
        body.partial_images = getStreamPartialImages(profile)
      }

      response = await apiFetch(buildApiUrl(profile.baseUrl, paths.generationPath, proxyConfig, useApiProxy), {
        method: 'POST',
        headers: {
          ...requestHeaders,
          'Content-Type': 'application/json',
        },
        cache: 'no-store',
        body: JSON.stringify(body),
        signal: controller.signal,
      })
    }

    if (!response.ok) {
      const errorMessage = await getApiErrorMessage(response)
      throw new Error(maybeAppendStreamingHint(errorMessage, response.status, profile.streamImages))
    }

    if (profile.streamImages && isEventStreamResponse(response)) {
      return await parseImagesApiStreamResponse(response, mime, opts, controller.signal, profile.timeout)
    }

    const payload = await response.json() as ImageApiResponse
    clearTimeout(timeoutId)
    opts.onResultReceived?.()
    return await parseImagesApiResponse(payload, mime, opts.signal, profile.timeout)
  } finally {
    dispose()
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason)
      return
    }
    const abort = () => {
      clearTimeout(timer)
      reject(signal.reason)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', abort)
      resolve()
    }, ms)
    signal.addEventListener('abort', abort, { once: true })
  })
}

function getTaskState(payload: unknown, poll: CustomProviderPollMapping): 'success' | 'failure' | 'pending' {
  const status = getByPath(payload, poll.statusPath)
  const statusText = typeof status === 'string' ? status : String(status ?? '')
  if (poll.successValues.includes(statusText)) return 'success'
  if (poll.failureValues.includes(statusText)) return 'failure'
  return 'pending'
}

function isRecoverablePollingError(err: unknown): boolean {
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') return true
  if (err instanceof FetchConnectError) return true
  const message = err instanceof Error ? err.message : String(err)
  return /abort|network|failed to fetch|fetch failed|load failed|timeout|连接|断开|中断/i.test(message)
}

function isRetryablePollingStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

function buildTaskPath(path: string, taskId: string): string {
  return path
    .replace(/\{task_id\}/g, encodeURIComponent(taskId))
    .replace(/\{taskId\}/g, encodeURIComponent(taskId))
}

function resolveTemplateValue(value: unknown, context: Record<string, unknown>, omitValues?: CustomProviderSubmitMapping['omitValues']): unknown {
  if (typeof value === 'string' && value.startsWith('$')) {
    const source = getByPath(context, value.slice(1))
    const resolved = value === '$inputImages.urls' && Array.isArray(source) ? source.filter(isHttpUrl) : source
    return omitValues?.[value]?.some((item) => item === resolved) ? undefined : resolved
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateValue(item, context, omitValues)).filter((item) => item !== undefined && item !== null)
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .map(([key, item]) => [key, resolveTemplateValue(item, context, omitValues)] as const)
      .filter(([, item]) => item !== undefined && item !== null && (!Array.isArray(item) || item.length > 0))
    return Object.fromEntries(entries)
  }
  return value
}

function createCustomProviderContext(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions) {
  const prompt = profile.codexCli && !opts.settings.allowPromptRewrite
    ? `${PROMPT_REWRITE_GUARD_PREFIX}\n${opts.prompt}`
    : opts.prompt
  const { mode, mask, input_image_count, ...values } = output.requestData
  const svg = values.output_format === 'svg' ? getSvgOptions(profile) : undefined
  const params = {
    ...values,
    n: output.disabledReason('n') ? undefined : opts.params.n,
    output_format: output.disabledReason('output_format') ? undefined : values.output_format,
    aspect_ratio: output.family === 'seedream' && values.aspect_ratio === 'custom' ? undefined : values.aspect_ratio,
    // sub2api 的编辑表单从单个 svg 字段读取 JSON。
    svg: svg && profile.provider === 'sb2api-async' && opts.inputImageDataUrls.length ? JSON.stringify(svg) : svg,
  }

  const inputImageUrls = opts.inputImageUrls?.map((url) => isHttpUrl(url) ? url : undefined)
  return {
    profile,
    prompt,
    params,
    size: { pixels: typeof values.size === 'string' && /^[1-9]\d*x[1-9]\d*$/.test(values.size) ? values.size : undefined },
    mode: mode === 'edit' ? 'image-to-image' : 'text-to-image',
    resolution: typeof values.resolution === 'string' ? { upper: values.resolution, lower: values.resolution.toLowerCase() } : undefined,
    inputImages: {
      dataUrls: opts.inputImageDataUrls.length ? opts.inputImageDataUrls : undefined,
      base64: opts.inputImageDataUrls.length ? opts.inputImageDataUrls.map((url) => url.replace(/^data:[^;]+;base64,/, '')) : undefined,
      urls: inputImageUrls?.some(Boolean) ? inputImageUrls : undefined,
      count: Number(input_image_count),
    },
    mask: {
      dataUrl: mask ? opts.maskDataUrl : undefined,
    },
  }
}

function renderQuery(query: Record<string, string> | undefined, context: Record<string, unknown>, omitValues?: CustomProviderSubmitMapping['omitValues']): Record<string, string> | undefined {
  if (!query) return undefined
  const entries = Object.entries(query)
    .map(([key, value]) => [key, resolveTemplateValue(value, context, omitValues)] as const)
    .filter(([, value]) => value !== undefined && value !== null && String(value) !== '')
    .map(([key, value]) => [key, String(value)] as const)
  return entries.length ? Object.fromEntries(entries) : undefined
}

async function createCustomMultipartBody(mapping: CustomProviderSubmitMapping, opts: CallApiOptions, context: Record<string, unknown>): Promise<FormData> {
  const formData = new FormData()
  const body = resolveTemplateValue(mapping.body ?? {}, context, mapping.omitValues)
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
      if (value === undefined || value === null) continue
      if (Array.isArray(value)) {
        for (const item of value) formData.append(key, String(item))
      } else {
        formData.append(key, String(value))
      }
    }
  }

  const needsInputImages = mapping.files?.some((file) => file.source === 'inputImages')
  const needsMask = mapping.files?.some((file) => file.source === 'mask')
  const imageBlobs: Blob[] = []
  if (needsInputImages) {
    for (let i = 0; i < opts.inputImageDataUrls.length; i++) {
      const dataUrl = opts.inputImageDataUrls[i]
      const blob = opts.maskDataUrl && i === 0 ? await imageDataUrlToPngBlob(dataUrl) : await dataUrlToBlob(dataUrl)
      imageBlobs.push(blob)
    }
  }
  const maskBlob = needsMask && opts.maskDataUrl ? await maskDataUrlToPngBlob(opts.maskDataUrl) : null
  if (opts.maskDataUrl && (needsInputImages || needsMask)) {
    assertMaskEditFileSize('遮罩主图文件', imageBlobs[0]?.size ?? 0)
    assertMaskEditFileSize('遮罩文件', maskBlob?.size ?? 0)
  }
  assertImageInputPayloadSize(imageBlobs.reduce((sum, blob) => sum + blob.size, 0) + (maskBlob?.size ?? 0))

  for (const file of mapping.files ?? []) {
    if (file.source === 'inputImages') {
      for (let i = 0; i < imageBlobs.length; i++) {
        const blob = imageBlobs[i]
        const ext = blob.type.split('/')[1] || 'png'
        formData.append(file.field, blob, `input-${i + 1}.${ext}`)
      }
    } else if (file.source === 'mask' && maskBlob) {
      formData.append(file.field, maskBlob, 'mask.png')
    }
  }

  return formData
}

async function extractCustomImages(payload: unknown, result: CustomProviderResultMapping, mime: string, signal: AbortSignal | undefined, timeout: number): Promise<CallApiResult> {
  const values = (result.b64JsonPaths ?? []).flatMap((path) =>
    getAllByPath(payload, path).flatMap((value) => typeof value === 'string' && value.trim() ? [normalizeBase64Image(value, mime)] : []),
  )
  for (const path of result.imageUrlPaths ?? []) {
    values.push(...getAllByPath(payload, path).filter((value): value is string => isHttpUrl(value) || isDataUrl(value)))
  }
  if (!values.length) {
    const err = new Error('接口没有返回可识别的图片数据，请查看原始响应内容确认接口实际返回的数据结构，并根据 API 文档调整「自定义服务商」配置中的结果提取路径。')
    ;(err as any).rawResponsePayload = JSON.stringify(payload, null, 2)
    throw err
  }
  return (await collectGeneratedImages(values.map((value) => ({ value })), mime, signal, timeout)).result
}

async function submitCustomRequest(request: NonNullable<ImageOutputOptions['request']>, opts: CallApiOptions, profile: ApiProfile, controller: AbortController, proxyConfig: ReturnType<typeof readClientDevProxyConfig>, useApiProxy: boolean, context: ReturnType<typeof createCustomProviderContext>): Promise<unknown> {
  const mapping = request.submit
  const requestHeaders = createRequestHeaders(profile)
  const urlError = request.inputUrlError(context.inputImages.urls ?? [], opts.inputImageDataUrls.length)
  if (urlError) throw new Error(urlError)
  const method = mapping.method ?? 'POST'
  const contentType = mapping.contentType ?? 'json'
  const path = appendQuery(mapping.path.replace(/\{model\}/g, encodeURIComponent(profile.model)), renderQuery(mapping.query, context, mapping.omitValues))
  const headers: Record<string, string> = { ...requestHeaders }
  let body: BodyInit | undefined

  if (method !== 'GET') {
    if (contentType === 'multipart') {
      const formData = await createCustomMultipartBody(mapping, opts, context)
      if (shouldReturnBase64(profile)) {
        formData.append('response_format', 'b64_json')
      }
      body = formData
    } else {
      assertImageInputPayloadSize(
        opts.inputImageDataUrls.reduce((sum, dataUrl) => sum + getDataUrlEncodedByteSize(dataUrl), 0) +
          (opts.maskDataUrl ? getDataUrlEncodedByteSize(opts.maskDataUrl) : 0),
      )
      headers['Content-Type'] = 'application/json'
      const resolved = resolveTemplateValue(mapping.body ?? {}, context, mapping.omitValues)
      if (shouldReturnBase64(profile) && resolved && typeof resolved === 'object' && !Array.isArray(resolved)) {
        (resolved as Record<string, unknown>).response_format = 'b64_json'
      }
      body = JSON.stringify(resolved)
    }
  }

  const response = await apiFetch(buildApiUrl(profile.baseUrl, path, proxyConfig, useApiProxy), {
    method,
    headers,
    cache: 'no-store',
    body,
    signal: controller.signal,
  })

  if (!response.ok) {
    const errorMessage = await getApiErrorMessage(response)
    throw new Error(maybeAppendStreamingHint(errorMessage, response.status, profile.streamImages))
  }
  return response.json()
}

async function pollCustomTaskResult(
  profile: ApiProfile,
  poll: CustomProviderPollMapping,
  taskId: string,
  mime: string,
  signal?: AbortSignal,
): Promise<CallApiResult> {
  const proxyConfig = readClientDevProxyConfig()
  const requestHeaders = createRequestHeaders(profile)
  let isFirstPoll = true

  while (true) {
    if (signal?.aborted) throw signal.reason
    if (isFirstPoll) {
      isFirstPoll = false
    } else if (signal) {
      await sleep((poll.intervalSeconds ?? 5) * 1000, signal)
    } else {
      await new Promise((resolve) => setTimeout(resolve, (poll.intervalSeconds ?? 5) * 1000))
    }

    const query = poll.query ? Object.fromEntries(Object.entries(poll.query).map(([key, value]) => [key, value.replace(/\{task_id\}|\{taskId\}/g, () => taskId).replace(/\{model\}/g, () => profile.model)])) : undefined
    const taskPath = appendQuery(buildTaskPath(poll.path.replace(/\{model\}/g, encodeURIComponent(profile.model)), taskId), query)
    let taskPayload: unknown
    try {
      const taskResponse = await apiFetch(buildApiUrl(profile.baseUrl, taskPath, proxyConfig, profile.provider === 'openai' && shouldUseApiProxy(profile.apiProxy, proxyConfig)), {
        method: poll.method ?? 'GET',
        headers: requestHeaders,
        cache: 'no-store',
        signal,
      })

      if (!taskResponse.ok) {
        if (isRetryablePollingStatus(taskResponse.status)) {
          // 不读的响应体要主动取消，否则客户端中连接会保留到服务端发完为止
          void taskResponse.body?.cancel().catch(() => undefined)
          continue
        }
        throw new Error(await getApiErrorMessage(taskResponse))
      }

      taskPayload = await taskResponse.json()
    } catch (err) {
      if (!signal?.aborted && isRecoverablePollingError(err)) continue
      throw err
    }

    if (signal?.aborted) throw signal.reason
    const state = getTaskState(taskPayload, poll)
    if (state === 'failure') {
      const message = getByPath(taskPayload, poll.errorPath) || getByPath(taskPayload, 'message') || getByPath(taskPayload, 'data.fail_reason') || getByPath(taskPayload, 'error.message')
      const errorMessage = typeof message === 'string' && message.trim() ? message : '异步任务失败'
      throw new Error(maybeAppendTransparentBackgroundHint(errorMessage))
    }
    if (state === 'success') {
      try {
        return await extractCustomImages(taskPayload, poll.result, mime, signal, profile.timeout)
      } catch (err) {
        if (!signal?.aborted && isRecoverablePollingError(err)) continue
        throw err
      }
    }
  }
}

export async function getCustomQueuedImageResult(
  profile: ApiProfile,
  customProvider: CustomProviderDefinition,
  taskId: string,
  params: TaskParams,
  signal?: AbortSignal,
): Promise<CallApiResult> {
  customProvider = resolveCustomProviderModel(customProvider, profile.model)
  if (!customProvider.poll) throw new Error('自定义异步任务缺少 poll 配置')
  const mime = MIME_MAP[getProviderOutputFormat(profile) ?? params.output_format] || 'image/png'
  return pollCustomTaskResult(profile, customProvider.poll, taskId, mime, signal)
}

async function callCustomHttpImageApi(opts: CallApiOptions, profile: ApiProfile, request: NonNullable<ImageOutputOptions['request']>, context: ReturnType<typeof createCustomProviderContext>): Promise<CallApiResult> {
  const mime = MIME_MAP[opts.params.output_format] || 'image/png'
  const { controller, timer: timeoutId, dispose } = createTimedImageRequest(profile.timeout, opts.signal)

  try {
    const proxyConfig = readClientDevProxyConfig()
    const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig)
    const submitMapping = request.submit
    if (useApiProxy && (submitMapping.taskIdPath || request.poll)) {
      throw new Error('API 代理暂不支持使用异步任务的自定义服务商。请关闭 API 代理，或改用同步返回图片的自定义服务商配置。')
    }
    const submitPayload = await submitCustomRequest(request, opts, profile, controller, proxyConfig, useApiProxy, context)
    const taskIdValue = submitMapping.taskIdPath ? getByPath(submitPayload, submitMapping.taskIdPath) : undefined
    const taskId = typeof taskIdValue === 'string' ? taskIdValue.trim() : String(taskIdValue ?? '').trim()
    if (submitMapping.taskIdPath && !taskId) {
      const err = new Error('无法从响应中提取异步任务 ID，请查看原始响应内容确认接口实际返回的数据结构，并根据 API 文档调整「自定义服务商」配置中的 taskIdPath。')
      ;(err as any).rawResponsePayload = JSON.stringify(submitPayload, null, 2)
      throw err
    }
    if (!taskId) {
      clearTimeout(timeoutId)
      opts.onResultReceived?.()
      return await extractCustomImages(submitPayload, submitMapping.result ?? {}, mime, opts.signal, profile.timeout)
    }
    if (!request.poll) throw new Error('异步接口返回了 task_id，但服务商配置缺少 poll')
    clearTimeout(timeoutId)
    opts.onCustomTaskEnqueued?.({ taskId })
    return await pollCustomTaskResult(profile, request.poll, taskId, mime, controller.signal)
  } finally {
    dispose()
  }
}

async function callResponsesImageApiSingle(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions): Promise<CallApiResult> {
  const { prompt, params, inputImageDataUrls } = opts
  const mime = MIME_MAP[params.output_format] || 'image/png'
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig)
  const requestHeaders = createRequestHeaders(profile)
  const { controller, timer: timeoutId, dispose } = createTimedImageRequest(profile.timeout, opts.signal)

  try {
    if (opts.maskDataUrl) {
      assertMaskEditFileSize('遮罩主图文件', getDataUrlDecodedByteSize(inputImageDataUrls[0] ?? ''))
      assertMaskEditFileSize('遮罩文件', getDataUrlDecodedByteSize(opts.maskDataUrl))
    }
    assertImageInputPayloadSize(
      inputImageDataUrls.reduce((sum, dataUrl) => sum + getDataUrlEncodedByteSize(dataUrl), 0) +
        (opts.maskDataUrl ? getDataUrlEncodedByteSize(opts.maskDataUrl) : 0),
    )

    const body: Record<string, unknown> = {
      model: profile.model,
      input: createResponsesInput(prompt, inputImageDataUrls, opts.settings.allowPromptRewrite),
      tools: [createResponsesImageTool(params, profile, output, inputImageDataUrls.length ? 'edit' : 'generate', opts.maskDataUrl)],
      tool_choice: profile.codexCli ? 'auto' : 'required',
    }
    if (profile.reasoningEffort) body.reasoning = { effort: profile.reasoningEffort }
    if (profile.streamImages) {
      body.stream = true
    }

    const response = await apiFetch(buildApiUrl(profile.baseUrl, 'responses', proxyConfig, useApiProxy), {
      method: 'POST',
      headers: {
        ...requestHeaders,
        'Content-Type': 'application/json',
      },
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!response.ok) {
      const errorMessage = await getApiErrorMessage(response)
      throw new Error(maybeAppendStreamingHint(maybeAppendImageToolDroppedHint(errorMessage), response.status, profile.streamImages))
    }

    if (profile.streamImages && isEventStreamResponse(response)) {
      return await parseResponsesApiStreamResponse(response, mime, opts, controller.signal, profile.timeout)
    }

    const payload = await response.json() as ResponsesApiResponse
    clearTimeout(timeoutId)
    opts.onResultReceived?.()
    return await parseResponsesImageResults(payload, mime, opts.signal, profile.timeout)
  } finally {
    dispose()
  }
}
