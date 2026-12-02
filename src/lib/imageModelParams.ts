import { IMAGE_THINKING_LEVELS, MAX_INPUT_IMAGES, type ApiProfile, type CustomProviderImageSize, type TaskParams } from '../types'
import type { getCustomRequestCapabilities } from './customProviderCapabilities'
import { getSeedreamRatioSize, normalizeSeedreamImageSize, SEEDREAM_RESOLUTIONS } from './size'
import { getImageModelFamily, supportsGrokQuality } from './imageModels'

const GROK_RESOLUTIONS = ['1K', '2K']
const FAL_GROK_RESOLUTIONS = ['1K', '1.5K', '2K']
const GEMINI_RESOLUTIONS = ['512', '1K', '2K', '4K']

type ModelFields = {
  sizeMode: 'pixels' | 'aspect-ratio' | 'seedream'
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

/** 各模型的参数入口；服务商映射和本次请求条件可以进一步限制取值。 */
const MODEL_FIELDS: Record<NonNullable<ReturnType<typeof getImageModelFamily>> | 'default', ModelFields> = {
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

export function getImageModelFields(family: ReturnType<typeof getImageModelFamily>) {
  return MODEL_FIELDS[family ?? 'default']
}

export function getImageModelOptions(profile: ApiProfile, imageSize?: CustomProviderImageSize): { ratios: string[]; resolutions: string[]; resolutionChoices: readonly string[] } {
  if (imageSize?.mode === 'aspect-ratio') return { ...imageSize, resolutionChoices: imageSize.resolutions }
  const family = getImageModelFamily(profile)
  const model = profile.model.toLowerCase()
  const ratios = ['auto', '1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9']
  if (family === 'seedream') return { ratios: [...ratios, '1:2', '2:1', '1:4', '4:1', '1:8', '8:1', '1:16', '16:1'], resolutions: [...SEEDREAM_RESOLUTIONS], resolutionChoices: SEEDREAM_RESOLUTIONS }
  if (family === 'grok') {
    if (profile.provider === 'fal') return {
      ratios: [...ratios.filter((ratio) => !['4:5', '5:4', '21:9'].includes(ratio)), '9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1', ...(supportsGrokQuality(model) ? ['21:9', '5:2'] : [])],
      resolutionChoices: FAL_GROK_RESOLUTIONS,
      resolutions: supportsGrokQuality(model) ? FAL_GROK_RESOLUTIONS : GROK_RESOLUTIONS,
    }
    return { ratios: [...ratios.filter((ratio) => ratio !== '4:5' && ratio !== '5:4'), '9:19.5', '19.5:9', '9:20', '20:9', '1:2', '2:1', '5:2'], resolutions: GROK_RESOLUTIONS, resolutionChoices: GROK_RESOLUTIONS }
  }
  const firstGeneration = /gemini-2\.5-|(?:^|\/)nano[-_]?banana(?:$|\/|-(?:image|preview))/.test(model)
  const flashLite = /flash-lite-image/.test(model)
  const flash31 = /gemini-3\.1-.*image|nano[-_]?banana-2(?:$|[^.])/.test(model)
  const resolutions = (profile.provider === 'google' && /gemini-2\.5-/.test(model)) || (profile.provider === 'fal' && firstGeneration) ? []
    : profile.provider === 'fal' && /nano-banana-2(?:$|\/)/.test(model) ? GEMINI_RESOLUTIONS
    : firstGeneration || flashLite ? ['1K'] : flash31 && profile.provider === 'google' ? GEMINI_RESOLUTIONS : ['1K', '2K', '4K']
  return {
    ratios: firstGeneration || flashLite || /gemini-3-pro/.test(model) ? ratios : [...ratios, '1:4', '4:1', '1:8', '8:1'],
    resolutions, resolutionChoices: family === 'gemini' ? GEMINI_RESOLUTIONS : resolutions,
  }
}

/** undefined 表示可用，否则为参数占位的说明。 */
export function getImageSearchSupport(profile: ApiProfile, request?: ReturnType<typeof getCustomRequestCapabilities>) {
  const fields = getImageModelFields(getImageModelFamily(profile))
  function reason(key: 'google_search' | 'image_search', label: string) {
    const unsupported = `当前模型不支持 ${label}`
    if (!fields[key]) return unsupported
    if (request) return request.maps(`$params.${key}`) ? undefined : `当前服务商未映射 ${label} 参数`
    if (profile.provider === 'fal') {
      if (key === 'image_search') return /nano-banana-2(?:$|\/)/.test(profile.model) ? undefined : '当前接口不支持 Image Search'
      return /nano-banana-(?:pro|2)(?:$|[./])/.test(profile.model) ? undefined : unsupported
    }
    if (profile.provider !== 'google') return '当前接口不支持搜索参数'
    const flash = /gemini-3\.1-flash-image|nano[-_]?banana-2(?:$|[-.])/i.test(profile.model)
    return flash || key === 'google_search' && /gemini-3-pro-image|nano[-_]?banana-pro/i.test(profile.model) ? undefined : unsupported
  }
  return { googleSearch: reason('google_search', 'Google Search'), imageSearch: reason('image_search', 'Image Search') }
}

export function getImageThinkingSupport(profile: ApiProfile, request?: ReturnType<typeof getCustomRequestCapabilities>): { levels: string[]; reason?: string } {
  if (!getImageModelFields(getImageModelFamily(profile)).thinking_level) return { levels: [], reason: '当前模型不提供思考等级选项' }
  if (profile.provider === 'fal') {
    const levels = /nano-banana-2\.1(?:$|\/)/.test(profile.model) ? ['minimal', 'medium', 'high']
      : /nano-banana-2(?:$|\/)/.test(profile.model) ? ['minimal', 'high'] : []
    return { levels, ...(levels.length ? {} : { reason: '当前模型不支持调整思考等级' }) }
  }
  const levels = /nano[-_]?banana-2[.-]1/i.test(profile.model) ? ['minimal', 'medium', 'high']
    : /gemini-3\.1-flash-(?:lite-)?image|nano[-_]?banana-2(?:$|-)/i.test(profile.model) ? ['minimal', 'high'] : []
  if (request) {
    if (request.maps('$params.thinking_level')) {
      return { levels: levels.length ? levels : IMAGE_THINKING_LEVELS.filter((level) => level !== 'auto') }
    }
    return { levels: [], reason: '当前服务商未映射思考等级参数' }
  }
  if (profile.provider !== 'google') return { levels: [], reason: '当前接口不支持思考等级参数' }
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
