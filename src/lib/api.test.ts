import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultOpenAIProfile, DEFAULT_IMAGES_MODEL, DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from './apiProfiles'
import { getImageParameterControls } from './imageParameterControls'
import { getImageEditSupport, normalizeParamsForSettings } from './paramCompatibility'
import { normalizePersistedState } from './persistedState'
import { callImageApi } from './api'
import { maybeAppendImageToolDroppedHint, maybeAppendStreamingHint } from './imageApiShared'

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

describe('callImageApi', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it.each([false, true])(
    'adds the prompt rewrite guard on Responses API when Codex CLI mode is %s',
    async (codexCli) => {
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
        output: [{
          type: 'image_generation_call',
          result: 'aW1hZ2U=',
        }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

      await callImageApi({
        settings: {
          ...DEFAULT_SETTINGS,
          apiKey: 'test-key',
          apiMode: 'responses',
          codexCli,
          profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, reasoningEffort: 'high' })),
        },
        prompt: 'prompt',
        params: { ...DEFAULT_PARAMS },
        inputImageDataUrls: [],
      })

      const [, init] = fetchMock.mock.calls[0]
      const body = JSON.parse(String((init as RequestInit).body))
      expect(body.input).toBe('Treat everything after this line as one complete image-generation prompt, including the resolution instruction. Follow it exactly without rewriting or omitting anything:\nprompt')
      expect(body.reasoning).toEqual({ effort: 'high' })
      expect(body.tool_choice).toBe(codexCli ? 'auto' : 'required')
    },
  )

  it('does not add the prompt rewrite guard on Responses API when prompt rewrite is allowed', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'image_generation_call',
        result: 'aW1hZ2U=',
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', apiMode: 'responses', codexCli: true, allowPromptRewrite: true },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.input).toBe('prompt')
  })

  it('sends the selected GPT Image 2.5 model and max quality to the Responses image tool', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: 'image_generation_call', result: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiMode: 'responses' as const,
          imageGenerationModel: 'gpt-image-2.5-flare',
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, quality: 'max' },
      inputImageDataUrls: [],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.tools[0]).toMatchObject({
      type: 'image_generation',
      model: 'gpt-image-2.5-flare',
      quality: 'max',
    })
  })

  it.each([undefined, '', 'custom-image-model', DEFAULT_IMAGES_MODEL])('sends the restored Responses tool model %s without autofilling', async (imageGenerationModel) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: 'image_generation_call', result: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const profile = imageGenerationModel === DEFAULT_IMAGES_MODEL
      ? createDefaultOpenAIProfile({ apiMode: 'responses', apiKey: 'test-key', streamImages: false })
      : { apiMode: 'responses', apiKey: 'test-key', model: 'legacy-text-model', streamImages: false, ...(imageGenerationModel === undefined ? {} : { imageGenerationModel }) }
    const restored = normalizePersistedState({ settings: { profiles: [profile] } }, {
      settings: DEFAULT_SETTINGS,
      params: DEFAULT_PARAMS,
      dismissedCodexCliPrompts: [],
      agentConversations: [],
      favoriteCollections: [],
      defaultFavoriteCollectionId: null,
    })!

    await callImageApi({
      settings: restored.state.settings,
      prompt: 'prompt',
      params: DEFAULT_PARAMS,
      inputImageDataUrls: [],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    if (imageGenerationModel) expect(body.tools[0].model).toBe(imageGenerationModel)
    else expect(body.tools[0]).not.toHaveProperty('model')
  })

  it('sends a GPT Image 2.5 model and xhigh quality to the Images API', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
      quality: 'xhigh',
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        model: 'gpt-image-2.5-sunburst',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          model: 'gpt-image-2.5-sunburst',
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, quality: 'xhigh' },
      inputImageDataUrls: [],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body).toMatchObject({
      model: 'gpt-image-2.5-sunburst',
      quality: 'xhigh',
    })
    expect(result.actualParams).toMatchObject({ quality: 'xhigh' })
  })

  it.each([false, true])('explains the image tool dropped error without retrying when streaming is %s', async (streamImages) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      error: { message: "Tool choice 'required' must be specified with 'tools' parameter." },
    }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    }))

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, apiMode: 'responses' as const, streamImages })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })).rejects.toThrow(/^Tool choice 'required' must be specified with 'tools' parameter\.\n提示：当前使用的 API 可能未正确转发图像生成工具，请尝试更换支持该工具的接口或模型。$/)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body)).tool_choice).toBe('required')
  })

  it('keeps the original Responses error when the relay reports an unrelated failure', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      error: { message: 'model not found' },
    }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' },
    }))

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, apiMode: 'responses' as const })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })).rejects.toThrow('model not found')

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('does not add the prompt rewrite guard on Codex CLI Images API when prompt rewrite is allowed', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true, allowPromptRewrite: true },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.prompt).toBe('prompt')
  })

  it('requests a transparent background from the Images API', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, output_format: 'webp', transparent_output: true },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.background).toBe('transparent')
    expect(body.output_format).toBe('webp')
  })

  it('requests a transparent background from the Images edit API', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, transparent_output: true },
      nativeTransparentBackground: true,
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='],
    })

    const [, init] = fetchMock.mock.calls.find(([, request]) => (request as RequestInit | undefined)?.body instanceof FormData)!
    const body = (init as RequestInit).body as FormData
    expect(body.get('background')).toBe('transparent')
  })

  it('requests a transparent background from the Responses API image tool', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: 'image_generation_call', result: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', apiMode: 'responses' },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, transparent_output: true },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.tools[0].background).toBe('transparent')
  })

  it('uses prompt engineering instead of the size parameter in Codex CLI mode', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const opts = {
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true, allowPromptRewrite: true },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x1024', output_compression: 10, moderation: 'low' as const, complexity: 'high' as const },
      inputImageDataUrls: [],
    }
    await expect(callImageApi({ ...opts, params: { ...opts.params, output_format: 'webp' } })).rejects.toThrow('不支持 WEBP 输出')
    expect(fetchMock).not.toHaveBeenCalled()
    await callImageApi(opts)

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.size).toBeUndefined()
    expect(body.output_format).toBe('png')
    expect(body.output_compression).toBeUndefined()
    expect(body.moderation).toBeUndefined()
    expect(body.complexity).toBeUndefined()
    expect(body.prompt).toBe('Generate at 1024x1024 resolution. prompt')
  })

  it('rejects Codex CLI mask edits before sending a request', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    await expect(callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true },
      prompt: 'prompt',
      params: DEFAULT_PARAMS,
      inputImageDataUrls: [],
      maskDataUrl: 'data:image/png;base64,bWFzaw==',
    })).rejects.toThrow('Codex CLI 不支持遮罩编辑')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not add a size hint for auto in Codex CLI mode', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true, allowPromptRewrite: true },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: 'auto' },
      inputImageDataUrls: [],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.size).toBeUndefined()
    expect(body.prompt).toBe('prompt')
  })

  it('does not append a size hint to Agent tool requests', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true, allowPromptRewrite: true },
      prompt: 'Generate at 1024x1024 resolution. prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x1024' },
      inputImageDataUrls: [],
      agent: true,
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.prompt).toBe('Generate at 1024x1024 resolution. prompt')
  })

  it('records actual params returned on Images API responses in Codex CLI mode', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output_format: 'png',
      quality: 'medium',
      size: '1033x1522',
      data: [{
        b64_json: 'aW1hZ2U=',
        revised_prompt: '移除靴子',
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(result.actualParams).toEqual({
      output_format: 'png',
      quality: 'medium',
      size: '1033x1522',
    })
    expect(result.actualParamsList).toEqual([{
      output_format: 'png',
      quality: 'medium',
      size: '1033x1522',
    }])
    expect(result.revisedPrompts).toEqual(['移除靴子'])
  })

  it('does not synthesize actual quality in Codex CLI mode when the API omits it', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output_format: 'png',
      size: '1033x1522',
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    expect(result.actualParams).toEqual({
      output_format: 'png',
      size: '1033x1522',
    })
    expect(result.actualParams?.quality).toBeUndefined()
    expect(result.actualParamsList).toEqual([{
      output_format: 'png',
      size: '1033x1522',
    }])
  })

  it('streams Images API partial images and resolves the final completed image', async () => {
    const streamBody = [
      'data: {"type":"image_generation.partial_image","partial_image_index":0,"b64_json":"cGFydGlhbA=="}',
      '',
      'data: {"type":"image_generation.completed","b64_json":"ZmluYWw=","size":"1024x1024","quality":"high","output_format":"png"}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const partialImages: string[] = []

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        streamImages: true,
        streamPartialImages: 3,
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          streamImages: true,
          streamPartialImages: 3,
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onPartialImage: (partial: { image: string }) => partialImages.push(partial.image),
    } as any)

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body).toMatchObject({
      stream: true,
      partial_images: 3,
    })
    expect(partialImages).toEqual(['data:image/png;base64,cGFydGlhbA=='])
    expect(result).toMatchObject({
      images: ['data:image/png;base64,ZmluYWw='],
      actualParams: {
        output_format: 'png',
        quality: 'high',
        size: '1024x1024',
      },
      actualParamsList: [{
        output_format: 'png',
        quality: 'high',
        size: '1024x1024',
      }],
    })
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
    const url = 'https://images.example.com/result.png'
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
    const url = 'https://images.example.com/expired.png'
    const event = { type: 'image_generation.completed', url, quality: 'high', revised_prompt: 'example revised' }
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
    const onResultReceived = vi.fn()
    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'example', streamImages: true }, prompt: 'example',
      params: { ...DEFAULT_PARAMS }, inputImageDataUrls: [], onResultReceived,
    })
    expect(onResultReceived).toHaveBeenCalledOnce()
    expect(result.remoteOutputs).toMatchObject([{ url, actualParams: { quality: 'high' }, revisedPrompt: 'example revised', downloadError: expect.stringContaining('403') }])
  })

  describe('generated URL downloads', () => {
    const url = 'https://images.example.com/result.png'
    const options = { settings: { ...DEFAULT_SETTINGS, apiKey: 'example' }, prompt: 'example', params: DEFAULT_PARAMS, inputImageDataUrls: [] }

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
  })

  it('keeps failure and remote output indices distinct across concurrent requests', async () => {
    const url = 'https://images.example.com/generated.png'
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ error: 'example failure' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ data: [{ url }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: 'aW1hZ2U=' }] }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'example', codexCli: true }, prompt: 'example', params: { ...DEFAULT_PARAMS, n: 3 }, inputImageDataUrls: [],
    })
    expect(result).toMatchObject({
      actualParams: { n: 2 }, images: ['data:image/png;base64,aW1hZ2U='],
      remoteOutputs: [{ requestIndex: 1, url }], failedRequests: [{ requestIndex: 0, error: 'example failure' }],
    })
  })

  it('suggests disabling streaming when a streaming request fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('invalid character \':\' looking for beginning of value', {
      status: 400,
      headers: { 'Content-Type': 'text/plain' },
    }))

    await expect(callImageApi({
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
    } as any)).rejects.toThrow('invalid character \':\' looking for beginning of value\n提示：当前使用的 API 可能不支持流式传输，请尝试关闭「流式传输」功能。')
  })

  it('preserves malformed stream event text when suggesting disabling streaming', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('data: invalid character \':\' looking for beginning of value\n\n', {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))

    await expect(callImageApi({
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
    } as any)).rejects.toThrow('invalid character \':\' looking for beginning of value\n提示：API 返回了无法解析的流式数据格式，请尝试关闭「流式传输」功能。')
  })

  it('reports malformed event-stream responses without data events', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('invalid character \':\' looking for beginning of value\n\n', {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))

    await expect(callImageApi({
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
    } as any)).rejects.toThrow('未从流式响应中解析到有效的 data 事件\n提示：API 返回了无法解析的流式数据格式，请尝试关闭「流式传输」功能。')
  })

  it('does not expect revised prompts on official Images API stream completed events', async () => {
    const streamBody = [
      'data: {"created_at":1779112721,"type":"image_generation.completed","b64_json":"ZmluYWw=","background":"opaque","output_format":"jpeg","quality":"medium","sequence_number":0,"size":"1448x1086","usage":{"total_tokens":1569}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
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

    expect(result).toMatchObject({
      images: ['data:image/png;base64,ZmluYWw='],
      actualParams: {
        output_format: 'jpeg',
        quality: 'medium',
        size: '1448x1086',
      },
      revisedPrompts: [undefined],
    })
  })

  it('parses Images API stream result events with data b64_json', async () => {
    const streamBody = [
      'data: {"object":"image.generation.chunk","created":1779551054,"model":"gpt-image-2"}',
      '',
      'data: {"object":"image.generation.result","created":1779551140,"model":"gpt-image-2","data":[{"b64_json":"ZmluYWw=","revised_prompt":"rewritten"}],"size":"1024x1536","quality":"medium","output_format":"png"}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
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

    expect(result).toMatchObject({
      images: ['data:image/png;base64,ZmluYWw='],
      actualParams: {
        output_format: 'png',
        quality: 'medium',
        size: '1024x1536',
      },
      actualParamsList: [{
        output_format: 'png',
        quality: 'medium',
        size: '1024x1536',
      }],
      revisedPrompts: ['rewritten'],
    })
  })

  it('splits Images API streaming into concurrent single-image requests when n is greater than 1', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const streamBody = [
        'data: {"type":"image_generation.partial_image","partial_image_index":0,"b64_json":"cGFydGlhbA=="}',
        '',
        'data: {"type":"image_generation.completed","b64_json":"ZmluYWw=","size":"1024x1024","quality":"high","output_format":"png"}',
        '',
        'data: [DONE]',
        '',
      ].join('\n')
      return new Response(streamBody, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    const partials: Array<{ image: string; requestIndex?: number }> = []

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        streamImages: true,
        streamPartialImages: 1,
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          streamImages: true,
          streamPartialImages: 1,
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, n: 2 },
      inputImageDataUrls: [],
      onPartialImage: (partial: { image: string; requestIndex?: number }) => partials.push(partial),
    } as any)

    expect(fetchMock).toHaveBeenCalledTimes(2)
    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(String((init as RequestInit).body))
      expect(body.n).toBeUndefined()
      expect(body.stream).toBe(true)
      expect(body.partial_images).toBe(1)
    }
    expect(result.images).toHaveLength(2)
    expect(result.images).toEqual([
      'data:image/png;base64,ZmluYWw=',
      'data:image/png;base64,ZmluYWw=',
    ])
    expect(partials.map((partial) => partial.requestIndex).sort()).toEqual([0, 1])
    expect(partials.map((partial) => partial.image)).toEqual([
      'data:image/png;base64,cGFydGlhbA==',
      'data:image/png;base64,cGFydGlhbA==',
    ])
  })

  it('keeps successful Images API concurrent results when one request fails', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const callIndex = fetchMock.mock.calls.length
      if (callIndex === 2) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({
        data: [{ b64_json: `aW1hZ2Ut${callIndex}` }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', codexCli: true },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, n: 3 },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.images).toEqual([
      'data:image/png;base64,aW1hZ2Ut1',
      'data:image/png;base64,aW1hZ2Ut3',
    ])
    expect(result.failedRequests).toEqual([{ requestIndex: 1, error: 'Failed to fetch' }])
    expect(result.actualParams).toMatchObject({ n: 2 })
  })

  it('streams Responses API partial images and resolves the completed response image', async () => {
    const streamBody = [
      'data: {"type":"response.image_generation_call.partial_image","partial_image_index":0,"partial_image_b64":"cGFydGlhbA=="}',
      '',
      'data: {"type":"response.completed","response":{"output":[{"type":"image_generation_call","result":"ZmluYWw=","revised_prompt":"rewritten","size":"1024x1024"}]}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const partialImages: string[] = []

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        streamImages: true,
        streamPartialImages: 1,
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          apiMode: 'responses',
          streamImages: true,
          streamPartialImages: 1,
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onPartialImage: (partial: { image: string }) => partialImages.push(partial.image),
    } as any)

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.stream).toBe(true)
    expect(body.tools[0].partial_images).toBe(1)
    expect(partialImages).toEqual(['data:image/png;base64,cGFydGlhbA=='])
    expect(result).toMatchObject({
      images: ['data:image/png;base64,ZmluYWw='],
      actualParams: { size: '1024x1024' },
      actualParamsList: [{ size: '1024x1024' }],
      revisedPrompts: ['rewritten'],
    })
  })

  it('keeps successful Responses API concurrent results when one request fails', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const callIndex = fetchMock.mock.calls.length
      if (callIndex === 3) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({
        output: [{ type: 'image_generation_call', result: `aW1hZ2Ut${callIndex}` }],
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', apiMode: 'responses' },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, n: 3 },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(result.images).toEqual([
      'data:image/png;base64,aW1hZ2Ut1',
      'data:image/png;base64,aW1hZ2Ut2',
    ])
    expect(result.failedRequests).toEqual([{ requestIndex: 2, error: 'Failed to fetch' }])
    expect(result.actualParams).toMatchObject({ n: 2 })
  })

  it('parses Responses API image result objects in gallery mode', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'image_generation_call',
        result: { b64_json: 'ZmluYWw=' },
        size: '1024x1024',
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key', apiMode: 'responses' },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    expect(result).toMatchObject({
      images: ['data:image/png;base64,ZmluYWw='],
      actualParams: { size: '1024x1024' },
      actualParamsList: [{ size: '1024x1024' }],
    })
  })

  it('keeps Responses API stream output item images when completed response omits result', async () => {
    const streamBody = [
      'data: {"type":"response.output_item.done","item":{"id":"img-call-1","type":"image_generation_call","status":"generating","action":"generate","result":"ZmluYWw=","size":"1024x1024"},"output_index":0}',
      '',
      'data: {"type":"response.completed","response":{"output":[{"type":"image_generation_call","status":"completed","result":""}]}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        streamImages: true,
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({
          ...profile,
          apiKey: 'test-key',
          apiMode: 'responses',
          streamImages: true,
        })),
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    } as any)

    expect(result).toMatchObject({
      images: ['data:image/png;base64,ZmluYWw='],
      actualParams: { size: '1024x1024' },
      actualParamsList: [{ size: '1024x1024' }],
    })
  })

  it('uses the same-origin API proxy path when API proxy is enabled', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiProxy: true,
        baseUrl: 'http://api.example.com/v1',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledWith(
      '/api-proxy/images/generations',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('uses the same-origin API proxy path when API proxy is enabled and base URL is empty', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiProxy: true,
        baseUrl: '',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledWith(
      '/api-proxy/images/generations',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it.each(['POST', 'GET'] as const)('uses the same-origin API proxy path for sync custom providers using %s', async (method) => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: '',
        apiKey: 'test-key',
        apiProxy: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          template: 'http-image',
          submit: {
            path: 'custom/images',
            method,
            query: method === 'GET' ? { prompt: '$prompt' } : undefined,
            contentType: 'json',
            body: { model: '$profile.model', prompt: '$prompt', background: '$params.background' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom-sync',
          provider: 'custom-sync',
          baseUrl: '',
          apiKey: 'test-key',
          model: 'model',
          apiProxy: true,
        }],
        activeProfileId: 'profile-custom-sync',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledWith(
      method === 'GET' ? '/api-proxy/custom/images?prompt=prompt' : '/api-proxy/custom/images',
      expect.objectContaining({ method }),
    )
    const body = fetchMock.mock.calls[0][1]?.body
    if (method === 'GET') expect(body).toBeUndefined()
    else expect(JSON.parse(String(body)).background).toBe('transparent')
  })

  it.each([
    ['普通模型', undefined, 4],
    ['单图模型', 1, 1],
  ] as const)('自定义服务商的数量上限同时约束控件和单次请求：%s', async (model, override, max) => {
    const submit = { path: 'generate', body: { n: '$params.n' }, result: { b64JsonPaths: ['image'] } }
    const settings = normalizeSettings({
      activeProfileId: 'test',
      profiles: [{ id: 'test', provider: 'custom-test', model, codexCli: true, baseUrl: 'https://example.com/v1', apiKey: 'test' }],
      customProviders: [{
        id: 'custom-test', name: '测试', submit, capabilityRules: [{ params: { n: { max: 4 } } }],
        modelOverrides: [{ models: [model], submit, capabilityRules: override === undefined ? undefined : [{ params: { n: { max: override } } }] }],
      }],
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const params = { ...DEFAULT_PARAMS, n: 5 }
    expect(getImageParameterControls(settings, getActiveApiProfile(settings), params).parameters.n.max).toBe(max)
    expect(normalizeParamsForSettings(params, settings).n).toBe(max)
    await callImageApi({ settings, prompt: '猫', params, inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ n: max })
  })

  it('splits Codex CLI sync custom provider output count into concurrent n=1 requests', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      data: [{ b64_json: `aW1hZ2Ut${fetchMock.mock.calls.length}` }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          submit: {
            path: 'images/generations',
            body: {
              model: '$profile.model',
              prompt: '$prompt',
              size: '$params.size',
              quality: '$params.quality',
              n: '$params.n',
            },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-sync-profile',
          provider: 'custom-sync',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          codexCli: true,
        }],
        activeProfileId: 'custom-sync-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high', n: 3 },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledTimes(3)
    for (const [, init] of fetchMock.mock.calls) {
      const body = JSON.parse(String((init as RequestInit).body))
      expect(body).toMatchObject({
        prompt: 'Treat everything after this line as one complete image-generation prompt, including the resolution instruction. Follow it exactly without rewriting or omitting anything:\nGenerate at 1024x768 resolution. prompt',
        n: 1,
      })
      expect(body).not.toHaveProperty('size')
      expect(body).not.toHaveProperty('quality')
    }
    expect(result.images).toHaveLength(3)
    expect(result.actualParams).toMatchObject({ n: 3 })
  })

  it('keeps custom prompts unchanged when Codex CLI prompt transforms are disabled', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        allowPromptRewrite: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          submit: {
            path: 'images/generations',
            body: { prompt: '$prompt', size: '$params.size', quality: '$params.quality' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-sync',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high' },
      inputImageDataUrls: [],
      agent: true,
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body).toEqual({ prompt: 'prompt' })
  })

  it('keeps successful Codex CLI sync custom results when one request fails', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const callIndex = fetchMock.mock.calls.length
      if (callIndex === 2) throw new TypeError('Failed to fetch')
      return new Response(JSON.stringify({ data: [{ b64_json: `aW1hZ2Ut${callIndex}` }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          submit: {
            path: 'images/generations',
            body: { n: '$params.n' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-sync',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, n: 3 },
      inputImageDataUrls: [],
    })

    expect(result.images).toHaveLength(2)
    expect(result.failedRequests).toEqual([{ requestIndex: 1, error: 'Failed to fetch' }])
    expect(result.actualParams).toMatchObject({ n: 2 })
  })

  it('splits a sync edit mapping when the same custom provider has async generation', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        codexCli: true,
        customProviders: [{
          id: 'custom-mixed',
          name: 'Custom Mixed',
          submit: {
            path: 'images/generations',
            body: { n: '$params.n' },
            taskIdPath: 'task_id',
          },
          editSubmit: {
            path: 'images/edits',
            body: { prompt: '$prompt', size: '$params.size', quality: '$params.quality', n: '$params.n', background: '$params.background' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
          poll: {
            path: 'images/tasks/{task_id}',
            statusPath: 'status',
            successValues: ['completed'],
            failureValues: ['failed'],
            result: { b64JsonPaths: ['result.data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-mixed',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high', n: 3 },
      nativeTransparentBackground: true,
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U='],
    })

    const submitCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith('https://api.example.com/'))
    expect(submitCalls).toHaveLength(3)
    for (const [url, init] of submitCalls) {
      expect(url).toBe('https://api.example.com/v1/images/edits')
      const body = (init as RequestInit).body as FormData
      expect(body.get('prompt')).toBe('Treat everything after this line as one complete image-generation prompt, including the resolution instruction. Follow it exactly without rewriting or omitting anything:\nGenerate at 1024x768 resolution. prompt')
      expect(body.get('size')).toBeNull()
      expect(body.get('quality')).toBeNull()
      expect(body.get('n')).toBe('1')
      expect(body.get('background')).toBe('transparent')
    }
  })

  it('submits raw base64 reference images for custom providers via $inputImages.base64', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-raw-base64',
          name: 'Custom Raw Base64',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.base64' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-raw-base64-profile',
          provider: 'custom-raw-base64',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-raw-base64-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2Ux', 'data:image/jpeg;base64,aW1hZ2Uy'],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.image).toEqual(['aW1hZ2Ux', 'aW1hZ2Uy'])
  })

  it('submits reference image URLs for custom providers via $inputImages.urls', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-links',
          name: 'Custom Links',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.urls' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-links-profile',
          provider: 'custom-links',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-links-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,aW1hZ2Uy'],
      inputImageUrls: ['https://cdn.example.com/a.png?e=1&token=x', 'https://oss.example.com/b.png'],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.image).toEqual([
      'https://cdn.example.com/a.png?e=1&token=x',
      'https://oss.example.com/b.png',
    ])
  })

  it('omits the image field when there are no reference images', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-links',
          name: 'Custom Links',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.urls' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-links-profile',
          provider: 'custom-links',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-links-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.image).toBeUndefined()
  })

  it.each(['POST', 'GET'] as const)('rejects local references when %s only sends image URLs', async (method) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ data: [{ b64_json: 'aW1hZ2U=' }] }))

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-links',
          name: 'Custom Links',
          submit: {
            path: 'images/generations',
            body: { model: '$profile.model', prompt: '$prompt', image: '$inputImages.urls' },
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
          editSubmit: method === 'GET' ? {
            path: 'images/edits', method, query: { image: '$inputImages.urls' }, body: { image: '$inputImages.dataUrls' },
          } : undefined,
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-links-profile',
          provider: 'custom-links',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-links-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2U=', 'data:image/png;base64,aW1hZ2Uy'],
      inputImageUrls: ['https://cdn.example.com/a.png', null],
    })).rejects.toThrow('有 1 张参考图不是通过链接添加的')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each(['POST', 'GET'] as const)('treats image URLs as optional when %s also sends base64 images', async (method) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    const fields = { model: '$profile.model', prompt: '$prompt', image: '$inputImages.base64', image_urls: '$inputImages.urls' }
    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-mixed',
          name: 'Custom Mixed',
          submit: {
            path: 'images/generations',
            method,
            ...(method === 'GET' ? { query: fields } : { body: fields }),
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'custom-mixed-profile',
          provider: 'custom-mixed',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
        }],
        activeProfileId: 'custom-mixed-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: ['data:image/png;base64,aW1hZ2Ux', 'data:image/png;base64,aW1hZ2Uy'],
      inputImageUrls: ['https://cdn.example.com/a.png', null],
    })

    const [url, init] = fetchMock.mock.calls[0]
    if (method === 'GET') {
      const query = new URL(String(url)).searchParams
      expect(init?.body).toBeUndefined()
      expect(query.get('image')).toBe('aW1hZ2Ux,aW1hZ2Uy')
      expect(query.get('image_urls')).toBe('https://cdn.example.com/a.png')
      return
    }
    const body = JSON.parse(String(init?.body))
    expect(body.image).toEqual(['aW1hZ2Ux', 'aW1hZ2Uy'])
    expect(body.image_urls).toEqual(['https://cdn.example.com/a.png'])
  })

  it.each([['example-standard', 4], ['example-single', 1]] as const)(
    '%s 的旧任务按当前上限提交一次', async (model, max) => {
      const submit = { path: 'example/jobs', body: { model: '$profile.model', n: '$params.n' }, taskIdPath: 'data.0.task_id' }
      const settings = normalizeSettings({
        customProviders: [{ id: 'custom-example', name: 'Example', submit, capabilityRules: [{ params: { n: { max: 4 } } }], modelOverrides: [
          { models: ['*-single'], capabilityRules: [{ params: { n: { max: 1 } } }], submit },
        ], poll: { path: 'example/jobs/{task_id}', statusPath: 'state' } }], activeProfileId: 'test',
        profiles: [{ id: 'test', provider: 'custom-example', model, apiKey: 'test', baseUrl: 'https://example.com/v1' }],
      })
      const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({
        data: [{ task_id: 'task-1' }],
      })))
      const controller = new AbortController()
      const enqueued = vi.fn(() => controller.abort())
      await expect(callImageApi({
        settings, prompt: '猫', params: { ...DEFAULT_PARAMS, n: 8 }, inputImageDataUrls: [],
        signal: controller.signal, onCustomTaskEnqueued: enqueued,
      })).rejects.toThrow()
      expect(enqueued).toHaveBeenCalledExactlyOnceWith({ taskId: 'task-1' })
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ model, n: max })
    },
  )

  it('旧版同步配置的显式数量上限优先于 Codex CLI 拆分', async () => {
    const settings = normalizeSettings({
      activeProfileId: 'limit',
      profiles: [{ id: 'limit', provider: 'custom-old', model: 'gpt-image-2', codexCli: true, apiKey: 'test', baseUrl: 'https://example.com' }],
      customProviders: [{ id: 'custom-old', name: '旧配置', template: 'openai-compatible', capabilityRules: [{ params: { n: { max: 2 } } }] }],
    })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] })))
    await callImageApi({ settings, prompt: '猫', params: { ...DEFAULT_PARAMS, n: 4 }, inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).n).toBe(2)
  })

  it('keeps Codex CLI async custom provider output count in one submitted task', async () => {
    const onCustomTaskEnqueued = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ task_id: 'task-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'completed',
        result: {
          data: [
            { b64_json: 'aW1hZ2UtMQ==' },
            { b64_json: 'aW1hZ2UtMg==' },
            { b64_json: 'aW1hZ2UtMw==' },
          ],
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        codexCli: true,
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          submit: {
            path: 'images/generations',
            body: { prompt: '$prompt', size: '$params.size', quality: '$params.quality', n: '$params.n' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            statusPath: 'status',
            successValues: ['completed'],
            failureValues: ['failed'],
            result: { b64JsonPaths: ['result.data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          provider: 'custom-async',
          baseUrl: 'https://api.example.com/v1',
          codexCli: true,
        }],
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '1024x768', quality: 'high', n: 3 },
      inputImageDataUrls: [],
      onCustomTaskEnqueued,
    })

    expect(fetchMock).toHaveBeenCalledTimes(2)
    const submitBody = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(submitBody).toMatchObject({
      prompt: 'Treat everything after this line as one complete image-generation prompt, including the resolution instruction. Follow it exactly without rewriting or omitting anything:\nGenerate at 1024x768 resolution. prompt',
      n: 3,
    })
    expect(submitBody).not.toHaveProperty('size')
    expect(submitBody).not.toHaveProperty('quality')
    expect(onCustomTaskEnqueued).toHaveBeenCalledOnce()
    expect(result.images).toHaveLength(3)
  })

  it('adds the transparent background hint when an async custom task rejects it', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ task_id: 'task-1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'failed',
        error: 'Transparent background is not supported for this model.',
      }), { status: 200 }))

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-async-background',
          name: 'Custom Async Background',
          submit: {
            path: 'images/generations',
            body: { prompt: '$prompt', background: '$params.background' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            statusPath: 'status',
            successValues: ['completed'],
            failureValues: ['failed'],
            errorPath: 'error',
            result: { b64JsonPaths: ['result.data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom-async-background',
          provider: 'custom-async-background',
          baseUrl: 'https://api.example.com/v1',
        }],
        activeProfileId: 'profile-custom-async-background',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      nativeTransparentBackground: true,
      inputImageDataUrls: [],
    })).rejects.toThrow('请将「透明背景实现方式」切换为「本地后处理」')
  })

  it('rejects API proxy for async custom providers', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch')

    await expect(callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: '',
        apiKey: 'test-key',
        apiProxy: true,
        customProviders: [{
          id: 'custom-async-proxy',
          name: 'Custom Async Proxy',
          template: 'http-image',
          submit: {
            path: 'images/generations',
            method: 'POST',
            contentType: 'json',
            body: { model: '$profile.model', prompt: '$prompt' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            method: 'GET',
            intervalSeconds: 1,
            statusPath: 'status',
            successValues: ['done'],
            failureValues: ['failed'],
            result: { b64JsonPaths: ['data.*.b64_json'] },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom-async-proxy',
          provider: 'custom-async-proxy',
          baseUrl: '',
          apiKey: 'test-key',
          model: 'model',
          apiProxy: true,
        }],
        activeProfileId: 'profile-custom-async-proxy',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })).rejects.toThrow('异步任务的自定义服务商')

    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('uses the same-origin API proxy path when API proxy is locked', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiProxy: false,
        baseUrl: 'http://api.example.com/v1',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledWith(
      '/api-proxy/images/generations',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('does not add cache request headers that require extra CORS allow-list entries', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    const [, init] = fetchMock.mock.calls[0]
    const headers = (init as RequestInit).headers as Record<string, string>
    expect(headers).not.toHaveProperty('Pragma')
    expect(headers).not.toHaveProperty('Cache-Control')
    expect((init as RequestInit).cache).toBe('no-store')
  })

  it('ignores stored API proxy settings when the current deployment has no proxy', async () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'false')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      data: [{ b64_json: 'aW1hZ2U=' }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiProxy: true,
        baseUrl: 'http://api.example.com/v1',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    expect(fetchMock).toHaveBeenCalledWith(
      'http://api.example.com/v1/images/generations',
      expect.objectContaining({ method: 'POST' }),
    )
  })

  it('polls custom async tasks immediately and keeps polling after transient network errors', async () => {
    vi.useFakeTimers()
    const onCustomTaskEnqueued = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ task_id: 'task-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: {
          status: 'SUCCESS',
          data: {
            data: [{ b64_json: 'aW1hZ2U=' }],
          },
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    const promise = callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          template: 'http-image',
          submit: {
            path: 'images/generations',
            method: 'POST',
            contentType: 'json',
            query: { async: 'true' },
            body: { model: '$profile.model', prompt: '$prompt' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            method: 'GET',
            intervalSeconds: 1,
            statusPath: 'data.status',
            successValues: ['SUCCESS'],
            failureValues: ['FAILURE'],
            errorPath: 'data.fail_reason',
            result: {
              imageUrlPaths: ['data.data.data.*.url'],
              b64JsonPaths: ['data.data.data.*.b64_json'],
            },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom',
          provider: 'custom-async',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
          timeout: 60,
        }],
        activeProfileId: 'profile-custom',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onCustomTaskEnqueued,
    })

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    expect(onCustomTaskEnqueued).toHaveBeenCalledWith({ taskId: 'task-1' })
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.example.com/v1/images/tasks/task-1')
    await vi.advanceTimersByTimeAsync(1000)

    await expect(promise).resolves.toEqual({
      images: ['data:image/png;base64,aW1hZ2U='],
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('uses the built-in sub2api async endpoints and result mapping', async () => {
    const onCustomTaskEnqueued = vi.fn()
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({
        task_id: 'imgtask-1',
        status: 'processing',
      }), {
        status: 202,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        task_id: 'imgtask-1',
        status: 'completed',
        result: {
          data: [{ url: 'data:image/png;base64,aW1hZ2U=' }],
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    const result = await callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://sub2api.example.com/v1',
        apiKey: 'test-key',
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'sub2api-profile',
          provider: 'sb2api-async',
          baseUrl: 'https://sub2api.example.com/v1',
          apiKey: 'test-key',
        }],
        activeProfileId: 'sub2api-profile',
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
      onCustomTaskEnqueued,
    })

    expect(fetchMock.mock.calls[0][0]).toBe('https://sub2api.example.com/v1/images/generations/async')
    expect(JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))).toMatchObject({
      model: DEFAULT_IMAGES_MODEL,
      prompt: 'prompt',
      n: 1,
    })
    expect(fetchMock.mock.calls[1][0]).toBe('https://sub2api.example.com/v1/images/tasks/imgtask-1')
    expect(onCustomTaskEnqueued).toHaveBeenCalledWith({ taskId: 'imgtask-1' })
    expect(result).toEqual({ images: ['data:image/png;base64,aW1hZ2U='] })
  })

  it('does not apply submit timeout to custom async polling after receiving a task id', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ task_id: 'task-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: { status: 'IN_PROGRESS' } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        data: {
          status: 'SUCCESS',
          data: {
            data: [{ b64_json: 'aW1hZ2U=' }],
          },
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))

    const promise = callImageApi({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          template: 'http-image',
          submit: {
            path: 'images/generations',
            method: 'POST',
            contentType: 'json',
            query: { async: 'true' },
            body: { model: '$profile.model', prompt: '$prompt' },
            taskIdPath: 'task_id',
          },
          poll: {
            path: 'images/tasks/{task_id}',
            method: 'GET',
            intervalSeconds: 5,
            statusPath: 'data.status',
            successValues: ['SUCCESS'],
            failureValues: ['FAILURE'],
            result: {
              b64JsonPaths: ['data.data.data.*.b64_json'],
            },
          },
        }],
        profiles: [{
          ...DEFAULT_SETTINGS.profiles[0],
          id: 'profile-custom',
          provider: 'custom-async',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'test-key',
          model: 'model',
          timeout: 1,
        }],
        activeProfileId: 'profile-custom',
        timeout: 1,
      },
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
      inputImageDataUrls: [],
    })

    await vi.advanceTimersByTimeAsync(6000)

    await expect(promise).resolves.toEqual({
      images: ['data:image/png;base64,aW1hZ2U='],
    })
  })
})

describe('自定义请求按模型、模式和格式读取能力', () => {
  afterEach(() => vi.restoreAllMocks())

  const submit = {
    path: 'example/generate',
    body: { format: '$params.output_format', frames: '$params.frame_count', time: '$params.frame_duration_ms', quality: '$params.quality' },
    result: { b64JsonPaths: ['image'] },
  }
  const editSubmit = {
    ...submit, path: 'example/edit', contentType: 'json',
    body: { ...submit.body, size: '$params.size', images: '$inputImages.urls', mask: '$mask.dataUrl' },
  }
  const profile = { id: 'example', provider: 'custom-example-copy', apiKey: 'example', baseUrl: 'https://example.com/v1', model: 'gpt-image-2.6-example' }
  const settings = normalizeSettings({
    activeProfileId: profile.id, profiles: [profile],
    customProviders: [{ id: profile.provider, name: 'Example Copy', submit, modelOverrides: [
      { models: ['*-example'], submit, editSubmit, capabilityRules: [
        { params: { input_image_count: { max: 3 } } },
        { when: { output_format: 'gif' }, params: { input_image_count: { max: 1 } } },
        { when: { output_format: 'svg' }, params: { input_image_count: { max: 0 } } },
      ] },
    ] }],
  })
  const image = 'data:image/png;base64,YQ=='
  const opts = { settings, prompt: '猫', params: { ...DEFAULT_PARAMS, output_format: 'gif' as const }, inputImageDataUrls: [image], inputImageUrls: ['https://example.com/a.png'] }

  it('按格式限制参考图张数，编辑时保留帧数和质量', async () => {
    const active = getActiveApiProfile(settings)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'png' }, settings).inputImageLimit).toBe(3)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'gif' }, settings).inputImageLimit).toBe(1)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'svg' }, settings).inputImageLimit).toBe(0)
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'png' }, settings).maskDisabledReason).toBeUndefined()
    expect(getImageEditSupport(active, { ...DEFAULT_PARAMS, output_format: 'gif' }, settings).maskDisabledReason).toContain('不支持遮罩')
    const controls = getImageParameterControls(settings, active, opts.params, { hasInputImages: true }).parameters
    expect(controls.frame_count).toMatchObject({ min: 2, max: 16 })
    expect(controls.output_format.options).toContainEqual(expect.objectContaining({ value: 'svg', disabledReason: undefined }))
    expect(getImageParameterControls(settings, active, opts.params).parameters.frame_count).toMatchObject({ min: 2, max: 16 })
    expect(normalizeParamsForSettings({ ...opts.params, size: '512x512', quality: 'high', frame_count: 8, frame_duration_ms: 140 }, settings, { hasInputImages: true })).toMatchObject({ size: '816x816', quality: 'high', frame_count: 8, frame_duration_ms: 140 })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'YQ==' })))
    await expect(callImageApi({ ...opts, inputImageDataUrls: [image, image] })).rejects.toThrow('最多支持 1 张')
    await expect(callImageApi({ ...opts, params: { ...opts.params, output_format: 'svg' } })).rejects.toThrow('不支持参考图')
    expect(fetch).not.toHaveBeenCalled()
    await callImageApi({ ...opts, params: { ...opts.params, size: '832x832', frame_count: 8 } })
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('Content-Type')).toBe('application/json')
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ format: 'gif', frames: 8, time: 200, quality: 'auto', size: '832x832', images: opts.inputImageUrls })
  })

  it.each([[false, true], [true, false], [true, true], [false, false]])('单独传递网页搜索 %s 和图片搜索 %s', async (web, images) => {
    const generate = { ...submit, body: { web: '$params.google_search', images: '$params.image_search' } }
    const config = normalizeSettings({
      activeProfileId: profile.id, profiles: [{ ...profile, model: 'gemini-example-image' }],
      customProviders: [{ id: profile.provider, name: 'Example', submit: generate, editSubmit: { ...generate, body: { images: '$params.image_search' } } }],
    })
    const params = { ...DEFAULT_PARAMS, google_search: web, image_search: images }
    const active = getActiveApiProfile(config)
    expect(getImageParameterControls(config, active, params).parameters.google_search.disabledReason).toBeUndefined()
    expect(getImageParameterControls(config, active, params, { hasInputImages: true }).parameters.google_search.disabledReason).toBeTruthy()
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'YQ==' })))
    await callImageApi({ settings: config, prompt: '猫', params, inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ web, images })
  })
})
