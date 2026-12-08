import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { getActiveApiProfile, getAgentImageApiProfile, getAgentTextApiProfile, normalizeSettings, DEFAULT_SETTINGS } from '../store/settingsSchema'
import { callImageApi } from '../providers/registry'
import { PROMPT_REWRITE_GUARD_PREFIX } from '../providers/imagePipeline'
import { prepareAgentImageRequest, prepareImageRequest } from '../domain/image'
import { callAgentConversationTitleApi, callAgentResponsesApi, callBatchImageSingle, parseBatchImageCallArguments, parseSingleImageCallArguments } from './agentApi'

describe('parseBatchImageCallArguments', () => {
  it('trims ids and prompts, fills missing ids, and skips empty prompts', () => {
    expect(parseBatchImageCallArguments(JSON.stringify({ images: [
      { id: ' hero ', prompt: ' first prompt ' },
      { id: '   ', prompt: 'blank id' },
      { prompt: 'missing id' },
      { id: 'skipped', prompt: '   ' },
    ] }))).toEqual([
      { id: 'hero', prompt: 'first prompt' },
      { id: 'image_2', prompt: 'blank id' },
      { id: 'image_3', prompt: 'missing id' },
    ])
  })

  it('makes duplicate and colliding ids deterministically unique', () => {
    const args = JSON.stringify({ images: [
      { id: 'same', prompt: 'one' },
      { id: ' same ', prompt: 'two' },
      { id: 'same_2', prompt: 'three' },
      { id: 'same', prompt: 'four' },
    ] })

    expect(parseBatchImageCallArguments(args)).toEqual([
      { id: 'same', prompt: 'one' },
      { id: 'same_2', prompt: 'two' },
      { id: 'same_2_2', prompt: 'three' },
      { id: 'same_3', prompt: 'four' },
    ])
    expect(parseBatchImageCallArguments(args)).toEqual(parseBatchImageCallArguments(args))
  })
})

describe('parseSingleImageCallArguments', () => {
  it('trims id and prompt, defaults blank id, and allows optional prompt when requested', () => {
    expect(parseSingleImageCallArguments(JSON.stringify({ id: ' cover ', prompt: ' hero shot ' }))).toEqual({
      id: 'cover',
      prompt: 'hero shot',
    })
    expect(parseSingleImageCallArguments(JSON.stringify({ id: '   ', prompt: 'hero shot' }))).toEqual({
      id: 'image',
      prompt: 'hero shot',
    })
    expect(parseSingleImageCallArguments(JSON.stringify({ id: ' only-id ' }))).toBeNull()
    expect(parseSingleImageCallArguments(JSON.stringify({ id: ' only-id ' }), { requirePrompt: false })).toEqual({
      id: 'only-id',
      prompt: '',
    })
    expect(parseSingleImageCallArguments('{bad json')).toBeNull()
  })
})

describe('callBatchImageSingle', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it.each([false, true])('selects the batch image tool with Codex CLI mode %s', async (codexCli) => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'ig_test', result: 'aW1hZ2U=' }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    const result = await callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', codexCli, reasoningEffort: 'high' }),
      params: DEFAULT_PARAMS,
      batchItemId: 'image_1',
      prompt: 'prompt',
      referenceImageDataUrls: [],
    })
    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.input).toBe(`${PROMPT_REWRITE_GUARD_PREFIX}\nprompt`)
    expect(body.tool_choice).toBe(codexCli ? 'auto' : 'required')
    expect(body.reasoning).toEqual({ effort: 'high' })
    expect(result.image).not.toBeNull()
  })

  it.each([false, true])('批量 Agent 保留下载失败的结果链接，流式 %s', async (streamImages) => {
    const url = 'https://images.example.com/generated'
    const item = { type: 'image_generation_call', id: 'ig_1', result: { url }, quality: 'high', revised_prompt: '改写' }
    const response = streamImages
      ? new Response('data: ' + JSON.stringify({ type: 'response.output_item.done', item }) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
      : Response.json({ output: [item] })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(response).mockResolvedValueOnce(new Response(null, { status: 404 }))
    const onImageToolCompleted = vi.fn()
    const result = await callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'example', apiMode: 'responses', streamImages }),
      params: DEFAULT_PARAMS, prompt: '原文', batchItemId: 'item', referenceImageDataUrls: [], onImageToolCompleted,
    })
    expect(result).toMatchObject({ error: null, image: { url, actualParams: { quality: 'high' }, revisedPrompt: '改写', downloadError: expect.stringContaining('HTTP 404') } })
    expect(onImageToolCompleted).toHaveBeenCalledExactlyOnceWith(result.image)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('attaches the batch item mask to the image generation tool', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ output: [] })))
    await callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses' }),
      params: DEFAULT_PARAMS, batchItemId: 'masked', prompt: 'edit', referenceImageDataUrls: ['data:image/png;base64,target'],
      maskDataUrl: 'data:image/png;base64,mask',
    })
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body))
    expect(body.tools[0].input_image_mask.image_url).toBe('data:image/png;base64,mask')
    expect(body.input[0].content[1].image_url).toBe('data:image/png;base64,target')
  })

  it('reports the image tool error without a misleading streaming hint', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      error: { message: "Tool choice 'required' must be specified with 'tools' parameter." },
    }), { status: 400, headers: { 'Content-Type': 'application/json' } }))

    const result = await callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: true }),
      params: DEFAULT_PARAMS,
      batchItemId: 'image_1',
      prompt: 'prompt',
      referenceImageDataUrls: [],
    })

    expect(result).toMatchObject({
      batchItemId: 'image_1',
      image: null,
      error: "Tool choice 'required' must be specified with 'tools' parameter.\n提示：当前使用的 API 可能未正确转发图像生成工具，请尝试更换支持该工具的接口或模型。",
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('disables streaming when output_format is svg', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      output: [{ type: 'image_generation_call', id: 'ig_svg', result: 'PHN2Zz48L3N2Zz4=' }],
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      imageGenerationModel: 'gpt-image-2.6-sunburst',
      streamImages: true,
      streamPartialImages: 2,
    })
    const params = { ...DEFAULT_PARAMS, output_format: 'svg' as const }
    const prepared = prepareImageRequest(DEFAULT_SETTINGS, profile, params, 0)

    const result = await callBatchImageSingle({
      settings: DEFAULT_SETTINGS,
      profile,
      params,
      prepared,
      batchItemId: 'svg_item',
      prompt: 'vector icon',
      referenceImageDataUrls: [],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.stream).toBeUndefined()
    expect(body.tools[0].partial_images).toBeUndefined()
    expect(result).toMatchObject({
      batchItemId: 'svg_item',
      error: null,
      image: { toolCallId: 'ig_svg', dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
    })
  })

  it('rejects oversized mask and total input payload before sending fetch', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    const profile = createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses' })
    const oversizedMask = `data:image/png;base64,${'A'.repeat(68 * 1024 * 1024)}`

    const maskResult = await callBatchImageSingle({
      profile,
      params: DEFAULT_PARAMS,
      batchItemId: 'oversized_mask',
      prompt: 'edit',
      referenceImageDataUrls: ['data:image/png;base64,YQ=='],
      maskDataUrl: oversizedMask,
    })

    expect(maskResult).toMatchObject({
      batchItemId: 'oversized_mask',
      image: null,
      error: expect.stringContaining('遮罩文件过大'),
    })

    const largeRef = `data:image/png;base64,${'A'.repeat(50 * 1024 * 1024)}`
    const payloadResult = await callBatchImageSingle({
      profile,
      params: DEFAULT_PARAMS,
      batchItemId: 'oversized_payload',
      prompt: 'edit',
      referenceImageDataUrls: Array.from({ length: 11 }, () => largeRef),
    })

    expect(payloadResult).toMatchObject({
      batchItemId: 'oversized_payload',
      image: null,
      error: expect.stringContaining('图像输入有效负载总大小过大'),
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('clears the outer request timeout after non-streaming JSON before downloading image URLs', async () => {
    vi.useFakeTimers()
    const url = 'https://images.example.com/slow.png'
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 600))
        return Response.json({ output: [{ type: 'image_generation_call', id: 'ig_slow', result: url }] })
      })
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 700))
        return new Response(new Blob(['image'], { type: 'image/png' }))
      })

    const pending = callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: false, timeout: 1 }),
      params: DEFAULT_PARAMS,
      batchItemId: 'slow_download',
      prompt: 'prompt',
      referenceImageDataUrls: [],
    })

    await vi.advanceTimersByTimeAsync(1400)
    const result = await pending
    expect(result).toMatchObject({
      batchItemId: 'slow_download',
      error: null,
      image: { toolCallId: 'ig_slow', sourceUrl: url, dataUrl: 'data:image/png;base64,aW1hZ2U=' },
    })
  })

  it('reports timeout message on request timeout and cancelled message on caller abort', async () => {
    vi.useFakeTimers()
    vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      const signal = (init as RequestInit).signal!
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    }))

    const timedOut = callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: false, timeout: 1 }),
      params: DEFAULT_PARAMS,
      batchItemId: 'timeout_item',
      prompt: 'prompt',
      referenceImageDataUrls: [],
    })
    await vi.advanceTimersByTimeAsync(1100)
    await expect(timedOut).resolves.toMatchObject({
      batchItemId: 'timeout_item',
      image: null,
      error: '请求超时：超过 1 秒仍未完成，请稍后重试或提高超时时间。',
    })

    const caller = new AbortController()
    const cancelled = callBatchImageSingle({
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: false, timeout: 10 }),
      params: DEFAULT_PARAMS,
      batchItemId: 'cancelled_item',
      prompt: 'prompt',
      referenceImageDataUrls: [],
      signal: caller.signal,
    })
    caller.abort()
    await expect(cancelled).resolves.toMatchObject({
      batchItemId: 'cancelled_item',
      image: null,
      error: '请求已取消',
    })
  })
})

describe('callAgentResponsesApi', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('收到响应头后流式停顿时仍按超时中止，并给出中文原因', async () => {
    // 与浏览器一致：信号中止后，读取中的响应体以 signal.reason 报错
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const signal = (init as RequestInit).signal!
      const body = new ReadableStream<Uint8Array>({
        start: (ctrl) => {
          ctrl.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"Hel"}\n\n'))
          signal.addEventListener('abort', () => ctrl.error(signal.reason))
        },
      })
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })
    const profile = createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: true, timeout: 0.05 })

    const err = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: 'prompt',
    }).catch((e) => e)

    expect(err).toMatchObject({ name: 'AbortError', message: '请求超时：超过 0.05 秒仍未完成，请稍后重试或提高超时时间。' })
  })

  it('streams Agent text and requests configured partial images', async () => {
    const streamBody = [
      'data: {"type":"response.output_text.delta","delta":"Hel"}',
      '',
      'data: {"type":"response.output_text.delta","delta":"lo"}',
      '',
      'data: {"type":"response.completed","response":{"id":"resp_1","output":[{"type":"message","content":[{"type":"output_text","text":"Hello"}]},{"type":"image_generation_call","id":"ig_1","result":"ZmluYWw=","size":"1024x1024"}]}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const textDeltas: string[] = []
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
      streamPartialImages: 2,
      reasoningEffort: 'xhigh',
      imageGenerationModel: 'gpt-image-2.5-flare',
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
      onTextDelta: (delta) => textDeltas.push(delta),
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.stream).toBe(true)
    expect(body.reasoning).toEqual({ effort: 'xhigh' })
    expect(body.tools[0].model).toBe('gpt-image-2.5-flare')
    expect(body.tools[0].partial_images).toBe(2)
    expect(textDeltas).toEqual(['Hel', 'lo'])
    expect(result).toMatchObject({
      responseId: 'resp_1',
      text: 'Hello',
      images: [{ toolCallId: 'ig_1', dataUrl: 'data:image/png;base64,ZmluYWw=' }],
    })
  })

  it('reports failed image output item without aborting the ongoing stream', async () => {
    const streamBody = [
      'data: {"type":"response.output_item.added","item":{"id":"ig_fail","type":"image_generation_call","status":"in_progress"},"output_index":0}',
      '',
      'data: {"type":"response.output_item.done","item":{"id":"ig_fail","type":"image_generation_call","status":"failed","error":{"message":"safety rejected"}},"output_index":0}',
      '',
      'data: {"type":"response.output_text.delta","delta":"已跳过失败图片"}',
      '',
      'data: {"type":"response.completed","response":{"id":"resp_1","output":[{"id":"ig_fail","type":"image_generation_call","status":"failed","error":{"message":"safety rejected"}},{"type":"message","content":[{"type":"output_text","text":"已跳过失败图片"}]}]}}',
      '',
      'data: [DONE]',
      '',
    ].join('\n')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const failures: Array<{ toolCallId: string; error: string }> = []
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
      onImageToolFailed: (event) => {
        failures.push(event)
      },
    })

    expect(failures).toEqual([{ toolCallId: 'ig_fail', error: 'safety rejected' }])
    expect(result).toMatchObject({
      responseId: 'resp_1',
      text: '已跳过失败图片',
      images: [],
    })
    expect(result.rawResponsePayload).toContain('resp_1')
  })

  it('passes mask data to the Agent image tool', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: 'OK' }],
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'edit' }] }],
      maskDataUrl: 'data:image/png;base64,bWFzaw==',
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.tools[0].input_image_mask).toEqual({ image_url: 'data:image/png;base64,bWFzaw==' })
  })

  it('requires resolution in Agent prompts and omits the Codex CLI size parameter', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      codexCli: true,
    })

    await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: { ...DEFAULT_PARAMS, size: '1024x1024' },
      input: 'prompt',
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.tools[0].size).toBeUndefined()
    expect(body.tools[0].quality).toBeUndefined()
    expect(body.tools[0].moderation).toBeUndefined()
    expect(body.instructions).toContain('Start every image prompt with exactly "Generate at 1024x1024 resolution." followed by a space.')
  })

  it('混合 Agent 共用一个 Responses 配置时，按文本和图像模型分别发送请求', async () => {
    const imageModel = 'gpt-image-2.6-sunburst'
    const textModel = 'gpt-6.1-sol'
    const config = normalizeSettings({ agentApiConfigMode: 'hybrid', agentTextProfileId: 'mixed', agentImageProfileId: 'mixed',
      profiles: [{ id: 'mixed', provider: 'new-api', apiMode: 'responses', model: [textModel, imageModel].join(', '),
        selectedModel: imageModel, baseUrl: 'https://example.test', apiKey: 'example', streamImages: false }],
    })
    expect(config.profiles[0].apiMode).toBe('responses')
    expect(getActiveApiProfile(config)).toMatchObject({ apiMode: 'images', model: imageModel })
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ output: [{ type: 'function_call', name: 'generate_image', call_id: 'image', arguments: '{"prompt":"画猫"}' }] }))
      .mockResolvedValueOnce(Response.json({ data: [{ b64_json: 'YQ==' }] }))
    const response = await callAgentResponsesApi({ settings: config, profile: getAgentTextApiProfile(config)!, params: DEFAULT_PARAMS, input: '画猫' })
    const prepared = prepareAgentImageRequest(config, getAgentImageApiProfile(config)!, DEFAULT_PARAMS, 0, false)
    const prompt = JSON.parse(String(response.outputItems?.[0].arguments)).prompt
    await callImageApi({ settings: config, prepared, params: DEFAULT_PARAMS, agent: true, prompt, inputImageDataUrls: [] })
    expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(String(init?.body)).model])).toEqual([
      ['https://example.test/v1/responses', textModel],
      ['https://example.test/v1/images/generations', imageModel],
    ])
  })

  it.each(['openai', 'custom-example'])('混合 Agent 按 %s 图像请求的尺寸注入一次提示词', async (provider) => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const config = normalizeSettings({
      activeProfileId: 'image', agentApiConfigMode: 'hybrid', allowPromptRewrite: true,
      profiles: [{ id: 'image', provider, model: 'gpt-image-2.6-example', apiMode: 'images', codexCli: true, baseUrl: 'https://example.com', apiKey: 'example' }],
      customProviders: [{ id: 'custom-example', name: 'Example',
        capabilityRules: [{ when: { mode: 'edit' }, params: { size: false } }],
        submit: { path: 'image', body: { prompt: '$prompt', images: '$inputImages.dataUrls' }, result: { b64JsonPaths: ['data.0.b64_json'] } },
      }],
    })
    const profile = getActiveApiProfile(config)
    const params = { ...DEFAULT_PARAMS, size: '2048x2048' }
    const text = createDefaultOpenAIProfile({ apiMode: 'responses', baseUrl: 'https://example.com', apiKey: 'example' })
    fetch.mockResolvedValueOnce(Response.json({ output: [{ type: 'function_call', name: 'generate_image', arguments: JSON.stringify({ prompt: 'example' }), call_id: 'call-example' }] }))
    const response = await callAgentResponsesApi({ settings: config, profile: text, params, input: 'example' })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).instructions).not.toContain('Generate at')
    const prompt = JSON.parse(String(response.outputItems?.[0].arguments)).prompt
    const requests = provider === 'openai' ? [[], []] : [[], [], ['data:image/png;base64,YQ==']]
    for (const [idx, inputImageDataUrls] of requests.entries()) {
      fetch.mockResolvedValueOnce(Response.json({ data: [{ b64_json: 'YQ==' }] }))
      const prepared = prepareAgentImageRequest(config, profile, params, inputImageDataUrls.length, false)
      await callImageApi({ settings: config, prepared, params, agent: true, prompt: idx === 1 ? 'Generate at 1024x1024 resolution. example' : prompt, inputImageDataUrls })
      const body = JSON.parse(String(fetch.mock.lastCall?.[1]?.body))
      expect(body.prompt).toBe(idx === 2 ? 'example' : 'Generate at 1024x1024 resolution. example')
      expect(prepared.params.size).toBe(idx === 2 ? 'auto' : '1024x1024')
    }
  })

  it('extracts image_generation results from base64 object fields', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'image_generation_call',
        id: 'ig_base64',
        result: { base64: 'ZmlsZQ==' },
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    expect(result.images).toEqual([{
      toolCallId: 'ig_base64',
      dataUrl: 'data:image/png;base64,ZmlsZQ==',
      actualParams: {},
    }])
  })

  it('按工具调用保存链接和 Base64 混合结果', async () => {
    const url = 'https://images.example.com/generated'
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ output: [
        { type: 'image_generation_call', id: 'link', result: url },
        { type: 'image_generation_call', id: 'inline', result: { base64: 'ZmlsZQ==' } },
      ] }))
      .mockResolvedValueOnce(new Response(new Blob(['image'], { type: 'image/png' })))
    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS, profile: createDefaultOpenAIProfile({ apiKey: 'example', apiMode: 'responses' }), params: DEFAULT_PARAMS, input: '原文',
    })
    expect(result.images).toMatchObject([
      { toolCallId: 'link', sourceUrl: url, dataUrl: 'data:image/png;base64,aW1hZ2U=' },
      { toolCallId: 'inline', dataUrl: 'data:image/png;base64,ZmlsZQ==' },
    ])
  })

  it('工具完成事件和最终响应中的同一张图片只下载一次', async () => {
    const url = 'https://images.example.com/expired'
    const item = { id: 'link', type: 'image_generation_call', result: { url } }
    const events = [
      { type: 'response.output_item.done', item },
      { type: 'response.completed', response: { output: [{ ...item, id: undefined }] } },
    ]
    const stream = events.map((event) => 'data: ' + JSON.stringify(event) + '\n\n').join('')
    const fetch = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))
    const onImageToolCompleted = vi.fn()
    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS, profile: createDefaultOpenAIProfile({ apiKey: 'example', apiMode: 'responses', streamImages: true }),
      params: DEFAULT_PARAMS, input: '原文', onImageToolCompleted,
    })
    expect(result.images).toMatchObject([{ toolCallId: 'link', url, downloadError: expect.stringContaining('HTTP 403') }])
    expect(onImageToolCompleted).toHaveBeenCalledExactlyOnceWith(result.images[0])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('完成快照中没有工具 ID 的多张图片各自保留下载结果', async () => {
    const urls = ['https://images.example.com/first', 'https://images.example.com/second']
    const output = urls.map((url) => ({ type: 'image_generation_call', result: { url } }))
    const event = { type: 'response.completed', response: { output } }
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('data: ' + JSON.stringify(event) + '\n\n', { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(new Blob(['image'], { type: 'image/png' })))
    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS, profile: createDefaultOpenAIProfile({ apiKey: 'example', apiMode: 'responses', streamImages: true }),
      params: DEFAULT_PARAMS, input: '原文',
    })
    expect(result.images).toMatchObject([
      { url: urls[0], downloadError: expect.stringContaining('HTTP 404') },
      { sourceUrl: urls[1], dataUrl: 'data:image/png;base64,aW1hZ2U=' },
    ])
  })

  it('已收到结果链接时保留流尾断连前完成的工具结果', async () => {
    const url = 'https://images.example.com/generated'
    const item = { id: 'ig_1', type: 'image_generation_call', result: url }
    const chunks = [
      { type: 'response.created', response: { id: 'resp_1', output: [] } },
      { type: 'response.output_item.done', item },
    ]
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const event = chunks.shift()
        if (event) controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(event) + '\n\n'))
        else controller.error(new TypeError('connection reset'))
      },
    })
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }))
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS, profile: createDefaultOpenAIProfile({ apiKey: 'example', apiMode: 'responses', streamImages: true }),
      params: DEFAULT_PARAMS, input: '原文',
    })
    expect(result.images).toMatchObject([{ toolCallId: 'ig_1', url, downloadError: expect.stringContaining('HTTP 404') }])
  })

  it('主动停止 Agent 图片下载时取消任务', async () => {
    const controller = new AbortController()
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ output: [{ type: 'image_generation_call', result: 'https://images.example.com/image' }] }))
      .mockImplementationOnce(async (_url, init) => {
        controller.abort()
        throw init?.signal?.reason
      })
    const request = callAgentResponsesApi({
      settings: DEFAULT_SETTINGS, profile: createDefaultOpenAIProfile({ apiKey: 'example', apiMode: 'responses' }),
      params: DEFAULT_PARAMS, input: '原文', signal: controller.signal,
    })
    await expect(request).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('stops reading a stream when the caller aborts after output starts', async () => {
    const streamBody = [
      'data: {"type":"response.output_text.delta","delta":"Hel"}',
      '',
      '',
    ].join('\n')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(streamBody))
        controller.close()
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    }))
    const textDeltas: string[] = []
    const abortController = new AbortController()
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
    })

    await expect(callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
      signal: abortController.signal,
      onTextDelta: (delta) => {
        textDeltas.push(delta)
        abortController.abort()
      },
    })).rejects.toMatchObject({ name: 'AbortError' })

    expect(textDeltas).toEqual(['Hel'])
  })

  it('generates a short conversation title without image tools', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: '<title>生成猫咪头像</title>' }],
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      streamImages: true,
      reasoningEffort: 'max',
    })

    const title = await callAgentConversationTitleApi({
      settings: DEFAULT_SETTINGS,
      profile,
      prompt: '帮我生成一张橘猫头像，要赛博朋克风格',
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.instructions).toContain('<title>short title</title>')
    expect(body.reasoning).toEqual({ effort: 'max' })
    expect(body.max_output_tokens).toBeUndefined()
    expect(body.tools).toBeUndefined()
    expect(body.stream).toBeUndefined()
    expect(body.input[0].content[0].text).toContain('帮我生成一张橘猫头像，要赛博朋克风格')
    expect(title).toBe('生成猫咪头像')
  })

  it('requests web search and applies citations', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      id: 'resp_search',
      output: [
        {
          type: 'web_search_call',
          id: 'ws_1',
          status: 'completed',
          action: { type: 'search', query: 'OpenAI web search docs' },
        },
        {
          type: 'message',
          content: [{
            type: 'output_text',
            text: 'See OpenAI docs.',
            annotations: [{
              type: 'url_citation',
              start_index: 4,
              end_index: 15,
              url: 'https://platform.openai.com/docs',
              title: 'OpenAI Docs',
            }],
          }],
        },
      ],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    const result = await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentWebSearch: true },
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    const [, init] = fetchMock.mock.calls[0]
    const body = JSON.parse(String((init as RequestInit).body))
    expect(body.tools).toEqual(expect.arrayContaining([{ type: 'web_search' }]))
    expect(result.text).toBe('See [OpenAI docs](https://platform.openai.com/docs).')
    expect(result.outputItems?.[0]).toMatchObject({ type: 'web_search_call', status: 'completed' })
  })

  it('injects configurable math formatting instructions', async () => {
    const createResponse = () => new Response(JSON.stringify({
      output: [{
        type: 'message',
        content: [{ type: 'output_text', text: 'OK' }],
      }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => createResponse())
    const profile = createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
    })

    await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    let body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.instructions).toContain('## Math formatting')
    expect(body.instructions).toContain('Use `$...$` for inline formulas.')

    await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentMathFormattingPrompt: false },
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'prompt' }] }],
    })

    body = JSON.parse(String((fetchMock.mock.calls[1][1] as RequestInit).body))
    expect(body.instructions).not.toContain('## Math formatting')
  })

  it("does not duplicate the assistant message item when response.completed lacks an item id", async () => {
    // `response.completed` can repeat the streamed item without id; it should merge, not append.
    const itemId = "msg_abc123"
    const streamBody = [
      `data: {"type":"response.created","response":{"id":"resp_1","output":[]}}`,
      ``,
      `data: {"type":"response.output_item.added","item":{"id":"${itemId}","type":"message","status":"in_progress","content":[],"role":"assistant"}}`,
      ``,
      `data: {"type":"response.output_text.delta","delta":"hi","item_id":"${itemId}"}`,
      ``,
      `data: {"type":"response.output_text.delta","delta":"!","item_id":"${itemId}"}`,
      ``,
      `data: {"type":"response.output_item.done","item":{"id":"${itemId}","type":"message","status":"completed","content":[{"type":"output_text","text":"hi!"}],"role":"assistant"}}`,
      ``,
      `data: {"type":"response.completed","response":{"id":"resp_1","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"hi!"}]}]}}`,
      ``,
      `data: [DONE]`,
      ``,
    ].join("\n")
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(streamBody, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }))
    const outputItemSnapshots: number[] = []
    const profile = createDefaultOpenAIProfile({
      apiKey: "test-key",
      apiMode: "responses",
      streamImages: true,
    })

    const result = await callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile,
      params: DEFAULT_PARAMS,
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
      onOutputItems: (items) => outputItemSnapshots.push(items.length),
    })

    const messageItems = (result.outputItems ?? []).filter((item) => item.type === "message")
    expect(messageItems).toHaveLength(1)
    expect(result.text).toBe("hi!")
    expect(outputItemSnapshots[outputItemSnapshots.length - 1]).toBe(1)
  })

  it('clears the outer request timeout after non-streaming JSON before downloading images', async () => {
    vi.useFakeTimers()
    const url = 'https://images.example.com/agent-slow.png'
    vi.spyOn(globalThis, 'fetch')
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 600))
        return Response.json({
          id: 'resp_slow',
          output: [{ type: 'image_generation_call', id: 'ig_slow', result: url }],
        })
      })
      .mockImplementationOnce(async () => {
        await new Promise((resolve) => setTimeout(resolve, 700))
        return new Response(new Blob(['image'], { type: 'image/png' }))
      })

    const pending = callAgentResponsesApi({
      settings: DEFAULT_SETTINGS,
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses', streamImages: false, timeout: 1 }),
      params: DEFAULT_PARAMS,
      input: 'prompt',
    })

    await vi.advanceTimersByTimeAsync(1400)
    const result = await pending
    expect(result.images).toMatchObject([
      { toolCallId: 'ig_slow', sourceUrl: url, dataUrl: 'data:image/png;base64,aW1hZ2U=' },
    ])
  })

  it('clamps agentMaxToolRounds in Agent instructions to the shared upper bound', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
    }))

    await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentMaxToolRounds: 999 },
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses' }),
      params: DEFAULT_PARAMS,
      input: 'prompt',
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.instructions).toContain('Current maximum tool-use rounds for this Agent turn: 50.')
  })

  it('strips Gemini-only tool items and thoughtSignature fields before sending input to OpenAI Responses API', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      output: [{ type: 'message', content: [{ type: 'output_text', text: 'OK' }] }],
    }))

    await callAgentResponsesApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createDefaultOpenAIProfile({ apiKey: 'test-key', apiMode: 'responses' }),
      params: DEFAULT_PARAMS,
      input: [
        { role: 'user', content: [{ type: 'input_text', text: '第一轮' }] },
        { type: 'gemini_tool_call', call_id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', toolArgs: { queries: ['cat'] }, thoughtSignature: 'sig-tc' },
        { type: 'gemini_tool_response', call_id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', toolResponse: { ok: true } },
        {
          role: 'assistant',
          thoughtSignature: 'sig-msg',
          content: [
            { type: 'output_text', text: '已搜索完成', thoughtSignature: 'sig-text' },
            { type: 'output_text', text: '', thoughtSignature: 'sig-tail' },
          ],
        },
        {
          role: 'assistant',
          content: [{ type: 'output_text', text: '', thoughtSignature: 'sig-only' }],
        },
        { type: 'function_call', id: 'gemini_turn_1_fc_1', call_id: 'fc_1', name: 'generate_image', arguments: '{"id":"cat","prompt":"cat"}', thoughtSignature: 'sig-fc' },
        { type: 'function_call_output', call_id: 'fc_1', output: '{"id":"cat","status":"done"}' },
        { type: 'function_call', id: 'fc_openai_1', call_id: 'call_openai_1', name: 'continue_generation', arguments: '{"reason":"next"}' },
        { type: 'function_call_output', call_id: 'call_openai_1', output: '{"status":"continued"}' },
      ],
    })

    const body = JSON.parse(String((fetchMock.mock.calls[0][1] as RequestInit).body))
    expect(body.input).toEqual([
      { role: 'user', content: [{ type: 'input_text', text: '第一轮' }] },
      { role: 'assistant', content: [{ type: 'output_text', text: '已搜索完成' }] },
      { type: 'function_call', call_id: 'fc_1', name: 'generate_image', arguments: '{"id":"cat","prompt":"cat"}' },
      { type: 'function_call_output', call_id: 'fc_1', output: '{"id":"cat","status":"done"}' },
      { type: 'function_call', id: 'fc_openai_1', call_id: 'call_openai_1', name: 'continue_generation', arguments: '{"reason":"next"}' },
      { type: 'function_call_output', call_id: 'call_openai_1', output: '{"status":"continued"}' },
    ])
    expect(JSON.stringify(body.input)).not.toContain('thoughtSignature')
    expect(JSON.stringify(body.input)).not.toContain('gemini_tool_')
  })
})
