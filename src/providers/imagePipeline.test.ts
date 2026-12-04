import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { DEFAULT_SETTINGS } from '../store/settingsSchema'
import { maybeAppendImageToolDroppedHint, maybeAppendStreamingHint } from './imagePipeline'
import { callImageApi } from './registry'

describe('API error hints', () => {
  it('does not suggest disabling streaming for forced hosted image errors', () => {
    const message = 'request_scoped: Hosted image_generation cannot be forced on this Codex Responses-Lite route. Use /v1/images/generations or /v1/images/edits instead.'
    expect(maybeAppendStreamingHint(message, 400, true)).toBe(message)
  })

  it.each([false, true])('uses the transparent background hint when streaming is %s', (streamImages) => {
    const message = 'Transparent background is not supported for this model.'

    expect(maybeAppendStreamingHint(message, 400, streamImages)).toBe(
      `${message}\n提示：当前使用的 API 不支持为该模型使用原生透明背景，请将「透明背景实现方式」切换为「本地后处理」。`,
    )
  })

  it('leaves other tool choice errors unchanged', () => {
    const message = 'The combination of tool_choice and tools is not supported.'
    expect(maybeAppendImageToolDroppedHint(message)).toBe(message)
  })
})

describe('generated URL downloads', () => {
  const url = 'https://images.example.com/result.png'
  const options = { settings: { ...DEFAULT_SETTINGS, apiKey: 'example' }, prompt: 'example', params: DEFAULT_PARAMS, inputImageDataUrls: [] }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('resolves a streamed completed image returned as a URL after ping events', async () => {
    const imageUrl = 'https://example.com/generated.png'
    const streamBody = [
      ': PING',
      '',
      'event: image_generation.completed',
      `data: {"type":"image_generation.completed","url":"${imageUrl}"}`,
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(streamBody, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      }))
      .mockResolvedValueOnce(new Response(new Blob(['image'], { type: 'image/png' }), {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        streamImages: true,
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          streamImages: true,
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    } as any)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1][0]).toBe(imageUrl)
    expect(result.images).toEqual(['data:image/png;base64,aW1hZ2U='])
    expect(result.rawImageUrls).toEqual([imageUrl])
  })

  it('keeps a generated link when only its cross-origin download is blocked', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: [{ url, revised_prompt: 'remote' }, { url: url + '?missing' }, { b64_json: 'aW1hZ2U=', revised_prompt: 'local' }] }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'example' }, prompt: 'example', params: { ...DEFAULT_PARAMS }, inputImageDataUrls: [],
    })
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(result).toMatchObject({
      images: ['data:image/png;base64,aW1hZ2U='], revisedPrompts: ['local'],
      remoteOutputs: [
        { requestIndex: 0, url, revisedPrompt: 'remote', downloadError: expect.stringContaining('可能因跨域限制') },
        { requestIndex: 1, url: url + '?missing', downloadError: expect.stringContaining('HTTP 404') },
      ], rawImageUrls: [url, url + '?missing'],
    })
  })

  it('retains the final stream metadata when a generated URL cannot download', async () => {
    const expiredUrl = 'https://images.example.com/expired.png'
    const event = { type: 'image_generation.completed', url: expiredUrl, quality: 'high', revised_prompt: 'example revised' }
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
    const onResultReceived = vi.fn()
    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'example', streamImages: true }, prompt: 'example',
      params: { ...DEFAULT_PARAMS }, inputImageDataUrls: [], onResultReceived,
    })
    expect(onResultReceived).toHaveBeenCalledOnce()
    expect(result.remoteOutputs).toMatchObject([{ url: expiredUrl, actualParams: { quality: 'high' }, revisedPrompt: 'example revised', downloadError: expect.stringContaining('403') }])
  })

  it.each(['responses', 'stream'] as const)('handles %s result URLs alongside Base64 and retains per-image metadata', async (mode) => {
    const output = [
      { type: 'image_generation_call', result: url, quality: 'high', revised_prompt: 'remote' },
      { type: 'image_generation_call', result: 'aW1hZ2U=' },
      { type: 'image_generation_call', result: { url: url + '?ok' }, revised_prompt: 'local' },
    ]
    const payload = mode === 'stream'
      ? new Response(`data: ${JSON.stringify({ type: 'response.completed', response: { output } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } })
      : Response.json({ output })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(payload)
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response('image', { headers: { 'Content-Type': 'image/png' } }))
    const result = await callImageApi({ ...options, settings: { ...options.settings, apiMode: 'responses', streamImages: mode === 'stream' } })
    expect(result).toMatchObject({
      images: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,aW1hZ2U='],
      downloadedImageUrls: [null, url + '?ok'], revisedPrompts: [undefined, 'local'],
      remoteOutputs: [{ requestIndex: 0, url, actualParams: { quality: 'high' }, revisedPrompt: 'remote', downloadError: expect.stringContaining('404') }],
    })
  })

  it('retains a completed item URL when the final Responses payload contains another image', async () => {
    const first = { id: 'one', type: 'image_generation_call', result: { url }, quality: 'high' }
    const frames = [
      { type: 'response.output_item.done', item: first },
      { type: 'response.completed', response: { output: [
        { type: first.type, id: first.id, revised_prompt: 'final' },
        { type: first.type, id: 'two', result: 'aW1hZ2U=' },
      ] } },
    ]
    const cancel = vi.fn()
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('')))
      },
      cancel,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    const result = await callImageApi({ ...options, settings: { ...options.settings, apiMode: 'responses', streamImages: true } })
    expect(cancel).toHaveBeenCalledOnce()
    expect(result).toMatchObject({
      images: ['data:image/png;base64,aW1hZ2U='],
      remoteOutputs: [{ requestIndex: 0, url, actualParams: { quality: 'high' }, revisedPrompt: 'final' }],
    })
  })

  it('aligns source URLs and failure slots when one concurrent request returns several images', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ data: [{ url }, { b64_json: 'aW1hZ2U=' }] }))
      .mockResolvedValueOnce(Response.json({ error: 'failed' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ data: [{ url: url + '?missing' }] }))
      .mockResolvedValueOnce(new Response('image', { headers: { 'Content-Type': 'image/png' } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    const result = await callImageApi({ ...options, settings: { ...options.settings, codexCli: true }, params: { ...options.params, n: 3 } })
    expect(result).toMatchObject({
      downloadedImageUrls: [url, null], failedRequests: [{ requestIndex: 1, error: 'failed' }],
      remoteOutputs: [{ requestIndex: 3, url: url + '?missing' }],
    })
  })

  it('records an empty reply and an HTML login page per link, even when HTTP succeeds', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ data: [{ url }, { url: url + '?blank' }] }))
      .mockResolvedValueOnce(new Response('<!DOCTYPE html><html></html>', { headers: { 'Content-Type': 'application/octet-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
    const result = await callImageApi(options)
    expect(result).toMatchObject({ images: [], remoteOutputs: [
      { url, downloadError: expect.stringContaining('HTML') },
      { url: url + '?blank', downloadError: expect.stringContaining('空内容') },
    ] })
  })

  it('uses a fresh timeout for each URL', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ data: [{ url }, { url: url + '?fast' }] }))
      .mockImplementationOnce((_, init) => new Promise((_, reject) => {
        const signal = init!.signal!
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      }))
      .mockImplementationOnce(async (_, init) => {
        init!.signal!.throwIfAborted()
        return new Response('image', { headers: { 'Content-Type': 'image/png' } })
      })
    const pending = callImageApi({ ...options, settings: { ...options.settings, timeout: 1 } })
    await vi.advanceTimersByTimeAsync(1001)
    expect(await pending).toMatchObject({
      remoteOutputs: [{ url, downloadError: expect.stringContaining('超时') }],
      downloadedImageUrls: [url + '?fast'],
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each(['images', 'responses'] as const)('propagates caller cancellation during %s downloads', async (apiMode) => {
    const controller = new AbortController()
    const reason = new DOMException('已取消', 'AbortError')
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(apiMode === 'images'
      ? { data: [{ url }] } : { output: [{ type: 'image_generation_call', result: url }] }))
      .mockImplementationOnce(async (_, init) => {
        controller.abort(reason)
        init!.signal!.throwIfAborted()
        return new Response(null, { status: 404 })
      })
    await expect(callImageApi({ ...options, settings: { ...options.settings, apiMode }, signal: controller.signal })).rejects.toBe(reason)
  })

  it.each(['done', 'disconnect', 'timeout', 'failed'])('preserves a completed image on stream %s', async (ending) => {
    vi.useFakeTimers()
    const completed = JSON.stringify({ type: 'image_generation.completed', url, revised_prompt: 'revised' })
    const tail = ending === 'done' ? 'data: [DONE]\n\n' : ending === 'failed' ? 'data: {"type":"image_generation.failed","message":"generation failed"}\n\n' : ''
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${completed}\n\n${tail}`))
        if (ending === 'disconnect') setTimeout(() => controller.error(new TypeError('connection closed')), 1)
      },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
    const onResultReceived = vi.fn()
    const pending = callImageApi({ ...options, settings: { ...options.settings, streamImages: true, timeout: 1 }, onResultReceived })
    await vi.advanceTimersByTimeAsync(ending === 'timeout' ? 1001 : 2)
    const result = await pending
    expect(onResultReceived).toHaveBeenCalledOnce()
    expect(result.remoteOutputs).toMatchObject([{ url, revisedPrompt: 'revised', downloadError: expect.stringContaining('403') }])
    expect(result.failedRequests).toEqual(ending === 'failed' ? [{ requestIndex: 1, error: 'generation failed' }] : undefined)
  })

  it('reports an explicit stream failure preceding any image', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response('data: {"type":"image_generation.failed","message":"generation failed"}\n\n', { headers: { 'Content-Type': 'text/event-stream' } }))
    await expect(callImageApi({ ...options, settings: { ...options.settings, streamImages: true } })).rejects.toThrow('generation failed')
  })

  it('keeps failure and remote output indices distinct across concurrent requests', async () => {
    const generatedUrl = 'https://images.example.com/generated.png'
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ error: 'example failure' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ data: [{ url: generatedUrl }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: 'aW1hZ2U=' }] }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'example', codexCli: true }, prompt: 'example', params: { ...DEFAULT_PARAMS, n: 3 }, inputImageDataUrls: [],
    })
    expect(result).toMatchObject({
      actualParams: { n: 2 }, images: ['data:image/png;base64,aW1hZ2U='],
      remoteOutputs: [{ requestIndex: 1, url: generatedUrl }], failedRequests: [{ requestIndex: 0, error: 'example failure' }],
    })
  })
})
