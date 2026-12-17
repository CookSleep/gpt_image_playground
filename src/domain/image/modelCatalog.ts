import { IMAGE_THINKING_LEVELS, MAX_INPUT_IMAGES, type ApiProfile, type CustomProviderDefinition, type CustomProviderImageSize, type TaskParams } from '../../types'
import {
  CODEX_CLI_SIZE_LIMIT_TEXT, SEEDREAM_AUTO_RESOLUTIONS, SEEDREAM_RESOLUTIONS, SEEDREAM_SIZE_LIMIT_TEXT, SIZE_LIMIT_TEXT, SIZE_RATIOS, SIZE_TIERS,
  calculateImageSize, getSeedreamRatioSize, normalizeCodexCliImageSize, normalizeImageSize, normalizeSeedreamImageSize,
} from '../../lib/size'
import { customProviderSupportsNativeTransparentBackground } from './customCapabilities'
import {
  isGemini3PlusModel, isGeminiImageModel, isGeminiTextModel, isGptImageModel, isGrokImageModel,
  isSeedreamModel, normalizeModelId, parseGptImageVersion,
} from './modelSupport'
import { isBuiltInProvider } from '../../providers/providerOptions'

export { isGeminiTextModel, isGptImageModel } from './modelSupport'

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
  safety_tolerance?: true
  output_compression?: true
  gif?: true
  mask?: true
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
export const DEFAULT_SVG_MODEL = 'gpt-6.2-sol'

export const DEFAULT_FAL_IMAGE_SIZE = '1360x1024'

const BASE_RATIOS = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
const GROK_EXTRA_RATIOS = ['9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1']

type GeminiImageVariant = 'nb3' | 'nb21' | 'nb2' | 'pro' | 'flash-lite' | 'other'

function isNanoBananaAlias(model: string) {
  return /(?:^|\/)(?:gemini-)?nano[-_]?banana/.test(normalizeModelId(model))
}

function getGeminiImageVariant(model: string): GeminiImageVariant {
  const normalized = normalizeModelId(model)
  if (isNanoBanana3(normalized)) return 'nb3'
  if (/(?:^|\/)(?:gemini-)?nano[-_]?banana[-_/ ]?v?2[._-]1(?:$|[-_./])/.test(normalized)) return 'nb21'
  if (/flash-lite-image/.test(normalized)) return 'flash-lite'
  if (/(?:^|\/)gemini-3\.1-[^/]*image|(?:^|\/)(?:gemini-)?nano[-_]?banana[-_/ ]?v?2(?:$|[-_./])/.test(normalized)) return 'nb2'
  if (/(?:^|\/)gemini-3-pro[^/]*image|(?:^|\/)(?:gemini-)?nano[-_]?banana[-_/ ]?pro(?:$|[-_./])/.test(normalized)) return 'pro'
  return 'other'
}

export function getImageModelFamily(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>): ImageModelFamily {
  if (profile.provider === 'openai' && profile.apiMode === 'responses') return null
  if (profile.provider === 'google') return 'gemini'
  if (profile.provider === 'xai') return 'grok'
  if (profile.provider === 'bytedance') return 'seedream'
  return getImageModelFamilyById(profile.model)
}

function getImageModelFamilyById(id: string): ImageModelFamily {
  if (isSeedreamModel(id)) return 'seedream'
  if (isGeminiImageModel(id)) return 'gemini'
  if (isGrokImageModel(id)) return 'grok'
  return null
}

export function isNanoBanana3(model: string): boolean {
  return /(?:^|\/)(?:gemini-)?nano[-_]?banana[-_/ ]?v?3(?:$|[-_./])/.test(normalizeModelId(model))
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

export function usesNativeGeminiTextApi(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>): boolean {
  return (profile.provider === 'google' && isAgentTextModel(profile.model))
    || (profile.provider === 'new-api' && isGeminiTextModel(profile.model))
}

export function usesResponsesApi(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>) {
  return supportsResponsesApi(profile.provider) && profile.apiMode === 'responses' && !getImageModelFamily(profile) && !usesNativeGeminiTextApi(profile)
}

export function usesGrokImageApi(profile: ApiProfile) {
  return (supportsResponsesApi(profile.provider) || profile.provider === 'xai' || profile.provider === 'sb2api-async') && getImageModelFamily(profile) === 'grok'
}

export function getProviderOutputFormat(profile: ApiProfile): 'jpeg' | undefined {
  if (usesGrokImageApi(profile)) return 'jpeg'
}

export function supportsGrokQuality(model: string) {
  return /(?:^|\/)grok-imagine(?:-image)?[-_/]v?(?:[2-9]|[1-9]\d+)(?:[._-]\d+)*(?:$|[-_./])/.test(normalizeModelId(model))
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
const GEMINI_RESOLUTIONS = ['512', '1K', '2K', '4K', '8K']
const GEMINI_512_TO_4K_RESOLUTIONS = ['512', '1K', '2K', '4K']
const GEMINI_STANDARD_RESOLUTIONS = ['1K', '2K', '4K']
const GEMINI_8K_RESOLUTIONS = ['1K', '2K', '4K', '8K']

/** 各模型的参数入口；服务商映射和本次请求条件可以进一步限制取值。 */
const MODEL_FIELDS: Record<NonNullable<ImageModelFamily> | 'default', ModelFields> = {
  default: {
    sizeMode: 'pixels', inputLimit: () => MAX_INPUT_IMAGES, quality: true, output_format: true, background: true,
    complexity: true, moderation: true, output_compression: true, gif: true, mask: true,
  },
  seedream: {
    sizeMode: 'seedream', inputLimit: () => 10, output_format: true, formats: ['png', 'jpeg'], background: true, watermark: true,
  },
  gemini: {
    sizeMode: 'aspect-ratio', google_search: true, image_search: true, thinking_level: true,
    inputLimit: (profile) => getGeminiImageVariant(profile.model) !== 'other'
      || (isGemini3PlusModel(profile.model) && isGeminiImageModel(profile.model))
      ? 14 : MAX_INPUT_IMAGES,
  },
  grok: {
    sizeMode: 'aspect-ratio', quality: true, qualityOptions: ['auto', 'low', 'medium'], supportsQuality: supportsGrokQuality,
    inputLimit: (profile) => profile.provider === 'fal' && !supportsGrokQuality(profile.model) ? 3 : 5,
  },
}

export function getImageModelFields(family: ImageModelFamily) {
  return MODEL_FIELDS[family ?? 'default']
}

function supportsNanoBanana3NativeBackground(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>): boolean {
  return isNanoBanana3(profile.model) && (usesNativeGeminiApi(profile) || profile.provider === 'fal' || !isBuiltInProvider(profile.provider))
}

export function supportsNativeTransparentBackground(
  profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>,
  customProvider?: CustomProviderDefinition | null,
): boolean {
  const family = getImageModelFamily(profile)
  const modelSupported = !family || family === 'seedream' || supportsNanoBanana3NativeBackground(profile)
  if (!modelSupported) return false
  return !customProvider || customProviderSupportsNativeTransparentBackground(customProvider, profile.model)
}

export function getImageModelFieldsForProfile(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>): ModelFields {
  const family = getImageModelFamily(profile)
  const baseFields = profile.provider === 'fal' && family === 'gemini'
    ? { ...getImageModelFields(family), safety_tolerance: true as const }
    : getImageModelFields(family)
  if (isNanoBanana3(profile.model)) {
    if (usesNativeGeminiApi(profile)) {
      return { ...baseFields, background: true, mask: true, output_format: true, formats: ['png', 'svg'] }
    }
    if (profile.provider === 'fal') {
      return { ...baseFields, background: true, mask: true, output_format: true, formats: ['png', 'jpeg', 'webp', 'svg'] }
    }
  }
  if (supportsNanoBanana3NativeBackground(profile)) {
    return { ...baseFields, background: true }
  }
  return baseFields
}

export function getImageModelOptions(profile: ApiProfile, imageSize?: CustomProviderImageSize): SizeOptions {
  if (imageSize?.mode === 'aspect-ratio') return { ...imageSize, resolutionChoices: imageSize.resolutions }
  const family = getImageModelFamily(profile)
  if (family === 'seedream') return {
    ratios: [...BASE_RATIOS, '1:2', '2:1', '1:4', '4:1', '1:8', '8:1', '1:16', '16:1'],
    resolutions: [...SEEDREAM_RESOLUTIONS],
    resolutionChoices: SEEDREAM_RESOLUTIONS,
  }
  if (family === 'grok') {
    const ratios = BASE_RATIOS.filter((ratio) => ratio !== '4:5' && ratio !== '5:4')
    if (profile.provider === 'fal') {
      const v2 = supportsGrokQuality(profile.model)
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
  const variant = getGeminiImageVariant(profile.model)
  const resolutions = variant === 'nb3' ? GEMINI_8K_RESOLUTIONS
    : variant === 'flash-lite' ? ['1K']
    : variant === 'nb2' && (usesNativeGeminiApi(profile) || profile.provider === 'fal') ? GEMINI_512_TO_4K_RESOLUTIONS
    : GEMINI_STANDARD_RESOLUTIONS
  return {
    ratios: variant === 'flash-lite' || (variant === 'pro' && !isNanoBananaAlias(profile.model))
      ? [...BASE_RATIOS] : [...BASE_RATIOS, '1:4', '4:1', '1:8', '8:1'],
    resolutions, resolutionChoices: family === 'gemini' ? GEMINI_RESOLUTIONS : resolutions,
  }
}

/** undefined 表示可用，否则为参数占位的说明。 */
export function getImageSearchSupport(profile: ApiProfile, maps?: (param: string) => boolean): ResolvedModelCapabilities['searchSupport'] {
  const fields = getImageModelFields(getImageModelFamily(profile))
  const variant = getGeminiImageVariant(profile.model)
  const nanoBanana = isNanoBananaAlias(profile.model)
  function reason(key: 'google_search' | 'image_search', label: string) {
    const unsupported = `当前模型不支持 ${label}`
    if (!fields[key]) return unsupported
    if (maps) return maps(`$params.${key}`) ? undefined : `当前服务商未映射 ${label} 参数`
    if (profile.provider === 'fal') {
      if (key === 'image_search') return nanoBanana && (variant === 'nb2' || variant === 'nb3') ? undefined : '当前接口不支持 Image Search'
      return nanoBanana && (variant === 'pro' || variant === 'nb2' || variant === 'nb21' || variant === 'nb3') ? undefined : unsupported
    }
    if (!usesNativeGeminiApi(profile)) return '当前接口不支持搜索参数'
    if (variant === 'nb2' || variant === 'nb21' || variant === 'nb3') return undefined
    return key === 'google_search' && variant === 'pro' ? undefined : unsupported
  }
  return { googleSearch: reason('google_search', 'Google Search'), imageSearch: reason('image_search', 'Image Search') }
}

export function getImageThinkingSupport(profile: ApiProfile, maps?: (param: string) => boolean): { levels: string[]; reason?: string } {
  if (!getImageModelFields(getImageModelFamily(profile)).thinking_level) return { levels: [], reason: '当前模型不提供思考等级选项' }
  const variant = getGeminiImageVariant(profile.model)
  if (profile.provider === 'fal') {
    const nanoBanana = isNanoBananaAlias(profile.model)
    const levels = !nanoBanana ? []
      : variant === 'nb3' || variant === 'nb21' ? ['minimal', 'medium', 'high']
      : variant === 'nb2' ? ['minimal', 'high'] : []
    return { levels, ...(levels.length ? {} : { reason: '当前模型不支持调整思考等级' }) }
  }
  const levels = variant === 'nb3' || variant === 'nb21' ? ['minimal', 'medium', 'high']
    : variant === 'nb2' || variant === 'flash-lite' ? ['minimal', 'high'] : []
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
  return (SEEDREAM_AUTO_RESOLUTIONS as readonly string[]).includes(size) ? { size, aspect_ratio: 'auto', resolution: size } : { size, aspect_ratio: 'custom', resolution: undefined }
}

export function resolveModelSpec(profile: ApiProfile, options: { maps?: (param: string) => boolean; customImageSize?: CustomProviderImageSize } = {}): ResolvedModelCapabilities {
  const family = getImageModelFamily(profile)
  const fields = getImageModelFieldsForProfile(profile)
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
