import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS } from '../../types'
import { createDefaultFalProfile, createDefaultOpenAIProfile } from '../../providers/profileConfig'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../../store/settingsSchema'
import {
  getImageEditSupport, getImageOutputOptions, getInputImageProfile, normalizeParamsForSettings, prepareAgentImageRequest,
  prepareImageRequest, resolveImageSpec,
} from './index'

describe('parameter compatibility', () => {
  it.each([
    ['bytedance', 'seedream-5.5', false, ['png', 'jpeg']],
    ['google', 'gemini-image', false, ['png']],
    ['xai', 'grok-imagine-image', false, ['jpeg']],
    ['openai', 'grok-imagine-image', true, ['png']],
    ['fal', 'xai/grok-imagine-image', false, ['png']],
  ] as const)('按模型和透明背景列出输出格式：%s/%s，透明 %s', (provider, model, transparent_output, formats) => {
    const profile = createDefaultOpenAIProfile({ provider, model })
    const params = { ...DEFAULT_PARAMS, transparent_output }
    const options = getImageOutputOptions(DEFAULT_SETTINGS, profile, params).formatOptions
    expect(options.map((option) => option.value)).toEqual(formats)
    expect(options.every((option) => !option.disabledReason)).toBe(true)
  })

  it.each([
    ['fal', 'xai/grok-imagine-image', '1.5K', 'quality'],
    ['google', 'gemini-2.5-flash-image', '4K', 'thinking_level'],
  ] as const)('保留 %s/%s 未启用的参数和分辨率候选项', (provider, model, resolution, key) => {
    const profile = createDefaultOpenAIProfile({ provider, model })
    const controls = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).controls
    expect(controls[key].visible).toBe(true)
    expect(controls[key].disabledReason).toBeTruthy()
    expect(controls.resolution.options).toContainEqual(expect.objectContaining({ value: resolution, disabledReason: '当前模型不支持此分辨率' }))
    expect(controls.watermark.visible).toBe(false)
  })

  it.each(['grok-imagine-image', 'gemini-example-image'])('画廊保留 %s 被规则禁用的透明开关，Agent 隐藏开关', (model) => {
    const profile = createDefaultOpenAIProfile({ provider: 'custom-example', model })
    const settings = normalizeSettings({ profiles: [profile], customProviders: [{
      id: profile.provider, name: 'Example', submit: { path: 'image' },
      capabilityRules: [{ params: { transparent_output: { allowed: [false] } }, reason: '当前接口仅支持不透明图片' }],
    }] })
    const gallery = resolveImageSpec(settings, profile, DEFAULT_PARAMS).controls
    const agent = resolveImageSpec(settings, profile, DEFAULT_PARAMS, { agent: true }).controls
    expect(gallery.transparent_output).toMatchObject({ visible: true, disabledReason: '当前接口仅支持不透明图片' })
    expect(agent.transparent_output.visible).toBe(false)
  })

  it.each([false, true])('复用旧任务时保留背景开关的含义：%s', (transparent_output) => {
    const params = { ...DEFAULT_PARAMS, background: undefined, transparent_output }
    expect(normalizeParamsForSettings(params, DEFAULT_SETTINGS).background).toBe(transparent_output ? 'transparent' : 'auto')
  })

  it.each(['gpt-image-2', 'seedream-5.5'])('仅在本地模式下提示背景设置入口：%s', (model) => {
    for (const method of ['api', 'local'] as const) {
      const profile = createDefaultOpenAIProfile({ model, transparentBackgroundMethod: method })
      const control = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).controls.background
      expect(control.hint).toBe(method === 'local' ? '当前基于本地后处理，可在「设置 → API 配置」中更改' : undefined)
    }
  })

  it.each(['images', 'responses'] as const)('normalizes stale Codex CLI parameters and disables their controls on %s', (apiMode) => {
    const profile = createDefaultOpenAIProfile({ codexCli: true, apiMode, imageGenerationModel: 'gpt-image-2.6-sunburst' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })
    const params = { ...DEFAULT_PARAMS, output_format: 'webp' as const, output_compression: 10, moderation: 'low' as const, complexity: 'high' as const, background: 'transparent' as const, transparent_output: true }
    expect(normalizeParamsForSettings(params, settings)).toMatchObject({ output_format: 'png', output_compression: null, moderation: 'auto', complexity: 'auto', transparent_output: true })
    const controls = resolveImageSpec(settings, profile, params).controls
    for (const key of ['output_format', 'output_compression', 'moderation', 'complexity'] as const) {
      expect(controls[key].disabledReason).toContain('Codex CLI')
    }
    expect(getImageOutputOptions(settings, profile, params).paramSupport.complexity).toBe(false)
    expect(getImageEditSupport(profile, { ...DEFAULT_PARAMS, output_format: 'png' }, DEFAULT_SETTINGS).maskDisabledReason).toBe('Codex CLI 不支持遮罩编辑')
    expect(getImageEditSupport({ ...profile, codexCli: false }, { ...DEFAULT_PARAMS, output_format: 'png' }, DEFAULT_SETTINGS).maskDisabledReason).toBeUndefined()
    expect(resolveImageSpec(settings, { ...profile, codexCli: false }, DEFAULT_PARAMS).controls.complexity.disabledReason).toBeUndefined()
  })
  it.each(['google/nano-banana-2.1', 'xai/grok-imagine-image/v2.0/text-to-image', 'bytedance/seedream/v5.5/text-to-image'])('allows automatic ratios for fal.ai %s', (model) => {
    expect(resolveImageSpec(DEFAULT_SETTINGS, createDefaultFalProfile({ model }), DEFAULT_PARAMS).output.valueReason('size', 'auto')).toBeUndefined()
  })

  it('自定义编辑接口清除未映射的质量、比例和档位', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'grok-imagine-image-2.0-example' })
    const settings = normalizeSettings({
      profiles: [profile], activeProfileId: profile.id,
      customProviders: [{ id: profile.provider, name: 'Example', imageSize: { mode: 'aspect-ratio', ratios: ['auto', '16:9'], resolutions: ['2K'] },
        submit: { path: 'generate', body: { ratio: '$params.aspect_ratio', resolution: '$resolution.lower', quality: '$params.quality' } },
        editSubmit: { path: 'edit', body: { images: '$inputImages.dataUrls' } },
      }],
    })
    const params = { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '2K', quality: 'medium' as const }
    expect(normalizeParamsForSettings(params, settings)).toMatchObject({ aspect_ratio: '16:9', resolution: '2K', quality: 'medium' })
    expect(normalizeParamsForSettings(params, settings, { hasInputImages: true })).toMatchObject({ aspect_ratio: undefined, resolution: undefined, quality: 'auto' })
  })

  it('参考图规则命中时使用服务商上限，其余情况沿用模型默认上限', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'seedream-5.5-example' })
    const settings = normalizeSettings({
      activeProfileId: profile.id, profiles: [profile],
      customProviders: [{
        id: profile.provider, name: 'Example',
        submit: { path: 'example', body: { format: '$params.output_format', images: '$inputImages.dataUrls' } },
        capabilityRules: [{ when: { output_format: 'png' }, params: { input_image_count: { max: 12 } } }],
      }],
    })
    expect(getImageEditSupport(profile, { ...DEFAULT_PARAMS, output_format: 'png' }, settings).inputImageLimit).toBe(12)
    expect(getImageEditSupport(profile, { ...DEFAULT_PARAMS, output_format: 'jpeg' }, settings).inputImageLimit).toBe(10)
  })

  it('Agent 按编辑接口实际输出的格式检查参考图数量', () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example' })
    const settings = normalizeSettings({
      profiles: [profile], activeProfileId: profile.id,
      customProviders: [{ id: profile.provider, name: 'Example', capabilityRules: [
        { when: { output_format: ['jpeg', 'webp', 'gif', 'svg'] }, params: { input_image_count: { max: 1 } } },
        { when: { output_format: 'png' }, params: { input_image_count: { max: 3 } } },
      ],
        submit: { path: 'generate' }, editSubmit: { path: 'edit', disabledParameterValues: { output_format: ['jpeg', 'webp', 'gif', 'svg'] } },
      }],
    })
    const params = { ...DEFAULT_PARAMS, output_format: 'jpeg' as const }
    const result = prepareAgentImageRequest(settings, profile, params, 2, false)
    expect(result.params.output_format).toBe('png')
    expect(result.error).toBeNull()
    expect(prepareAgentImageRequest(settings, profile, params, 4, false).error).toContain('最多支持 3 张')
  })

  it('only disables automatic size for fal.ai GPT Image generation', () => {
    const profile = createDefaultFalProfile({ model: 'openai/gpt-image-2.6/sunburst' })
    expect(resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).output.valueReason('size', 'auto')).toBe('当前模型的文生图模式不支持自动尺寸')
    expect(resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, { hasInputImages: true }).output.valueReason('size', 'auto')).toBeUndefined()
  })

  it.each(['google/nano-banana-2.1', 'xai/grok-imagine-image/v2.0/text-to-image', 'bytedance/seedream/v5.5/text-to-image'])('keeps output count when SVG falls back to PNG for %s', (model) => {
    const profile = createDefaultFalProfile({ model })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, output_format: 'svg', n: 4 }, settings)).toMatchObject({ output_format: 'png', n: 4 })
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, output_format: 'svg', n: 8 }, settings)).toMatchObject({ output_format: 'png', n: 4 })
  })
  it.each([
    ['google/nano-banana-2.1', 'gemini', 4, 'local'],
    ['xai/grok-imagine-image/v2.0/text-to-image', 'grok', 4, 'local'],
    ['bytedance/seedream/v5.5/text-to-image', 'seedream', 4, 'api'],
  ])('normalizes fal.ai family controls for %s', (model, family, count, method) => {
    const profile = createDefaultFalProfile({ model })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })
    const params = normalizeParamsForSettings({ ...DEFAULT_PARAMS, n: 8, resolution: '2K', aspect_ratio: '16:9', google_search: true, thinking_level: 'medium', complexity: 'high' }, settings)
    expect(getImageOutputOptions(settings, getActiveApiProfile(settings), DEFAULT_PARAMS).limit).toBe(count)
    expect(params).toMatchObject({ n: count, aspect_ratio: '16:9', resolution: '2K', complexity: 'auto' })
    expect(getActiveApiProfile(settings).transparentBackgroundMethod).toBe(method)
    expect(params.google_search).toBe(family === 'gemini' ? true : undefined)
    expect(params.thinking_level).toBe(family === 'gemini' ? 'medium' : undefined)
  })
  it.each([
    ['gemini-nano-banana-2.1', true],
    ['gemini-3-pro-image', false],
    ['gemini-2.5-flash-image', false],
  ])('captures supported Google controls for %s', (model, thinking) => {
    const profile = createDefaultOpenAIProfile({ provider: 'google', model })
    expect(getImageOutputOptions(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).paramSupport).toMatchObject({ thinking, complexity: false })
  })

  it.each(['gpt-image-2.5', 'gpt-image-2.6'])('uses the Responses image tool model for complexity: %s', (imageGenerationModel) => {
    const profile = createDefaultOpenAIProfile({ apiMode: 'responses', model: 'example-text-model', imageGenerationModel })
    expect(getImageOutputOptions(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).paramSupport).toMatchObject({ thinking: false, complexity: imageGenerationModel === 'gpt-image-2.6' })
  })

  it('limits OpenAI output count to 10', () => {
    const openAIProfile = createDefaultOpenAIProfile({ apiKey: 'test-key', streamImages: false })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [openAIProfile],
      activeProfileId: openAIProfile.id,
    })

    expect(getImageOutputOptions(settings, getActiveApiProfile(settings), DEFAULT_PARAMS).limit).toBe(10)
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, n: 12 }, settings).n).toBe(10)
  })

  it('limits fal.ai output count to 4', () => {
    const falProfile = createDefaultFalProfile({ apiKey: 'fal-key' })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [falProfile],
      activeProfileId: falProfile.id,
    })

    expect(getImageOutputOptions(settings, getActiveApiProfile(settings), DEFAULT_PARAMS).limit).toBe(4)
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, n: 8 }, settings).n).toBe(4)
  })

  it('limits fal.ai SVG generation to one image and falls back to PNG for reference edits', () => {
    const profile = createDefaultFalProfile({ model: 'openai/gpt-image-2.6/sunburst' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })

    const params = { ...DEFAULT_PARAMS, output_format: 'svg' as const, n: 4 }
    const controls = resolveImageSpec(settings, profile, params, { hasInputImages: true })
    expect(controls.output.format).toBe('png')
    expect(controls.controls.n.max).toBe(4)
    expect(controls.controls.frame_count.visible).toBe(false)
    expect(resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS).output.valueReason('output_format', 'svg')).toBeUndefined()
    expect(resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, { hasInputImages: true }).output.valueReason('output_format', 'svg')).toBe('fal.ai 的参考图编辑不支持 SVG')
    expect(getImageOutputOptions(settings, getActiveApiProfile(settings), { ...DEFAULT_PARAMS, output_format: 'svg' }).limit).toBe(1)
    expect(getImageOutputOptions(settings, getActiveApiProfile(settings), { ...DEFAULT_PARAMS, output_format: 'png' }).limit).toBe(4)
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, output_format: 'svg', n: 4 }, settings)).toMatchObject({ output_format: 'svg', n: 1 })
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, output_format: 'svg', n: 4 }, settings, { hasInputImages: true })).toMatchObject({ output_format: 'png', n: 4 })
  })

  it('keeps OpenAI streaming output count so the request can disable streaming', () => {
    const openAIProfile = createDefaultOpenAIProfile({ apiKey: 'test-key', streamImages: true })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [openAIProfile],
      activeProfileId: openAIProfile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, n: 4 }, settings).n).toBe(4)
  })

  it('only replaces fal.ai auto size in text-to-image mode', () => {
    const falProfile = createDefaultFalProfile({ apiKey: 'fal-key' })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [falProfile],
      activeProfileId: falProfile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: 'auto' }, settings).size).toBe('1360x1024')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: 'auto' }, settings, { hasInputImages: true }).size).toBe('auto')
  })

  it('limits Codex CLI custom sizes to 1K while preserving auto', () => {
    const profile = createDefaultOpenAIProfile({ apiKey: 'test-key', codexCli: true })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [profile],
      activeProfileId: profile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: '2048x2048' }, settings).size).toBe('1024x1024')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: 'auto' }, settings).size).toBe('auto')
  })

  it('Codex CLI 面板与请求使用相同的像素尺寸', () => {
    const profile = createDefaultOpenAIProfile({ codexCli: true })
    const params = { ...DEFAULT_PARAMS, size: '2048x2048' }
    const spec = resolveImageSpec(DEFAULT_SETTINGS, profile, params)
    expect(spec.sizePolicy.resolutions).toEqual(['1K'])
    expect(spec.resolveSizeSelection(params).params.size).toBe(spec.params.size)
    expect(spec.sizeError(params)).toBeUndefined()
    expect(spec.controls.size.options).toContainEqual({ label: '1K 1:1', value: spec.params.size, disabledReason: undefined })
    expect(spec.output.promptSize).toBe(spec.params.size)
    expect(spec.output.requestData).not.toHaveProperty('size')
  })

  it('Grok 的本地透明请求使用 PNG，Agent 预览沿用 JPEG', () => {
    const profile = createDefaultOpenAIProfile({ provider: 'xai', model: 'grok-imagine-image' })
    const spec = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, { transparent: true })
    expect(spec.params).toMatchObject({ output_format: 'png', transparent_output: true })
    expect(spec.controls.output_format.options?.map((option) => option.value)).toEqual(['png'])
    const agent = resolveImageSpec(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, { transparent: true, agent: true })
    expect(agent.params).toMatchObject({ output_format: 'jpeg', transparent_output: false })
  })

  it('applies Codex CLI parameter limits to custom providers', () => {
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [{
        id: 'custom-provider',
        name: 'Custom Provider',
        submit: { path: 'images/generations' },
      }],
      profiles: [{
        ...createDefaultOpenAIProfile(),
        provider: 'custom-provider',
        codexCli: true,
      }],
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: '2048x2048', quality: 'high', output_format: 'gif', complexity: 'high', moderation: 'low' }, settings)).toMatchObject({
      size: '1024x1024',
      quality: DEFAULT_PARAMS.quality,
      output_format: 'png',
      complexity: 'auto',
      moderation: 'auto',
    })
  })

  it('does not apply Codex CLI parameter limits to fal.ai', () => {
    const profile = createDefaultFalProfile({ codexCli: true })
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      codexCli: true,
      profiles: [profile],
      activeProfileId: profile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, size: '2048x2048' }, settings).size).toBe('2048x2048')
  })

  it.each(['gpt-image-2.5-sunburst', 'gpt-image-2.5-flare'] as const)('keeps 2.5 quality levels for %s', (model) => {
    const profile = createDefaultOpenAIProfile({ model })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile] })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'xhigh' }, settings).quality).toBe('xhigh')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max' }, settings).quality).toBe('max')
  })

  it.each(['openai/gpt-image-2.5/sunburst', 'openai/gpt-image-2.5/flare'] as const)('keeps fal.ai 2.5 quality levels for %s', (model) => {
    const profile = createDefaultFalProfile({ model })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'xhigh' }, settings).quality).toBe('xhigh')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max' }, settings).quality).toBe('max')
  })

  it.each(['vendor/gpt-image-2.5-custom', 'my-gpt-image-2.5-proxy'])('keeps 2.5 quality levels for a custom provider model %s', (model) => {
    const profile = { ...createDefaultOpenAIProfile({ model }), provider: 'custom-provider' }
    const settings = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [{ id: 'custom-provider', name: 'Custom Provider', submit: { path: 'images/generations' } }],
      profiles: [profile],
      activeProfileId: profile.id,
    })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'xhigh' }, settings).quality).toBe('xhigh')
    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max' }, settings).quality).toBe('max')
  })

  it('falls back to high when an older image model receives a 2.5 quality level', () => {
    const profile = createDefaultOpenAIProfile({ model: 'gpt-image-2' })
    const settings = normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile] })

    expect(normalizeParamsForSettings({ ...DEFAULT_PARAMS, quality: 'max' }, settings).quality).toBe('high')
  })
})

describe('参考图数量限制', () => {
  it.each([
    ['openai', 'gpt-image-2.6-sunburst', 16],
    ['fal', 'openai/gpt-image-2.6/sunburst/edit', 16],
    ['google', 'gemini-3-pro-image-preview', 14],
    ['openai', 'gemini-3.1-flash-image', 14],
    ['fal', 'fal-ai/nano-banana-pro/edit', 14],
    ['fal', 'fal-ai/nano-banana-2/edit', 14],
    ['fal', 'google/nano-banana-2.1', 14],
    ['google', 'gemini-nano-banana-2.1', 14],
    ['google', 'gemini-2.5-flash-image', 16],
    ['fal', 'fal-ai/nano-banana/edit', 16],
    ['fal', 'xai/grok-imagine-image', 3],
    ['fal', 'xai/grok-imagine-image/quality/edit', 3],
    ['fal', 'xai/grok-imagine-image/v2.0/text-to-image', 5],
    ['xai', 'grok-imagine-image-2.0', 5],
    ['openai', 'grok-imagine-1.5-example', 5],
    ['custom-example', 'grok-imagine-image-2.0', 5],
    ['bytedance', 'doubao-seedream-5-5-261028', 10],
    ['fal', 'bytedance/seedream/v5.5/edit', 10],
    ['openai', 'unrecognized-model', 16],
  ])('%s / %s：上限 %i', (provider, model, limit) => {
    const profile = createDefaultOpenAIProfile({ provider, model })
    expect(getImageEditSupport(profile, DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(limit)
    expect(prepareImageRequest(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, limit).error).toBeNull()
    expect(prepareImageRequest(DEFAULT_SETTINGS, profile, DEFAULT_PARAMS, limit + 1).error).toContain(`最多支持 ${limit} 张`)
  })

  it('Responses 的文本模型名称不决定图像输入限制', () => {
    expect(getImageEditSupport(createDefaultOpenAIProfile({ apiMode: 'responses', model: 'gemini-3-pro-image' }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(16)
  })

  it('使用选中模型、临时复用模型和 Agent 图像配置', () => {
    const main = createDefaultOpenAIProfile({ id: 'main', model: 'gpt-image-2.6-sunburst' })
    const fal = createDefaultOpenAIProfile({ id: 'fal', provider: 'fal', model: 'xai/grok-imagine-image, xai/grok-imagine-image/v2.0', selectedModel: 'xai/grok-imagine-image/v2.0' })
    const settings = { ...DEFAULT_SETTINGS, profiles: [main, fal], activeProfileId: main.id, reuseTaskApiProfileTemporarily: true }
    const state = { settings, appMode: 'gallery' as const, reusedTaskApiProfileId: fal.id, reusedTaskApiModel: null }
    expect(getImageEditSupport(getInputImageProfile(state), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(5)
    expect(getImageEditSupport(getInputImageProfile({ ...state, reusedTaskApiModel: 'xai/grok-imagine-image' }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(3)
    expect(getImageEditSupport(getInputImageProfile({ ...state, settings: { ...settings, reuseTaskApiProfileTemporarily: false } }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(16)
    expect(getImageEditSupport(getInputImageProfile({ ...state, appMode: 'agent', settings: { ...settings, agentApiConfigMode: 'hybrid', agentTextProfileId: main.id, agentImageProfileId: fal.id } }), DEFAULT_PARAMS, DEFAULT_SETTINGS).inputImageLimit).toBe(5)
  })
})
