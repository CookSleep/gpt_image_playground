import { createFalClient } from '@fal-ai/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultFalProfile, DEFAULT_FAL_BASE_URL } from '../providers/profileConfig'
import { DEFAULT_SETTINGS } from '../store/settingsSchema'
import { callFalAiImageApi, getFalQueuedImageResult } from '../providers/fal'
import * as canvasImage from './canvasImage'
import { apiFetch } from './platform'

const falMock = vi.hoisted(() => ({
  subscribe: vi.fn(),
  queue: { subscribeToStatus: vi.fn(), result: vi.fn() },
}))
vi.mock('@fal-ai/client', () => ({ createFalClient: vi.fn(() => falMock) }))

describe('callFalAiImageApi', () => {
  it.each([
    ['1281×721', [], { width: 1280, height: 720 }],
    ['auto', [], { width: 1360, height: 1024 }],
    ['auto', ['data:image/png;base64,YQ=='], 'auto'],
  ] as const)('普通模型将有效尺寸 %s 传给 SDK', async (size, inputs, expected) => {
    falMock.subscribe.mockResolvedValue({ requestId: 'example', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    const profile = createDefaultFalProfile({ model: 'example/image', apiKey: 'example' })
    await callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'example', params: { ...DEFAULT_PARAMS, size }, inputImageDataUrls: [...inputs] }, profile)
    expect(falMock.subscribe.mock.calls[0][1].input.image_size).toEqual(expected)
  })

  it('Grok 2.0 接受 5 张参考图，6 张在请求前被拒绝', async () => {
    falMock.subscribe.mockResolvedValue({ requestId: 'req-1', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    const profile = createDefaultFalProfile({ model: 'xai/grok-imagine-image/v2.0' })
    const opts = { settings: DEFAULT_SETTINGS, prompt: '测试', params: DEFAULT_PARAMS, inputImageDataUrls: Array(5).fill('data:image/png;base64,aW1hZ2U=') }
    await callFalAiImageApi(opts, profile)
    expect(falMock.subscribe.mock.calls[0][1].input.image_urls).toHaveLength(5)
    falMock.subscribe.mockClear()
    await expect(callFalAiImageApi({ ...opts, inputImageDataUrls: [...opts.inputImageDataUrls, opts.inputImageDataUrls[0]] }, profile)).rejects.toThrow('最多支持 5 张')
    expect(falMock.subscribe).not.toHaveBeenCalled()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.clearAllMocks()
  })

  it('并发生成与恢复任务的提交、轮询和结果请求各自使用所属配置的密钥', async ({ onTestFinished }) => {
    const sdk = await vi.importActual<typeof import('@fal-ai/client')>('@fal-ai/client')
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      if (init?.body) return Response.json({ request_id: JSON.parse(String(init.body)).prompt })
      if (new URL(String(url)).pathname.endsWith('/status')) return Response.json({ status: 'COMPLETED' })
      return Response.json({ images: [{ b64_json: 'aW1hZ2U=' }] })
    })
    onTestFinished(() => fetch.mockRestore())
    const a = createDefaultFalProfile({ model: 'example/image', apiKey: 'example-a' })
    const b = createDefaultFalProfile({ ...a, apiKey: 'example-b' })
    const opts = { settings: DEFAULT_SETTINGS, params: DEFAULT_PARAMS, inputImageDataUrls: [] }
    await vi.mocked(createFalClient).withImplementation(sdk.createFalClient, async () => {
      await Promise.all([
        callFalAiImageApi({ ...opts, prompt: 'first' }, a),
        getFalQueuedImageResult(a, a.model, 'saved', DEFAULT_PARAMS),
        callFalAiImageApi({ ...opts, prompt: 'second' }, b),
      ])
    })
    const calls = fetch.mock.calls.map(([url, init]) => [
      init?.body ? `submit/${JSON.parse(String(init.body)).prompt}` : new URL(String(url)).pathname.split('/requests/')[1],
      new Headers(init?.headers).get('authorization'),
    ])
    expect(calls.sort()).toEqual([
      ['submit/first', 'Key example-a'], ['first/status', 'Key example-a'], ['first', 'Key example-a'],
      ['saved/status', 'Key example-a'], ['saved', 'Key example-a'],
      ['submit/second', 'Key example-b'], ['second/status', 'Key example-b'], ['second', 'Key example-b'],
    ].sort())
  })

  it.each([false, true])('preserves and sanitizes search sources, queue recovery=%s', async (recovery) => {
    const payload = { requestId: 'req-1', data: {
      images: [{ b64_json: 'aW1hZ2U=' }],
      grounding_metadata: [null, {}, {
        searchEntryPoint: { renderedContent: '<div>Google Search</div>' },
        groundingChunks: [{ web: { uri: 'https://example.com/page', title: 'Page' } }],
      }, {
        search_entry_point: { rendered_content: '<div>Image Search</div>' },
        grounding_chunks: [
          { image: { source_uri: 'https://example.com/photo', image_uri: 'https://example.com/photo.png', title: 'Photo' } },
          { web: { uri: 'javascript:alert(1)' } },
        ],
      }],
    } }
    falMock.subscribe.mockResolvedValue(payload)
    falMock.queue.result.mockResolvedValue(payload)
    const profile = createDefaultFalProfile({ model: 'fal-ai/nano-banana-2' })
    const result = recovery
      ? await getFalQueuedImageResult(profile, profile.model, 'req-1', DEFAULT_PARAMS)
      : await callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: DEFAULT_PARAMS, inputImageDataUrls: [] }, profile)
    expect(result.searchGrounding).toEqual([
      { renderedContent: '<div>Google Search</div>', sources: [{ uri: 'https://example.com/page', title: 'Page' }] },
      { renderedContent: '<div>Image Search</div>', sources: [{ uri: 'https://example.com/photo', imageUri: 'https://example.com/photo.png', title: 'Photo' }] },
    ])
  })

  it.each([
    ['google/nano-banana-2.1/edit', 'google/nano-banana-2.1', false],
    ['fal-ai/nano-banana-2', 'fal-ai/nano-banana-2/edit', true],
    ['fal-ai/nano-banana-pro/edit', 'fal-ai/nano-banana-pro', false],
    ['google/nano-banana-3', 'google/nano-banana-3', false],
    ['google/nano-banana-3', 'google/nano-banana-3/edit', true],
    ['google/nano-banana-3/edit', 'google/nano-banana-3', false],
    ['google/nano-banana-3/svg-layering', 'google/nano-banana-3', false],
    ['google/nano-banana-3/svg-layering', 'google/nano-banana-3/edit', true],
    ['fal-ai/nano-banana-3/edit', 'fal-ai/nano-banana-3', false],
    ['xai/grok-imagine-image/edit', 'xai/grok-imagine-image', false],
    ['xai/grok-imagine-image/quality/edit', 'xai/grok-imagine-image/quality', false],
    ['xai/grok-imagine-image/v2.0', 'xai/grok-imagine-image/v2.0/text-to-image', false],
    ['xai/grok-imagine-image/v2.0/text-to-image', 'xai/grok-imagine-image/v2.0/edit', true],
    ['xai/grok-imagine-image/v2.1', 'xai/grok-imagine-image/v2.1/text-to-image', false],
    ['xai/grok-imagine-image/v2.1', 'xai/grok-imagine-image/v2.1/edit', true],
    ['xai/grok-imagine-image/v2.1/edit', 'xai/grok-imagine-image/v2.1/text-to-image', false],
    ['bytedance/seedream/v5.5', 'bytedance/seedream/v5.5/text-to-image', false],
    ['bytedance/seedream/v5.5/text-to-image', 'bytedance/seedream/v5.5/edit', true],
    ['bytedance/seedream/v6.0', 'bytedance/seedream/v6.0/text-to-image', false],
    ['bytedance/seedream/v6.0', 'bytedance/seedream/v6.0/edit', true],
  ])('routes %s to %s', async (model, endpoint, edit) => {
    falMock.subscribe.mockResolvedValue({ requestId: 'req-1', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    const images = edit ? ['data:image/png;base64,aW1hZ2U='] : []
    await callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: DEFAULT_PARAMS, inputImageDataUrls: images }, createDefaultFalProfile({ model }))
    expect(falMock.subscribe.mock.calls[0][0]).toBe(endpoint)
    const input = falMock.subscribe.mock.calls[0][1].input
    expect(input.image_urls).toEqual(edit ? images : undefined)
    expect(input).not.toHaveProperty('reasoning_effort')
    expect(input).not.toHaveProperty('mask_url')
  })

  it.each([
    ['google/nano-banana-2.1', '4K', 'medium', '2', { resolution: '4K', thinking_level: 'medium', safety_tolerance: '2', enable_web_search: true }],
    ['fal-ai/nano-banana-2/edit', '512', 'high', '6', { resolution: '0.5K', thinking_level: 'high', safety_tolerance: '6', enable_web_search: true, enable_image_search: true }],
    ['google/nano-banana-3', '8K', 'medium', undefined, { resolution: '8K', background: 'auto', thinking_level: 'medium', safety_tolerance: '4', enable_web_search: true, enable_image_search: true }],
    ['fal-ai/nano-banana-3/edit', '8K', 'medium', '1', { resolution: '8K', background: 'auto', thinking_level: 'medium', safety_tolerance: '1', enable_web_search: true, enable_image_search: true }],
  ] as const)('maps Gemini parameters for %s', async (model, resolution, thinking_level, safety_tolerance, extra) => {
    falMock.subscribe.mockResolvedValue({ requestId: 'req-1', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    await callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: { ...DEFAULT_PARAMS, resolution, thinking_level, safety_tolerance, aspect_ratio: '16:9', n: 3, google_search: true, image_search: true, complexity: 'high' }, inputImageDataUrls: [] }, createDefaultFalProfile({ model }))
    expect(falMock.subscribe.mock.calls[0][1].input).toEqual({ prompt: 'prompt', num_images: 3, output_format: 'png', aspect_ratio: '16:9', ...extra })
  })

  it('Nano Banana 3 支持原生透明背景、WebP 回退不透明背景及二值硬遮罩编辑', async () => {
    const binaryMask = 'data:image/png;base64,YmluYXJ5bWFzaw=='
    const maskSpy = vi.spyOn(canvasImage, 'alphaMaskToBinaryPngDataUrl').mockResolvedValue(binaryMask)
    falMock.subscribe.mockResolvedValue({ requestId: 'req-1', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    const profile = createDefaultFalProfile({ model: 'google/nano-banana-3', apiKey: 'fal-key' })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: '局部重绘透明图标',
      params: { ...DEFAULT_PARAMS, output_format: 'png', background: 'transparent', aspect_ratio: '1:8', resolution: '8K', thinking_level: 'high', n: 2, google_search: true, image_search: true },
      nativeTransparentBackground: true,
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,cmVmMg=='],
      maskDataUrl: 'data:image/png;base64,YWxwaGFtYXNr',
    }, profile)

    expect(maskSpy).toHaveBeenCalledWith('data:image/png;base64,YWxwaGFtYXNr')
    expect(falMock.subscribe.mock.calls[0][0]).toBe('google/nano-banana-3/edit')
    expect(falMock.subscribe.mock.calls[0][1].input).toEqual({
      prompt: '局部重绘透明图标',
      num_images: 2,
      output_format: 'png',
      aspect_ratio: '1:8',
      resolution: '8K',
      background: 'transparent',
      image_urls: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,cmVmMg=='],
      mask_url: binaryMask,
      enable_web_search: true,
      enable_image_search: true,
      thinking_level: 'high',
      safety_tolerance: '4',
    })

    falMock.subscribe.mockClear()
    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'WebP 输出',
      params: { ...DEFAULT_PARAMS, output_format: 'webp', background: 'transparent' },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    }, profile)

    expect(falMock.subscribe.mock.calls[0][0]).toBe('google/nano-banana-3')
    expect(falMock.subscribe.mock.calls[0][1].input).toMatchObject({
      output_format: 'webp',
      background: 'opaque',
    })
  })

  it.each([false, true])('Nano Banana 3 分层 SVG 路由到 svg-layering 并解析 svg 响应（恢复队列=%s）', async (recovery) => {
    const svgText = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"></svg>'
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(svgText, { status: 200, headers: { 'Content-Type': 'image/svg+xml' } }),
    )
    const payload = {
      requestId: 'req-svg',
      data: {
        svg: { url: 'https://v3b.fal.media/files/example/layered.svg', content_type: 'image/svg+xml', file_name: 'layered.svg' },
        preview_image: { url: 'https://v3b.fal.media/files/example/preview.png', content_type: 'image/png', width: 1024, height: 1024 },
        description: '',
      },
    }
    falMock.subscribe.mockResolvedValue(payload)
    falMock.queue.result.mockResolvedValue(payload)

    const profile = createDefaultFalProfile({ model: 'google/nano-banana-3', apiKey: 'fal-key', svgModel: 'gpt-6.2-sol' })
    const params = { ...DEFAULT_PARAMS, output_format: 'svg' as const, n: 4, aspect_ratio: '16:9', resolution: '4K', thinking_level: 'high' as const, safety_tolerance: '6' as const, background: 'transparent' as const, google_search: true, image_search: true }
    const refs = ['data:image/png;base64,aW1hZ2U=']

    const result = recovery
      ? await getFalQueuedImageResult(profile, 'google/nano-banana-3/svg-layering', 'req-svg', params)
      : await callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: '扁平海报', params, inputImageDataUrls: refs }, profile)

    if (!recovery) {
      expect(falMock.subscribe.mock.calls[0][0]).toBe('google/nano-banana-3/svg-layering')
      expect(falMock.subscribe.mock.calls[0][1].input).toEqual({
        prompt: '扁平海报',
        aspect_ratio: '16:9',
        resolution: '4K',
        thinking_level: 'high',
        safety_tolerance: '6',
        image_urls: refs,
      })
    }
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0][0]).toBe('https://v3b.fal.media/files/example/layered.svg')
    expect(result.images).toHaveLength(1)
    expect(result.images[0]).toMatch(/^data:image\/svg\+xml;base64,/)
    expect(result.actualParams).toEqual({ size: '1024x1024' })
  })

  it('Nano Banana 3 在 SVG 输出下拒绝遮罩且限制最多 14 张参考图', async () => {
    const maskSpy = vi.spyOn(canvasImage, 'alphaMaskToBinaryPngDataUrl')
    const profile = createDefaultFalProfile({ model: 'google/nano-banana-3' })
    await expect(callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: '图标',
      params: { ...DEFAULT_PARAMS, output_format: 'svg' },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='],
      maskDataUrl: 'data:image/png;base64,YWxwaGFtYXNr',
    }, profile)).rejects.toThrow('SVG 输出不支持遮罩编辑')
    expect(maskSpy).not.toHaveBeenCalled()
    expect(falMock.subscribe).not.toHaveBeenCalled()

    await expect(callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: '海报',
      params: { ...DEFAULT_PARAMS, output_format: 'svg' },
      inputImageDataUrls: Array(15).fill('data:image/png;base64,aW1hZ2U='),
    }, profile)).rejects.toThrow('最多支持 14 张')
    expect(falMock.subscribe).not.toHaveBeenCalled()
  })

  it('rejects deprecated 1st gen nano-banana on fal.ai', async () => {
    await expect(callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: DEFAULT_PARAMS, inputImageDataUrls: [] }, createDefaultFalProfile({ model: 'fal-ai/nano-banana/edit' }))).rejects.toThrow('仅支持 Gemini 3（Nano Banana Pro / 2 / 3）及以上图像模型')
    expect(falMock.subscribe).not.toHaveBeenCalled()
  })

  it.each(['xai/grok-imagine-image/v2.0/text-to-image', 'xai/grok-imagine-image/v2.1'])('maps Grok resolution and quality without GPT Image parameters for %s', async (model) => {
    falMock.subscribe.mockResolvedValue({ requestId: 'req-1', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    await callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: { ...DEFAULT_PARAMS, resolution: '1.5K', aspect_ratio: '5:2', quality: 'low', complexity: 'high' }, inputImageDataUrls: [] }, createDefaultFalProfile({ model }))
    expect(falMock.subscribe.mock.calls[0][1].input).toEqual({ prompt: 'prompt', num_images: 1, output_format: 'png', aspect_ratio: '5:2', resolution: '1.5k', quality: 'low' })
  })

  it.each([
    ['auto', '1.5K', 'auto_1.5K'],
    ['16:9', '4K', { width: 3840, height: 2160 }],
    ['custom', undefined, { width: 2048, height: 1024 }],
  ])('maps Seedream size %s and native transparent output', async (aspect_ratio, resolution, image_size) => {
    falMock.subscribe.mockResolvedValue({ requestId: 'req-1', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    await callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: { ...DEFAULT_PARAMS, aspect_ratio, resolution, size: '2048x1024', n: 4, watermark: true }, inputImageDataUrls: [], nativeTransparentBackground: true }, createDefaultFalProfile({ model: 'bytedance/seedream/v5.5/text-to-image' }))
    expect(falMock.subscribe.mock.calls[0][1].input).toEqual({ prompt: 'prompt', num_images: 4, output_format: 'png', image_size, watermark: true, background: 'transparent' })
  })

  it('rejects too many Grok references before submitting', async () => {
    await expect(callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: DEFAULT_PARAMS, inputImageDataUrls: Array(4).fill('data:image/png;base64,aW1hZ2U=') }, createDefaultFalProfile({ model: 'xai/grok-imagine-image' }))).rejects.toThrow('最多支持 3 张参考图')
    expect(falMock.subscribe).not.toHaveBeenCalled()
  })

  it('rejects too many Seedream references before submitting', async () => {
    await expect(callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: DEFAULT_PARAMS, inputImageDataUrls: Array(11).fill('data:image/png;base64,aW1hZ2U=') }, createDefaultFalProfile({ model: 'bytedance/seedream/v5.5/edit' }))).rejects.toThrow('最多支持 10 张参考图')
    expect(falMock.subscribe).not.toHaveBeenCalled()
  })

  it.each(['google/nano-banana-2.1', 'xai/grok-imagine-image', 'bytedance/seedream/v5.5/edit'])('rejects unsupported masks for %s', async (model) => {
    await expect(callFalAiImageApi({ settings: DEFAULT_SETTINGS, prompt: 'prompt', params: DEFAULT_PARAMS, inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='], maskDataUrl: 'data:image/png;base64,aW1hZ2U=' }, createDefaultFalProfile({ model }))).rejects.toThrow('不支持遮罩编辑')
    expect(falMock.subscribe).not.toHaveBeenCalled()
  })

  it('uses the default fal endpoint without proxyUrl', async () => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ b64_json: 'aW1hZ2U=' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    }, createDefaultFalProfile({ apiKey: 'fal-key', baseUrl: DEFAULT_FAL_BASE_URL }))

    expect(createFalClient).toHaveBeenCalledWith({
      credentials: 'fal-key',
      suppressLocalCredentialsWarning: true,
      fetch: apiFetch,
    })
  })

  it('passes custom fal API URL to the SDK proxyUrl option', async () => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ b64_json: 'aW1hZ2U=' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    }, createDefaultFalProfile({
      apiKey: 'fal-key',
      baseUrl: 'https://fal-proxy.example.com/api/fal/',
    }))

    expect(createFalClient).toHaveBeenCalledWith({
      credentials: 'fal-key',
      suppressLocalCredentialsWarning: true,
      fetch: apiFetch,
      proxyUrl: 'https://fal-proxy.example.com/api/fal',
    })
  })

  it('uses the GPT Image 2.5 text-to-image endpoint and preserves max quality', async () => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ b64_json: 'aW1hZ2U=' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, quality: 'max' },
      inputImageDataUrls: [],
    }, createDefaultFalProfile({ model: 'openai/gpt-image-2.5/sunburst', apiKey: 'fal-key' }))

    expect(falMock.subscribe).toHaveBeenCalledWith('openai/gpt-image-2.5/sunburst/text-to-image', expect.objectContaining({
      input: expect.objectContaining({ quality: 'max' }),
    }))
  })

  it('uses the GPT Image 2.5 edit endpoint', async () => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ b64_json: 'aW1hZ2U=' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='],
    }, createDefaultFalProfile({ model: 'openai/gpt-image-2.5/flare', apiKey: 'fal-key' }))

    expect(falMock.subscribe).toHaveBeenCalledWith('openai/gpt-image-2.5/flare/edit', expect.anything())
  })

  it('requests a native transparent background', async () => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ b64_json: 'aW1hZ2U=' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, output_format: 'webp', transparent_output: true },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    }, createDefaultFalProfile({ apiKey: 'fal-key', model: 'openai/gpt-image-2' }))

    expect(falMock.subscribe).toHaveBeenCalledWith('openai/gpt-image-2', expect.objectContaining({
      input: expect.objectContaining({ background: 'transparent' }),
    }))
  })

  it('maps GPT Image 2.6 complexity and GIF settings and caps quality at high', async () => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ url: 'data:image/gif;base64,aW1hZ2U=' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, quality: 'max', complexity: 'low', output_format: 'gif', frame_count: 4, frame_duration_ms: 120 },
      inputImageDataUrls: [],
    }, createDefaultFalProfile({ model: 'openai/gpt-image-2.6/flare', apiKey: 'fal-key' }))

    const input = falMock.subscribe.mock.calls[0][1].input
    expect(falMock.subscribe.mock.calls[0][0]).toBe('openai/gpt-image-2.6/flare/text-to-image')
    expect(input).toMatchObject({ quality: 'high', reasoning_effort: 'low', output_format: 'gif', frame_count: 4, frame_duration_ms: 120 })
    expect(input).not.toHaveProperty('provider_options')
  })

  it.each([
    { name: 'explicit model', svgModel: 'gpt-6-luna' },
    { name: 'default model', svgModel: undefined },
  ])('uses the SVG $name without SVG reasoning settings', async ({ svgModel }) => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ url: 'data:image/svg+xml;base64,PHN2Zy8+' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, output_format: 'svg', n: 4, complexity: 'low' },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    }, createDefaultFalProfile({ model: 'openai/gpt-image-2.6/sunburst', apiKey: 'fal-key', svgModel, svgReasoningEffort: 'high' }))

    const input = falMock.subscribe.mock.calls[0][1].input
    expect(input).toMatchObject({ output_format: 'svg', num_images: 1, reasoning_effort: 'low', background: 'transparent' })
    if (svgModel) expect(input.svg_model).toBe(svgModel)
    else expect(input).not.toHaveProperty('svg_model')
    expect(input).not.toHaveProperty('provider_options')
    expect(input).not.toHaveProperty('svg')
    expect(input).not.toHaveProperty('svg_reasoning_effort')
    expect(input).not.toHaveProperty('frame_count')
  })

  it('does not send safety_tolerance for non-Gemini fal.ai models', async () => {
    falMock.subscribe.mockResolvedValue({ requestId: 'req-1', data: { images: [{ b64_json: 'aW1hZ2U=' }] } })
    for (const model of ['openai/gpt-image-2.6/sunburst', 'bytedance/seedream/v5.5/text-to-image', 'xai/grok-imagine-image/v2.0']) {
      falMock.subscribe.mockClear()
      await callFalAiImageApi({
        settings: DEFAULT_SETTINGS,
        prompt: 'prompt',
        params: { ...DEFAULT_PARAMS, safety_tolerance: '6' },
        inputImageDataUrls: [],
      }, createDefaultFalProfile({ model, apiKey: 'fal-key' }))
      expect(falMock.subscribe.mock.calls[0][1].input).not.toHaveProperty('safety_tolerance')
    }
  })

  it('sends the markup layer to the GPT Image 2.6 edit endpoint', async () => {
    falMock.subscribe.mockResolvedValue({
      requestId: 'req-1',
      data: { images: [{ b64_json: 'aW1hZ2U=' }] },
    })

    await callFalAiImageApi({
      settings: DEFAULT_SETTINGS,
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='],
      markupDataUrl: 'data:image/png;base64,bWFya3Vw',
    }, createDefaultFalProfile({ model: 'openai/gpt-image-2.6/sunburst', apiKey: 'fal-key' }))

    expect(falMock.subscribe).toHaveBeenCalledWith('openai/gpt-image-2.6/sunburst/edit', expect.objectContaining({
      input: expect.objectContaining({ markup_image_url: 'data:image/png;base64,bWFya3Vw' }),
    }))
  })
})
