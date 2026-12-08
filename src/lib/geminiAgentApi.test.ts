import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiProfile, ResponsesOutputItem } from '../types'
import { isGeminiTextModel, usesNativeGeminiTextApi } from '../domain/image'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS } from '../store/settingsSchema'
import {
  buildGeminiAgentContents,
  callGeminiAgentApi,
  callGeminiAgentTitleApi,
  collectVisibleMessageText,
} from './geminiAgentApi'

function createGeminiProfile(overrides: Partial<ApiProfile> = {}): ApiProfile {
  return createDefaultOpenAIProfile({
    id: 'gemini-text',
    provider: 'google',
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: 'gemini-key',
    model: 'gemini-3-pro-preview',
    apiMode: 'images',
    streamImages: false,
    ...overrides,
  })
}

function sseResponse(events: unknown[]) {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  })
}

describe('Gemini text model detection and thinkingConfig compatibility', () => {
  it('detects Google and new-api Gemini text models while excluding image models', () => {
    expect(usesNativeGeminiTextApi({ provider: 'google', apiMode: 'images', model: 'gemini-3-pro-preview' })).toBe(true)
    expect(usesNativeGeminiTextApi({ provider: 'google', apiMode: 'images', model: 'gemini-2.5-flash' })).toBe(true)
    expect(usesNativeGeminiTextApi({ provider: 'google', apiMode: 'images', model: 'gemini-3-pro-image-preview' })).toBe(false)
    expect(usesNativeGeminiTextApi({ provider: 'google', apiMode: 'images', model: 'nano-banana-pro' })).toBe(false)

    expect(usesNativeGeminiTextApi({ provider: 'new-api', apiMode: 'responses', model: 'gemini-3.1-pro-preview' })).toBe(true)
    expect(usesNativeGeminiTextApi({ provider: 'new-api', apiMode: 'responses', model: 'google/gemini-3-flash-preview' })).toBe(true)
    expect(usesNativeGeminiTextApi({ provider: 'new-api', apiMode: 'responses', model: 'gemini-3.1-flash-image-preview' })).toBe(false)
    expect(usesNativeGeminiTextApi({ provider: 'new-api', apiMode: 'responses', model: 'gpt-5' })).toBe(false)
    expect(usesNativeGeminiTextApi({ provider: 'openai', apiMode: 'responses', model: 'gemini-3-pro-preview' })).toBe(false)
  })

  it('enables tool combination only for Gemini 3+ text models', () => {
    expect(isGeminiTextModel('gemini-3-pro-preview')).toBe(true)
    expect(isGeminiTextModel('gemini-3.1-flash-preview')).toBe(true)
    expect(isGeminiTextModel('models/gemini-4-pro')).toBe(true)
    expect(isGeminiTextModel('google/gemini-3.5-pro')).toBe(true)

    expect(isGeminiTextModel('gemini-2.5-pro')).toBe(false)
    expect(isGeminiTextModel('gemini-2.5-flash')).toBe(false)
    expect(isGeminiTextModel('gemini-2.0-flash')).toBe(false)
    expect(isGeminiTextModel('gemini-3-pro-image-preview')).toBe(false)
    expect(isGeminiTextModel('gpt-5')).toBe(false)
  })
})

describe('buildGeminiAgentContents', () => {
  it('omits gemini_tool_call and gemini_tool_response when includeServerSideTools is false', () => {
    const contents = buildGeminiAgentContents([
      { role: 'user', content: [{ type: 'input_text', text: '查一下天气' }] },
      { type: 'gemini_tool_call', call_id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', toolArgs: { queries: ['weather'] } },
      { type: 'gemini_tool_response', call_id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', toolResponse: { results: [] } },
      { role: 'assistant', type: 'message', content: [{ type: 'output_text', text: '今天晴天' }] },
      { role: 'user', content: [{ type: 'input_text', text: '画张晴天图' }] },
    ], { includeServerSideTools: false })
    expect(contents).toEqual([
      { role: 'user', parts: [{ text: '查一下天气' }] },
      { role: 'model', parts: [{ text: '今天晴天' }] },
      { role: 'user', parts: [{ text: '画张晴天图' }] },
    ])
  })

  it('converts user text/images, model messages, server tools, function calls, and merges adjacent same roles', () => {
    const input = [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: '参考图画一只猫' },
          { type: 'input_image', image_url: 'data:image/png;base64,abc123' },
        ],
      },
      {
        type: 'gemini_tool_call',
        call_id: 'tc_1',
        toolType: 'GOOGLE_SEARCH_WEB',
        toolArgs: { queries: ['cat breed'] },
        thoughtSignature: 'sig-tc',
      },
      {
        type: 'gemini_tool_response',
        call_id: 'tc_1',
        toolType: 'GOOGLE_SEARCH_WEB',
        toolResponse: { snippets: ['orange tabby'] },
      },
      {
        role: 'assistant',
        content: [
          { type: 'output_text', text: '正在生成猫咪。', thoughtSignature: 'sig-msg' },
        ],
      },
      {
        type: 'function_call',
        call_id: 'fc_1',
        name: 'generate_image',
        arguments: JSON.stringify({ id: 'cat', prompt: 'orange cat' }),
        thoughtSignature: 'sig-fc',
      },
      {
        type: 'function_call_output',
        call_id: 'fc_1',
        output: JSON.stringify({ id: 'cat', status: 'done' }),
      },
      {
        role: 'user',
        content: [
          { type: 'input_image', image_url: 'data:image/jpeg;base64,imgout' },
          { type: 'input_text', text: '<ref id="round-1-image-1" />' },
        ],
      },
      {
        role: 'user',
        content: [{ type: 'input_text', text: '[System] Continue generating.' }],
      },
    ]

    const contents = buildGeminiAgentContents(input)

    expect(contents).toEqual([
      {
        role: 'user',
        parts: [
          { text: '参考图画一只猫' },
          { inlineData: { mimeType: 'image/png', data: 'abc123' } },
        ],
      },
      {
        role: 'model',
        parts: [
          { toolCall: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['cat breed'] } }, thoughtSignature: 'sig-tc' },
          { toolResponse: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', response: { snippets: ['orange tabby'] } } },
          { text: '正在生成猫咪。', thoughtSignature: 'sig-msg' },
          { functionCall: { id: 'fc_1', name: 'generate_image', args: { id: 'cat', prompt: 'orange cat' } }, thoughtSignature: 'sig-fc' },
        ],
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { id: 'fc_1', name: 'generate_image', response: { id: 'cat', status: 'done' } } },
          { inlineData: { mimeType: 'image/jpeg', data: 'imgout' } },
          { text: '<ref id="round-1-image-1" />' },
          { text: '[System] Continue generating.' },
        ],
      },
    ])
  })

  it('wraps non-object function_call_output values into a JSON object', () => {
    const contents = buildGeminiAgentContents([
      { role: 'user', content: [{ type: 'input_text', text: 'test' }] },
      { type: 'function_call', call_id: 'fc_str', name: 'generate_image', arguments: '{}' },
      { type: 'function_call_output', call_id: 'fc_str', output: 'plain text' },
      { type: 'function_call', call_id: 'fc_arr', name: 'generate_image_batch', arguments: '{}' },
      { type: 'function_call_output', call_id: 'fc_arr', output: '[1,2]' },
    ])

    expect(contents[2].parts[0]).toEqual({
      functionResponse: { id: 'fc_str', name: 'generate_image', response: { result: 'plain text' } },
    })
    expect(contents[4].parts[0]).toEqual({
      functionResponse: { id: 'fc_arr', name: 'generate_image_batch', response: { result: [1, 2] } },
    })
  })

  it('adds sentinel thoughtSignature only to the first missing functionCall across multi-step current-turn continuations', () => {
    const contents = buildGeminiAgentContents([
      // 历史回合（无签名，不应强行补伪签名）
      { role: 'user', content: [{ type: 'input_text', text: '第一轮画猫' }] },
      { type: 'function_call', call_id: 'hist_fc', name: 'generate_image', arguments: '{"id":"hist","prompt":"cat"}' },
      { type: 'function_call_output', call_id: 'hist_fc', output: '{"id":"hist","status":"done"}' },
      { role: 'assistant', content: [{ type: 'output_text', text: '第一轮完成' }] },
      // 当前回合：step 1 缺失签名（并行两个 function_call），step 2 已有真实签名，step 3 再次缺失签名
      { role: 'user', content: [{ type: 'input_text', text: '第二轮画多只狗' }] },
      { type: 'function_call', call_id: 'cur_fc_1', name: 'generate_image', arguments: '{"id":"d1","prompt":"dog 1"}' },
      { type: 'function_call', call_id: 'cur_fc_2', name: 'generate_image', arguments: '{"id":"d2","prompt":"dog 2"}' },
      { type: 'function_call_output', call_id: 'cur_fc_1', output: '{"id":"d1","status":"done"}' },
      { type: 'function_call_output', call_id: 'cur_fc_2', output: '{"id":"d2","status":"done"}' },
      { role: 'user', content: [{ type: 'input_text', text: '[System] Continue' }] },
      { type: 'function_call', call_id: 'cur_fc_3', name: 'continue_generation', arguments: '{"reason":"next"}', thoughtSignature: 'real-sig' },
      { type: 'function_call_output', call_id: 'cur_fc_3', output: '{"status":"continued"}' },
      { role: 'user', content: [{ type: 'input_text', text: '[System] Continue 2' }] },
      { type: 'function_call', call_id: 'cur_fc_4', name: 'generate_image', arguments: '{"id":"d3","prompt":"dog 3"}' },
      { type: 'function_call_output', call_id: 'cur_fc_4', output: '{"id":"d3","status":"done"}' },
    ])

    expect(contents[1].parts[0].thoughtSignature).toBeUndefined()
    expect(contents[5].parts[0].thoughtSignature).toBe('skip_thought_signature_validator')
    expect(contents[5].parts[1].thoughtSignature).toBeUndefined()
    expect(contents[7].parts[0].thoughtSignature).toBe('real-sig')
    expect(contents[9].parts[0].thoughtSignature).toBe('skip_thought_signature_validator')
  })
})

describe('callGeminiAgentApi', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('sends v1beta request with x-goog-api-key, cleaned functionDeclarations, web search + urlContext for Gemini 3+, and thinkingLevel', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      responseId: 'resp_gem_1',
      candidates: [{
        content: {
          role: 'model',
          parts: [
            { text: 'internal reasoning', thought: true },
            { text: '你好！' },
          ],
        },
      }],
    }))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ model: 'models/gemini-3-pro-preview', reasoningEffort: 'xhigh', streamImages: false }),
      input: [{ role: 'user', content: [{ type: 'input_text', text: '你好' }] }],
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3-pro-preview:generateContent')
    expect((init?.headers as Record<string, string>)['x-goog-api-key']).toBe('gemini-key')

    const body = JSON.parse(String(init?.body))
    expect(body.systemInstruction.parts[0].text).toContain('generate_image')
    expect(body.systemInstruction.parts[0].text).toContain('web search or webpage reading')
    expect(body.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'XHIGH' } })
    expect(body.toolConfig).toEqual({ includeServerSideToolInvocations: true })
    expect(body.tools).toHaveLength(3)
    expect(body.tools[0].functionDeclarations.map((fn: { name: string }) => fn.name)).toEqual([
      'generate_image',
      'generate_image_batch',
      'continue_generation',
    ])
    expect(JSON.stringify(body.tools[0])).not.toContain('additionalProperties')
    expect(JSON.stringify(body.tools[0])).not.toContain('"strict"')
    expect(body.tools[1]).toEqual({ googleSearch: {} })
    expect(body.tools[2]).toEqual({ urlContext: {} })

    expect(result.responseId).toBe('resp_gem_1')
    expect(result.text).toBe('你好！')
    expect(result.images).toEqual([])
  })

  it('omits googleSearch, urlContext, and toolConfig when tool combination is unsupported, and omits thinkingConfig when reasoningEffort is unset', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }],
    }))

    await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ provider: 'new-api', baseUrl: 'https://relay.example.com/v1', model: 'gemini-2.5-pro' }),
      input: [{ role: 'user', content: [{ type: 'input_text', text: 'hi' }] }],
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://relay.example.com/v1beta/models/gemini-2.5-pro:generateContent')
    const body = JSON.parse(String(init?.body))
    expect(body.tools).toHaveLength(1)
    expect(body.toolConfig).toBeUndefined()
    expect(body.generationConfig).toBeUndefined()
  })

  it('parses SSE stream with thoughts, server tool calls/responses, function calls, tail empty-text signature, and inline + fallback citations', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse([
      {
        responseId: 'resp_stream',
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: 'secret chain of thought', thought: true },
              { toolCall: { id: 'tc_search', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['weather'] } }, thoughtSignature: 'sig-search' },
            ],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { toolResponse: { id: 'tc_search', toolType: 'GOOGLE_SEARCH_WEB', response: { items: ['sunny'] } } },
              { toolCall: { id: 'tc_url', toolType: 'URL_CONTEXT', args: { urls: ['https://example.com/guide'] } } },
            ],
          },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: 'https://weather.example.com', title: 'Weather' } }],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: '今天天气晴朗。' },
              { text: '', thoughtSignature: 'sig-tail' },
              { functionCall: { id: 'fc_img', name: 'generate_image', args: { id: 'sky', prompt: 'sunny sky' } }, thoughtSignature: 'sig-fc' },
            ],
          },
          // protobuf3 省略 startIndex: 0
          groundingMetadata: {
            groundingSupports: [{ segment: { endIndex: 18 }, groundingChunkIndices: [0] }],
          },
          urlContextMetadata: {
            urlMetadata: [{ retrievedUrl: 'https://example.com/guide', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_SUCCESS' }],
          },
        }],
      },
      {
        // 流尾空 metadata 不得清空前序 chunk 收集的 groundingMetadata / urlContextMetadata
        candidates: [{
          content: { role: 'model', parts: [] },
          groundingMetadata: {},
          urlContextMetadata: {},
          finishReason: 'STOP',
        }],
      },
    ]))

    const deltas: string[] = []
    const snapshots: ResponsesOutputItem[][] = []
    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: true, reasoningEffort: 'low' }),
      input: [{ role: 'user', content: [{ type: 'input_text', text: '天气如何并画一张' }] }],
      onTextDelta: (delta) => deltas.push(delta),
      onOutputItems: (items) => snapshots.push(items),
    })

    expect(deltas).toEqual([
      '今天天气晴朗。',
      '\n\n来源：[https://example.com/guide](https://example.com/guide)',
    ])
    expect(result.text).toBe('[今天天气晴朗](https://weather.example.com)。\n\n来源：[https://example.com/guide](https://example.com/guide)')
    expect(result.responseId).toBe('resp_stream')

    // 首个 chunk 产生 in_progress 的 search web_search_call
    expect(snapshots[0].find((item) => item.type === 'web_search_call')).toMatchObject({
      status: 'in_progress',
      action: { type: 'search' },
    })
    // 第二个 chunk 完成 search 并发起 in_progress 的 open_page
    const secondSearchItems = snapshots[1].filter((item) => item.type === 'web_search_call')
    expect(secondSearchItems).toMatchObject([
      { status: 'completed', action: { type: 'search' } },
      { status: 'in_progress', action: { type: 'open_page' } },
    ])

    const finalWebCalls = (result.outputItems ?? []).filter((item) => item.type === 'web_search_call')
    expect(finalWebCalls).toMatchObject([
      { status: 'completed', action: { type: 'search' } },
      { status: 'completed', action: { type: 'open_page' } },
    ])
    expect(result.outputItems).toEqual(expect.arrayContaining([
      expect.objectContaining({
        type: 'gemini_tool_call',
        call_id: 'tc_search',
        toolType: 'GOOGLE_SEARCH_WEB',
        thoughtSignature: 'sig-search',
      }),
      expect.objectContaining({
        type: 'gemini_tool_response',
        call_id: 'tc_search',
        toolType: 'GOOGLE_SEARCH_WEB',
      }),
      expect.objectContaining({
        type: 'function_call',
        call_id: 'fc_img',
        name: 'generate_image',
        arguments: JSON.stringify({ id: 'sky', prompt: 'sunny sky' }),
        thoughtSignature: 'sig-fc',
      }),
    ]))

    const messageItem = (result.outputItems ?? []).find((item) => item.type === 'message')
    expect(messageItem?.content?.[0]).toMatchObject({
      type: 'output_text',
      text: '[今天天气晴朗](https://weather.example.com)。\n\n来源：[https://example.com/guide](https://example.com/guide)',
      thoughtSignature: 'sig-tail',
    })
  })

  it('deduplicates repeated SSE toolCall, toolResponse, and functionCall chunks by server id', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse([
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { toolCall: { id: 'tc_dup', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['cat'] } } },
              { functionCall: { id: 'fc_dup', name: 'generate_image', args: { id: 'cat', prompt: 'orange cat' } } },
            ],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { toolCall: { id: 'tc_dup', toolType: 'GOOGLE_SEARCH_WEB', args: {} }, thoughtSignature: 'sig-tc-merged' },
              { toolResponse: { id: 'tc_dup', toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true } } },
              { toolResponse: { id: 'tc_dup', toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true, count: 1 } } },
              { functionCall: { id: 'fc_dup', name: 'generate_image', args: {} }, thoughtSignature: 'sig-fc-merged' },
            ],
          },
        }],
      },
    ]))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: true }),
      input: 'cat',
    })

    const items = result.outputItems ?? []
    expect(items.filter((item) => item.type === 'web_search_call')).toHaveLength(1)
    expect(items.filter((item) => item.type === 'gemini_tool_call')).toEqual([
      expect.objectContaining({
        call_id: 'tc_dup',
        toolArgs: { queries: ['cat'] },
        thoughtSignature: 'sig-tc-merged',
      }),
    ])
    expect(items.filter((item) => item.type === 'gemini_tool_response')).toEqual([
      expect.objectContaining({
        call_id: 'tc_dup',
        toolResponse: { ok: true, count: 1 },
      }),
    ])
    expect(items.filter((item) => item.type === 'function_call')).toEqual([
      expect.objectContaining({
        call_id: 'fc_dup',
        name: 'generate_image',
        arguments: JSON.stringify({ id: 'cat', prompt: 'orange cat' }),
        thoughtSignature: 'sig-fc-merged',
      }),
    ])
  })

  it('captures standalone thoughtSignature parts without a text key and skips empty unsigned text emits', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse([
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: '' },
              { text: '前段。' },
            ],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [{ text: '' }],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [{ thoughtSignature: 'sig-standalone' }],
          },
        }],
      },
    ]))

    const snapshots: ResponsesOutputItem[][] = []
    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createGeminiProfile({ streamImages: true }),
      input: 'hi',
      onOutputItems: (items) => snapshots.push(items),
    })

    // 第二个 chunk 仅含空无签名 text，不应触发多余的 onOutputItems
    expect(snapshots).toHaveLength(2)
    expect(result.outputItems?.[0]).toMatchObject({
      type: 'message',
      content: [{ type: 'output_text', text: '前段。', thoughtSignature: 'sig-standalone' }],
    })
  })

  it('aligns grounding citations across multiple message segments separated by tool calls', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      candidates: [{
        content: {
          role: 'model',
          parts: [
            { text: '先搜索。' },
            { toolCall: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['tokyo'] } } },
            { toolResponse: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', response: {} } },
            { text: '东京今天晴朗。' },
          ],
        },
        groundingMetadata: {
          groundingChunks: [{ web: { uri: 'https://tokyo.example.com', title: 'Tokyo Weather' } }],
          groundingSupports: [{
            segment: { startIndex: 0, endIndex: 18, text: '东京今天晴朗' },
            groundingChunkIndices: [0],
          }],
        },
      }],
    }))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'tokyo weather',
    })

    const messages = (result.outputItems ?? []).filter((item) => item.type === 'message')
    expect(messages[0]?.content?.[0].text).toBe('先搜索。')
    expect(messages[1]?.content?.[0].text).toBe('[东京今天晴朗](https://tokyo.example.com)。')
    expect(result.text).toBe('先搜索。\n\n[东京今天晴朗](https://tokyo.example.com)。')
  })

  it('falls back to JSON parsing when streaming endpoint returns application/json', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      candidates: [{ content: { role: 'model', parts: [{ text: 'fallback json' }] } }],
    }))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createGeminiProfile({ streamImages: true }),
      input: 'hello',
    })

    expect(fetchMock.mock.calls[0][0]).toContain(':streamGenerateContent?alt=sse')
    expect(result.text).toBe('fallback json')
  })

  it('synthesizes completed web_search_call from groundingMetadata when server toolCall parts are absent and skips duplicate links', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({
      candidates: [{
        content: {
          role: 'model',
          parts: [{ text: '参考资料：https://already.example.com' }],
        },
        groundingMetadata: {
          webSearchQueries: ['example'],
          groundingChunks: [
            { web: { uri: 'https://already.example.com', title: 'Already Linked' } },
            { web: { uri: 'https://extra.example.com', title: 'Extra Source' } },
          ],
        },
      }],
    }))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'search',
    })

    expect(result.outputItems?.[0]).toMatchObject({
      type: 'web_search_call',
      status: 'completed',
      action: { type: 'search' },
    })
    expect(result.text).toBe('参考资料：https://already.example.com\n\n来源：[Extra Source](https://extra.example.com)')
    const messageItem = (result.outputItems ?? []).find((item) => item.type === 'message')
    expect(messageItem?.content?.[0].annotations).toEqual([
      { type: 'url_citation', url: 'https://extra.example.com', title: 'Extra Source' },
    ])
  })

  it('surfaces Gemini SSE error events, promptFeedback block reasons, and abnormal finishReason without output', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(sseResponse([{ error: { message: 'Quota exceeded', code: 429 } }]))
      .mockResolvedValueOnce(Response.json({ promptFeedback: { blockReason: 'SAFETY' } }))
      .mockResolvedValueOnce(Response.json({
        candidates: [{ finishReason: 'PROHIBITED_CONTENT', content: { role: 'model', parts: [] } }],
      }))

    await expect(callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createGeminiProfile({ streamImages: true }),
      input: 'hello',
    })).rejects.toThrow('Quota exceeded')

    await expect(callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'hello',
    })).rejects.toThrow('Gemini 请求被拦截：SAFETY')

    await expect(callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'hello',
    })).rejects.toThrow('Gemini 生成被中止：PROHIBITED_CONTENT')
  })

  it('generates conversation title via callGeminiAgentTitleApi and handles invalid payloads and caller aborts', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: 'thinking', thought: true },
              { text: '<title>橘猫赛博头像</title>' },
            ],
          },
        }],
      }))
      .mockResolvedValueOnce(Response.json({ candidates: [] }))
      .mockImplementationOnce(async (_url, init) => {
        const signal = init?.signal
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })

    const profile = createGeminiProfile({ model: 'gemini-3-flash-preview', reasoningEffort: 'medium', streamImages: true })
    const title = await callGeminiAgentTitleApi({
      profile,
      prompt: '帮我画一只赛博朋克风格的橘猫头像',
      imageDataUrls: ['data:image/png;base64,cmVm'],
    })

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent')
    const body = JSON.parse(String(init?.body))
    expect(body.systemInstruction.parts[0].text).toContain('<title>short title</title>')
    expect(body.tools).toBeUndefined()
    expect(body.contents[0].parts).toEqual([
      { text: expect.stringContaining('帮我画一只赛博朋克风格的橘猫头像') },
      { inlineData: { mimeType: 'image/png', data: 'cmVm' } },
    ])
    expect(body.generationConfig).toEqual({ thinkingConfig: { thinkingLevel: 'MEDIUM' } })
    expect(title).toBe('橘猫赛博头像')

    await expect(callGeminiAgentTitleApi({ profile, prompt: 'invalid' })).rejects.toThrow('Agent 标题接口返回格式无效')

    const abortController = new AbortController()
    const pending = callGeminiAgentTitleApi({ profile, prompt: 'abort me', signal: abortController.signal })
    abortController.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('does not fabricate call_id for anonymous toolCall/toolResponse, merges incremental grounding chunks, and avoids relinking earlier parts', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sseResponse([
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { toolCall: { toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['q1'] } } },
              { toolResponse: { toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true } } },
              { text: '先说一下太阳。' },
            ],
          },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: 'https://a.example.com', title: 'A' } }],
            groundingSupports: [{
              segment: { startIndex: 0, endIndex: 18, text: '先说一下太阳' },
              groundingChunkIndices: [0],
            }],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [{ text: '后文包含月亮与太阳（https://b.example.com）。' }],
          },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: 'https://b.example.com', title: 'B' } }],
            groundingSupports: [{
              segment: { startIndex: 21, endIndex: 64, text: '太阳' },
              groundingChunkIndices: [0],
            }],
          },
        }],
      },
    ]))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: true }),
      input: 'test',
    })

    const gtc = result.outputItems?.find((item) => item.type === 'gemini_tool_call')
    const gtr = result.outputItems?.find((item) => item.type === 'gemini_tool_response')
    expect(gtc?.call_id).toBeUndefined()
    expect(gtr?.call_id).toBeUndefined()

    const replayed = buildGeminiAgentContents([gtc, gtr])
    expect(replayed).toEqual([{
      role: 'model',
      parts: [
        { toolCall: { toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['q1'] } } },
        { toolResponse: { toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true } } },
      ],
    }])

    // 前序分片的引用被保留，且后段已包含 https://b.example.com 时不会回退误标前段文本
    expect(result.text).toContain('[先说一下太阳](https://a.example.com)')
    expect(result.text.match(/https:\/\/b\.example\.com/g)).toHaveLength(1)
  })

  it('maps grounding segment partIndex against original candidate parts and strips inlineData from rawResponsePayload', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      candidates: [{
        content: {
          role: 'model',
          parts: [
            { text: 'internal thought', thought: true },
            { text: '第一段来源', thoughtSignature: 'sig-1' },
            { text: '第二段较长正文', inlineData: { mimeType: 'image/png', data: 'RAW_BASE64_DATA' } },
          ],
        },
        groundingMetadata: {
          groundingChunks: [{ web: { uri: 'https://ref.example.com', title: 'Ref' } }],
          groundingSupports: [{
            segment: { partIndex: 1, startIndex: 0, endIndex: 15 },
            groundingChunkIndices: [0],
          }],
        },
      }],
    }))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'check',
    })

    expect(result.text).toContain('[第一段来源](https://ref.example.com)')
    expect(result.text).not.toContain('[第二段较长正文]')
    expect(result.rawResponsePayload).not.toContain('RAW_BASE64_DATA')
  })

  it('throws on abnormal finishReason after server-side search and ignores trailing FINISH_REASON_UNSPECIFIED', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sseResponse([
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { toolCall: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['test'] } } },
              { toolResponse: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true } } },
            ],
          },
          finishReason: 'PROHIBITED_CONTENT',
        }],
      },
      {
        candidates: [{ finishReason: 'FINISH_REASON_UNSPECIFIED' }],
      },
    ]))

    await expect(callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: true }),
      input: 'blocked after search',
    })).rejects.toThrow('Gemini 生成被中止：PROHIBITED_CONTENT')
  })

  it('aligns streaming post-tool local grounding offsets and avoids relinking pre-tool text when URL already appears later', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(sseResponse([
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: '先查一下太阳。' },
              { toolCall: { id: 'tc_sun', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['sun'] } } },
              { toolResponse: { id: 'tc_sun', toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true } } },
            ],
          },
        }],
      },
      {
        candidates: [{
          content: {
            role: 'model',
            parts: [{ text: '结果：太阳发光（https://b.example.com）。' }],
          },
          groundingMetadata: {
            groundingChunks: [
              { web: { uri: 'https://a.example.com', title: 'A' } },
              { web: { uri: 'https://b.example.com', title: 'B' } },
            ],
            groundingSupports: [
              { segment: { startIndex: 0, endIndex: 15 }, groundingChunkIndices: [0] },
              { segment: { text: '太阳' }, groundingChunkIndices: [1] },
            ],
          },
        }],
      },
    ]))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: true }),
      input: 'sun',
    })

    expect(result.text).toContain('先查一下太阳。')
    expect(result.text).not.toContain('[先查一下太阳]')
    expect(result.text).toContain('[结果：太阳](https://a.example.com)')
    expect(result.text.match(/https:\/\/b\.example\.com/g)).toHaveLength(1)
  })

  it('tracks byte offsets per candidate part when unsigned text parts merge and handles string error events', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: 'internal thought', thought: true },
              { text: '前段文字。' },
              { text: '后段目标。' },
            ],
          },
          groundingMetadata: {
            groundingChunks: [{ web: { uri: 'https://target.example.com', title: 'Target' } }],
            groundingSupports: [{
              segment: { partIndex: 2, startIndex: 0, endIndex: 12 },
              groundingChunkIndices: [0],
            }],
          },
        }],
      }))
      .mockResolvedValueOnce(Response.json({ error: 'Upstream gateway error' }))

    const result = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'merge check',
    })

    expect(result.text).toBe('前段文字。[后段目标](https://target.example.com)。')

    await expect(callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid' },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'string error',
    })).rejects.toThrow('Upstream gateway error')

    // PAYWALL 状态不作为有效来源也不合成 open_page
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({
      candidates: [{
        content: { role: 'model', parts: [{ text: '无法访问该付费页面。' }] },
        urlContextMetadata: {
          urlMetadata: [
            { retrievedUrl: 'https://paywall.example.com', urlRetrievalStatus: 'URL_RETRIEVAL_STATUS_PAYWALL' },
          ],
        },
      }],
    }))
    const paywallRes = await callGeminiAgentApi({
      settings: { ...DEFAULT_SETTINGS, agentApiConfigMode: 'hybrid', agentWebSearch: true },
      profile: createGeminiProfile({ streamImages: false }),
      input: 'paywall',
    })
    expect(paywallRes.text).toBe('无法访问该付费页面。')
    expect(paywallRes.outputItems?.some((item) => item.type === 'web_search_call')).toBe(false)
  })
})

describe('collectVisibleMessageText', () => {
  it('concatenates parts within the same message without separator and joins distinct messages with blank lines', () => {
    const text = collectVisibleMessageText([
      {
        id: 'msg_1',
        type: 'message',
        content: [
          { type: 'output_text', text: '先搜索', thoughtSignature: 'sig-1' },
          { type: 'output_text', text: '一下。' },
        ],
      },
      { id: 'ws_1', type: 'web_search_call', status: 'completed', action: { type: 'search' } },
      {
        id: 'msg_empty',
        type: 'message',
        content: [{ type: 'output_text', text: '', thoughtSignature: 'sig-empty' }],
      },
      {
        id: 'msg_2',
        type: 'message',
        content: [
          { type: 'output_text', text: '查询结果：', thoughtSignature: 'sig-2' },
          { type: 'output_text', text: '晴天。' },
        ],
      },
    ])

    expect(text).toBe('先搜索一下。\n\n查询结果：晴天。')
  })
})
