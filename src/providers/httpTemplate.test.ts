import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type CustomProviderDefinition, type CustomProviderPollMapping } from '../types'
import { prepareImageRequest } from '../domain/image'
import { createDefaultOpenAIProfile } from './profileConfig'
import { DEFAULT_SETTINGS } from '../store/settingsSchema'
import * as proxy from '../lib/devProxy'
import { PROMPT_REWRITE_GUARD_PREFIX, TRANSPARENT_BACKGROUND_UNSUPPORTED_HINT, type CallApiOptions } from './imagePipeline'
import * as platform from '../lib/platform'
import {
  callCustomHttpImageApi, createCustomProviderContext, getAllByPath, getCustomQueuedImageResult,
  pollCustomTaskResult, resolveTemplateValue,
} from './httpTemplate'

const profile = createDefaultOpenAIProfile({
  provider: 'example', model: 'example/model', baseUrl: 'https://api.example.test/v1',
  apiKey: 'example', apiProxy: false, codexCli: false, responseFormatB64Json: true,
})
const poll: CustomProviderPollMapping = {
  path: 'jobs/{task_id}', statusPath: 'job.state', intervalSeconds: 2,
  successValues: ['done'], failureValues: ['failed'], errorPath: 'job.reason',
  result: { b64JsonPaths: ['job.images.*.data'] },
}
const provider: CustomProviderDefinition = {
  id: 'example', name: 'Example',
  submit: {
    path: 'generate/{model}?version=2',
    query: { count: '$params.n', missing: '$missing' },
    body: { prompt: '$prompt', n: '$params.n', format: '$params.output_format' },
    result: { b64JsonPaths: ['images.*.data'] },
  },
}
const completed = { job: { state: 'done', images: [{ data: 'YQ==' }] } }
const image = 'data:image/png;base64,YQ=='

function prepare(providerDefinition = provider, overrides: Partial<CallApiOptions> = {}) {
  const opts: CallApiOptions = {
    settings: { ...DEFAULT_SETTINGS, customProviders: [providerDefinition] },
    prompt: '画一座桥', params: DEFAULT_PARAMS, inputImageDataUrls: [], ...overrides,
  }
  const { output } = prepareImageRequest(opts.settings, profile, opts.params, opts.inputImageDataUrls.length)
  if (!output.request) throw new Error('示例服务商缺少请求映射')
  return { opts, output, request: output.request }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('getAllByPath', () => {
  const data = { pages: [
    { groups: '{"first":[{"id":1},{"id":2}],"second":[{"id":3}]}' },
    { groups: '[invalid' }, null, { groups: { third: '[{"id":4}]' } },
  ] }

  it('按顺序展开数组和对象，并解析路径中的 JSON 字符串', () => {
    expect(getAllByPath(data, 'pages.*.groups.*.*.id')).toEqual([1, 2, 3, 4])
    expect(getAllByPath(data, 'pages.0.groups.first.1.id')).toEqual([2])
  })

  it('跳过缺失节点、无效 JSON 和越界下标，空路径保留根节点', () => {
    expect(getAllByPath(data, 'pages.*.missing')).toEqual([])
    expect(getAllByPath(data, 'pages.8.groups')).toEqual([])
    expect(getAllByPath(data.pages, undefined)).toEqual([data.pages])
  })
})

describe('resolveTemplateValue', () => {
  const context = {
    params: { n: 1, missing: null, enabled: false },
    inputImages: { urls: ['http://example.test/a', image, null, 'blob:example', 'https://example.test/b'] },
  }

  it('保留变量的类型，过滤参考图链接并省略空字段', () => {
    const template = {
      list: ['$params.n', null, '$params.missing', '$params.enabled'],
      urls: '$inputImages.urls', missing: '$params.missing', empty: ['$missing'], literal: 'params.n',
    }
    expect(resolveTemplateValue(template, context)).toStrictEqual({
      list: [1, false], urls: ['http://example.test/a', 'https://example.test/b'], literal: 'params.n',
    })
    expect(resolveTemplateValue({ urls: '$inputImages.urls' }, { inputImages: { urls: [image] } })).toStrictEqual({})
  })

  it('omitValues 只省略类型和值都相同的变量', () => {
    const body = { count: '$params.n', enabled: '$params.enabled' }
    expect(resolveTemplateValue(body, context, { '$params.n': ['1', 2], '$params.enabled': ['false', true] }))
      .toStrictEqual({ count: 1, enabled: false })
    expect(resolveTemplateValue(body, context, { '$params.n': [1], '$params.enabled': [false] })).toStrictEqual({})
  })
})

describe('createCustomProviderContext', () => {
  it.each([[true, false, true], [true, true, false], [false, false, false]])(
    'codexCli=%s、allowPromptRewrite=%s 时提示词保护为 %s', (codexCli, allowPromptRewrite, guarded) => {
      const { opts, output } = prepare()
      const ctx = createCustomProviderContext({ ...opts, settings: { ...opts.settings, allowPromptRewrite } }, { ...profile, codexCli }, output)
      expect(ctx.prompt).toBe(guarded ? `${PROMPT_REWRITE_GUARD_PREFIX}\n${opts.prompt}` : opts.prompt)
    },
  )

  it('省略禁用的 n、output_format 以及 Seedream 的自定义比例', () => {
    const { opts, output } = prepare()
    const ctx = createCustomProviderContext(opts, profile, {
      ...output, family: 'seedream',
      requestData: { ...output.requestData, aspect_ratio: 'custom', size: '2048x1536', resolution: '2K' },
      disabledReason: (key) => key === 'n' || key === 'output_format' ? '模型固定参数' : undefined,
    })
    expect(resolveTemplateValue({
      count: '$params.n', format: '$params.output_format', ratio: '$params.aspect_ratio',
      pixels: '$size.pixels', upper: '$resolution.upper', lower: '$resolution.lower',
    }, ctx)).toStrictEqual({ pixels: '2048x1536', upper: '2K', lower: '2k' })
    expect(createCustomProviderContext(opts, profile, {
      ...output, requestData: { ...output.requestData, size: 'auto' },
    }).size.pixels).toBeUndefined()
  })

  it('sub2api 编辑表单使用 JSON 字符串，生成请求保留 SVG 对象', () => {
    const { opts, output } = prepare()
    const svgProfile = { ...profile, provider: 'sb2api-async', svgModel: 'example-svg', svgReasoningEffort: 'high' as const }
    const svgOutput = { ...output, requestData: { ...output.requestData, output_format: 'svg' } }
    const svg = { model: 'example-svg', reasoning: { effort: 'high' } }
    expect(createCustomProviderContext(opts, svgProfile, svgOutput).params.svg).toEqual(svg)
    expect(createCustomProviderContext({ ...opts, inputImageDataUrls: [image] }, svgProfile, svgOutput).params.svg)
      .toBe(JSON.stringify(svg))
  })
})

describe('pollCustomTaskResult', () => {
  it('立即首次轮询，从待处理状态按配置间隔轮询直到取得图片', async () => {
    vi.useFakeTimers()
    const fetch = vi.spyOn(platform, 'apiFetch')
      .mockResolvedValueOnce(Response.json({ job: { state: 'pending' } }))
      .mockResolvedValueOnce(Response.json(completed))
    const result = pollCustomTaskResult(profile, poll, 'a/b', 'image/png')
    expect(fetch).toHaveBeenCalledWith('https://api.example.test/v1/jobs/a%2Fb', expect.objectContaining({ method: 'GET' }))
    await vi.advanceTimersByTimeAsync(1999)
    expect(fetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    await expect(result).resolves.toEqual({ images: [image] })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([408, 429, 500, 503])('HTTP %i 会释放响应体并重试', async (status) => {
    vi.useFakeTimers()
    const cancel = vi.fn()
    const failed = new Response(new ReadableStream({ cancel }), { status })
    const fetch = vi.spyOn(platform, 'apiFetch')
      .mockResolvedValueOnce(failed).mockResolvedValueOnce(Response.json(completed))
    const result = pollCustomTaskResult(profile, poll, '1', 'image/png')
    await vi.advanceTimersByTimeAsync(2000)
    await expect(result).resolves.toEqual({ images: [image] })
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  it.each([new TypeError('Failed to fetch'), new platform.FetchConnectError('服务不可达')])(
    '网络中断后重试（%s）', async (err) => {
      vi.useFakeTimers()
      vi.spyOn(platform, 'apiFetch').mockRejectedValueOnce(err).mockResolvedValueOnce(Response.json(completed))
      const result = pollCustomTaskResult(profile, poll, '1', 'image/png')
      await vi.advanceTimersByTimeAsync(2000)
      await expect(result).resolves.toEqual({ images: [image] })
    },
  )

  it('失败状态优先读取 errorPath，追加原生透明背景提示', async () => {
    const reason = 'Transparent background is not supported for this model.'
    vi.spyOn(platform, 'apiFetch').mockResolvedValueOnce(Response.json({
      job: { state: 'failed', reason }, message: 'fallback',
    }))
    await expect(pollCustomTaskResult(profile, poll, '1', 'image/png'))
      .rejects.toThrow(`${reason}\n${TRANSPARENT_BACKGROUND_UNSUPPORTED_HINT}`)
  })

  it('等待下次轮询时取消会立即返回取消原因并清除定时器', async () => {
    vi.useFakeTimers()
    const fetch = vi.spyOn(platform, 'apiFetch').mockResolvedValue(Response.json({ job: { state: 'pending' } }))
    const controller = new AbortController()
    const result = pollCustomTaskResult(profile, poll, '1', 'image/png', controller.signal)
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(1)
    controller.abort()
    await expect(result).rejects.toBe(controller.signal.reason)
    expect(vi.getTimerCount()).toBe(0)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})

describe('callCustomHttpImageApi', () => {
  it('按映射提交 JSON、编码查询参数并同步提取图片', async () => {
    const { opts, output, request } = prepare(provider, { onResultReceived: vi.fn() })
    const fetch = vi.spyOn(platform, 'apiFetch').mockResolvedValueOnce(Response.json({ images: [{ data: 'YQ==' }] }))
    await expect(callCustomHttpImageApi(opts, profile, request, output)).resolves.toEqual({ images: [image] })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://api.example.test/v1/generate/example%2Fmodel?version=2&count=1')
    expect(init).toMatchObject({ method: 'POST', headers: { Authorization: 'Bearer example', 'Content-Type': 'application/json' } })
    expect(JSON.parse(String(init?.body))).toStrictEqual({ prompt: opts.prompt, n: 1, format: 'png', response_format: 'b64_json' })
    expect(opts.onResultReceived).toHaveBeenCalledTimes(1)
  })

  it('编辑映射把参考图和模板字段写入 multipart', async () => {
    const { opts, output, request } = prepare({
      ...provider,
      editSubmit: { ...provider.submit, path: 'edit', contentType: 'multipart', files: [{ field: 'ref', source: 'inputImages' }] },
    }, { inputImageDataUrls: [image] })
    const fetch = vi.spyOn(platform, 'apiFetch').mockResolvedValueOnce(Response.json({ images: [{ data: 'YQ==' }] }))
    await expect(callCustomHttpImageApi(opts, profile, request, output)).resolves.toEqual({ images: [image] })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://api.example.test/v1/edit?count=1')
    expect(init?.headers).toEqual({ Authorization: 'Bearer example' })
    const form = init?.body as FormData
    expect(form.get('prompt')).toBe(opts.prompt)
    expect(form.get('response_format')).toBe('b64_json')
    expect(form.get('ref')).toMatchObject({ name: 'input-1.png', type: 'image/png', size: 1 })
  })

  it('从 taskIdPath 提取数字 ID 并在首次轮询前通知调用者', async () => {
    const onCustomTaskEnqueued = vi.fn()
    const { opts, output, request } = prepare({
      ...provider, submit: { ...provider.submit, taskIdPath: 'queue.0.id' }, poll,
    }, { onCustomTaskEnqueued })
    vi.spyOn(platform, 'apiFetch')
      .mockResolvedValueOnce(Response.json({ queue: [{ id: 42 }] }))
      .mockImplementationOnce(async (url) => {
        expect(onCustomTaskEnqueued).toHaveBeenCalledExactlyOnceWith({ taskId: '42' })
        expect(url).toBe('https://api.example.test/v1/jobs/42')
        return Response.json(completed)
      })
    await expect(callCustomHttpImageApi(opts, profile, request, output)).resolves.toEqual({ images: [image] })
  })

  it.each(['taskIdPath', 'poll'])('启用 API 代理时在提交前拦截带 %s 的配置', async (field) => {
    vi.spyOn(proxy, 'shouldUseApiProxy').mockReturnValue(true)
    const fetch = vi.spyOn(platform, 'apiFetch')
    const { opts, output, request } = prepare(field === 'poll'
      ? { ...provider, poll } : { ...provider, submit: { ...provider.submit, taskIdPath: 'id' } })
    await expect(callCustomHttpImageApi(opts, { ...profile, apiProxy: true }, request, output))
      .rejects.toThrow('API 代理暂不支持使用异步任务的自定义服务商')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('缺少任务 ID 时保留原始响应', async () => {
    const { opts, output, request } = prepare({ ...provider, submit: { ...provider.submit, taskIdPath: 'id' }, poll })
    const body = { queue: [] }
    vi.spyOn(platform, 'apiFetch').mockResolvedValueOnce(Response.json(body))
    await expect(callCustomHttpImageApi(opts, profile, request, output)).rejects.toMatchObject({
      message: expect.stringContaining('taskIdPath'), rawResponsePayload: JSON.stringify(body, null, 2),
    })
  })
})

it('恢复任务时采用模型匹配的轮询映射和输出格式', async () => {
  const fetch = vi.spyOn(platform, 'apiFetch').mockResolvedValueOnce(Response.json(completed))
  const result = await getCustomQueuedImageResult(profile, {
    ...provider, modelOverrides: [{ models: ['example/*'], submit: provider.submit, poll }],
  }, 'saved', { ...DEFAULT_PARAMS, output_format: 'webp' })
  expect(fetch.mock.calls[0][0]).toBe('https://api.example.test/v1/jobs/saved')
  expect(result.images).toEqual(['data:image/webp;base64,YQ=='])
})
