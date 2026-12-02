import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, OUTPUT_FORMATS, type CustomProviderSubmitMapping, type TaskParams } from '../types'
import { callImageApi } from './api'
import { getImageParameterControls } from './imageParameterControls'
import { getImageEditSupport, getImageOutputOptions, normalizeParamsForSettings } from './paramCompatibility'
import { getActiveApiProfile, importCustomProviderSettingsFromJson, normalizeSettings } from './apiProfiles'

function settings(submit: CustomProviderSubmitMapping, model = 'example-image') {
  return normalizeSettings({
    customProviders: [{ id: 'custom-template', name: '模板测试', submit: { ...submit, result: { b64JsonPaths: ['image'] } } }],
    activeProfileId: 'test',
    profiles: [{ id: 'test', provider: 'custom-template', model, baseUrl: 'https://example.com/v1', apiKey: 'test' }],
  })
}

afterEach(() => vi.restoreAllMocks())

describe('自定义模板的参考图、尺寸和数量', () => {
  const images = ['data:image/png;base64,YQ==', 'data:image/png;base64,Yg==']
  it('按连续映射的参考图校验，混合链接和本地图片时保留索引', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    const config = settings({ path: 'example', body: { input: { first: '$inputImages.base64.0', second: '$inputImages.urls.1', extra: '$inputImages.base64.3' } } })
    const profile = getActiveApiProfile(config)
    expect(getImageEditSupport(profile, DEFAULT_PARAMS, config).inputImageLimit).toBe(2)
    const opts = { settings: config, params: DEFAULT_PARAMS, prompt: 'example', inputImageDataUrls: images }
    await expect(callImageApi({ ...opts, inputImageDataUrls: [...images, images[0]] })).rejects.toThrow('最多支持 2 张')
    const inputImageUrls = ['https://example.com/first.png', null]
    const controls = getImageParameterControls(config, profile, DEFAULT_PARAMS, { inputImageCount: 2, inputImageUrls })
    expect(controls.error).toContain('1 张参考图')
    await expect(callImageApi({ ...opts, inputImageUrls })).rejects.toThrow(controls.error!)
    expect(fetch).not.toHaveBeenCalled()
    await callImageApi({ ...opts, inputImageUrls: [null, 'https://example.com/second.png'] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ input: { first: 'YQ==', second: 'https://example.com/second.png' } })
  })

  it('GET 查询中的数量、尺寸和首张图参与控件与实际提交', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    const config = settings({ path: 'example', method: 'GET', query: { count: '$params.n', pixels: '$size.pixels', image: '$inputImages.base64.0' },
      contentType: 'multipart', body: { images: '$inputImages.dataUrls' }, files: [{ field: 'images', source: 'inputImages' }] })
    const params = { ...DEFAULT_PARAMS, n: 2, size: '1024x1024' }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params, { inputImageCount: 1 })
    expect(controls.output.inputImageLimit).toBe(1)
    expect(controls.parameters.size.disabledReason).toBeUndefined()
    expect(controls.parameters.n.max).toBeGreaterThan(1)
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: images.slice(0, 1) })
    expect(Object.fromEntries(new URL(String(fetch.mock.calls[0][0])).searchParams)).toEqual({ count: '2', pixels: '1024x1024', image: 'YQ==' })
  })

  it('仅映射档位的 Seedream 模板仍能选择分辨率', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    const config = settings({ path: 'example', body: { resolution: '$resolution.lower' } }, 'seedream-5-5-example')
    const params = { ...DEFAULT_PARAMS, resolution: '1.5K' }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.sizeMode).toBe('aspect-ratio')
    expect(controls.parameters.size.disabledReason).toBeTruthy()
    expect(controls.parameters.resolution.disabledReason).toBeUndefined()
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ resolution: '1.5k' })
  })

  it('multipart 文件可以传递多张参考图，固定值和被序列化为字符串的对象不提供参数选项', async () => {
    const originalFetch = globalThis.fetch
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) =>
      String(url).startsWith('data:') ? originalFetch(url) : Response.json({ image: 'YQ==' }))
    const config = settings({ path: 'example', contentType: 'multipart', body: { size: 'example-size', count: 1, nested: { n: '$params.n', size: '$params.size' } },
      files: [{ field: 'ref', source: 'inputImages' }] })
    config.customProviders[0].capabilityRules = [{ params: { n: { max: 4 } } }]
    const params = { ...DEFAULT_PARAMS, n: 3, size: '1024x1024' }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params, { inputImageCount: 2 })
    expect(controls.parameters.n.max).toBe(1)
    expect(controls.parameters.size.disabledReason).toContain('未映射尺寸')
    expect(controls.params).toMatchObject({ n: 1, size: 'auto' })
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: images })
    const form = fetch.mock.calls.find(([, init]) => init?.body instanceof FormData)![1]!.body as FormData
    expect(form.getAll('ref')).toHaveLength(2)
    expect(form.get('count')).toBe('1')
    expect(form.get('size')).toBe('example-size')
  })

  it('拆分的 SVG 按单张规则省略质量', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ image: 'YQ==' }))
    const config = settings({ path: 'example', body: { format: '$params.output_format', quality: '$params.quality' } }, 'gpt-image-2.6-example')
    config.customProviders[0].capabilityRules = [{ when: { n: 1 }, params: { quality: false } }]
    const params = { ...DEFAULT_PARAMS, n: 2, output_format: 'svg' as const, quality: 'high' as const }
    const prepared = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(prepared.error).toBeNull()
    expect(prepared.params.n).toBe(2)
    expect(prepared.parameters.quality.disabledReason).toBeTruthy()
    await callImageApi({ settings: config, prepared, params, prompt: 'example', inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledTimes(2)
    for (const [, init] of fetch.mock.calls) expect(JSON.parse(String(init?.body))).toEqual({ format: 'svg' })
  })

  it.each([false, true])('Codex 同步无数量映射时，按单张请求能否满足规则决定拆分：限制为 %s', async (restricted) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ image: 'YQ==' }))
    const config = settings({ path: 'example', body: { prompt: '$prompt', format: '$params.output_format' } })
    config.codexCli = true
    config.profiles[0].codexCli = true
    if (restricted) config.customProviders[0].capabilityRules = [{ when: { n: 1 }, params: { output_format: { excluded: ['png'] } } }]
    const params = { ...DEFAULT_PARAMS, n: 2, size: '1024x1024' }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.parameters.size.disabledReason).toBeUndefined()
    expect(controls.parameters.n.max).toBe(restricted ? 1 : 10)
    const request = callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })
    if (restricted) {
      await expect(request).rejects.toThrow('PNG')
      expect(fetch).not.toHaveBeenCalled()
    } else {
      expect((await request).images).toHaveLength(2)
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).prompt).toContain('1024x1024')
    }
  })
})

describe('自定义提交模板的具体宽高变量', () => {
  it('使用编辑接口映射的比例和档位发送 Codex CLI 兼容请求', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = normalizeSettings({
      activeProfileId: 'example', profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', codexCli: true }],
      customProviders: [{ id: 'custom-example', name: 'Example', imageSize: { mode: 'aspect-ratio', ratios: ['1:1', '16:9'], resolutions: ['1K', '2K'] },
        submit: { path: 'generate', body: { prompt: '$prompt' } },
        editSubmit: { path: 'edit', contentType: 'json', body: { ratio: '$params.aspect_ratio', resolution: '$params.resolution', image: '$inputImages.dataUrls.0' }, result: { b64JsonPaths: ['image'] } },
      }],
    })
    await callImageApi({ settings: config, params: { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '2K' }, prompt: '猫', inputImageDataUrls: ['data:image/png;base64,YQ=='] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ ratio: '16:9', resolution: '2K', image: 'data:image/png;base64,YQ==' })
  })

  it('按模板发送的宽高比匹配 size 条件', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    const config = settings({ path: 'image', body: { size: '$params.size', n: '$params.n' }, result: { b64JsonPaths: ['image'] } }, 'gemini-example-image')
    config.customProviders[0].capabilityRules = [{ when: { size: '16:9' }, params: { n: { max: 1 } } }]
    const params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', n: 3 }
    const prepared = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(prepared.parameters.n.max).toBe(1)
    await callImageApi({ settings: config, params, prepared, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ size: '16:9', n: 1 })
  })

  it.each([
    { model: 'example-image', params: { size: '1536x1024' }, expected: { size: '1536x1024', original: '1536x1024' } },
    { model: 'example-image', params: { size: 'auto' }, expected: { original: 'auto' } },
    { model: 'example-image', params: { size: '4K' }, expected: { original: '4K' } },
    { model: 'example-image', params: { size: '16:9' }, expected: { original: '16:9' } },
    { model: 'seedream-5-5', params: { aspect_ratio: 'auto', resolution: '1.5K' }, expected: { original: '1.5K', ratio: 'auto', resolution: '1.5k' } },
    { model: 'seedream-5-5', params: { aspect_ratio: 'auto', resolution: '2K' }, expected: { original: '2K', ratio: 'auto', resolution: '2k' } },
    { model: 'seedream-5-5', params: { aspect_ratio: '16:9', resolution: '2K' }, expected: { size: '2730x1536', original: '2730x1536', ratio: '16:9', resolution: '2k' } },
    { model: 'seedream-5-5', params: { size: '2048x1152', aspect_ratio: 'custom' }, expected: { size: '2048x1152', original: '2048x1152' } },
    { model: 'gemini-example-image', params: { size: '1536x1024', aspect_ratio: '16:9', resolution: '2K' }, expected: { original: '16:9', ratio: '16:9', resolution: '2k' } },
  ])('$model，$params：只映射具体宽高，保留原参数', async ({ model, params, expected }) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    for (const contentType of ['json', 'multipart'] as const) {
      const config = settings({
        path: 'generate', contentType,
        body: { size: '$size.pixels', original: '$params.size', ratio: '$params.aspect_ratio', resolution: '$resolution.lower' },
        query: { size: '$size.pixels' },
      }, model)
      await callImageApi({ settings: config, params: { ...DEFAULT_PARAMS, ...params } as TaskParams, prompt: '猫', inputImageDataUrls: [] })
    }
    for (const [idx, call] of fetch.mock.calls.entries()) {
      expect(call[0]).toBe(`https://example.com/v1/generate${expected.size ? `?size=${expected.size}` : ''}`)
      expect(idx === 0 ? JSON.parse(String(call[1]?.body)) : Object.fromEntries((call[1]?.body as FormData).entries())).toEqual(expected)
    }
  })
})

describe('自定义提交模板的可选省略规则', () => {
  it.each(['json', 'multipart'] as const)('%s 仅省略显式配置的变量值，保留其他值和字面量', async (contentType) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings({
      path: 'generate', contentType,
      body: { quality: '$params.quality', count: '$inputImages.count', transparent: '$params.transparent_output', literal: 'auto', n: '$params.n' },
      query: { quality: '$params.quality', count: '$inputImages.count', literal: 'auto' },
      omitValues: { '$params.quality': ['auto'], '$inputImages.count': [0], '$params.transparent_output': [false], '$params.n': ['1'] },
    })
    await callImageApi({ settings: config, params: DEFAULT_PARAMS, prompt: '猫', inputImageDataUrls: [] })
    expect(fetch.mock.calls[0][0]).toBe('https://example.com/v1/generate?literal=auto')
    const body = fetch.mock.calls[0][1]?.body
    expect(contentType === 'json' ? JSON.parse(String(body)) : Object.fromEntries((body as FormData).entries())).toEqual({ literal: 'auto', n: contentType === 'json' ? 1 : '1' })
  })

  it('规则支持嵌套模板，并且不会影响未声明规则的请求', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const submit = { path: 'generate', body: { input: { quality: '$params.quality' }, values: ['$params.quality', 'auto'], count: '$inputImages.count', transparent: '$params.transparent_output' } }
    for (const omitValues of [{ '$params.quality': ['auto'] }, undefined]) {
      await callImageApi({ settings: settings({ ...submit, omitValues }), params: DEFAULT_PARAMS, prompt: '猫', inputImageDataUrls: [] })
    }
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ input: {}, values: ['auto'], count: 0, transparent: false })
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ input: { quality: 'auto' }, values: ['auto', 'auto'], count: 0, transparent: false })
  })

  it('显式值正常发送，GET 查询也按同一规则处理', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings({ path: 'generate', method: 'GET', query: { quality: '$params.quality' }, omitValues: { '$params.quality': ['auto'] } })
    for (const quality of ['auto', 'high'] as const) {
      await callImageApi({ settings: config, params: { ...DEFAULT_PARAMS, quality }, prompt: '猫', inputImageDataUrls: [] })
    }
    expect(fetch.mock.calls[0][0]).toBe('https://example.com/v1/generate')
    expect(fetch.mock.calls[1][0]).toBe('https://example.com/v1/generate?quality=high')
  })

  it('发送请求前检查接口声明的输出格式', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings({ path: 'generate', disabledParameterValues: { output_format: ['jpeg', 'svg', 'gif'] }, body: { format: '$params.output_format' } }, 'gpt-image-2.6-example')
    const opts = { settings: config, prompt: '猫', inputImageDataUrls: [] }
    await expect(callImageApi({ ...opts, params: { ...DEFAULT_PARAMS, output_format: 'svg' } })).rejects.toThrow('当前接口不支持 SVG 输出')
    expect(fetch).not.toHaveBeenCalled()
    await callImageApi({ ...opts, params: { ...DEFAULT_PARAMS, output_format: 'webp' } })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ format: 'webp' })
  })

  it.each(['gif', 'svg'] as const)('接口固定输出 %s 时可直接使用声明的格式', async (format) => {
    const config = settings({ path: 'example', disabledParameterValues: { output_format: OUTPUT_FORMATS.filter((value) => value !== format) }, body: { prompt: '$prompt', format } }, 'gpt-image-2.6-example')
    const params = { ...DEFAULT_PARAMS, output_format: format }
    const output = getImageOutputOptions(config, getActiveApiProfile(config), params)
    expect(output.format).toBe(format)
    expect(output.formatError).toBeUndefined()
    expect(output.disabled.outputFormat).toBeTruthy()
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    await callImageApi({ settings: config, params, prompt: '猫', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ prompt: '猫', format })
  })

  it('模型禁用项由生成和编辑共用，编辑可追加禁用项', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const submit = {
      path: 'example', body: { format: '$params.output_format', quality: '$params.quality', complexity: '$params.complexity', moderation: '$params.moderation' },
      result: { b64JsonPaths: ['image'] },
    }
    const model = 'gpt-image-2.6-example'
    const config = normalizeSettings({
      activeProfileId: 'example', profiles: [{ id: 'example', provider: 'custom-example', model, apiKey: 'example', baseUrl: 'https://example.com' }],
      customProviders: [{ id: 'custom-example', name: 'Example', submit, modelOverrides: [{
        models: [model], disabledParameterValues: { output_format: ['svg'], quality: ['max', 'max', 'invalid'], unknown: ['example'] },
        submit, editSubmit: { ...submit, contentType: 'json', disabledParameterValues: { complexity: ['high'], moderation: ['low'] } },
      }] }],
    })
    expect(config.customProviders[0].modelOverrides?.[0].disabledParameterValues).toEqual({ output_format: ['svg'], quality: ['max'] })
    const restored = normalizeSettings(JSON.parse(JSON.stringify(config)))
    const opts = { settings: restored, prompt: '测试', inputImageDataUrls: [] as string[] }
    const edit = { ...opts, inputImageDataUrls: ['data:image/png;base64,YQ=='] }
    const params = { ...DEFAULT_PARAMS, complexity: 'high' as const, moderation: 'low' as const }
    for (const request of [opts, edit]) {
      await expect(callImageApi({ ...request, params: { ...params, output_format: 'svg' } })).rejects.toThrow('不支持 SVG')
      await expect(callImageApi({ ...request, params: { ...params, quality: 'max' } })).rejects.toThrow('quality=max')
    }
    await expect(callImageApi({ ...edit, params })).rejects.toThrow('complexity=high')
    await expect(callImageApi({ ...edit, params: { ...DEFAULT_PARAMS, moderation: 'low' } })).rejects.toThrow('moderation=low')
    expect(fetch).not.toHaveBeenCalled()
    expect(normalizeParamsForSettings({ ...params, quality: 'max' }, restored, { hasInputImages: true })).toMatchObject({ quality: 'auto', complexity: 'auto', moderation: 'auto' })
    await callImageApi({ ...opts, params })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ format: 'png', quality: 'auto', complexity: 'high', moderation: 'low' })
  })

  it('模型可通过空列表清除顶层的禁用项', () => {
    const submit = { path: 'example', body: { format: '$params.output_format' } }
    const model = 'gpt-image-2.6-example'
    const config = normalizeSettings({
      activeProfileId: 'example', profiles: [{ id: 'example', provider: 'custom-example', model }],
      customProviders: [{ id: 'custom-example', name: 'Example', submit, disabledParameterValues: { output_format: ['svg'] },
        modelOverrides: [{ models: [model], submit, disabledParameterValues: {} }] }],
    })
    expect(getImageOutputOptions(config, getActiveApiProfile(config), { ...DEFAULT_PARAMS, output_format: 'svg' }).formatError).toBeUndefined()
  })

  it.each([
    { model: 'gemini-example-image', codexCli: false, contentType: 'json' },
    { model: 'gpt-image-2.6-example', codexCli: true, contentType: 'multipart' },
  ] as const)('审核控件禁用时从 $contentType 请求和查询串省略审核值', async ({ model, codexCli, contentType }) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = normalizeSettings({
      activeProfileId: 'example', profiles: [{ id: 'example', provider: 'custom-example', model, codexCli, baseUrl: 'https://example.com/v1' }],
      customProviders: [{ id: 'custom-example', name: 'Example', disabledParameterValues: { moderation: ['auto'] }, submit: {
        path: 'example', contentType, query: { moderation: '$params.moderation' },
        body: { moderation: '$params.moderation', literal: 'auto' }, result: { b64JsonPaths: ['image'] },
      } }],
    })
    await callImageApi({ settings: config, params: DEFAULT_PARAMS, prompt: '猫', inputImageDataUrls: [] })
    const [url, init] = fetch.mock.calls[0]
    expect(url).toBe('https://example.com/v1/example')
    const body = contentType === 'json' ? JSON.parse(String(init?.body)) : Object.fromEntries((init?.body as FormData).entries())
    expect(body).toEqual({ literal: 'auto' })
  })

  it.each([
    { http: 'POST', method: 'local', allowed: ['auto', 'transparent'], native: false, expected: 'auto' },
    { http: 'POST', method: 'api', allowed: ['opaque'], native: true, expected: 'opaque' },
    { http: 'GET', method: 'api', allowed: ['transparent'], native: true, expected: 'transparent' },
  ] as const)('$http 透明背景请求按 $method 方式发送接口允许的值', async ({ http, method, allowed, native, expected }) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const background = { background: '$params.background' }
    const config = normalizeSettings({
      activeProfileId: 'example',
      profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', transparentBackgroundMethod: method }],
      customProviders: [{
        id: 'custom-example', name: 'Example', capabilityRules: [{ params: { background: { allowed } } }],
        submit: { path: 'example', method: http, ...(http === 'GET' ? { query: background } : { body: background }), result: { b64JsonPaths: ['image'] } },
      }],
    })
    await callImageApi({
      settings: config, prompt: '猫', params: { ...DEFAULT_PARAMS, background: 'transparent', transparent_output: true },
      inputImageDataUrls: [], nativeTransparentBackground: native,
    })
    const [url, init] = fetch.mock.calls[0]
    if (http === 'GET') expect(new URL(String(url)).searchParams.get('background')).toBe(expected)
    else expect(JSON.parse(String(init?.body))).toEqual({ background: expected })
  })

  it('混合 Agent 请求保留 Agent 的背景和数量设置', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings({ path: 'example', body: { background: '$params.background', n: '$params.n' } }, 'gpt-image-2.6-example')
    await callImageApi({ settings: config, params: { ...DEFAULT_PARAMS, n: 3 }, agent: true, prompt: '猫', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ n: 1 })
  })

  it('没有可用审核选项时，规整过的请求也不可提交', async () => {
    const config = settings({ path: 'example', disabledParameterValues: { moderation: ['auto', 'low'] }, body: { moderation: '$params.moderation' } })
    const params = normalizeParamsForSettings(DEFAULT_PARAMS, config)
    const fetch = vi.spyOn(globalThis, 'fetch')
    await expect(callImageApi({ settings: config, params, prompt: '测试', inputImageDataUrls: [] })).rejects.toThrow('没有可用的 moderation 选项')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('模型只接受多张图片时保留单次请求', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'aW1hZ2U=' }))
    const config = settings({ path: 'example', body: { count: '$params.n' }, result: { b64JsonPaths: ['image'] } })
    config.codexCli = true
    config.profiles[0].codexCli = true
    config.customProviders[0].capabilityRules = [{ params: { n: { min: 2 } } }]
    await callImageApi({ settings: config, params: { ...DEFAULT_PARAMS, n: 2 }, prompt: 'example', inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ count: 2 })
  })

  it('编辑时按比例和档位校验实际请求，并使用同一组数量上限', async () => {
    const provider = {
      id: 'custom-example', name: 'Example',
      imageSize: { mode: 'aspect-ratio', ratios: ['1:1', '16:9', 'match_input_image'], resolutions: ['1K', '2K'] },
      capabilityRules: [
        { when: { mode: 'generate' }, params: { aspect_ratio: { allowed: ['1:1', '16:9'] } } },
        { when: { mode: 'edit', resolution: '2K' }, params: { aspect_ratio: { allowed: ['1:1', 'match_input_image'] }, input_image_count: { max: 1 }, n: { max: 2 } } },
        { when: { mode: 'edit', aspect_ratio: 'match_input_image' }, params: { mask: { allowed: [false] }, quality: false, n: { max: 1 } } },
      ],
      submit: { path: 'image', body: { ratio: '$params.aspect_ratio', resolution: '$resolution.lower', count: '$params.n',
        quality: '$params.quality', images: '$inputImages.dataUrls', mask: '$mask.dataUrl' }, result: { b64JsonPaths: ['image'] } },
    }
    const config = normalizeSettings({ customProviders: [provider], activeProfileId: 'example',
      profiles: [{ id: 'example', provider: provider.id, model: 'gpt-image-2.6-example', apiKey: 'example', baseUrl: 'https://example.com' }] })
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'aW1hZ2U=' }))
    const image = 'data:image/png;base64,YQ=='
    const params = { ...DEFAULT_PARAMS, aspect_ratio: 'match_input_image', resolution: '2K', n: 3 }
    const request = { settings: config, prompt: 'example', inputImageDataUrls: [image], params }
    await expect(callImageApi({ ...request, inputImageDataUrls: [] })).rejects.toThrow('aspect_ratio')
    await expect(callImageApi({ ...request, params: { ...params, aspect_ratio: '16:9' } })).rejects.toThrow('aspect_ratio')
    await expect(callImageApi({ ...request, inputImageDataUrls: [image, image] })).rejects.toThrow('最多支持 1 张')
    await expect(callImageApi({ ...request, maskDataUrl: image })).rejects.toThrow('不支持遮罩')
    await callImageApi(request)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ ratio: 'match_input_image', resolution: '2k', count: 1, images: [image] })
  })

  it.each([true, false])('按本次强制搜索选项 %s 求值并保留草稿偏好', async (value) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'aW1hZ2U=' }))
    const config = settings({ path: 'example', body: { web: '$params.google_search', images: '$params.image_search', count: '$params.n' } }, 'gemini-example-image')
    const profile = getActiveApiProfile(config)
    config.customProviders[0].capabilityRules = [
      { params: { image_search: { allowed: [value] } } },
      { when: { image_search: value, google_search: false }, params: { n: { max: 1 } } },
    ]
    const draft = { ...DEFAULT_PARAMS, n: 2, google_search: undefined, image_search: !value }
    const controls = getImageParameterControls(config, profile, draft)
    expect(controls.error).toBeNull()
    expect(controls.params).toMatchObject({ google_search: false, image_search: value, n: 1 })
    expect(controls.searchPreferences).toEqual({ image_search: !value })
    expect(controls.output.valueReason('image_search', !value)).toBeTruthy()
    const saved = { ...draft, ...controls.draftChanges }
    expect(saved).toMatchObject({ google_search: undefined, image_search: !value })
    await callImageApi({ settings: config, params: draft, prompt: '示例', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ web: false, images: value, count: 1 })

    config.customProviders[0].capabilityRules = []
    expect(getImageParameterControls(config, profile, saved).params.image_search).toBe(!value)
  })

  it('导入和恢复保留省略规则，过滤无效规则值', () => {
    const imported = importCustomProviderSettingsFromJson(JSON.stringify({ name: '模板测试', submit: {
      path: 'generate', omitValues: { '$params.quality': ['auto', null, {}, []], '$params.n': [0, false], invalid: ['auto'], '$prompt': 'auto' },
    } }))
    const restored = normalizeSettings(JSON.parse(JSON.stringify({ customProviders: imported.customProviders })))
    expect(restored.customProviders[0].submit.omitValues).toEqual({ '$params.quality': ['auto'], '$params.n': [0, false] })
  })

  it.each([false, true])('遮罩是否发送由模板决定：映射为 %s', async (mapped) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const mask = 'data:image/png;base64,aW1hZ2U='
    const config = settings({ path: 'generate', body: { prompt: '$prompt', image: '$inputImages.dataUrls.0', ...(mapped ? { mask: '$mask.dataUrl' } : {}) } })
    const edit = getImageEditSupport(getActiveApiProfile(config), DEFAULT_PARAMS, config)
    const request = callImageApi({ settings: config, params: DEFAULT_PARAMS, prompt: '猫', inputImageDataUrls: [mask], maskDataUrl: mask })
    if (!mapped) {
      expect(edit.maskDisabledReason).toContain('未映射遮罩')
      await expect(request).rejects.toThrow('未映射遮罩')
      expect(fetch).not.toHaveBeenCalled()
      return
    }
    expect(edit.maskDisabledReason).toBeUndefined()
    await request
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({ prompt: '猫', image: mask, mask })
  })
})
