import type { CustomProviderDefinition, ApiProfile } from '../types'
import { buildApiUrl, buildProfileApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from '../lib/devProxy'
import { parseImageSearchGrounding } from '../lib/imageSearch'
import { prepareImageApiRequest, assertImageInputPayloadSize, createTimedImageRequest, getApiErrorMessage, callConcurrentImageRequests, type CallApiOptions, type CallApiResult } from './imagePipeline'
import { apiFetch } from '../lib/platform'
import { fetchPaginatedModels } from './openai'

export async function callGoogleImageApi(opts: CallApiOptions, profile: ApiProfile, prepared = prepareImageApiRequest(opts.settings, profile, opts.params, opts.inputImageDataUrls.length, opts)): Promise<CallApiResult> {
  opts = { ...opts, params: prepared.params }
  // generateContent 没有 n 参数，多张使用独立请求，不传多轮历史。
  const callSingle = (options: CallApiOptions) => callGoogleImageApiSingle(options, profile, !prepared.output.search.imageSearch)
  return prepared.output.concurrent
    ? callConcurrentImageRequests(opts, callSingle)
    : callSingle(opts)
}

async function callGoogleImageApiSingle(opts: CallApiOptions, profile: ApiProfile, supportsSearchTypes: boolean): Promise<CallApiResult> {
  const params = opts.params
  const googleSearch = params.google_search
  const imageSearch = params.image_search
  const thinkingConfig = params.thinking_level ? { thinkingLevel: params.thinking_level.toUpperCase() } : undefined
  const tools = googleSearch || imageSearch ? [{ googleSearch: !supportsSearchTypes ? {} : {
    searchTypes: { ...(googleSearch ? { webSearch: {} } : {}), ...(imageSearch ? { imageSearch: {} } : {}) },
  } }] : undefined
  const parts: Array<Record<string, unknown>> = [{ text: opts.prompt }]
  for (const url of opts.inputImageDataUrls) {
    const match = url.match(/^data:(image\/[\w.+-]+);base64,([\s\S]+)$/)
    if (!match) throw new Error('参考图不是有效的 Base64 图片')
    parts.push({ inlineData: { mimeType: match[1], data: match[2] } })
  }
  assertImageInputPayloadSize(opts.inputImageDataUrls.reduce((sum, url) => sum + url.length, 0))
  const imageConfig = {
    ...(params.aspect_ratio === 'auto' ? {} : { aspectRatio: params.aspect_ratio }),
    ...(params.resolution ? { imageSize: params.resolution } : {}),
  }
  const model = profile.model.replace(/^models\//, '')
  const proxy = readClientDevProxyConfig()
  const url = buildProfileApiUrl(profile, `models/${encodeURIComponent(model)}:generateContent`, proxy, profile.provider === 'new-api' && shouldUseApiProxy(profile.apiProxy, proxy), 'v1beta')
  const { controller, dispose } = createTimedImageRequest(profile.timeout, opts.signal)
  try {
    const response = await apiFetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': profile.apiKey },
      cache: 'no-store',
      body: JSON.stringify({ contents: [{ role: 'user', parts }], tools, generationConfig: { responseModalities: ['IMAGE'], imageConfig, thinkingConfig } }),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(await getApiErrorMessage(response))
    const payload = await response.json()
    const images: string[] = []
    const actualParamsList: NonNullable<CallApiResult['actualParamsList']> = []
    const searchGrounding: NonNullable<CallApiResult['searchGrounding']> = []
    for (const candidate of Array.isArray(payload?.candidates) ? payload.candidates : []) {
      // 启用 Image Search 后仍可能只返回 web 来源或缺少 groundingMetadata，按实际响应展示，不能据此判定未执行图片搜索
      const grounding = parseImageSearchGrounding(candidate?.groundingMetadata)
      if (grounding) searchGrounding.push(grounding)
      for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) {
        if (!part || part.thought) continue
        const data = part.inlineData ?? part.inline_data
        const mime = data?.mimeType ?? data?.mime_type
        if (typeof data?.data !== 'string' || !data.data || typeof mime !== 'string' || !mime.startsWith('image/')) continue
        images.push(`data:${mime};base64,${data.data}`)
        actualParamsList.push({ aspect_ratio: params.aspect_ratio, ...(params.resolution ? { resolution: params.resolution } : {}), ...(mime === 'image/jpeg' ? { output_format: 'jpeg' } : mime === 'image/png' ? { output_format: 'png' } : {}) })
      }
    }
    if (!images.length) {
      const reason = payload?.promptFeedback?.blockReason ?? payload?.candidates?.[0]?.finishReason
      throw Object.assign(new Error(`接口未返回图片${reason ? `：${reason}` : ''}`), { rawResponsePayload: JSON.stringify(payload, null, 2) })
    }
    return { images, actualParamsList, ...(searchGrounding.length ? { searchGrounding } : {}) }
  } catch (err) {
    console.warn('Google 图像请求失败', err)
    throw err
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
