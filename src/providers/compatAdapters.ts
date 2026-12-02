import type { CustomProviderDefinition, ApiProfile } from '../types'
import { getByPath, getProviderOutputFormat, supportsResponsesApi } from '../domain/image'
import type { ProviderApiVersion } from './types'
import type { pollCustomTaskResult } from './httpTemplate'
import { shouldReturnBase64 } from './profileConfig'
import { buildProfileApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from '../lib/devProxy'
import {
  assertImageInputPayloadSize,
  callConcurrentImageRequests,
  createTimedImageRequest,
  getApiErrorMessage,
  MIME_MAP,
  type CallApiOptions,
  type CallApiResult,
} from './imagePipeline'
import { OPENAI_IMAGE_TASK_PROVIDER } from './customProviderSchema'
import { apiFetch } from '../lib/platform'
import { fetchPaginatedModels, parseImagesApiResponse, type ImageOutputOptions } from './openai'

export async function callModelCompatImageApi(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions, pollTaskResult: typeof pollCustomTaskResult, apiVersion: ProviderApiVersion): Promise<CallApiResult> {
  const callSingle = (options: CallApiOptions) => callModelImagesApi(options, profile, output, pollTaskResult, apiVersion)
  return output.concurrent ? callConcurrentImageRequests(opts, callSingle) : callSingle(opts)
}

async function callModelImagesApi(opts: CallApiOptions, profile: ApiProfile, output: ImageOutputOptions, pollTaskResult: typeof pollCustomTaskResult, apiVersion: ProviderApiVersion): Promise<CallApiResult> {
  const family = output.family
  const params = opts.params
  const isEdit = opts.inputImageDataUrls.length > 0
  const body: Record<string, unknown> = { model: profile.model, prompt: opts.prompt, n: params.n }
  if (family === 'seedream') {
    if (profile.provider === 'bytedance' || profile.provider === 'new-api') delete body.n
    body.watermark = opts.params.watermark ?? false
    body.size = params.size
    body.background = profile.provider === 'new-api' && output.requestBackground === 'auto' ? undefined : output.requestBackground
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
    const response = await apiFetch(buildProfileApiUrl(profile, family === 'grok' && isEdit ? 'images/edits' : 'images/generations', proxyConfig, supportsResponsesApi(profile.provider) && shouldUseApiProxy(profile.apiProxy, proxyConfig), apiVersion), {
      method: 'POST',
      headers: { Authorization: `Bearer ${profile.apiKey}`, 'Content-Type': 'application/json' },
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
      return await pollTaskResult(profile, OPENAI_IMAGE_TASK_PROVIDER.poll!, taskId, mime, controller.signal, apiVersion)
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

async function fetchBearerModels(profile: ApiProfile, useProxy: boolean, signal: AbortSignal, path: string, listPath: string, mapping?: CustomProviderDefinition['modelList']): Promise<string[]> {
  const base = profile.baseUrl.trim()
  if (!useProxy && !base) throw new Error('请先填写 API URL')
  const apiKey = profile.apiKey.trim()
  return fetchPaginatedModels({
    endpoint: buildProfileApiUrl(profile, mapping?.path ?? path, readClientDevProxyConfig(), useProxy, profile.provider === 'bytedance' ? 'v3' : 'v1'),
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
    listPath: mapping ? mapping.listPath : listPath,
    idPath: mapping ? mapping.idPath : 'id',
    nextCursorPath: mapping?.nextCursorPath,
    cursorParam: mapping?.cursorParam,
    requireMappedId: Boolean(mapping),
    signal,
  })
}

export function fetchXaiModels(profile: ApiProfile, useProxy: boolean, signal: AbortSignal, mapping?: CustomProviderDefinition['modelList']): Promise<string[]> {
  return fetchBearerModels(profile, useProxy, signal, 'image-generation-models', 'models', mapping)
}

export function fetchOpenAICompatModels(profile: ApiProfile, useProxy: boolean, signal: AbortSignal, mapping?: CustomProviderDefinition['modelList']): Promise<string[]> {
  return fetchBearerModels(profile, useProxy, signal, 'models', 'data', mapping)
}
