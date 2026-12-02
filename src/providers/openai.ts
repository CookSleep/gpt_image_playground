import { shouldReturnBase64 } from './profileConfig'
import { DEFAULT_STREAM_PARTIAL_IMAGES, type ApiProfile, type ImageApiResponse, type ImageResponseItem, type ResponsesApiResponse, type ResponsesOutputItem, type TaskParams } from '../types'
import { dataUrlToBlob, imageDataUrlToPngBlob, maskDataUrlToPngBlob } from '../lib/canvasImage'
import { buildProfileApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from '../lib/devProxy'
import {
  pickActualParams, isVectorOrAnimatedFormat, getByPath,
  type resolveImageSpec,
} from '../domain/image'
import {
  createResponsesImageTool,
  getGptImageFields,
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
  maybeAppendImageToolDroppedHint,
  MIME_MAP,
  normalizeBase64Image,
  PROMPT_REWRITE_GUARD_PREFIX,
} from './imagePipeline'
import { isRecord } from '../lib/isRecord'
import { apiFetch } from '../lib/platform'
import { isEventStreamResponse, readJsonServerSentEvents } from '../lib/serverSentEvents'

export type ImageOutputOptions = ReturnType<typeof resolveImageSpec>['output']

function getStreamPartialImages(profile: ApiProfile): number {
  return profile.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES
}

function normalizeImageApiPayload(value: unknown): ImageApiResponse {
  if (Array.isArray(value)) return { data: value as ImageApiResponse['data'] }
  if (value && typeof value === 'object') return value as ImageApiResponse
  return { data: [] }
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
  if (isRecord(error)) {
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
    throw Object.assign(err, { rawResponsePayload: JSON.stringify(payload, null, 2) })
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
    throw Object.assign(err, { rawResponsePayload: JSON.stringify(payload, null, 2) })
  }

  const { downloaded, result } = await collectGeneratedImages(items, mime, signal, timeout)
  return {
    ...result,
    actualParams: items[0].actualParams,
    actualParamsList: downloaded.map((item) => item.actualParams),
    revisedPrompts: downloaded.map((item) => item.revisedPrompt),
  }
}

export async function parseImagesApiResponse(payload: ImageApiResponse, mime: string, signal: AbortSignal | undefined, timeout: number): Promise<CallApiResult> {
  const data = payload.data
  if (!Array.isArray(data) || !data.length) {
    const err = new Error('接口没有返回图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。')
    throw Object.assign(err, { rawResponsePayload: JSON.stringify(payload, null, 2) })
  }

  const actualParams = mergeActualParams(pickActualParams(payload))
  const items = await collectImageResponseItems(data, mime, signal, timeout, actualParams)
  if (!items.result.images.length && !items.result.remoteOutputs?.length) {
    const err = new Error('接口没有返回可识别的图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。')
    throw Object.assign(err, { rawResponsePayload: JSON.stringify(payload, null, 2) })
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
  if (isRecord(response)) return response as ResponsesApiResponse

  const item = event.item
  if (isRecord(item) && item.type === 'image_generation_call') {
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

export async function callOpenAIImageApi(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions): Promise<CallApiResult> {
  let callSingle: (options: CallApiOptions) => Promise<CallApiResult>
  if (profile.apiMode === 'responses') {
    // Responses 的 GIF 可流式返回生命周期事件，但不请求中间图。
    const requestProfile = opts.params.output_format === 'svg' ? { ...profile, streamImages: false } : profile
    callSingle = (options) => callResponsesImageApiSingle(options, requestProfile, output)
  } else {
    const requestProfile = isVectorOrAnimatedFormat(opts.params.output_format) ? { ...profile, streamImages: false } : profile
    callSingle = (options) => callImagesApiSingle(options, requestProfile, output)
  }
  return output.concurrent ? callConcurrentImageRequests(opts, callSingle) : callSingle(opts)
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
  const requestHeaders = { Authorization: `Bearer ${profile.apiKey}` }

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

      response = await apiFetch(buildProfileApiUrl(profile, 'images/edits', proxyConfig, useApiProxy), {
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

      response = await apiFetch(buildProfileApiUrl(profile, 'images/generations', proxyConfig, useApiProxy), {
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

async function callResponsesImageApiSingle(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions): Promise<CallApiResult> {
  const { prompt, params, inputImageDataUrls } = opts
  const mime = MIME_MAP[params.output_format] || 'image/png'
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig)
  const requestHeaders = { Authorization: `Bearer ${profile.apiKey}` }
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

    const response = await apiFetch(buildProfileApiUrl(profile, 'responses', proxyConfig, useApiProxy), {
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

export async function fetchPaginatedModels(options: {
  endpoint: string
  headers: Record<string, string>
  listPath?: string
  idPath?: string
  nextCursorPath?: string
  cursorParam?: string
  query?: Record<string, string>
  stripModelPrefix?: boolean
  signal: AbortSignal
  requireMappedId?: boolean
}, fetchPage: (target: string, init: RequestInit) => Promise<Response> = apiFetch): Promise<string[]> {
  const { endpoint, headers, nextCursorPath, cursorParam, signal } = options
  const models = new Set<string>()
  const cursors = new Set<string>()
  if (Boolean(nextCursorPath) !== Boolean(cursorParam)) throw new Error('模型列表分页映射需要同时填写 nextCursorPath 和 cursorParam')
  const url = new URL(endpoint, 'http://localhost')
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value)
  for (;;) {
    const target = endpoint.startsWith('/') ? url.pathname + url.search : url.href
    const response = await fetchPage(target, { headers, signal, cache: 'no-store' })
    if (!response.ok) throw new Error(await getApiErrorMessage(response) || `HTTP ${response.status}`)
    const page = await response.json()
    const entries = getByPath(page, options.listPath)
    if (!Array.isArray(entries)) throw new Error('接口未返回有效的模型列表')
    let hasModelId = false
    for (const entry of entries) {
      const id = getByPath(entry, options.idPath)
      if (typeof id !== 'string') continue
      const model = (options.stripModelPrefix ? id.replace(/^models\//, '') : id).trim()
      if (!model) continue
      hasModelId = true
      models.add(model)
    }

    if (options.requireMappedId && entries.length && !hasModelId) throw new Error('未能从列表项中读取模型 ID，请检查模型列表映射的 idPath')
    if (!nextCursorPath || !cursorParam) return [...models]
    const next = getByPath(page, nextCursorPath)
    if (next == null || next === '') return [...models]
    if (typeof next !== 'string' && typeof next !== 'number') throw new Error('模型列表分页游标无效')
    const cursor = String(next)
    if (cursors.has(cursor)) throw new Error('模型列表分页游标重复')
    cursors.add(cursor)
    url.searchParams.set(cursorParam, cursor)
  }
}
