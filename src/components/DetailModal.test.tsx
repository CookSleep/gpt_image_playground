// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import type { PrivacyInputSnapshot } from '../lib/privacyMode'
import { useStore } from '../store'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { normalizeParamsForSettings, prepareImageRequest } from '../domain/image'
import { setLanguage } from '../lib/i18n'
import { callImageApi } from '../providers/registry'
import DetailModal from './DetailModal'
import TaskCard from './TaskCard'

vi.mock('../lib/imageCache', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/imageCache')>(),
  ensureImageCached: async () => undefined,
  ensureImageDimensionsCached: async () => undefined,
  ensureImageThumbnailCached: async () => undefined,
  subscribeImageThumbnail: () => () => {},
}))

vi.mock('../store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store')>()
  return {
    ...actual,
    useStore: Object.assign(
      (selector: (state: ReturnType<typeof actual.useStore.getState>) => unknown) => selector(actual.useStore.getState()),
      actual.useStore,
    ),
  }
})

function renderTask(overrides: Partial<TaskRecord>) {
  const task: TaskRecord = {
    id: 'example-task', prompt: 'example', params: DEFAULT_PARAMS,
    inputImageIds: [], outputImages: [], status: 'done', error: null,
    createdAt: 0, finishedAt: 1, elapsed: 1,
    ...overrides,
  }
  useStore.setState({ tasks: [task], detailTaskId: task.id })
  const el = document.createElement('div')
  el.innerHTML = renderToStaticMarkup(<DetailModal />)
  return el.querySelector('.grid.grid-cols-2')!.textContent!
}

describe('任务详情参数', () => {
  it.each([
    { apiProvider: 'fal', falRequestId: 'example-request', falEndpoint: 'example/queue', falRecoverable: true },
    { apiProvider: 'custom-example', customTaskId: 'example-job', customRecoverable: true },
  ])('卡片与详情同步显示重连状态并隐藏重试按钮：%j', (receipt) => {
    renderTask({ status: 'error', error: 'example failure', ...receipt })
    const card = renderToStaticMarkup(<TaskCard task={useStore.getState().tasks[0]} onReuse={vi.fn()} onEditOutputs={vi.fn()} onDelete={vi.fn()} onClick={vi.fn()} />)
    for (const html of [card, renderToStaticMarkup(<DetailModal />)]) {
      expect(html).toContain('重连中')
      expect(html).not.toContain('example failure')
      expect(html).not.toContain('aria-label="重试任务"')
    }
  })

  it.each([
    { outputImages: ['a', 'b'], visible: true },
    { outputImages: ['a'], outputErrors: [{ requestIndex: 0, error: '没有返回图片' }], visible: true },
    { outputImages: [], outputErrors: [{ requestIndex: 0, error: '失败' }, { requestIndex: 1, error: '失败' }], visible: true },
    { outputImages: ['a'], visible: false },
    { outputImages: [], outputErrors: [{ requestIndex: 0, error: '失败' }], visible: false },
    { outputImages: ['a', 'b'], status: 'running' as const, visible: false },
  ])('按剩余结果显示删除按钮：%j', ({ visible, ...overrides }) => {
    renderTask(overrides)
    const html = renderToStaticMarkup(<DetailModal />)
    expect(html.includes('aria-label="删除结果"')).toBe(visible)
    if (visible && overrides.outputImages.length > 1) {
      expect(html.indexOf('aria-label="删除结果"')).toBeLessThan(html.indexOf('aria-label="下载图片"'))
    }
  })

  it('显示任务保存的附加提示词，关闭当前开关不影响旧任务', () => {
    useStore.setState({ settings: { ...useStore.getState().settings, imagePromptHints: false } })
    renderTask({ promptHints: { prefix: '生成图像：', suffix: '请使用 google:search 搜索相关信息。' } })
    const html = renderToStaticMarkup(<DetailModal />)
    expect(html).not.toContain('附加提示词')
    expect(html).toContain('生成图像：\nexample\n请使用 google:search 搜索相关信息。')
    renderTask({})
    expect(renderToStaticMarkup(<DetailModal />)).not.toContain('生成图像：')
  })

  it('localizes the built-in provider while showing the saved profile name verbatim', () => {
    try {
      setLanguage('en')
      renderTask({ apiProvider: 'bytedance', apiProfileName: '我的配置' })
      const html = renderToStaticMarkup(<DetailModal />)
      expect(html).toContain('ByteDance')
      expect(html).toContain('我的配置')
    } finally {
      setLanguage('zh-CN')
    }
  })

  it.each(['example', '生成图像：\nexample\n请使用 google:search 搜索相关信息。'])('附加提示词不导致原文被标记为 API 改写：%s', (revisedPrompt) => {
    renderTask({
      sourceMode: 'agent', apiProvider: 'google', apiModel: 'gemini-nano-banana-2.1',
      promptHints: { prefix: '生成图像：', suffix: '请使用 google:search 搜索相关信息。' },
      outputImages: ['example-image'], revisedPromptByImage: { 'example-image': revisedPrompt },
    })
    const html = renderToStaticMarkup(<DetailModal />)
    expect(html).not.toContain('bg-yellow-100')
  })

  it.each(['google', 'openai', 'custom-example'])('按任务模型显示 Gemini 参数，不受当前配置影响：%s', (apiProvider) => {
    const text = renderTask({
      apiProvider, apiModel: 'gemini-3.1-flash-image',
      params: { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '2K', thinking_level: 'high', google_search: true, image_search: true, quality: 'high', complexity: 'high', output_format: 'webp' },
    })
    for (const label of ['比例', '16:9', '分辨率', '2K', '思考等级', 'Google Search', 'Image Search', '数量', '透明背景false']) expect(text).toContain(label)
    for (const label of ['尺寸', '质量', '复杂度', '格式', '压缩率', '审核']) expect(text).not.toContain(label)
  })

  it.each(['xai', 'openai', 'custom-example'])('Grok 只在模型支持时显示质量：%s', (apiProvider) => {
    const params = { ...DEFAULT_PARAMS, aspect_ratio: '3:2', resolution: '2K', google_search: true, thinking_level: 'high' as const }
    for (const apiModel of ['grok-imagine-image', 'grok-imagine-image-2.0']) {
      const text = renderTask({ apiProvider, apiModel, params })
      expect(text.includes('质量')).toBe(apiModel === 'grok-imagine-image-2.0')
      for (const label of ['比例', '分辨率', '数量', '透明背景false']) expect(text).toContain(label)
      for (const label of ['搜索', '思考等级', '格式', '审核']) expect(text).not.toContain(label)
    }
  })

  it.each([
    { frames: true, duration: false }, { frames: false, duration: true }, { frames: false, duration: false },
  ])('GIF 详情只显示本次编辑实际使用的动画参数：%j', async ({ frames, duration }) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    onTestFinished(() => fetch.mockRestore())
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', baseUrl: 'https://example.com' })
    const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [{
      id: profile.provider, name: 'Example',
      submit: { path: 'image', body: { format: '$params.output_format', frames: '$params.frame_count', duration: '$params.frame_duration_ms' } },
      editSubmit: { path: 'edit', contentType: 'json', body: { format: '$params.output_format', images: '$inputImages.dataUrls',
        ...(frames ? { frames: '$params.frame_count' } : {}), ...(duration ? { duration: '$params.frame_duration_ms' } : {}) },
        result: { b64JsonPaths: ['image'] } },
    }] })
    const params = { ...DEFAULT_PARAMS, output_format: 'gif' as const, frame_count: 12, frame_duration_ms: 300 }
    const prepared = prepareImageRequest(settings, profile, params, 1)
    await callImageApi({ settings, prompt: 'example', prepared, params, inputImageDataUrls: ['data:image/png;base64,YQ=='] })
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body))
    const text = renderTask({ apiProvider: profile.provider, apiModel: profile.model, params: prepared.params, paramSupport: prepared.output.paramSupport })
    expect(text.includes('帧数')).toBe(frames)
    expect(text.includes('每帧时长')).toBe(duration)
    expect(body.frames).toBe(frames ? 12 : undefined)
    expect(body.duration).toBe(duration ? 300 : undefined)
    for (const label of ['质量', '审核', '尺寸']) expect(text).not.toContain(label)
  })

  it('未映射的压缩率不显示，Codex 接口返回的实际质量单独展示', () => {
    const profile = createDefaultOpenAIProfile({ provider: 'custom-example' })
    const config = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [
      { id: profile.provider, name: 'Example', submit: { path: 'image', body: { format: '$params.output_format' } } },
    ] })
    const webp = prepareImageRequest(config, profile, { ...DEFAULT_PARAMS, output_format: 'webp' }, 0)
    expect(renderTask({ apiProvider: profile.provider, params: webp.params, paramSupport: webp.output.paramSupport })).not.toContain('压缩率')
    const codex = prepareImageRequest(DEFAULT_SETTINGS, createDefaultOpenAIProfile({ codexCli: true }), DEFAULT_PARAMS, 0)
    const result = renderTask({ apiProvider: 'openai', params: codex.params, paramSupport: codex.output.paramSupport, actualParams: { quality: 'high' } })
    expect(result).toContain('质量high')
    expect(result).not.toContain('审核')
  })

  it.each(['gemini-3.1-flash-image', 'grok-imagine-image-2.0'])('即使接口返回格式也不显示格式参数，保留透明背景处理状态：%s', (apiModel) => {
    const text = renderTask({ apiProvider: 'openai', apiModel, actualParams: { output_format: 'jpeg' }, transparentOutput: true })
    expect(text).not.toContain('格式')
    expect(text).toContain('透明背景true')
  })

  it('显示 Gemini 默认参数，未启用搜索时隐藏搜索项', () => {
    const text = renderTask({
      apiProvider: 'google', apiModel: 'gemini-nano-banana-2.1',
      params: { ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution: '1K' },
      paramSupport: { thinking: true, complexity: false },
    })
    for (const value of ['比例auto', '分辨率1K', '思考等级auto', '透明背景false']) expect(text).toContain(value)
    expect(text).not.toContain('搜索')
  })

  it('只显示请求配置支持的搜索和思考参数', () => {
    const text = renderTask({
      apiProvider: 'custom-example', apiModel: 'gemini-example-image',
      params: { ...DEFAULT_PARAMS, google_search: true },
      paramSupport: { thinking: false, complexity: false },
    })
    expect(text).toContain('Google Search')
    expect(text).not.toContain('Image Search')
    expect(text).not.toContain('思考等级')
  })

  it.each([true, false])('GPT 根据请求能力展示默认复杂度：%s', (complexity) => {
    const text = renderTask({
      apiProvider: 'openai', apiMode: 'responses', apiModel: 'example-text-model',
      paramSupport: { thinking: false, complexity },
    })
    expect(text.includes('复杂度auto')).toBe(complexity)
  })

  it.each([false, true])('显示旧任务的背景开关：%s', (transparent_output) => {
    const text = renderTask({ apiProvider: 'openai', params: { ...DEFAULT_PARAMS, background: undefined, transparent_output } })
    expect(text).toContain(transparent_output ? '背景透明' : '背景自动')
  })

  it.each(['png', 'jpeg', 'webp', 'svg', 'gif'] as const)('按格式展示压缩率、透明背景和动画参数：%s', (output_format) => {
    const text = renderTask({ apiProvider: 'openai', params: { ...DEFAULT_PARAMS, output_format } })
    expect(text.includes('压缩率未设置')).toBe(output_format === 'jpeg' || output_format === 'webp')
    expect(text).toContain('背景自动')
    expect(text.includes('帧数')).toBe(output_format === 'gif')
    expect(text.includes('每帧时长')).toBe(output_format === 'gif')
  })

  it('逐图质量取当前结果快照，数量始终取整项任务的实际值', () => {
    const task = {
      params: { ...DEFAULT_PARAMS, n: 3, quality: 'low' as const },
      actualParams: { n: 2, quality: 'high' as const },
    }
    const local = renderTask({ ...task, outputImages: ['a'], actualParamsByImage: { a: { quality: 'medium', n: 1 } } })
    expect(local).toContain('质量low|medium')
    expect(local).toContain('数量3|2')

    const link = { requestIndex: 0, url: 'https://example.com/image.png' }
    const remote = renderTask({ ...task, remoteOutputs: [{ ...link, actualParams: { quality: 'medium', n: 1 } }] })
    expect(remote).toContain('质量low|medium')
    expect(remote).toContain('数量3|2')
    const noSnapshot = renderTask({ ...task, remoteOutputs: [link] })
    expect(noSnapshot).toContain('质量low')
    expect(noSnapshot).not.toContain('质量low|high')
  })

  it('接口返回压缩率时，只对用户明确填写的压缩率显示差异', () => {
    const task = { params: { ...DEFAULT_PARAMS, output_format: 'webp' as const }, actualParams: { output_compression: 80 } }
    expect(renderTask(task)).toContain('压缩率80')
    expect(renderTask({ ...task, params: { ...task.params, output_compression: 0 } })).toContain('压缩率0|80')
  })

  it.each([
    ['google', 'gemini-nano-banana-3', true],
    ['openai', 'gemini-nano-banana-3', true],
    ['custom-example', 'gemini-nano-banana-3', false],
  ] as const)('按接口是否支持分辨率展示分辨率参数：%s', (provider, model, showsResolution) => {
    const profile = createDefaultOpenAIProfile({ provider, model })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id,
      customProviders: provider === 'custom-example' ? [{ id: provider, name: 'Example', submit: { path: 'images', body: { prompt: '$prompt' } } }] : [],
    })
    const params = normalizeParamsForSettings({ ...DEFAULT_PARAMS, resolution: '8K' }, settings)
    expect(params.resolution).toBe(showsResolution ? '8K' : undefined)
    const text = renderTask({ apiProvider: provider, apiModel: profile.model, params })
    expect(text.includes('分辨率')).toBe(showsResolution)
  })

  it('fal.ai 不展示未发送的压缩率和审核参数', () => {
    const text = renderTask({ apiProvider: 'fal', params: { ...DEFAULT_PARAMS, output_format: 'webp' } })
    expect(text).not.toContain('压缩率')
    expect(text).not.toContain('审核')
    expect(text).not.toContain('安全容忍度')
  })

  it('仅 fal.ai Nano Banana 新任务在详情中展示安全容忍度，历史缺字段任务不误显示', () => {
    const explicit = renderTask({
      apiProvider: 'fal',
      apiModel: 'google/nano-banana-3',
      params: { ...DEFAULT_PARAMS, output_format: 'svg', safety_tolerance: '6', resolution: '8K', aspect_ratio: '16:9' },
    })
    expect(explicit).toContain('安全容忍度6')
    expect(explicit.indexOf('安全容忍度6')).toBeLessThan(explicit.indexOf('数量'))

    const defaultVal = renderTask({
      apiProvider: 'fal',
      apiModel: 'fal-ai/nano-banana-2',
      params: { ...DEFAULT_PARAMS, safety_tolerance: '4', aspect_ratio: '1:1', resolution: '2K' },
    })
    expect(defaultVal).toContain('安全容忍度4')

    const legacy = renderTask({
      apiProvider: 'fal',
      apiModel: 'fal-ai/nano-banana-2',
      params: { ...DEFAULT_PARAMS, safety_tolerance: undefined, aspect_ratio: '1:1', resolution: '2K' },
    })
    expect(legacy).not.toContain('安全容忍度')

    for (const source of [
      { apiProvider: 'google', apiModel: 'gemini-nano-banana-3' },
      { apiProvider: 'new-api', apiModel: 'gemini-nano-banana-3' },
      { apiProvider: 'fal', apiModel: 'openai/gpt-image-2.6/sunburst' },
      { apiProvider: 'fal', apiModel: 'bytedance/seedream/v5.5/text-to-image' },
      { apiProvider: 'fal', apiModel: 'xai/grok-imagine-image/v2.0' },
    ]) {
      const text = renderTask({ ...source, params: { ...DEFAULT_PARAMS, safety_tolerance: '6' } })
      expect(text).not.toContain('安全容忍度')
    }
  })

  it('Nano Banana 3 原生任务在详情中展示格式与背景选项', () => {
    const text = renderTask({
      apiProvider: 'google',
      apiModel: 'gemini-nano-banana-3',
      params: { ...DEFAULT_PARAMS, output_format: 'svg', background: 'transparent', resolution: '8K', aspect_ratio: '16:9' },
    })
    expect(text).toContain('格式svg')
    expect(text).toContain('背景透明')
  })

  it.each([{}, { apiProvider: 'openai', apiMode: 'responses', apiModel: 'gemini-example-image' }] as Partial<TaskRecord>[])('旧任务和 Responses 图像工具保留通用参数：%j', (source) => {
    const text = renderTask({ ...source, params: { ...DEFAULT_PARAMS, output_format: 'jpeg', output_compression: 80, complexity: 'high' } })
    for (const label of ['尺寸', '质量', '复杂度', '格式jpeg', '压缩率80', '审核', '数量']) expect(text).toContain(label)
  })
})

describe('任务原始数据弹窗', () => {
  it('响应预览折叠图片数据，复制保留完整内容，链接列表按原顺序复制', async () => {
    const urls = ['https://example.com/a.png', 'https://example.com/b.png']
    const payload = JSON.stringify({ data: 'ZXhhbXBsZQ==' })
    renderTask({ status: 'error', rawResponsePayload: payload, rawImageUrls: urls })
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    const el = document.createElement('div')
    const root = createRoot(el)
    onTestFinished(async () => {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    })

    await act(async () => root.render(<DetailModal />))
    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="查看原始响应"]')!.click())
    expect(el.querySelector('pre')?.textContent).toBe('{"data": "<base64_data>"}')
    const response = el.querySelector('pre')!.closest('.max-w-3xl')!
    const [copy, close] = response.querySelectorAll('button')
    await act(async () => copy.click())
    expect(writeText).toHaveBeenLastCalledWith(payload)
    await act(async () => close.click())
    expect(el.querySelector('pre')).toBeNull()

    await act(async () => el.querySelector<HTMLButtonElement>('[aria-label="复制图片链接"]')!.click())
    const links = el.querySelector('.max-w-2xl')!
    expect(links.querySelector('h3')?.textContent).toBe('原始图片链接 (2)')
    await act(async () => links.querySelector('button')!.click())
    expect(writeText).toHaveBeenLastCalledWith(urls.join('\n'))
    await act(async () => links.querySelector<HTMLButtonElement>('button[aria-label="复制第 2 张图片链接"]')!.click())
    expect(writeText).toHaveBeenLastCalledWith(urls[1])
  })
})

describe('任务详情与编辑历史', () => {
  const editTask = (id: string, createdAt: number, inputImageIds: string[], outputImages: string[]): TaskRecord => ({
    id, prompt: `${id} prompt`, params: DEFAULT_PARAMS, inputImageIds, outputImages,
    status: 'done', error: null, createdAt, finishedAt: createdAt + 1, elapsed: 1,
  })
  const tasks = [
    editTask('root', 1, [], ['img-a']),
    editTask('batch', 3, ['img-a'], ['img-b1', 'img-b2']),
    editTask('leaf', 5, ['img-b2', 'ref-x'], ['img-c']),
    editTask('sibling', 7, ['img-b1'], ['img-d']),
    editTask('alone', 9, [], ['img-z']),
  ]

  const renderDetail = (detailTaskId: string, list = tasks) => {
    useStore.setState({ tasks: list, detailTaskId, detailTaskImageIndex: 0, detailTaskSource: null })
    return renderToStaticMarkup(<DetailModal />)
  }

  const mountDetail = async (detailTaskId: string, list = tasks) => {
    useStore.setState({ tasks: list, detailTaskId, detailTaskImageIndex: 0, detailTaskSource: null })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const el = document.createElement('div')
    const root = createRoot(el)
    onTestFinished(async () => {
      await act(async () => root.unmount())
      vi.unstubAllGlobals()
    })
    await act(async () => root.render(<DetailModal />))
    return el
  }

  const findButton = (el: Element, text: string) => [...el.querySelectorAll<HTMLElement>('button, [role="button"]')].find((item) => item.textContent?.includes(text))!
  const click = (target: Element) => act(async () => (target as HTMLElement).click())

  it('点击重试时间图标显示本次重试时间', async () => {
    const startedAt = 2000
    const el = await mountDetail('retry', [{ ...editTask('retry', 1000, [], ['img']), startedAt, finishedAt: 3000 }])
    await click(el.querySelector('[aria-label="查看重试时间"]')!)
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe(`重试于 ${new Date(startedAt).toLocaleString('zh-CN')}`)
  })

  it('源图和编辑结果显示编辑历史入口，无关联编辑或无输出时不显示', () => {
    for (const id of ['root', 'batch', 'leaf']) expect(renderDetail(id)).toContain('共 4 个版本 · 2 条分支')
    expect(renderDetail('alone')).not.toContain('编辑历史')
    const failed = tasks.map((task) => task.id === 'root' ? { ...task, outputImages: [], outputErrors: [{ requestIndex: 0, error: '失败' }] } : task)
    expect(renderDetail('root', failed)).not.toContain('编辑历史')
  })

  it('隐私模式下隐藏的任务不出现在编辑历史中', async () => {
    useStore.setState({ privacyMode: { startedAt: 4, hiddenTaskIds: new Set(['sibling']), hiddenConversationIds: new Set(), inputSnapshot: {} as PrivacyInputSnapshot, stoppedBatchPrompts: 0 } })
    onTestFinished(() => {
      useStore.setState({ privacyMode: null })
    })
    const html = renderDetail('leaf')
    expect(html).toContain('共 2 个版本')
    expect(html).not.toContain('条分支')

    const el = await mountDetail('leaf')
    await click(el.querySelector('button[aria-label="编辑历史"]')!)
    const modal = el.querySelector('.max-w-5xl')!
    expect(modal.textContent).toContain('外部原图，无对应任务')
    for (const prompt of ['root prompt', 'batch prompt', 'sibling prompt']) expect(modal.textContent).not.toContain(prompt)
  })

  it('点选版本只切换预览，确认后跳转到对应任务与输出', async () => {
    const el = await mountDetail('leaf')
    await click(el.querySelector('button[aria-label="编辑历史"]')!)
    const modal = el.querySelector('.max-w-5xl')!
    expect(findButton(modal, '当前所在任务').hasAttribute('disabled')).toBe(true)

    await click(findButton(modal, 'root prompt'))
    expect(modal.querySelector('p')!.textContent).toBe('root prompt')
    expect(useStore.getState().detailTaskId).toBe('leaf')

    const second = modal.querySelector('[aria-label="预览第 2 张结果"]')!
    await click(second)
    expect(second.getAttribute('aria-pressed')).toBe('true')
    expect(modal.querySelector('p')!.textContent).toBe('batch prompt')
    expect(modal.querySelector('[aria-label="下载图片"]')).not.toBeNull()
    expect(modal.querySelector('[aria-label="下载全部"]')).not.toBeNull()
    expect(modal.querySelector('[aria-label="删除结果"]')).toBeNull()

    const [prev, next] = modal.querySelectorAll('.bg-sunken > button')
    expect(modal.textContent).toContain('2 / 2')
    await click(prev)
    expect(modal.querySelector('[aria-label="预览第 1 张结果"]')!.getAttribute('aria-pressed')).toBe('true')
    expect(modal.textContent).toContain('1 / 2')
    await click(next)
    expect(second.getAttribute('aria-pressed')).toBe('true')
    expect(useStore.getState().detailTaskId).toBe('leaf')

    await click(findButton(modal, '查看任务详情'))
    expect(useStore.getState().detailTaskId).toBe('batch')
    expect(useStore.getState().detailTaskImageIndex).toBe(1)
    expect(el.querySelector('.max-w-5xl')).toBeNull()
  })

  it('仅在预览提示词截断时悬停或点击显示完整内容', async () => {
    const el = await mountDetail('leaf')
    await click(el.querySelector('button[aria-label="编辑历史"]')!)
    const modal = el.querySelector('.max-w-5xl')!
    const promptEl = modal.querySelector('p')!
    const bodyTextCount = () => [...document.body.querySelectorAll('div.fixed')].filter((n) => n.textContent === 'leaf prompt').length

    // 未截断时不弹出气泡
    await click(promptEl)
    expect(bodyTextCount()).toBe(0)
    await act(async () => {
      promptEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(bodyTextCount()).toBe(0)

    // 模拟纵向截断后悬停弹出完整内容气泡
    Object.defineProperty(promptEl, 'scrollHeight', { value: 80, configurable: true })
    Object.defineProperty(promptEl, 'clientHeight', { value: 40, configurable: true })
    await act(async () => {
      promptEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(bodyTextCount()).toBe(1)

    await act(async () => {
      promptEl.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
    })
    expect(bodyTextCount()).toBe(0)

    await click(promptEl)
    expect(bodyTextCount()).toBe(1)
  })

  it('点击编辑历史入口打开弹窗时自动收起底层气泡', async () => {
    const el = await mountDetail('leaf')
    const entryButton = el.querySelector<HTMLButtonElement>('button[aria-label="编辑历史"]')!
    const statsEl = entryButton.querySelector<HTMLElement>('.truncate')!
    Object.defineProperty(statsEl, 'scrollWidth', { value: 240, configurable: true })
    Object.defineProperty(statsEl, 'clientWidth', { value: 120, configurable: true })

    await act(async () => {
      statsEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(document.body.querySelector('.fixed.pointer-events-none')).not.toBeNull()

    await click(statsEl)
    expect(el.querySelector('.max-w-5xl')).not.toBeNull()
    expect(document.body.querySelector('.fixed.pointer-events-none')).toBeNull()
  })
})
