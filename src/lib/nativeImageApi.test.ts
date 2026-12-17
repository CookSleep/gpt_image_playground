import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type ApiProfile, type CustomProviderDefinition } from '../types'
import { callImageApi, pollProviderAsyncJob } from '../providers/registry'
import { createDefaultOpenAIProfile, resolveApiProfileModel, switchApiProfileProvider } from '../providers/profileConfig'
import { createSettingsForApiProfile, DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { importCustomProviderSettingsFromJson } from '../providers/presetMerge'
import {
  getImageModelFamily, resolveImageSpec, getImageModelOptions, customProviderSupportsNativeTransparentBackground,
  normalizeParamsForSettings,
} from '../domain/image'
import { isProfileApiProxyEligible, prepareSettingsForCommit } from './settingsActions'
import * as canvasImage from './canvasImage'

const EXAMPLE_PROVIDER: CustomProviderDefinition = {
  id: 'custom-example',
  name: 'Example',
  submit: {
    path: 'generateTask/{model}',
    body: { request_type: 'async', input: { mode: '$mode', prompt: '$prompt', aspect_ratio: '$params.aspect_ratio', resolution: '$resolution.lower', image_urls: '$inputImages.urls' } },
    taskIdPath: 'data.taskId',
  },
  poll: {
    path: 'statusTask/{model}', query: { taskId: '{task_id}' }, intervalSeconds: 5,
    statusPath: 'data.state', successValues: ['success'], failureValues: ['failed'], errorPath: 'data.failMsg',
    result: { imageUrlPaths: ['data.resultJson.resultUrls.*'] },
  },
  modelOverrides: [{
    models: ['grok-*'],
    submit: {
      path: 'generateTask/{model}',
      body: { request_type: 'async', input: { mode: '$mode', prompt: '$prompt', aspect_ratio: '$params.aspect_ratio', image_urls: '$inputImages.urls' } },
      taskIdPath: 'data.taskId',
    },
  }],
}

const EXAMPLE_CONFIG = {
  customProviders: [EXAMPLE_PROVIDER],
  profiles: [createDefaultOpenAIProfile({ provider: 'custom-example', baseUrl: 'https://api.example.com/api/v1', model: 'gemini-example-image, grok-imagine-image-2.0' })],
}

const PNG = 'data:image/png;base64,aW1hZ2U='

function settings(profile: Partial<ApiProfile>, customProviders: CustomProviderDefinition[] = []) {
  const item = createDefaultOpenAIProfile({ baseUrl: 'https://example.com/v1', apiKey: 'test-key', ...profile })
  return normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [item], activeProfileId: item.id, customProviders })
}

function json(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('图像模型配置和参数', () => {
  it('临时复用其他配置中的模型时，按实际模型保留比例和分辨率', () => {
    const original = createDefaultOpenAIProfile({ id: 'original', model: 'gpt-image-2.6' })
    const mixed = createDefaultOpenAIProfile({ id: 'mixed', model: 'gpt-image-2.6, gemini-example-image', selectedModel: 'gpt-image-2.6', codexCli: true })
    const config = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [original, mixed], activeProfileId: original.id })
    const reused = resolveApiProfileModel(mixed, 'gemini-example-image')
    const effective = createSettingsForApiProfile(config, reused)
    expect(getActiveApiProfile(effective)).toMatchObject({ id: 'mixed', model: 'gemini-example-image', codexCli: false })
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '4K' }, effective)).toMatchObject({ aspect_ratio: '16:9', resolution: '4K' })
    expect(config.activeProfileId).toBe('original')
    expect(config.profiles[1]).toMatchObject({ selectedModel: 'gpt-image-2.6', codexCli: true })
  })

  it.each([false, true])('混合模型的透明背景能力互不影响，GPT 映射位于覆盖项：%s', (override) => {
    const withBackground = { path: 'images/generations', body: { background: '$params.background' } }
    const withoutBackground = { path: 'images/generations', body: { prompt: '$prompt' } }
    const provider: CustomProviderDefinition = {
      id: 'custom-example', name: 'Example',
      submit: override ? withoutBackground : withBackground,
      modelOverrides: [{ models: override ? ['gpt-*'] : ['gemini-*', 'example-*'], submit: override ? withBackground : withoutBackground }],
    }
    const config = settings({ provider: provider.id, model: 'gpt-image-2.6, gemini-example-image, example-image', selectedModel: 'gemini-example-image', transparentBackgroundMethod: 'api' }, [provider])
    expect(customProviderSupportsNativeTransparentBackground(provider)).toBe(true)
    expect(customProviderSupportsNativeTransparentBackground(provider, 'gpt-image-2.6')).toBe(true)
    expect(customProviderSupportsNativeTransparentBackground(provider, 'example-image')).toBe(false)
    const restored = normalizeSettings(JSON.parse(JSON.stringify(config)))
    expect(restored.profiles[0].transparentBackgroundMethod).toBe('api')
    expect(getActiveApiProfile(restored).transparentBackgroundMethod).toBe('local')
    expect(resolveApiProfileModel(restored.profiles[0], undefined, provider).transparentBackgroundMethod).toBe('local')
    for (const [model, method] of [['gpt-image-2.6', 'api'], ['example-image', 'local']]) {
      const selected = normalizeSettings({ ...restored, profiles: [{ ...restored.profiles[0], selectedModel: model }] })
      expect(getActiveApiProfile(selected).transparentBackgroundMethod).toBe(method)
      expect(selected.profiles[0].transparentBackgroundMethod).toBe('api')
    }
  })

  it('Flash Lite 只提供 1K 和常规比例，Flash 保留 512 与扩展比例', () => {
    const lite = createDefaultOpenAIProfile({ provider: 'google', model: 'gemini-3.1-flash-lite-image' })
    const options = getImageModelOptions(lite)
    expect(options.resolutions).toEqual(['1K'])
    for (const ratio of ['1:4', '4:1', '1:8', '8:1']) expect(options.ratios).not.toContain(ratio)
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, aspect_ratio: '1:8', resolution: '512' }, settings(lite))).toMatchObject({ aspect_ratio: 'auto', resolution: '1K' })
    const flash = getImageModelOptions({ ...lite, model: 'gemini-3.1-flash-image' })
    expect(flash.resolutions).toContain('512')
    expect(flash.ratios).toContain('1:8')
  })

  it.each(['google/gemini-3.1-flash-image-2K', 'gemini-nano-banana-example', 'nano-banana-2-1'])('识别 Gemini 模型 %s', (model) => {
    expect(getImageModelFamily(createDefaultOpenAIProfile({ model }))).toBe('gemini')
  })

  it.each(['grok-imagine-image-2.0', 'xai/grok-2-image', 'grok-imagine-1.5-example', 'grok-imagine-image'])('识别 Grok 模型 %s', (model) => {
    expect(getImageModelFamily(createDefaultOpenAIProfile({ model }))).toBe('grok')
  })

  it('不把文本和视频模型识别成图片模型', () => {
    for (const model of ['gemini-3-pro', 'grok-4', 'grok-imagine-video', 'gpt-image-2.6']) {
      expect(getImageModelFamily(createDefaultOpenAIProfile({ model }))).toBeNull()
    }
  })

  it('混合模型配置按选中的 ID 切换，恢复后保留选择', () => {
    const config = settings({ model: 'gpt-image-2.6, gemini-3.1-flash-image, grok-imagine-image-2.0', selectedModel: 'gemini-3.1-flash-image' })
    const restored = normalizeSettings(JSON.parse(JSON.stringify(config)))
    expect(getImageModelFamily(getActiveApiProfile(restored))).toBe('gemini')
    const params = normalizeParamsForSettings({ ...DEFAULT_PARAMS, n: 4, quality: 'max', output_format: 'gif', aspect_ratio: '16:9', resolution: '4K' }, restored)
    expect(params).toMatchObject({ n: 4, quality: 'auto', output_format: 'png', aspect_ratio: '16:9', resolution: '4K' })
    const grok = settings({ model: 'grok-imagine-image-2.0' })
    expect(normalizeParamsForSettings(params, grok)).toMatchObject({ resolution: '1K', quality: 'auto' })
    const gpt = settings({ model: 'gpt-image-2.6' })
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max', n: 4 }, gpt)).toMatchObject({ quality: 'max', n: 4 })
  })

  it('草稿引用已删除的服务商时禁用代理并保留原服务商 ID', () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
    const draft = settings({})
    const profile = { ...draft.profiles[0], provider: 'custom-missing', model: '', apiProxy: true }
    draft.profiles = [profile]
    expect(isProfileApiProxyEligible(draft, profile)).toBe(false)
    expect(prepareSettingsForCommit(draft).profiles[0]).toMatchObject({
      provider: 'custom-missing', apiProxy: false,
    })
  })

  it('生成或恢复任务时拒绝未知服务商', async () => {
    const config = settings({})
    config.profiles[0].provider = 'custom-missing'
    const fetch = vi.spyOn(globalThis, 'fetch')
    await expect(callImageApi({ settings: config, prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })).rejects.toThrow('找不到服务商')
    await expect(pollProviderAsyncJob(config, config.profiles[0], { jobId: 'example' }, DEFAULT_PARAMS)).rejects.toThrow('找不到服务商')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each([
    ['google', 'api', true],
    ['xai', 'local', false],
  ] as const)('官方服务商 %s 可以切换、导出和恢复', (provider, transparentBackgroundMethod, streamImages) => {
    const profile = switchApiProfileProvider(createDefaultOpenAIProfile(), provider)
    const config = prepareSettingsForCommit(settings(profile))
    const restored = importCustomProviderSettingsFromJson(JSON.stringify({ profiles: config.profiles, customProviders: [] }))
    expect(restored.profiles[0]).toMatchObject({ provider, model: profile.model, baseUrl: profile.baseUrl, transparentBackgroundMethod, streamImages, apiMode: 'images' })
  })

  it.each([
    ['https://example.com/v1beta', 'https://example.com/v1beta'],
    ['https://example.com/v1beta/models', 'https://example.com/v1beta'],
    ['https://example.com/proxy', 'https://example.com/proxy/v1beta'],
    ['https://example.com/proxy/', 'https://example.com/proxy/'],
  ])('Google 地址按 v1beta 补齐前缀：%s', (baseUrl, expected) => {
    const config = prepareSettingsForCommit(settings({ provider: 'google', baseUrl, model: 'gemini-3.1-flash-image' }))
    expect(config.baseUrl).toBe(expected)
  })

  it.each(['gemini-example-image', 'grok-imagine-image-2.0'])('混合模型配置中的 %s 忽略 Codex CLI 开关，切回 GPT 时保留', (model) => {
    const config = settings({ model: `gpt-image-2.6, ${model}`, selectedModel: model, codexCli: true })
    expect(getActiveApiProfile(config).codexCli).toBe(false)
    expect(config.profiles[0].codexCli).toBe(true)
    const restored = normalizeSettings({ ...config, profiles: [{ ...config.profiles[0], selectedModel: 'gpt-image-2.6' }] })
    expect(getActiveApiProfile(restored).codexCli).toBe(true)
  })

  it.each(['openai', 'custom-example'])('%s 中的 Gemini、Grok 不受 Codex CLI 开关影响', async (provider) => {
    const customProvider: CustomProviderDefinition = {
      id: 'custom-example', name: 'Example',
      submit: { path: 'images/generations', body: { prompt: '$prompt', size: '$params.size', resolution: '$params.resolution', quality: '$params.quality', n: '$params.n' } },
    }
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ data: [{ b64_json: 'aW1hZ2U=' }] }))
    for (const model of ['gemini-example-image', 'grok-imagine-image-2.0']) {
      for (const codexCli of [false, true]) {
        await callImageApi({ settings: settings({ provider, model, codexCli }, [customProvider]), prompt: '猫', params: { ...DEFAULT_PARAMS, n: 3, size: '1536x1024', aspect_ratio: '3:2', resolution: '2K', quality: 'medium' }, inputImageDataUrls: [] })
      }
    }
    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(bodies[0]).toEqual(bodies[1])
    expect(bodies[2]).toEqual(bodies[3])
    expect(bodies[1]).toMatchObject({ prompt: '猫', ...(provider === 'openai' ? { image_size: '2K' } : { resolution: '2K' }), n: 3 })
    expect(bodies[3]).toMatchObject({ prompt: '猫', quality: 'medium', n: 3 })
  })
})

describe('New API 混合模型配置', () => {
  const model = 'gpt-image-2.6-sunburst, gemini-3.1-flash-image, grok-imagine-image, seedream-5.5'
  const profile = { provider: 'new-api', model, baseUrl: 'https://example.com/gateway/v1/', responseFormatB64Json: true }

  it.each([true, false])('Gemini 使用原生搜索、尺寸、参考图和并发，附加提示词 %s', async (imagePromptHints) => {
    const config = { ...settings({ ...profile, apiMode: 'responses', selectedModel: 'gemini-3.1-flash-image' }), imagePromptHints }
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ candidates: [
      { content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'QQ==' } }] } },
    ] }))
    const params = { ...DEFAULT_PARAMS, n: 2, resolution: '512', aspect_ratio: '16:9', thinking_level: 'high' as const, google_search: true, image_search: true }
    const request = { settings: config, prompt: '画猫', params, inputImageDataUrls: Array(14).fill(PNG) }
    const result = await callImageApi(request)
    expect(result.images).toHaveLength(2)
    expect(fetch).toHaveBeenCalledTimes(2)
    for (const [url, init] of fetch.mock.calls) {
      expect(url).toBe('https://example.com/gateway/v1beta/models/gemini-3.1-flash-image:streamGenerateContent?alt=sse')
      expect(init?.headers).toMatchObject({ 'x-goog-api-key': 'test-key' })
      const body = JSON.parse(String(init?.body))
      const text = imagePromptHints ? '生成图像：\n画猫\n请使用 google:search 搜索相关信息。\n请使用 google:image_search 搜索图片，作为生成图像的参考。' : '画猫'
      expect(body.contents[0].parts[0]).toEqual({ text })
      expect(body.contents[0].parts.slice(1)).toEqual(Array(14).fill({ inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }))
      expect(body.generationConfig).toEqual({ imageConfig: { imageSize: '512', aspectRatio: '16:9' }, responseModalities: ['IMAGE'], thinkingConfig: { thinkingLevel: 'HIGH', includeThoughts: true } })
      expect(body.tools).toEqual([{ googleSearch: { searchTypes: { webSearch: {}, imageSearch: {} } } }])
      expect(body).not.toHaveProperty('response_format')
    }
    await expect(callImageApi({ ...request, inputImageDataUrls: Array(15).fill(PNG) })).rejects.toThrow('14 张')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each(['images', 'responses'] as const)('Grok 直接生图在 %s 配置中使用 Images', async (apiMode) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ data: [{ b64_json: '/9j/QQ==' }] }))
    const config = settings({ ...profile, apiMode, selectedModel: 'grok-imagine-image' })
    await callImageApi({ settings: config, params: DEFAULT_PARAMS, prompt: '画猫', inputImageDataUrls: [] })
    expect(fetch.mock.calls[0][0]).toBe('https://example.com/gateway/v1/images/generations')
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body))
    expect(body).toMatchObject({ model: 'grok-imagine-image', response_format: 'b64_json' })
    expect(body).not.toHaveProperty('quality')
  })

  it('GPT Image 按接口使用图像模型或文本模型及其图像工具', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: [{ b64_json: 'QQ==' }] }))
      .mockResolvedValueOnce(json({ output: [{ type: 'image_generation_call', result: 'QQ==' }] }))
    const params = { ...DEFAULT_PARAMS, quality: 'max' as const, complexity: 'high' as const, background: 'transparent' as const }
    await callImageApi({ settings: settings(profile), params, prompt: '画猫', inputImageDataUrls: [] })
    const text = settings({ ...profile, model: 'text-example, grok-imagine-image', apiMode: 'responses', imageGenerationModel: 'gpt-image-2.6-flare', reasoningEffort: 'high', streamImages: false })
    await callImageApi({ settings: text, params, prompt: '画猫', inputImageDataUrls: [] })
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['https://example.com/gateway/v1/images/generations', 'https://example.com/gateway/v1/responses'])
    const [image, response] = fetch.mock.calls.map(([, init]) => JSON.parse(String(init?.body)))
    expect(image).toMatchObject({ model: 'gpt-image-2.6-sunburst', quality: 'max', complexity: 'high', background: 'transparent', response_format: 'b64_json' })
    expect(response).toMatchObject({ model: 'text-example', reasoning: { effort: 'high' }, tools: [{ type: 'image_generation', model: 'gpt-image-2.6-flare', quality: 'max', complexity: 'high', background: 'transparent' }] })
  })
})

describe('Google 单次生成', () => {
  const inlineData = { mimeType: 'image/png', data: 'aW1hZ2U=' }
  const finalImage = { candidates: [{ content: { parts: [{ inlineData }] }, finishReason: 'STOP' }] }

  function streamImages(chunks: unknown[], onResultReceived: () => void, signal?: AbortSignal) {
    const body = new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(chunk)}\n\n`))
      },
      pull(controller) {
        controller.error(new TypeError('连接中断'))
      },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }))
    return callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: true }),
      prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [], onResultReceived, signal,
    })
  }

  it('收到最终图片和 STOP 后断流保留图片，只通知一次', async () => {
    const received = vi.fn()
    const result = await streamImages([finalImage, { usageMetadata: {} }], received)
    expect(result.images).toEqual([PNG])
    expect(received).toHaveBeenCalledOnce()
  })

  it('最终图片与 STOP 分开发送时也能确认完成', async () => {
    const received = vi.fn()
    const result = await streamImages([
      { candidates: [{ content: { parts: [{ inlineData }] } }] },
      { candidates: [{ finish_reason: 'STOP' }] },
    ], received)
    expect(result.images).toEqual([PNG])
    expect(received).toHaveBeenCalledOnce()
  })

  it.each([
    { thought: true, finishReason: 'STOP' },
    { thought: false, finishReason: undefined },
  ])('仅有草图或未确认完成时断流仍失败，%j', async ({ thought, finishReason }) => {
    const received = vi.fn()
    await expect(streamImages([{ candidates: [{ content: { parts: [{ inlineData, thought }] }, finishReason }] }], received))
      .rejects.toThrow('连接中断')
    expect(received).not.toHaveBeenCalled()
  })

  it('收到服务端错误时报告错误，不通知完成', async () => {
    const received = vi.fn()
    await expect(streamImages([{ error: { message: '服务异常' } }], received)).rejects.toThrow('服务异常')
    expect(received).not.toHaveBeenCalled()
  })

  it('收到最终图后主动取消仍终止请求', async () => {
    const controller = new AbortController()
    await expect(streamImages([finalImage], () => controller.abort(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('发送单轮图文、比例和分辨率，使用实际 MIME 并排除思考图片', async () => {
    const received = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ candidates: [{ content: { parts: [
      { thought: true, inlineData: { mimeType: 'image/png', data: 'draft' } },
      { text: '完成' },
      { inlineData: { mimeType: 'image/jpeg', data: 'aW1hZ2U=' } },
    ] } }] }))
    const result = await callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-3.1-flash-image', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }),
      prompt: '修改背景', params: { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '2K' }, inputImageDataUrls: [PNG],
      onResultReceived: received,
    })
    expect(received).toHaveBeenCalledOnce()
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-image:generateContent')
    expect(init?.headers).toEqual({ 'Content-Type': 'application/json', 'x-goog-api-key': 'test-key' })
    expect(JSON.parse(String(init?.body))).toEqual({
      contents: [{ role: 'user', parts: [{ text: '生成图像：\n修改背景' }, { inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] }],
      generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9', imageSize: '2K' } },
    })
    expect(result.images).toEqual(['data:image/jpeg;base64,aW1hZ2U='])
  })

  it('拒绝过旧的 Gemini 2.5 图像模型', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    await expect(callImageApi({ settings: settings({ provider: 'google', model: 'gemini-2.5-flash-image' }), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })).rejects.toThrow('仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('Nano Banana 3 支持原生透明背景、硬遮罩编辑、原生分层 SVG 与流式思考草图预览', async () => {
    const binaryMask = 'data:image/png;base64,YmluYXJ5bWFzaw=='
    const maskSpy = vi.spyOn(canvasImage, 'alphaMaskToBinaryPngDataUrl').mockResolvedValue(binaryMask)
    const sseChunks = [
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ thought: true, inlineData: { mimeType: 'image/png', data: 'ZHJhZnQx' } }] } }] })}\n\n`,
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmluYWw=' } }] }, groundingMetadata: { groundingChunks: [{ web: { uri: 'https://example.com', title: 'Example' } }] } }] })}\n\n`,
    ]
    const sseResponse = new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        for (const chunk of sseChunks) controller.enqueue(encoder.encode(chunk))
        controller.close()
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    const svgResponse = json({
      candidates: [{ content: { parts: [
        { inlineData: { mimeType: 'image/png', data: 'cHJldmlldw==' } },
        { inlineData: { mimeType: 'image/svg+xml', data: 'PHN2Zz48L3N2Zz4=' } },
      ] } }],
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(sseResponse)
      .mockResolvedValueOnce(svgResponse)

    const partials: Array<{ image: string; partialImageIndex?: number; requestIndex?: number }> = []
    const streamResult = await callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: true, transparentBackgroundMethod: 'api', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }),
      prompt: '局部重绘',
      params: { ...DEFAULT_PARAMS, background: 'transparent', resolution: '8K', aspect_ratio: '16:9' },
      inputImageDataUrls: [PNG, 'data:image/jpeg;base64,/9j/cmVmMg=='],
      maskDataUrl: 'data:image/png;base64,YWxwaGFtYXNr',
      onPartialImage: (partial) => partials.push(partial),
    })

    expect(maskSpy).toHaveBeenCalledWith('data:image/png;base64,YWxwaGFtYXNr')
    expect(fetchMock.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:streamGenerateContent?alt=sse')
    const streamBody = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    expect(streamBody.generationConfig).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { aspectRatio: '16:9', imageSize: '8K', background: 'TRANSPARENT' },
      thinkingConfig: { includeThoughts: true },
    })
    expect(streamBody.contents[0].parts).toEqual([
      { text: '生成图像：\n局部重绘' },
      { inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' }, imageMetadata: { referenceType: 'BASE_IMAGE' } },
      { inlineData: { mimeType: 'image/png', data: 'YmluYXJ5bWFzaw==' }, imageMetadata: { referenceType: 'MASK' } },
      { inlineData: { mimeType: 'image/jpeg', data: '/9j/cmVmMg==' } },
    ])
    expect(partials).toEqual([{ image: 'data:image/png;base64,ZHJhZnQx', partialImageIndex: 0, requestIndex: 0 }])
    expect(streamResult.images).toEqual(['data:image/png;base64,ZmluYWw='])
    expect(streamResult.searchGrounding).toEqual([{ sources: [{ uri: 'https://example.com', title: 'Example' }] }])

    const svgResult = await callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: true, transparentBackgroundMethod: 'api', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' }),
      prompt: '图标',
      params: { ...DEFAULT_PARAMS, output_format: 'svg', background: 'transparent', google_search: true, image_search: true },
      inputImageDataUrls: [],
    })
    expect(fetchMock.mock.calls[1][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-nano-banana-3:generateContent')
    const svgBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body))
    expect(svgBody.tools).toBeUndefined()
    expect(svgBody.generationConfig).toEqual({
      responseModalities: ['IMAGE'],
      imageConfig: { imageSize: '1K', task: 'SVG_LAYERING' },
    })
    expect(svgResult.images).toEqual(['data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='])
    expect(svgResult.actualParamsList?.[0]).toMatchObject({ output_format: 'svg' })
  })

  it('Nano Banana 3 并发多图使用硬遮罩时只转换一次二值遮罩', async () => {
    const maskSpy = vi.spyOn(canvasImage, 'alphaMaskToBinaryPngDataUrl').mockResolvedValue('data:image/png;base64,YmluYXJ5')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmluYWw=' } }] } }],
    }))
    const result = await callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: false }),
      prompt: '重绘',
      params: { ...DEFAULT_PARAMS, n: 2 },
      inputImageDataUrls: [PNG],
      maskDataUrl: 'data:image/png;base64,YWxwaGE=',
    })
    expect(maskSpy).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.images).toHaveLength(2)
  })

  it('没有图片时保留拦截原因和原始响应', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ promptFeedback: { blockReason: 'SAFETY' } }))
    await expect(callImageApi({ settings: settings({ provider: 'google', model: 'gemini-nano-banana-3' }), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })).rejects.toMatchObject({ message: '接口未返回图片：SAFETY', rawResponsePayload: expect.stringContaining('SAFETY') })
  })

  it('多张拆分独立请求，保留全部返回图片和部分失败信息', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ candidates: [{ content: { parts: [
        { inlineData: { mimeType: 'image/png', data: 'first' } },
        { inlineData: { mimeType: 'image/png', data: 'second' } },
      ] } }] }))
      .mockResolvedValueOnce(json({ error: { message: 'example failure' } }, 400))
      .mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'third' } }] } }] }))
    const result = await callImageApi({ settings: settings({ provider: 'google', model: 'gemini-example-image' }), prompt: '猫', params: { ...DEFAULT_PARAMS, n: 3 }, inputImageDataUrls: [] })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(String(init?.body))
      expect(body.contents).toEqual([{ role: 'user', parts: [{ text: '生成图像：\n猫' }] }])
      expect(body).not.toHaveProperty('n')
      expect(body.generationConfig).not.toHaveProperty('candidateCount')
    }
    expect(result.images).toEqual(['first', 'second', 'third'].map((data) => `data:image/png;base64,${data}`))
    expect(result.actualParamsList).toHaveLength(3)
    expect(result.failedRequests).toEqual([{ requestIndex: 1, error: 'example failure' }])
  })
})

describe('OpenAI Images 模型适配', () => {
  const JPEG = 'data:image/jpeg;base64,/9j/aW1hZ2U='

  it('Gemini 文生图使用 generations JSON，并按需发送比例、尺寸、数量与返回格式', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => json({ data: [{ b64_json: 'aW1hZ2U=' }] }))
    await callImageApi({
      settings: settings({ model: 'gemini-nano-banana-example', streamImages: true, responseFormatB64Json: true }),
      prompt: '猫', params: { ...DEFAULT_PARAMS, n: 3, quality: 'max', aspect_ratio: '3:2', resolution: '4K' }, inputImageDataUrls: [],
    })
    await callImageApi({
      settings: settings({ model: 'gemini-nano-banana-example' }),
      prompt: '猫', params: { ...DEFAULT_PARAMS, n: 1, aspect_ratio: 'auto', resolution: '1K' }, inputImageDataUrls: [],
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.com/v1/images/generations')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({
      model: 'gemini-nano-banana-example', prompt: '猫', n: 3, aspect_ratio: '3:2', image_size: '4K', response_format: 'b64_json',
    })
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({
      model: 'gemini-nano-banana-example', prompt: '猫', image_size: '1K',
    })
  })

  it('Gemini 参考图编辑使用 edits multipart，单图用 image，多图用 image[]', async () => {
    const originalFetch = globalThis.fetch
    const apiCalls: Array<[unknown, RequestInit | undefined]> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (typeof input === 'string' && input.startsWith('data:')) return originalFetch(input)
      apiCalls.push([input, init])
      return json({ data: [{ b64_json: 'aW1hZ2U=' }] })
    })

    await callImageApi({
      settings: settings({ model: 'gemini-nano-banana-example', streamImages: true, responseFormatB64Json: true }),
      prompt: '猫', params: { ...DEFAULT_PARAMS, n: 2, quality: 'max', aspect_ratio: '3:2', resolution: '4K' }, inputImageDataUrls: [PNG],
    })
    await callImageApi({
      settings: settings({ model: 'gemini-nano-banana-example' }),
      prompt: '合并', params: { ...DEFAULT_PARAMS, n: 1, aspect_ratio: 'auto', resolution: '2K' }, inputImageDataUrls: [PNG, JPEG],
    })

    expect(apiCalls).toHaveLength(2)
    const [singleUrl, singleInit] = apiCalls[0]
    expect(singleUrl).toBe('https://example.com/v1/images/edits')
    expect(singleInit?.headers).toEqual({ Authorization: 'Bearer test-key' })
    const singleBody = singleInit?.body as FormData
    expect(singleBody).toBeInstanceOf(FormData)
    expect(singleBody.get('model')).toBe('gemini-nano-banana-example')
    expect(singleBody.get('prompt')).toBe('猫')
    expect(singleBody.get('n')).toBe('2')
    expect(singleBody.get('aspect_ratio')).toBe('3:2')
    expect(singleBody.get('image_size')).toBe('4K')
    expect(singleBody.get('response_format')).toBe('b64_json')
    expect(singleBody.get('quality')).toBeNull()
    expect(singleBody.get('size')).toBeNull()
    expect(singleBody.get('image_urls')).toBeNull()
    const singleFiles = singleBody.getAll('image') as File[]
    expect(singleFiles).toHaveLength(1)
    expect(singleFiles[0]).toBeInstanceOf(File)
    expect(singleFiles[0].name).toBe('input-1.png')
    expect(singleFiles[0].type).toBe('image/png')
    expect(singleBody.getAll('image[]')).toHaveLength(0)

    const [multiUrl, multiInit] = apiCalls[1]
    expect(multiUrl).toBe('https://example.com/v1/images/edits')
    const multiBody = multiInit?.body as FormData
    expect(multiBody).toBeInstanceOf(FormData)
    expect(multiBody.get('n')).toBeNull()
    expect(multiBody.get('aspect_ratio')).toBeNull()
    expect(multiBody.get('image_size')).toBe('2K')
    expect(multiBody.get('response_format')).toBeNull()
    expect(multiBody.getAll('image')).toHaveLength(0)
    const multiFiles = multiBody.getAll('image[]') as File[]
    expect(multiFiles.map((file) => [file.name, file.type])).toEqual([
      ['input-1.png', 'image/png'],
      ['input-2.jpeg', 'image/jpeg'],
    ])
  })

  it.each(['openai', 'xai', 'new-api'])('Grok 在 %s 入口使用 JSON 编辑及原生参数', async (provider) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ data: [{ b64_json: '/9j/aW1hZ2U=' }, { b64_json: '/9j/second' }] }))
    const config = settings({ provider, model: 'grok-imagine-image-2.0', responseFormatB64Json: true })
    const profile = getActiveApiProfile(config)
    const params = { ...DEFAULT_PARAMS, n: 2, aspect_ratio: '16:9', resolution: '2K', quality: 'medium' as const }
    const prepared = resolveImageSpec(config, profile, params, { inputImageCount: 2 })
    expect(prepared.params.output_format).toBe('jpeg')
    expect(prepared.controls.output_format.disabledReason).toBe('输出格式由接口决定')
    const transparent = resolveImageSpec(config, profile, { ...params, transparent_output: true })
    expect(transparent.params).toMatchObject({ output_format: 'png', transparent_output: true })
    const result = await callImageApi({ settings: config, prepared, prompt: '合并', params, inputImageDataUrls: [PNG, PNG] })
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.com/v1/images/edits')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ model: 'grok-imagine-image-2.0', prompt: '合并', n: 2, aspect_ratio: '16:9', resolution: '2k', quality: 'medium', images: [{ type: 'image_url', url: PNG }, { type: 'image_url', url: PNG }], response_format: 'b64_json' })
    expect(result.images).toHaveLength(2)
    expect(result.images[0]).toMatch(/^data:image\/jpeg/)
  })

  it.each([
    { model: 'grok-imagine-v2.0', inputs: [], fields: { aspect_ratio: '16:9', quality: 'medium' } },
    { model: 'grok-imagine-image', inputs: [PNG], fields: { image: { type: 'image_url', url: PNG } } },
    { model: 'grok-imagine-image-2.0', inputs: [PNG, PNG], fields: { quality: 'medium', images: [{ type: 'image_url', url: PNG }, { type: 'image_url', url: PNG }] } },
  ])('sub2api 使用 Grok JSON 提交并轮询 $model', async ({ model, inputs, fields }) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ task_id: 'example-task' }, 202))
      .mockResolvedValueOnce(json({ status: 'completed', result: { data: [{ b64_json: 'aW1hZ2U=' }] } }))
    const config = settings({ provider: 'sb2api-async', model })
    const params = { ...DEFAULT_PARAMS, aspect_ratio: inputs.length ? 'auto' : '16:9', resolution: '2K', quality: 'medium' as const, transparent_output: true }
    const result = await callImageApi({ settings: config, prompt: '猫', params, inputImageDataUrls: inputs })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`https://example.com/v1/images/${inputs.length ? 'edits' : 'generations'}/async`)
    expect(init).toMatchObject({ method: 'POST', headers: { 'Content-Type': 'application/json' } })
    expect(JSON.parse(String(init?.body))).toEqual({ model, prompt: '猫', n: 1, resolution: '2k', ...fields })
    expect(fetchMock.mock.calls[1]).toMatchObject(['https://example.com/v1/images/tasks/example-task', { method: 'GET' }])
    expect(result.images).toEqual(['data:image/jpeg;base64,aW1hZ2U='])
  })

  it('sub2api 恢复 Grok 透明背景任务时按 JPEG 读取原图', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ status: 'completed', result: { data: [{ b64_json: 'aW1hZ2U=' }] } }))
    const config = settings({ provider: 'sb2api-async', model: 'xai/grok-imagine-image-2.0' })
    const result = await pollProviderAsyncJob(config, getActiveApiProfile(config), { jobId: 'example-task' }, { ...DEFAULT_PARAMS, transparent_output: true })
    expect(result.images).toEqual(['data:image/jpeg;base64,aW1hZ2U='])
  })

  it('旧 Grok 模型不发送 quality，单张参考图使用 image 字段', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ data: [{ b64_json: 'aW1hZ2U=' }] }))
    await callImageApi({ settings: settings({ model: 'grok-imagine-image' }), prompt: '猫', params: { ...DEFAULT_PARAMS, quality: 'high' }, inputImageDataUrls: [PNG] })
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    expect(body).not.toHaveProperty('quality')
    expect(body.image).toEqual({ type: 'image_url', url: PNG })
  })

  it.each([
    ['google', 'gemini-3.1-flash-image'],
    ['xai', 'grok-imagine-image-2.0'],
    ['openai', 'gemini-3.1-flash-image'],
  ])('%s 拒绝不支持的遮罩编辑', async (provider, model) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    await expect(callImageApi({ settings: settings({ provider, model }), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [PNG], maskDataUrl: PNG })).rejects.toThrow('不支持遮罩编辑')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('异步任务和自定义多模型映射', () => {
  it('多张异步生成保留 n，并取回同一任务的全部图片', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: [{ task_id: 'example-task' }] }))
      .mockResolvedValueOnce(json({ data: { status: 'completed', result: { images: [{ url: [PNG, 'data:image/png;base64,second'] }] } } }))
    const result = await callImageApi({ settings: settings({ model: 'gemini-example-image', streamImages: true }), prompt: '猫', params: { ...DEFAULT_PARAMS, n: 2 }, inputImageDataUrls: [] })
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).n).toBe(2)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(result.images).toEqual([PNG, 'data:image/png;base64,second'])
  })

  it('兼容接口的提交、轮询和恢复使用相同代理', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: [{ task_id: 'example-task' }] }))
      .mockImplementation(async () => json({ data: { status: 'completed', result: { images: [{ url: PNG }] } } }))
    const config = settings({ model: 'gemini-example-image', apiProxy: true })
    await callImageApi({ settings: config, prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })
    await pollProviderAsyncJob(config, getActiveApiProfile(config), { jobId: 'example-task' }, DEFAULT_PARAMS)
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api-proxy/images/generations', '/api-proxy/tasks/example-task', '/api-proxy/tasks/example-task'])
  })

  it('xAI 官方入口不使用锁定的 OpenAI 代理', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(json({ data: [{ b64_json: 'aW1hZ2U=' }] }))
    await callImageApi({ settings: settings({ provider: 'xai', model: 'grok-imagine-image-2.0' }), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })
    expect(fetchMock.mock.calls[0][0]).toBe('https://example.com/v1/images/generations')
  })

  it('接受任务对象形式的 ID 和字符串结果链接', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: { object: 'generation.task', id: 'example-task', status: 'pending' } }, 202))
      .mockResolvedValueOnce(json({ data: { status: 'completed', result: { images: [{ url: PNG }] } } }))
    await callImageApi({ settings: settings({ model: 'grok-imagine-image-2.0' }), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })
    expect(fetchMock.mock.calls[1][0]).toBe('https://example.com/v1/tasks/example-task')
  })

  it('轮询遇到临时错误和处理中状态时继续查询，不重复提交', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: [{ task_id: 'example-task' }] }))
      .mockResolvedValueOnce(json({}, 503))
      .mockResolvedValueOnce(json({ data: { status: 'processing' } }))
      .mockResolvedValueOnce(json({ data: { status: 'completed', result: { images: [{ url: [PNG] }] } } }))
    const result = callImageApi({ settings: settings({ model: 'gemini-example-image', timeout: 1 }), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })
    await vi.advanceTimersByTimeAsync(9000)
    expect((await result).images).toEqual([PNG])
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('自定义服务商为 Gemini 传入比例和分辨率，为 Grok 使用另一套映射', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: { taskId: 'example-task' } }))
      .mockResolvedValueOnce(json({ data: { state: 'success', resultJson: JSON.stringify({ resultUrls: [PNG] }) } }))
    await callImageApi({ settings: settings(EXAMPLE_CONFIG.profiles[0], EXAMPLE_CONFIG.customProviders), prompt: '猫', params: { ...DEFAULT_PARAMS, aspect_ratio: '3:2', resolution: '4K' }, inputImageDataUrls: [PNG], inputImageUrls: ['https://images.example.com/input.png'] })
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ request_type: 'async', input: { mode: 'image-to-image', prompt: '猫', aspect_ratio: '3:2', resolution: '4k', image_urls: ['https://images.example.com/input.png'] } })
  })

  it.each([
    ['openai', 'gemini-nano-banana-example', 'v1'],
    ['bytedance', 'doubao-seedream-5-5-261028', 'v3'],
  ])('%s 提交、轮询和恢复使用同一 API 版本', async (provider, model, version) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: [{ task_id: 'task/1', status: 'submitted' }] }))
      .mockResolvedValueOnce(json({ data: { status: 'completed', result: { images: [{ url: [PNG] }] } } }))
    const enqueued = vi.fn()
    const config = settings({ provider, model, baseUrl: 'https://example.com' })
    const result = await callImageApi({ settings: config, prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [], onCustomTaskEnqueued: enqueued })
    expect(enqueued).toHaveBeenCalledWith({ taskId: 'task/1' })
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `https://example.com/${version}/images/generations`,
      `https://example.com/${version}/tasks/task%2F1`,
    ])
    expect(result.images).toEqual([PNG])
    fetchMock.mockClear().mockResolvedValue(json({ data: { status: 'completed', result: { images: [{ url: [PNG] }] } } }))
    await pollProviderAsyncJob(config, getActiveApiProfile(config), { jobId: 'task/1' }, DEFAULT_PARAMS)
    expect(fetchMock).toHaveBeenCalledOnce()
    expect(fetchMock.mock.calls[0][0]).toBe(`https://example.com/${version}/tasks/task%2F1`)
    expect(fetchMock.mock.calls[0][1]?.method).toBe('GET')
  })

  it('自定义服务商按模型替换路径，解析 JSON 字符串结果，并保留导入后的映射', async () => {
    const imported = importCustomProviderSettingsFromJson(JSON.stringify(EXAMPLE_CONFIG))
    const provider = imported.customProviders[0]
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: { taskId: 'task&1' } }))
      .mockResolvedValueOnce(json({ data: { state: 'success', resultJson: JSON.stringify({ resultUrls: [PNG] }) } }))
    const result = await callImageApi({ settings: settings({ ...imported.profiles[0], selectedModel: 'grok-imagine-image-2.0' }, [provider]), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/api/v1/generateTask/grok-imagine-image-2.0')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ request_type: 'async', input: { mode: 'text-to-image', prompt: '猫', aspect_ratio: 'auto' } })
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.example.com/api/v1/statusTask/grok-imagine-image-2.0?taskId=task%261')
    expect(result.images).toEqual([PNG])
  })

  it('仅接受链接的自定义服务商不静默丢弃本地参考图', async () => {
    const preset = EXAMPLE_CONFIG
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    await expect(callImageApi({ settings: settings(preset.profiles[0], preset.customProviders), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [PNG], inputImageUrls: [null] })).rejects.toThrow('只接受链接参考图')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('异步失败保留服务商原因', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ data: [{ task_id: 'failed-task' }] }))
      .mockResolvedValueOnce(json({ data: { status: 'failed', error: { message: '额度不足' } } }))
    await expect(callImageApi({ settings: settings({ model: 'gemini-nano-banana-example' }), prompt: '猫', params: DEFAULT_PARAMS, inputImageDataUrls: [] })).rejects.toThrow('额度不足')
  })

  it('Google 流式响应不被早期 FINISH_REASON_UNSPECIFIED 锁死，且非流式未出图会剥离思考图 Base64', async () => {
    const sse = new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          candidates: [{ finishReason: 'FINISH_REASON_UNSPECIFIED', content: { parts: [{ thought: true, inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] } }],
        })}\n\n`))
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          candidates: [{ finish_reason: 'IMAGE_SAFETY' }],
        })}\n\n`))
        controller.close()
      },
    })
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(json({
        prompt_feedback: { block_reason: 'SAFETY' },
        candidates: [{
          finish_reason: 'SAFETY',
          content: { parts: [{ thought: true, inline_data: { mime_type: 'image/png', data: 'VERY_LARGE_BASE64_PAYLOAD' } }] },
        }],
      }))

    await expect(callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: true }),
      prompt: '猫',
      params: DEFAULT_PARAMS,
      inputImageDataUrls: [],
    })).rejects.toThrow('接口未返回图片：IMAGE_SAFETY')

    let caught: (Error & { rawResponsePayload?: string }) | undefined
    try {
      await callImageApi({
        settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: false }),
        prompt: '猫',
        params: DEFAULT_PARAMS,
        inputImageDataUrls: [],
      })
    } catch (err) {
      caught = err as Error & { rawResponsePayload?: string }
    }
    expect(caught?.message).toBe('接口未返回图片：SAFETY')
    expect(caught?.rawResponsePayload).not.toContain('VERY_LARGE_BASE64_PAYLOAD')
    expect(caught?.rawResponsePayload).toContain('"omitted": true')
  })

  it('Google 流式生图合并去重多 chunk 的 groundingMetadata 并兼容 status 错误事件', async () => {
    const makeSse = (chunks: unknown[]) => new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
        }
        controller.close()
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })

    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(makeSse([
        {
          candidates: [{
            groundingMetadata: {
              searchEntryPoint: { renderedContent: '<div>suggestion</div>' },
              groundingChunks: [{ web: { uri: 'https://a.example.com', title: 'A' } }],
            },
            content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'aW1hZ2U=' } }] },
          }],
        },
        {
          candidates: [{
            finishReason: 'STOP',
            groundingMetadata: {
              searchEntryPoint: { renderedContent: '<div>suggestion</div>' },
              groundingChunks: [
                { web: { uri: 'https://a.example.com', title: 'A' } },
                { web: { uri: 'https://b.example.com', title: 'B' } },
              ],
            },
          }],
        },
      ]))
      .mockResolvedValueOnce(makeSse([{ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: '' } }]))

    const ok = await callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: true }),
      prompt: '猫',
      params: { ...DEFAULT_PARAMS, google_search: true },
      inputImageDataUrls: [],
    })
    expect(ok.searchGrounding).toHaveLength(1)
    expect(ok.searchGrounding?.[0].sources.map((s) => s.uri)).toEqual([
      'https://a.example.com',
      'https://b.example.com',
    ])

    await expect(callImageApi({
      settings: settings({ provider: 'google', model: 'gemini-nano-banana-3', streamImages: true }),
      prompt: '猫',
      params: DEFAULT_PARAMS,
      inputImageDataUrls: [],
    })).rejects.toThrow('RESOURCE_EXHAUSTED')
  })
})
