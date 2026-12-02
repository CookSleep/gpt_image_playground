import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type ImageCapabilityRule } from '../types'
import { callImageApi } from './api'
import { getActiveApiProfile, normalizeSettings } from './apiProfiles'
import { createImageCandidateEvaluator } from './imageParameterCandidate'
import { getImageParameterControls } from './imageParameterControls'
import { prepareImageRequest } from './paramCompatibility'

function settings(rules: ImageCapabilityRule[], model = 'gpt-image-2.6-example', local = false) {
  return normalizeSettings({
    activeProfileId: 'example',
    profiles: [{ id: 'example', provider: 'custom-example', model, transparentBackgroundMethod: local ? 'local' : 'api', baseUrl: 'https://example.com', apiKey: 'example' }],
    customProviders: [{
      id: 'custom-example', name: 'Example', capabilityRules: rules,
      submit: { path: 'image', body: { prompt: '$prompt', images: '$inputImages.dataUrls', n: '$params.n', format: '$params.output_format', pixels: '$size.pixels', frames: '$params.frame_count', compression: '$params.output_compression', quality: '$params.quality', mask: '$mask.dataUrl', search: '$params.google_search', background: '$params.background' }, result: { b64JsonPaths: ['image'] } },
    }],
  })
}

afterEach(() => vi.restoreAllMocks())

describe('模型能力规则的请求参数', () => {
  it('候选求值保留触发限制的比例，由调用方决定是否尝试其他档位', () => {
    const config = settings([{ when: { aspect_ratio: '16:9' }, params: { resolution: { excluded: ['4K'] } }, reason: '比例限制' }], 'gemini-3.1-flash-image-example')
    const provider = config.customProviders![0]
    const submit = { ...provider.submit, body: { ratio: '$params.aspect_ratio', resolution: '$params.resolution' } }
    const { evaluate } = createImageCandidateEvaluator(getActiveApiProfile(config), { ...provider, submit }, DEFAULT_PARAMS, false)
    expect(evaluate('16:9', '4K')).toMatchObject({ resolutionError: '比例限制', requestData: { aspect_ratio: '16:9', resolution: '4K' } })
    expect(evaluate('16:9', '2K').dimensionError).toBeUndefined()
  })

  it('查询和提交都读取实际参考图数量和遮罩', () => {
    const config = settings([{ when: { mask: true, input_image_count: { min: 2 } }, params: { quality: { allowed: ['low'] } } }])
    const profile = getActiveApiProfile(config)
    const params = { ...DEFAULT_PARAMS, quality: 'high' as const }
    expect(getImageParameterControls(config, profile, params, { inputImageCount: 1 }).output.maskDisabledReason).toBeUndefined()
    const controls = getImageParameterControls(config, profile, params, { inputImageCount: 2, hasMask: true })
    expect(controls.output.maskDisabledReason).toBeUndefined()
    expect(controls.output.valueReason('quality', 'high')).toContain('quality')
    expect(prepareImageRequest(config, profile, params, 2, false, undefined, true).error).toContain('quality')
    expect(prepareImageRequest(config, profile, params, 1, false, undefined, true).error).toBeNull()
  })

  it.each([false, true])('保留并发送模型要求的搜索开关值 %s', async (value) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings([{ params: { google_search: { required: true, allowed: [value] } } }], 'gemini-3.1-flash-image-example')
    const params = { ...DEFAULT_PARAMS, google_search: value }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.parameters.google_search.disabledReason).toBeUndefined()
    expect(controls.output.valueReason('google_search', !value)).toBeTruthy()
    expect(controls.output.capabilityError).toBeUndefined()
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toHaveProperty('search', value)
  })

  it('Agent 使用 Seedream 的自动背景时，按实际背景校验', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings([{ params: { background: { required: true, allowed: ['auto'] } } }], 'seedream-5.5-example')
    await callImageApi({ settings: config, params: DEFAULT_PARAMS, prompt: 'example', inputImageDataUrls: [], agent: true })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toHaveProperty('background', 'auto')
  })

  it('本地透明生成按发给接口的背景计算数量上限', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings([{ when: { background: 'opaque' }, params: { n: { max: 1 } } }], 'gpt-image-2.6-example', true)
    const params = { ...DEFAULT_PARAMS, n: 3, background: 'transparent' as const, transparent_output: true }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.output.limit).toBe(1)
    expect(controls.output.requestData).toMatchObject({ n: 1, background: 'opaque', transparent_output: true })
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toHaveProperty('background', 'opaque')
  })

  it('只映射具体像素时，自动尺寸不能满足必需的 size', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const config = settings([{ params: { size: { required: true } } }])
    await expect(callImageApi({ settings: config, params: DEFAULT_PARAMS, prompt: 'example', inputImageDataUrls: [] })).rejects.toThrow('size')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('Codex CLI 提示词中的像素尺寸无法满足请求的尺寸要求', () => {
    const config = settings([{ params: { size: { required: true } } }])
    const profile = { ...getActiveApiProfile(config), codexCli: true }
    const params = { ...DEFAULT_PARAMS, size: '1024x1024' }
    expect(getImageParameterControls(config, profile, params).parameters.size.disabledReason).toBeUndefined()
    expect(prepareImageRequest(config, profile, params, 0).error).toContain('size')
  })

  it('数量降到一张后，质量控件和请求体遵循单张限制', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'aW1hZ2U=' }))
    const config = settings([{ params: { n: { max: 1 } } }, { when: { n: 1 }, params: { quality: false } }])
    const params = { ...DEFAULT_PARAMS, n: 4 }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.parameters.quality.disabledReason).toBeTruthy()
    expect(controls.output.requestData).toHaveProperty('n', 1)
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).not.toHaveProperty('quality')
  })

  it('替换背景后，查询和实际请求共用该背景的数量上限', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'aW1hZ2U=' }))
    const config = settings([{ params: { background: { allowed: ['opaque'] } } }, { when: { background: 'opaque' }, params: { n: { max: 1 } } }])
    const provider = config.customProviders[0]
    provider.submit.body = { ...provider.submit.body, count: '$params.n' }
    const params = { ...DEFAULT_PARAMS, n: 4 }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.params).toMatchObject({ n: 1, background: 'opaque' })
    expect(controls.parameters.n.max).toBe(1)
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({ background: 'opaque', count: 1 })
  })

  it.each(['n', 'output_format'] as const)('禁用 %s 时按实际张数或格式应用条件，仅在发送时省略对应字段', async (key) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    const config = settings([
      { params: { [key]: false } },
      { when: key === 'n' ? { n: 1 } : { output_format: 'png' }, params: { quality: false } },
    ])
    const params = { ...DEFAULT_PARAMS, n: 2, quality: 'high' as const }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.error).toBeNull()
    expect(controls.parameters[key].disabledReason).toBeTruthy()
    expect(controls.parameters.quality.disabledReason).toBeTruthy()
    await callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })
    expect(fetch).toHaveBeenCalledOnce()
    const body = JSON.parse(String(fetch.mock.calls[0][1]?.body))
    expect(body).not.toHaveProperty('quality')
    expect(body).not.toHaveProperty(key === 'n' ? 'n' : 'format')
    expect(body).toHaveProperty(key === 'n' ? 'format' : 'n', key === 'n' ? 'png' : 2)
  })

  it('禁用的分辨率不能掩盖数量和参考图的校验错误', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const config = settings([{ params: { resolution: false, n: { excluded: [2] }, input_image_count: { max: 1 } } }], 'gemini-example-image')
    const model = config.customProviders[0]
    model.submit.body = { size: '$params.size', tier: '$resolution.lower', count: '$params.n', images: '$inputImages.dataUrls' }
    const params = { ...DEFAULT_PARAMS, n: 2, resolution: '4K' }
    const opts = { settings: config, params, prompt: 'example', inputImageDataUrls: [] }
    await expect(callImageApi(opts)).rejects.toThrow('n=2')
    await expect(callImageApi({ ...opts, params: { ...params, n: 1 }, inputImageDataUrls: ['first', 'second'] })).rejects.toThrow('1 张参考图')
    expect(fetch).not.toHaveBeenCalled()
  })

  it.each(['GET', 'json', 'multipart'])('禁用比例和档位后，任务和 %s 请求都省略旧值', async (type) => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ image: 'YQ==' }))
    const config = settings([{ params: { resolution: false, aspect_ratio: false } }], 'gemini-example-image')
    const mapping = { ratio: '$params.aspect_ratio', size: '$params.size', tier: '$resolution.lower', prompt: '$prompt' }
    config.customProviders[0].submit = { ...config.customProviders[0].submit, ...(type === 'GET'
      ? { method: 'GET', query: mapping } : { body: mapping, contentType: type === 'json' ? 'json' : 'multipart' }) }
    const params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '4K' }
    const prepared = prepareImageRequest(config, getActiveApiProfile(config), params, 0)
    expect(prepared.params).toMatchObject({ size: 'auto', aspect_ratio: undefined, resolution: undefined })
    await callImageApi({ settings: config, params, prepared, prompt: 'example', inputImageDataUrls: [] })
    const [url, init] = fetch.mock.calls[0]
    const payload = type === 'GET' ? Object.fromEntries(new URL(String(url)).searchParams)
      : type === 'multipart' ? Object.fromEntries((init?.body as FormData).entries()) : JSON.parse(String(init?.body))
    expect(payload).toEqual({ prompt: 'example' })
  })

  it('Seedream 已禁用的档位使用默认尺寸，具体宽高仍保持用户选择', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ image: 'YQ==' }))
    const config = settings([{ params: { resolution: false } }], 'seedream-5.5-example')
    config.customProviders[0].submit.body = { pixels: '$size.pixels', tier: '$resolution.lower' }
    for (const [ratio, size, expected] of [['16:9', '2048x1152', '2730x1536'], ['custom', '2048x1152', '2048x1152']]) {
      const params = { ...DEFAULT_PARAMS, aspect_ratio: ratio, resolution: '1.5K', size }
      const prepared = prepareImageRequest(config, getActiveApiProfile(config), params, 0)
      expect(prepared.params).toMatchObject({ aspect_ratio: ratio, resolution: undefined, size: expected })
      await callImageApi({ settings: config, params, prepared, prompt: 'example', inputImageDataUrls: [] })
      expect(JSON.parse(String(fetch.mock.lastCall?.[1]?.body))).toEqual({ pixels: expected })
    }
  })

  it('已禁用的质量不会触发按质量限制出图数量的规则', () => {
    const config = settings([{ params: { quality: false } }, { when: { quality: 'high' }, params: { n: { max: 1 } } }])
    const params = { ...DEFAULT_PARAMS, quality: 'high' as const, n: 3 }
    const controls = getImageParameterControls(config, getActiveApiProfile(config), params)
    expect(controls.output.limit).toBeGreaterThan(1)
    expect(controls.output.requestData).toHaveProperty('n', 3)
    expect(controls.output.requestData).not.toHaveProperty('quality')
  })

  it('相互冲突的条件在发请求前提示', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch')
    const config = settings([{ when: { quality: 'high' }, params: { n: { max: 1 } } }, { when: { n: 1 }, params: { quality: false } }])
    const params = { ...DEFAULT_PARAMS, n: 3, quality: 'high' as const }
    expect(getImageParameterControls(config, getActiveApiProfile(config), params).output.parameterError).toContain('冲突')
    await expect(callImageApi({ settings: config, params, prompt: 'example', inputImageDataUrls: [] })).rejects.toThrow('冲突')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('禁用尺寸时从模板中省略像素尺寸别名', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ image: 'aW1hZ2U=' })))
    const config = settings([{ params: { size: false } }])
    await callImageApi({ settings: config, params: { ...DEFAULT_PARAMS, size: '1024x1024' }, prompt: 'example', inputImageDataUrls: [] })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).not.toHaveProperty('pixels')
  })
})
