import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, type ApiProfile } from '../../types'
import {
  CODEX_CLI_SIZE_LIMIT_TEXT, SEEDREAM_SIZE_LIMIT_TEXT, SIZE_LIMIT_TEXT, getSeedreamRatioSize,
  normalizeCodexCliImageSize, normalizeImageSize, normalizeSeedreamImageSize,
} from '../../lib/size'
import {
  DEFAULT_FAL_IMAGE_SIZE, DEFAULT_IMAGES_MODEL, DEFAULT_SVG_MODEL, getImageGenerationModel, getImageModelFamily,
  getImageModelOptions, getSeedreamSize, getSeedreamSizeParams, resolveModelSpec, resolveSizePolicy,
  supportsGptImage26Params,
} from './modelCatalog'

function profile(provider: string, model: string, options: Partial<ApiProfile> = {}): ApiProfile {
  return {
    id: 'example', name: 'Example', baseUrl: '', apiKey: '', timeout: 60,
    provider, model, apiMode: 'images', codexCli: false, apiProxy: false, transparentBackgroundMethod: 'api', ...options,
  }
}

const RATIOS = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
const WIDE_RATIOS = [...RATIOS, '1:4', '4:1', '1:8', '8:1']

describe('GPT Image', () => {
  it('使用配置和接口的默认值', () => {
    expect(DEFAULT_IMAGES_MODEL).toBe('gpt-image-2.6-sunburst')
    expect(DEFAULT_SVG_MODEL).toBe('gpt-6.1-sol')
    expect(DEFAULT_FAL_IMAGE_SIZE).toBe('1360x1024')
  })

  it.each([
    { model: 'gpt-image-1', plus25: false, plus26: false },
    { model: 'gpt-image-2', plus25: false, plus26: false },
    { model: 'gpt-image-2.5', plus25: true, plus26: false },
    { model: 'gpt-image-2.6-sunburst', plus25: true, plus26: true },
    { model: 'OPENAI/GPT-IMAGE-2.10/edit', plus25: true, plus26: true },
    { model: 'gpt-image-3', plus25: true, plus26: true },
  ])('按图像模型和接口解析 $model', ({ model, plus25, plus26 }) => {
    const images = profile('openai', model, { imageGenerationModel: 'ignored' })
    expect(getImageGenerationModel(images)).toBe(model)
    expect(supportsGptImage26Params(images)).toBe(plus26)
    expect(resolveModelSpec(images)).toMatchObject({
      family: null, effectiveImageModel: model, fields: {
        sizeMode: 'pixels', quality: true, output_format: true, background: true, complexity: true,
        moderation: true, output_compression: true, gif: true,
      },
      supportsQuality: true, inputLimit: 16, supportsGptImage25Plus: plus25, supportsGptImage26Plus: plus26,
      supportsExtendedQuality: plus25, supportsMarkup: plus25,
    })
    expect(resolveModelSpec({ ...images, codexCli: true }).supportsMarkup).toBe(false)
    const responses = profile('openai', 'gemini-3-pro-image', { apiMode: 'responses', imageGenerationModel: ' ' + model + ' ' })
    expect(getImageGenerationModel(responses)).toBe(model)
    expect(resolveModelSpec(responses)).toMatchObject({
      family: null, effectiveImageModel: model, supportsGptImage25Plus: plus25, supportsGptImage26Plus: plus26,
      supportsExtendedQuality: plus25, supportsMarkup: false,
    })
    expect(resolveModelSpec(profile('fal', model))).toMatchObject({
      supportsExtendedQuality: plus25 && !plus26, supportsMarkup: plus26, supportsGptImage26Plus: plus26,
    })
  })

  it.each([undefined, '', '  '])('Responses 图像模型留空时按默认模型判断能力（%s）', (imageGenerationModel) => {
    const api = profile('openai', 'text-model', { apiMode: 'responses', imageGenerationModel })
    expect(getImageGenerationModel(api)).toBe('')
    expect(resolveModelSpec(api)).toMatchObject({
      effectiveImageModel: DEFAULT_IMAGES_MODEL, supportsGptImage26Plus: true, supportsExtendedQuality: true, supportsMarkup: false,
    })
  })
})

const FULL = ['512', '1K', '2K', '4K']
const STANDARD = ['1K', '2K', '4K']
const FLASH = ['minimal', 'high']
const FLASH_21 = ['minimal', 'medium', 'high']
const MODEL_GOOGLE = '当前模型不支持 Google Search'
const MODEL_IMAGE = '当前模型不支持 Image Search'
const FAL_IMAGE = '当前接口不支持 Image Search'
const NO_LEVELS = '当前模型不支持调整思考等级'

describe.each([
  {
    model: 'gemini-2.5-flash-image', limit: 16, ratios: RATIOS,
    google: { resolutions: [], search: [MODEL_GOOGLE, MODEL_IMAGE], levels: [] },
    fal: { resolutions: [], search: [MODEL_GOOGLE, FAL_IMAGE], levels: [] }, compatible: ['1K'],
  },
  {
    model: 'gemini-3-pro-image', limit: 14, ratios: RATIOS,
    google: { resolutions: STANDARD, search: [undefined, MODEL_IMAGE], levels: [] },
    fal: { resolutions: STANDARD, search: [MODEL_GOOGLE, FAL_IMAGE], levels: [] }, compatible: STANDARD,
  },
  {
    model: 'gemini-3.1-flash-image', limit: 14, ratios: WIDE_RATIOS,
    google: { resolutions: FULL, search: [undefined, undefined], levels: FLASH },
    fal: { resolutions: STANDARD, search: [MODEL_GOOGLE, FAL_IMAGE], levels: [] }, compatible: STANDARD,
  },
  {
    model: 'gemini-3.1-flash-lite-image', limit: 14, ratios: RATIOS,
    google: { resolutions: ['1K'], search: [MODEL_GOOGLE, MODEL_IMAGE], levels: FLASH },
    fal: { resolutions: ['1K'], search: [MODEL_GOOGLE, FAL_IMAGE], levels: [] }, compatible: ['1K'],
  },
  {
    model: 'nano-banana', limit: 16, ratios: RATIOS,
    google: { resolutions: ['1K'], search: [MODEL_GOOGLE, MODEL_IMAGE], levels: [] },
    fal: { resolutions: [], search: [MODEL_GOOGLE, FAL_IMAGE], levels: [] }, compatible: ['1K'],
  },
  {
    model: 'nano-banana-pro', limit: 14, ratios: WIDE_RATIOS,
    google: { resolutions: STANDARD, search: [undefined, MODEL_IMAGE], levels: [] },
    fal: { resolutions: STANDARD, search: [undefined, FAL_IMAGE], levels: [] }, compatible: STANDARD,
  },
  {
    model: 'nano-banana-2', limit: 14, ratios: WIDE_RATIOS,
    google: { resolutions: FULL, search: [undefined, undefined], levels: FLASH },
    fal: { resolutions: FULL, search: [undefined, undefined], levels: FLASH }, compatible: STANDARD,
  },
  {
    model: 'nano-banana-2.1', limit: 14, ratios: WIDE_RATIOS,
    google: { resolutions: STANDARD, search: [undefined, undefined], levels: FLASH_21 },
    fal: { resolutions: STANDARD, search: [undefined, FAL_IMAGE], levels: FLASH_21 }, compatible: STANDARD,
  },
])('$model', ({ model, limit, ratios, google, fal, compatible }) => {
  it.each(['google', 'fal', 'openai', 'example'])('解析 %s 的档位、比例、搜索和思考等级', (provider) => {
    const maps = provider === 'example' ? (param: string) => ['$params.image_search', '$params.thinking_level'].includes(param) : undefined
    const spec = resolveModelSpec(profile(provider, model), { maps })
    expect(spec.family).toBe('gemini')
    expect(spec.fields.sizeMode).toBe('aspect-ratio')
    expect(spec.supportsQuality).toBe(false)
    expect(spec.inputLimit).toBe(limit)
    const native = provider === 'google' ? google : provider === 'fal' ? fal : undefined
    expect(spec.sizeOptions).toEqual({ ratios, resolutions: native?.resolutions ?? compatible, resolutionChoices: FULL })
    if (native) {
      expect(spec.searchSupport).toEqual({ googleSearch: native.search[0], imageSearch: native.search[1] })
      expect(spec.thinkingSupport).toEqual(native.levels.length ? { levels: native.levels } : { levels: [], reason: NO_LEVELS })
    } else if (maps) {
      expect(spec.searchSupport).toEqual({ googleSearch: '当前服务商未映射 Google Search 参数', imageSearch: undefined })
      expect(spec.thinkingSupport).toEqual({ levels: google.levels.length ? google.levels : ['minimal', 'low', 'medium', 'high'] })
    } else {
      expect(spec.searchSupport).toEqual({ googleSearch: '当前接口不支持搜索参数', imageSearch: '当前接口不支持搜索参数' })
      expect(spec.thinkingSupport).toEqual({ levels: [], reason: '当前接口不支持思考等级参数' })
    }
  })
})

it('自定义请求只开放已映射且模型提供的参数', () => {
  const maps = (param: string) => param === '$params.google_search'
  const spec = resolveModelSpec(profile('example', 'nano-banana-2'), { maps })
  expect(spec.searchSupport).toEqual({ googleSearch: undefined, imageSearch: '当前服务商未映射 Image Search 参数' })
  expect(spec.thinkingSupport).toEqual({ levels: [], reason: '当前服务商未映射思考等级参数' })
  const other = resolveModelSpec(profile('example', 'unknown'), { maps })
  expect(other.searchSupport).toEqual({ googleSearch: MODEL_GOOGLE, imageSearch: MODEL_IMAGE })
  expect(other.thinkingSupport).toEqual({ levels: [], reason: '当前模型不提供思考等级选项' })
})

describe.each([
  { model: 'grok-imagine-image', v2: false },
  { model: 'grok-imagine-image-2.0', v2: true },
  { model: 'xai/grok-imagine-image/v2-0/edit', v2: true },
])('$model', ({ model, v2 }) => {
  it.each(['xai', 'openai', 'fal'])('解析 %s 的格式、质量和尺寸选项', (provider) => {
    const fal = provider === 'fal'
    const spec = resolveModelSpec(profile(provider, model))
    expect(spec).toMatchObject({
      family: 'grok', supportsQuality: v2, inputLimit: fal && !v2 ? 3 : 5,
      fields: { sizeMode: 'aspect-ratio', qualityOptions: ['auto', 'low', 'medium'] },
    })
    expect(spec.fixedProviderOutputFormat).toBe(fal ? undefined : 'jpeg')
    const base = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '9:16', '16:9']
    const extra = ['9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1']
    expect(spec.sizeOptions).toEqual({
      ratios: fal ? [...base, ...extra, ...(v2 ? ['21:9', '5:2'] : [])] : [...base, '21:9', ...extra, '5:2'],
      resolutions: fal && v2 ? ['1K', '1.5K', '2K'] : ['1K', '2K'],
      resolutionChoices: fal ? ['1K', '1.5K', '2K'] : ['1K', '2K'],
    })
  })
})

describe('Seedream 5.5', () => {
  it.each([
    ['bytedance', 'doubao-seedream-5-5'],
    ['openai', 'Doubao-Seedream-5.5-preview'],
    ['fal', 'fal-ai/bytedance/seedream/v5.5/edit'],
  ])('解析 %s 的模型字段和尺寸策略', (provider, model) => {
    const api = profile(provider, model)
    const spec = resolveModelSpec(api)
    expect(spec).toMatchObject({
      family: 'seedream', inputLimit: 10, supportsQuality: false,
      fields: { sizeMode: 'seedream', watermark: true, background: true, formats: ['png', 'jpeg'] },
      sizeOptions: {
        ratios: [...RATIOS, '1:2', '2:1', '1:4', '4:1', '1:8', '8:1', '1:16', '16:1'],
        resolutions: ['1K', '1.5K', '2K'], resolutionChoices: ['1K', '1.5K', '2K'],
      },
    })
    const policy = resolveSizePolicy(api, spec.fields.sizeMode, { ...spec.sizeOptions, hasCustomImageSize: false, codexCliSize: false })
    expect(policy).toMatchObject({
      ...spec.sizeOptions, mode: 'seedream', defaultResolution: '2K', maxAspectRatio: 16, limitText: SEEDREAM_SIZE_LIMIT_TEXT,
      normalizePixels: normalizeSeedreamImageSize, ratioToPixels: getSeedreamRatioSize,
    })
    expect(policy.ratioToPixels('1.5K', '16:1')).toBe('6144x384')
  })

  it('档位、指定比例及自定义宽高可写回任务参数', () => {
    expect(getSeedreamSize(DEFAULT_PARAMS)).toBe('2K')
    for (const tier of ['1K', '1.5K', '2K']) {
      const params = getSeedreamSizeParams(tier)
      expect(params).toEqual({ size: tier, aspect_ratio: 'auto', resolution: tier })
      expect(getSeedreamSize({ ...DEFAULT_PARAMS, ...params })).toBe(tier)
    }
    const custom = getSeedreamSizeParams('100x100')
    expect(custom).toStrictEqual({ size: '100x100', aspect_ratio: 'custom', resolution: undefined })
    expect(getSeedreamSize({ ...DEFAULT_PARAMS, ...custom })).toBe('960x960')
    expect(getSeedreamSize({ ...DEFAULT_PARAMS, aspect_ratio: 'custom', size: '' })).toBe('2K')
    expect(getSeedreamSize({ ...DEFAULT_PARAMS, aspect_ratio: '1:1', resolution: '1.5K' })).toBe('1536x1536')
  })
})

describe('尺寸策略', () => {
  it.each([false, true])('像素尺寸弹窗与 CLI 使用相同的预设和规整函数（Codex CLI：%s）', (codexCliSize) => {
    const api = profile('openai', DEFAULT_IMAGES_MODEL, { codexCli: codexCliSize })
    const policy = resolveSizePolicy(api, 'pixels', { ...getImageModelOptions(api), hasCustomImageSize: false, codexCliSize })
    expect(policy).toMatchObject({
      mode: 'pixels', codexCliSize, maxAspectRatio: 3, defaultResolution: '1K',
      ratios: ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4', '21:9'],
      resolutions: codexCliSize ? ['1K'] : STANDARD, resolutionChoices: STANDARD,
      normalizePixels: codexCliSize ? normalizeCodexCliImageSize : normalizeImageSize,
      limitText: codexCliSize ? CODEX_CLI_SIZE_LIMIT_TEXT : SIZE_LIMIT_TEXT,
    })
    expect(policy.ratioToPixels('4K', '1:1')).toBe(codexCliSize ? '1024x1024' : '2880x2880')
    expect(policy.ratioToPixels('1K', 'invalid')).toBe('')
    expect(policy.ratioToPixels('unknown', '1:1')).toBe('')
  })

  it('按服务商声明的顺序选择默认档位', () => {
    const api = profile('example', 'seedream-5.5')
    const size = { mode: 'aspect-ratio' as const, ratios: ['4:3'], resolutions: ['4K', '2K', '1K'] }
    const spec = resolveModelSpec(api, { customImageSize: size })
    expect(spec.sizeOptions).toMatchObject({ ratios: size.ratios, resolutions: size.resolutions, resolutionChoices: size.resolutions })
    const options = { ...spec.sizeOptions, hasCustomImageSize: true, codexCliSize: false }
    expect(resolveSizePolicy(api, 'aspect-ratio', options)).toMatchObject({ ...spec.sizeOptions, mode: 'aspect-ratio', defaultResolution: '4K' })
    expect(resolveSizePolicy(api, 'aspect-ratio', { ...options, hasCustomImageSize: false }).defaultResolution).toBe('2K')
  })

  it.each([['nano-banana-2', '1K'], ['gemini-2.5-flash-image', undefined]] as const)('使用 %s 的可选档位确定默认值', (model, expected) => {
    const api = profile('google', model)
    const options = { ...getImageModelOptions(api), hasCustomImageSize: false, codexCliSize: false }
    expect(resolveSizePolicy(api, 'aspect-ratio', options).defaultResolution).toBe(expected)
  })
})

it('原生服务商可使用模型别名，兼容接口按模型 ID 匹配', () => {
  expect(getImageModelFamily(profile('google', 'alias'))).toBe('gemini')
  expect(getImageModelFamily(profile('xai', 'alias'))).toBe('grok')
  expect(getImageModelFamily(profile('bytedance', 'alias'))).toBe('seedream')
  expect(getImageModelFamily(profile('example', ' Alias/GEMINI-NANO_BANANA '))).toBe('gemini')
  expect(getImageModelFamily(profile('example', 'seedream-5.50'))).toBeNull()
})
