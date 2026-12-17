import type {
  ApiProfile, CustomProviderDefinition, CustomProviderPollMapping, CustomProviderResultMapping,
  CustomProviderSubmitMapping, TaskParams,
} from '../types'
import { getByPath, resolveCustomProviderModel, supportsResponsesApi, usesGrokImageApi, type resolveImageSpec } from '../domain/image'
import type { ProviderApiVersion } from './types'
import { shouldReturnBase64 } from './profileConfig'
import { dataUrlToBlob, imageDataUrlToPngBlob, maskDataUrlToPngBlob } from '../lib/canvasImage'
import { buildProfileApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from '../lib/devProxy'
import {
  assertImageInputPayloadSize, assertMaskEditFileSize, collectGeneratedImages, createTimedImageRequest,
  getApiErrorMessage, getDataUrlEncodedByteSize, getImageResponseMime, getSvgOptions, isDataUrl, isHttpUrl,
  maybeAppendStreamingHint, maybeAppendTransparentBackgroundHint, normalizeBase64Image,
  PROMPT_REWRITE_GUARD_PREFIX, type CallApiOptions, type CallApiResult,
} from './imagePipeline'
import { isRecord } from '../lib/isRecord'
import { t } from '../i18n'
import { apiFetch, FetchConnectError } from '../lib/platform'

type ImageOutputOptions = ReturnType<typeof resolveImageSpec>['output']

export function appendQuery(path: string, query?: Record<string, string>): string {
  if (!query || !Object.keys(query).length) return path
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(query)) params.set(key, value)
  return `${path}${path.includes('?') ? '&' : '?'}${params.toString()}`
}

export function getAllByPath(source: unknown, path: string | undefined): unknown[] {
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
        else if (isRecord(item)) next.push(...Object.values(item))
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

export function createBearerHeaders(profile: ApiProfile): Record<string, string> {
  return {
    Authorization: `Bearer ${profile.apiKey}`,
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

export function isNetworkRecoverableError(err: unknown): boolean {
  if (typeof DOMException !== 'undefined' && err instanceof DOMException && err.name === 'AbortError') return true
  if (err instanceof FetchConnectError) return true
  const message = err instanceof Error ? err.message : String(err)
  return /abort|network|failed to fetch|fetch failed|load failed|timeout|连接|断开|中断/i.test(message)
}

export function resolveTemplateValue(value: unknown, context: Record<string, unknown>, omitValues?: CustomProviderSubmitMapping['omitValues']): unknown {
  if (typeof value === 'string' && value.startsWith('$')) {
    const source = getByPath(context, value.slice(1))
    const resolved = value === '$inputImages.urls' && Array.isArray(source) ? source.filter(isHttpUrl) : source
    return omitValues?.[value]?.some((item) => item === resolved) ? undefined : resolved
  }
  if (Array.isArray(value)) {
    return value.map((item) => resolveTemplateValue(item, context, omitValues)).filter((item) => item !== undefined && item !== null)
  }
  if (isRecord(value)) {
    const entries = Object.entries(value)
      .map(([key, item]) => [key, resolveTemplateValue(item, context, omitValues)] as const)
      .filter(([, item]) => item !== undefined && item !== null && (!Array.isArray(item) || item.length > 0))
    return Object.fromEntries(entries)
  }
  return value
}

export function createCustomProviderContext(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions) {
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

  const images = usesGrokImageApi(profile) ? opts.inputImageDataUrls.map((url) => ({ type: 'image_url', url })) : []
  const inputImageUrls = opts.inputImageUrls?.map((url) => isHttpUrl(url) ? url : undefined)
  return {
    profile,
    prompt,
    params,
    size: { pixels: typeof values.size === 'string' && /^[1-9]\d*x[1-9]\d*$/.test(values.size) ? values.size : undefined },
    mode: mode === 'edit' ? 'image-to-image' : 'text-to-image',
    resolution: typeof values.resolution === 'string' ? { upper: values.resolution, lower: values.resolution.toLowerCase() } : undefined,
    grok: images.length === 1 ? { image: images[0] } : images.length > 1 ? { images } : undefined,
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
  if (isRecord(body)) {
    for (const [key, value] of Object.entries(body)) {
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

export async function extractCustomImages(payload: unknown, result: CustomProviderResultMapping, mime: string, signal: AbortSignal | undefined, timeout: number): Promise<CallApiResult> {
  const values = (result.b64JsonPaths ?? []).flatMap((path) =>
    getAllByPath(payload, path).flatMap((value) => typeof value === 'string' && value.trim() ? [normalizeBase64Image(value, mime)] : []),
  )
  for (const path of result.imageUrlPaths ?? []) {
    values.push(...getAllByPath(payload, path).filter((value): value is string => isHttpUrl(value) || isDataUrl(value)))
  }
  if (!values.length) {
    throw Object.assign(new Error('接口没有返回可识别的图片数据，请查看原始响应内容确认接口实际返回的数据结构，并根据 API 文档调整「自定义服务商」配置中的结果提取路径。'), {
      rawResponsePayload: JSON.stringify(payload, null, 2),
    })
  }
  return (await collectGeneratedImages(values.map((value) => ({ value })), mime, signal, timeout)).result
}

async function submitCustomRequest(
  request: NonNullable<ImageOutputOptions['request']>,
  opts: CallApiOptions,
  profile: ApiProfile,
  controller: AbortController,
  proxyConfig: ReturnType<typeof readClientDevProxyConfig>,
  useApiProxy: boolean,
  context: ReturnType<typeof createCustomProviderContext>,
): Promise<unknown> {
  const mapping = request.submit
  const urlError = request.inputUrlError(context.inputImages.urls ?? [], opts.inputImageDataUrls.length)
  if (urlError) throw new Error(urlError)
  const method = mapping.method ?? 'POST'
  const contentType = mapping.contentType ?? 'json'
  const path = appendQuery(mapping.path.replace(/\{model\}/g, encodeURIComponent(profile.model)), renderQuery(mapping.query, context, mapping.omitValues))
  const headers = createBearerHeaders(profile)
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
      if (shouldReturnBase64(profile) && isRecord(resolved)) {
        resolved.response_format = 'b64_json'
      }
      body = JSON.stringify(resolved)
    }
  }

  const response = await apiFetch(buildProfileApiUrl(profile, path, proxyConfig, useApiProxy), {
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

export async function pollCustomTaskResult(
  profile: ApiProfile,
  poll: CustomProviderPollMapping,
  taskId: string,
  mime: string,
  signal?: AbortSignal,
  apiVersion: ProviderApiVersion = 'v1',
): Promise<CallApiResult> {
  const proxyConfig = readClientDevProxyConfig()
  const requestHeaders = createBearerHeaders(profile)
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

    const query = poll.query ? Object.fromEntries(Object.entries(poll.query).map(([key, value]) => [
      key, value.replace(/\{task_id\}|\{taskId\}/g, () => taskId).replace(/\{model\}/g, () => profile.model),
    ])) : undefined
    const path = poll.path
      .replace(/\{model\}/g, encodeURIComponent(profile.model))
      .replace(/\{task_id\}|\{taskId\}/g, encodeURIComponent(taskId))
    const taskPath = appendQuery(path, query)
    let taskPayload: unknown
    try {
      const useProxy = supportsResponsesApi(profile.provider) && shouldUseApiProxy(profile.apiProxy, proxyConfig)
      const taskResponse = await apiFetch(buildProfileApiUrl(profile, taskPath, proxyConfig, useProxy, apiVersion), {
        method: poll.method ?? 'GET',
        headers: requestHeaders,
        cache: 'no-store',
        signal,
      })

      if (!taskResponse.ok) {
        const status = taskResponse.status
        if (status === 408 || status === 429 || status >= 500) {
          // 不读的响应体要主动取消，否则客户端中连接会保留到服务端发完为止
          void taskResponse.body?.cancel().catch(() => undefined)
          continue
        }
        throw new Error(await getApiErrorMessage(taskResponse))
      }

      taskPayload = await taskResponse.json()
    } catch (err) {
      if (!signal?.aborted && isNetworkRecoverableError(err)) continue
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
        if (!signal?.aborted && isNetworkRecoverableError(err)) continue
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
  apiVersion: ProviderApiVersion = 'v1',
): Promise<CallApiResult> {
  customProvider = resolveCustomProviderModel(customProvider, profile.model)
  if (!customProvider.poll) throw new Error(t('runtimeErrors.customAsyncTaskMissingPoll'))
  const mime = getImageResponseMime(profile, params)
  return pollCustomTaskResult(profile, customProvider.poll, taskId, mime, signal, apiVersion)
}

export async function callCustomHttpImageApi(
  opts: CallApiOptions,
  profile: ApiProfile,
  request: NonNullable<ImageOutputOptions['request']>,
  output: ImageOutputOptions,
): Promise<CallApiResult> {
  const context = createCustomProviderContext(opts, profile, output)
  const mime = getImageResponseMime(profile, opts.params)
  const { controller, timer: timeoutId, dispose } = createTimedImageRequest(profile.timeout, opts.signal)

  try {
    const proxyConfig = readClientDevProxyConfig()
    const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig)
    const submitMapping = request.submit
    if (useApiProxy && (submitMapping.taskIdPath || request.poll)) {
      throw new Error(t('runtimeErrors.apiProxyDoesNotSupportAsyncCustomProvider'))
    }
    const submitPayload = await submitCustomRequest(request, opts, profile, controller, proxyConfig, useApiProxy, context)
    const taskIdValue = submitMapping.taskIdPath ? getByPath(submitPayload, submitMapping.taskIdPath) : undefined
    const taskId = typeof taskIdValue === 'string' ? taskIdValue.trim() : String(taskIdValue ?? '').trim()
    if (submitMapping.taskIdPath && !taskId) {
      throw Object.assign(new Error(t('runtimeErrors.couldNotExtractAsyncTaskId')), {
        rawResponsePayload: JSON.stringify(submitPayload, null, 2),
      })
    }
    if (!taskId) {
      clearTimeout(timeoutId)
      opts.onResultReceived?.()
      return await extractCustomImages(submitPayload, submitMapping.result ?? {}, mime, opts.signal, profile.timeout)
    }
    if (!request.poll) throw new Error(t('runtimeErrors.asyncApiReturnedTaskIdWithoutPoll'))
    clearTimeout(timeoutId)
    opts.onCustomTaskEnqueued?.({ taskId })
    return await pollCustomTaskResult(profile, request.poll, taskId, mime, controller.signal)
  } finally {
    dispose()
  }
}
