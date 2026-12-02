import { IMAGE_THINKING_LEVELS, MAX_INPUT_IMAGES, type ApiProfile, type CustomProviderImageSize, type TaskParams } from '../../types'
import {
  CODEX_CLI_SIZE_LIMIT_TEXT, SEEDREAM_RESOLUTIONS, SEEDREAM_SIZE_LIMIT_TEXT, SIZE_LIMIT_TEXT, SIZE_RATIOS, SIZE_TIERS,
  calculateImageSize, getSeedreamRatioSize, normalizeCodexCliImageSize, normalizeImageSize, normalizeSeedreamImageSize,
} from '../../lib/size'

export type ImageModelFamily = 'gemini' | 'grok' | 'seedream' | null
export type ImageSizeMode = 'pixels' | 'aspect-ratio' | 'seedream'

export type ModelFields = {
  sizeMode: ImageSizeMode
  inputLimit: (profile: ApiProfile) => number
  quality?: true
  supportsQuality?: (model: string) => boolean
  qualityOptions?: readonly TaskParams['quality'][]
  output_format?: true
  formats?: readonly TaskParams['output_format'][]
  background?: true
  complexity?: true
  moderation?: true
  output_compression?: true
  gif?: true
  watermark?: true
  google_search?: true
  image_search?: true
  thinking_level?: true
}

interface SizeOptions {
  ratios: string[]
  resolutions: string[]
  resolutionChoices: readonly string[]
}

export interface SizePolicy extends SizeOptions {
  mode: ImageSizeMode
  defaultResolution?: string
  codexCliSize: boolean
  maxAspectRatio: number
  limitText: string
  normalizePixels: (size: string) => string
  ratioToPixels: (resolution: string, ratio: string) => string
}

export interface ResolvedModelCapabilities {
  family: ImageModelFamily
  fields: ModelFields
  effectiveImageModel: string
  fixedProviderOutputFormat?: 'jpeg'
  inputLimit: number
  supportsQuality: boolean
  supportsExtendedQuality: boolean
  supportsGptImage25Plus: boolean
  supportsGptImage26Plus: boolean
  supportsMarkup: boolean
  searchSupport: { googleSearch?: string; imageSearch?: string }
  thinkingSupport: { levels: string[]; reason?: string }
  sizeOptions: SizeOptions
}

export const DEFAULT_IMAGES_MODEL = 'gpt-image-2.6-sunburst'
/** Images API 生成 SVG 时必填的 svg.model（负责编写 SVG 的文本模型） */
export const DEFAULT_SVG_MODEL = 'gpt-6.1-sol'

export const DEFAULT_FAL_IMAGE_SIZE = '1360x1024'

const BASE_RATIOS = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
const GROK_EXTRA_RATIOS = ['9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1']
const FAL_NANO_BANANA_2 = /nano-banana-2(?:$|\/)/

export function getImageModelFamily(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>): ImageModelFamily {
  if (profile.provider === 'openai' && profile.apiMode === 'responses') return null
  if (profile.provider === 'google') return 'gemini'
  if (profile.provider === 'xai') return 'grok'
  if (profile.provider === 'bytedance') return 'seedream'
  return getImageModelFamilyById(profile.model)
}

function getImageModelFamilyById(id: string): ImageModelFamily {
  const model = id.trim().toLowerCase()
  if (/(?:^|\/)(?:doubao-)?seedream[-_/ ]*v?5[._-]5(?:$|[-_/ ])/.test(model)) return 'seedream'
  if (/(?:^|\/)gemini-[^/]*image|(?:^|\/)(?:gemini-)?nano[-_]?banana/.test(model)) return 'gemini'
  if (/(?:^|\/)grok-[^/]*image|(?:^|\/)grok-imagine-\d/.test(model)) return 'grok'
  return null
}

export function isGptImageModel(model: string) {
  return /(?:^|\/)gpt-image-/i.test(model)
}

export function isAgentTextModel(model: string) {
  return !getImageModelFamilyById(model) && !isGptImageModel(model)
}

export function supportsResponsesApi(provider: string) {
  return provider === 'openai' || provider === 'new-api'
}

export function usesNativeGeminiApi(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>) {
  return profile.provider === 'google' || profile.provider === 'new-api' && getImageModelFamily(profile) === 'gemini'
}

export function usesResponsesApi(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>) {
  return supportsResponsesApi(profile.provider) && profile.apiMode === 'responses' && !getImageModelFamily(profile)
}

export function getProviderOutputFormat(profile: ApiProfile): 'jpeg' | undefined {
  if ((supportsResponsesApi(profile.provider) || profile.provider === 'xai') && getImageModelFamily(profile) === 'grok') return 'jpeg'
}

export function supportsGrokQuality(model: string) {
  return /grok-imagine-image(?:-|\/v)2[.-]0(?:$|[-/])/.test(model.toLowerCase())
}

export function getImageGenerationModel(profile: ApiProfile) {
  return usesResponsesApi(profile)
    ? profile.imageGenerationModel?.trim() ?? ''
    : profile.model
}

/** 能力判断用：Responses 未填图像模型时按官方默认模型计，与实际不发送 model 的行为区分 */
export function getEffectiveImageGenerationModel(profile: ApiProfile) {
  return getImageGenerationModel(profile) || (usesResponsesApi(profile) ? DEFAULT_IMAGES_MODEL : '')
}

/** 从 `gpt-image-2.6-flare`、`openai/gpt-image-2.5/sunburst` 等 ID 中解析主次版本号，无法识别时返回 null */
function parseGptImageVersion(model: string) {
  const match = model.trim().toLowerCase().match(/gpt-image-(\d+)(?:\.(\d+))?/)
  return match ? { major: Number(match[1]), minor: Number(match[2] ?? 0) } : null
}

function isGptImageModelAtLeast(model: string, major: number, minor: number) {
  const version = parseGptImageVersion(model)
  if (!version) return false
  return version.major > major || (version.major === major && version.minor >= minor)
}

/** xhigh / max 质量和 markup 标注编辑 */
export function isGptImage25PlusModel(model: string) {
  return isGptImageModelAtLeast(model, 2, 5)
}

/** complexity、SVG 和 GIF 输出；实测 2.5 会拒绝这些参数 */
export function isGptImage26PlusModel(model: string) {
  return isGptImageModelAtLeast(model, 2, 6)
}

/** xhigh / max 质量；fal.ai 的 2.6 端点质量只到 high */
export function supportsExtendedQuality(profile: ApiProfile) {
  const model = getEffectiveImageGenerationModel(profile)
  if (profile.provider === 'fal' && isGptImage26PlusModel(model)) return false
  return isGptImage25PlusModel(model)
}

/** 模型级 complexity、SVG 和 GIF 能力 */
export function supportsGptImage26Params(profile: ApiProfile) {
  return isGptImage26PlusModel(getEffectiveImageGenerationModel(profile))
}

/** markup：OpenAI 只有 Images API 的编辑接口支持，Responses 图像工具不接受；fal.ai 从 2.6 端点开始提供 */
export function supportsImageMarkup(profile: ApiProfile) {
  if (profile.provider === 'fal') return isGptImage26PlusModel(profile.model)
  return supportsResponsesApi(profile.provider) && profile.apiMode === 'images' && !profile.codexCli && isGptImage25PlusModel(profile.model)
}

const GROK_RESOLUTIONS = ['1K', '2K']
const FAL_GROK_RESOLUTIONS = ['1K', '1.5K', '2K']
const GEMINI_RESOLUTIONS = ['512', '1K', '2K', '4K']

/** 各模型的参数入口；服务商映射和本次请求条件可以进一步限制取值。 */
const MODEL_FIELDS: Record<NonNullable<ImageModelFamily> | 'default', ModelFields> = {
  default: {
    sizeMode: 'pixels', inputLimit: () => MAX_INPUT_IMAGES, quality: true, output_format: true, background: true,
    complexity: true, moderation: true, output_compression: true, gif: true,
  },
  seedream: {
    sizeMode: 'seedream', inputLimit: () => 10, output_format: true, formats: ['png', 'jpeg'], background: true, watermark: true,
  },
  gemini: {
    sizeMode: 'aspect-ratio', google_search: true, image_search: true, thinking_level: true,
    inputLimit: (profile) => /gemini-3(?:\.\d+)?-.*image|nano[-_]?banana-(?:pro|2)(?:$|[./-])/i.test(profile.model) ? 14 : MAX_INPUT_IMAGES,
  },
  grok: {
    sizeMode: 'aspect-ratio', quality: true, qualityOptions: ['auto', 'low', 'medium'], supportsQuality: supportsGrokQuality,
    inputLimit: (profile) => profile.provider === 'fal' && !supportsGrokQuality(profile.model) ? 3 : 5,
  },
}

export function getImageModelFields(family: ImageModelFamily) {
  return MODEL_FIELDS[family ?? 'default']
}

export function getImageModelOptions(profile: ApiProfile, imageSize?: CustomProviderImageSize): SizeOptions {
  if (imageSize?.mode === 'aspect-ratio') return { ...imageSize, resolutionChoices: imageSize.resolutions }
  const family = getImageModelFamily(profile)
  const model = profile.model.toLowerCase()
  if (family === 'seedream') return {
    ratios: [...BASE_RATIOS, '1:2', '2:1', '1:4', '4:1', '1:8', '8:1', '1:16', '16:1'],
    resolutions: [...SEEDREAM_RESOLUTIONS],
    resolutionChoices: SEEDREAM_RESOLUTIONS,
  }
  if (family === 'grok') {
    const ratios = BASE_RATIOS.filter((ratio) => ratio !== '4:5' && ratio !== '5:4')
    if (profile.provider === 'fal') {
      const v2 = supportsGrokQuality(model)
      return {
        ratios: [...ratios.filter((ratio) => ratio !== '21:9'), ...GROK_EXTRA_RATIOS, ...(v2 ? ['21:9', '5:2'] : [])],
        resolutions: v2 ? FAL_GROK_RESOLUTIONS : GROK_RESOLUTIONS,
        resolutionChoices: FAL_GROK_RESOLUTIONS,
      }
    }
    return {
      ratios: [...ratios, ...GROK_EXTRA_RATIOS, '5:2'],
      resolutions: GROK_RESOLUTIONS,
      resolutionChoices: GROK_RESOLUTIONS,
    }
  }
  const firstGeneration = /gemini-2\.5-|(?:^|\/)nano[-_]?banana(?:$|\/|-(?:image|preview))/.test(model)
  const flashLite = /flash-lite-image/.test(model)
  const flash31 = /gemini-3\.1-.*image|nano[-_]?banana-2(?:$|[^.])/.test(model)
  const resolutions = (usesNativeGeminiApi(profile) && /gemini-2\.5-/.test(model)) || (profile.provider === 'fal' && firstGeneration) ? []
    : profile.provider === 'fal' && FAL_NANO_BANANA_2.test(model) ? GEMINI_RESOLUTIONS
    : firstGeneration || flashLite ? ['1K'] : flash31 && usesNativeGeminiApi(profile) ? GEMINI_RESOLUTIONS : ['1K', '2K', '4K']
  return {
    ratios: firstGeneration || flashLite || /gemini-3-pro/.test(model) ? [...BASE_RATIOS] : [...BASE_RATIOS, '1:4', '4:1', '1:8', '8:1'],
    resolutions, resolutionChoices: family === 'gemini' ? GEMINI_RESOLUTIONS : resolutions,
  }
}

/** undefined 表示可用，否则为参数占位的说明。 */
export function getImageSearchSupport(profile: ApiProfile, maps?: (param: string) => boolean): ResolvedModelCapabilities['searchSupport'] {
  const fields = getImageModelFields(getImageModelFamily(profile))
  function reason(key: 'google_search' | 'image_search', label: string) {
    const unsupported = `当前模型不支持 ${label}`
    if (!fields[key]) return unsupported
    if (maps) return maps(`$params.${key}`) ? undefined : `当前服务商未映射 ${label} 参数`
    if (profile.provider === 'fal') {
      if (key === 'image_search') return FAL_NANO_BANANA_2.test(profile.model) ? undefined : '当前接口不支持 Image Search'
      return /nano-banana-(?:pro|2)(?:$|[./])/.test(profile.model) ? undefined : unsupported
    }
    if (!usesNativeGeminiApi(profile)) return '当前接口不支持搜索参数'
    const flash = /gemini-3\.1-flash-image|nano[-_]?banana-2(?:$|[-.])/i.test(profile.model)
    return flash || key === 'google_search' && /gemini-3-pro-image|nano[-_]?banana-pro/i.test(profile.model) ? undefined : unsupported
  }
  return { googleSearch: reason('google_search', 'Google Search'), imageSearch: reason('image_search', 'Image Search') }
}

export function getImageThinkingSupport(profile: ApiProfile, maps?: (param: string) => boolean): { levels: string[]; reason?: string } {
  if (!getImageModelFields(getImageModelFamily(profile)).thinking_level) return { levels: [], reason: '当前模型不提供思考等级选项' }
  if (profile.provider === 'fal') {
    const levels = /nano-banana-2\.1(?:$|\/)/.test(profile.model) ? ['minimal', 'medium', 'high']
      : FAL_NANO_BANANA_2.test(profile.model) ? ['minimal', 'high'] : []
    return { levels, ...(levels.length ? {} : { reason: '当前模型不支持调整思考等级' }) }
  }
  const levels = /nano[-_]?banana-2[.-]1/i.test(profile.model) ? ['minimal', 'medium', 'high']
    : /gemini-3\.1-flash-(?:lite-)?image|nano[-_]?banana-2(?:$|-)/i.test(profile.model) ? ['minimal', 'high'] : []
  if (maps) {
    if (maps('$params.thinking_level')) {
      return { levels: levels.length ? levels : IMAGE_THINKING_LEVELS.filter((level) => level !== 'auto') }
    }
    return { levels: [], reason: '当前服务商未映射思考等级参数' }
  }
  if (!usesNativeGeminiApi(profile)) return { levels: [], reason: '当前接口不支持思考等级参数' }
  if (!levels.length) return { levels, reason: '当前模型不支持调整思考等级' }
  return { levels }
}

export function getSeedreamSize(params: TaskParams) {
  if (params.aspect_ratio === 'custom') return normalizeSeedreamImageSize(params.size) || '2K'
  const resolution = params.resolution ?? '2K'
  return !params.aspect_ratio || params.aspect_ratio === 'auto' ? resolution : getSeedreamRatioSize(resolution, params.aspect_ratio)
}

/** 尺寸弹窗选中的结果：档位写回分辨率并交给模型定比例，宽高则固定为自定义尺寸 */
export function getSeedreamSizeParams(size: string): Partial<TaskParams> {
  return (SEEDREAM_RESOLUTIONS as readonly string[]).includes(size) ? { size, aspect_ratio: 'auto', resolution: size } : { size, aspect_ratio: 'custom', resolution: undefined }
}

export function resolveModelSpec(profile: ApiProfile, options: { maps?: (param: string) => boolean; customImageSize?: CustomProviderImageSize } = {}): ResolvedModelCapabilities {
  const family = getImageModelFamily(profile)
  const fields = getImageModelFields(family)
  const effectiveImageModel = getEffectiveImageGenerationModel(profile)
  return {
    family, fields, effectiveImageModel,
    fixedProviderOutputFormat: getProviderOutputFormat(profile),
    inputLimit: fields.inputLimit(profile),
    supportsQuality: Boolean(fields.quality) && (fields.supportsQuality?.(profile.model) ?? true),
    supportsExtendedQuality: supportsExtendedQuality(profile),
    supportsGptImage25Plus: isGptImage25PlusModel(effectiveImageModel),
    supportsGptImage26Plus: isGptImage26PlusModel(effectiveImageModel),
    supportsMarkup: supportsImageMarkup(profile),
    searchSupport: getImageSearchSupport(profile, options.maps),
    thinkingSupport: getImageThinkingSupport(profile, options.maps),
    sizeOptions: getImageModelOptions(profile, options.customImageSize),
  }
}

export function resolveSizePolicy(profile: ApiProfile, sizeMode: ImageSizeMode, options: SizeOptions & { hasCustomImageSize: boolean; codexCliSize: boolean }): SizePolicy {
  const pixels = sizeMode === 'pixels'
  const seedream = sizeMode === 'seedream'
  const codexCliSize = pixels && options.codexCliSize
  const normalizePixels = seedream ? normalizeSeedreamImageSize : codexCliSize ? normalizeCodexCliImageSize : normalizeImageSize
  const resolutions = codexCliSize ? ['1K'] : pixels ? [...SIZE_TIERS] : options.resolutions
  const preferred = !pixels && getImageModelFamily(profile) === 'seedream' && resolutions.includes('2K') ? '2K' : '1K'
  return {
    mode: sizeMode,
    ratios: pixels ? SIZE_RATIOS.map((ratio) => ratio.value) : options.ratios,
    resolutions,
    resolutionChoices: pixels ? SIZE_TIERS : options.resolutionChoices,
    defaultResolution: !options.hasCustomImageSize && resolutions.includes(preferred) ? preferred : resolutions[0],
    codexCliSize,
    maxAspectRatio: seedream ? 16 : 3,
    limitText: seedream ? SEEDREAM_SIZE_LIMIT_TEXT : codexCliSize ? CODEX_CLI_SIZE_LIMIT_TEXT : SIZE_LIMIT_TEXT,
    normalizePixels,
    ratioToPixels: seedream ? getSeedreamRatioSize : (resolution, ratio) => {
      const tier = SIZE_TIERS.find((item) => item === resolution)
      return tier ? normalizePixels(calculateImageSize(tier, ratio) ?? '') : ''
    },
  }
}
