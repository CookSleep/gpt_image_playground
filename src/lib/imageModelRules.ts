import { OUTPUT_COMPRESSION_RANGE, GIF_FRAME_COUNT_RANGE, GIF_FRAME_DURATION_RANGE, IMAGE_PARAMETER_VALUES, MAX_INPUT_IMAGES, type ApiProfile, type ImageCapabilityParameter, type ImageCapabilityRule, type ImageParameterLimit, type ParamDisabledReasons, type TaskParams } from '../types'
import type { ImageModelRule } from './imageCapabilityRules'
import { getImageModelFields, getImageModelOptions, getImageSearchSupport, getImageThinkingSupport } from './imageModelParams'
import type { getCustomRequestCapabilities } from './customProviderCapabilities'
import { getImageModelFamily, getProviderOutputFormat, isGptImage26PlusModel, supportsExtendedQuality, supportsGptImage26Params, supportsOutputCompression } from './imageModels'

type Request = ReturnType<typeof getCustomRequestCapabilities>

export function getImageSizeMode(family: ReturnType<typeof getImageModelFamily>, request: Request) {
  if (request?.imageSize) return request.imageSize.mode
  const mode = getImageModelFields(family).sizeMode
  if (mode === 'seedream' && request && !request.pixelSize) return request.aspectRatio || request.resolution ? 'aspect-ratio' : 'pixels'
  return mode
}

function getImageSizeOptions(profile: ApiProfile, request: Request) {
  const sizeMode = getImageSizeMode(getImageModelFamily(profile), request)
  const modelOptions = getImageModelOptions(profile, request?.imageSize)
  const ratios = sizeMode !== 'pixels' && (!request || request.aspectRatio) ? modelOptions.ratios : []
  const resolutions = sizeMode !== 'pixels' && (!request || request.resolution) ? modelOptions.resolutions : []
  const canSetPixels = !request || (profile.codexCli ? request.maps('$prompt') : request.pixelSize)
  return { sizeMode, modelOptions, ratios, resolutions, canSetPixels } as const
}

/** 参数面板中不可选的项及原因；normalizeParamsForSettings 按同一结果清洗参数 */
export function getParamDisabledReasons(profile: ApiProfile, options: { hasInputImages?: boolean; agent?: boolean; transparent?: boolean } = {}, request?: Request): ParamDisabledReasons {
  const isFal = profile.provider === 'fal'
  const family = getImageModelFamily(profile)
  const fields = getImageModelFields(family)
  const codexCli = profile.codexCli && !isFal && !family
  // Responses API 的能力取决于 image_generation 工具的图像模型，而不是首页选择的文本模型
  const isResponses = profile.provider === 'openai' && profile.apiMode === 'responses'
  const gptImage26 = supportsGptImage26Params(profile)
  const providerFormat = getProviderOutputFormat(profile)
  const fixedOutputFormat = providerFormat && !options.transparent ? providerFormat : codexCli || !fields.output_format ? 'png' : undefined
  const outputFormat = codexCli ? 'Codex CLI 的输出格式固定为 PNG' : providerFormat ? '输出格式由接口决定'
    : fixedOutputFormat ? '当前模型的输出格式固定为 PNG'
    : request && !request.maps('$params.output_format') ? '当前接口未映射输出格式参数' : undefined
  // Agent 的图片会进入对话上下文继续编辑，只用位图格式
  const bitmapReason = codexCli ? outputFormat : options.agent ? 'Agent 模式只能输出位图格式'
    : gptImage26 ? undefined
    : isResponses ? '当前图像模型不支持此格式' : '当前模型不支持此格式'
  return {
    outputFormat,
    fixedOutputFormat,
    quality: request && !request.quality ? '当前接口未映射质量参数' : !fields.quality ? '当前模型不使用质量参数'
      : fields.supportsQuality ? fields.supportsQuality(profile.model) ? undefined : '当前模型不支持质量参数'
      : codexCli ? 'Codex CLI 不支持质量参数' : undefined,
    moderation: !fields.moderation ? '当前模型不使用审核参数' : isFal ? 'fal.ai 不支持审核参数' : codexCli ? 'Codex CLI 不支持审核参数' : request && !request.maps('$params.moderation') ? '当前接口未映射审核参数' : undefined,
    complexity: !fields.complexity ? '当前模型不使用复杂度参数' : codexCli ? 'Codex CLI 不支持复杂度参数' : request && !request.maps('$params.complexity') ? '当前接口未映射复杂度参数' : gptImage26 ? undefined
      : isResponses ? '当前图像模型不支持复杂度参数' : '当前模型不支持复杂度参数',
    gif: bitmapReason ?? (fields.gif ? undefined : '当前模型不支持 GIF 输出'),
    svg: bitmapReason ?? (isFal && options.hasInputImages ? 'fal.ai 的参考图编辑不支持 SVG' : undefined),
    autoQuality: isFal ? 'fal.ai 不支持 auto 质量参数' : undefined,
    extendedQuality: supportsExtendedQuality(profile) ? undefined
      : isFal && isGptImage26PlusModel(profile.model) ? 'fal.ai 的 GPT Image 2.6 最高只支持 high'
      : isResponses ? '当前图像模型不支持此质量' : '当前模型不支持此质量',
    autoSize: isFal && !family && !options.hasInputImages ? '当前模型的文生图模式不支持自动尺寸' : undefined,
  }
}

export function getImageModelRules(profile: ApiProfile, request: Request, options: { hasInputImages: boolean; agent?: boolean; transparent?: boolean }) {
  const family = getImageModelFamily(profile)
  const fields = getImageModelFields(family)
  const base = getParamDisabledReasons(profile, options, request)
  const sizeOptions = getImageSizeOptions(profile, request)
  const model = request?.model
  const rules: ImageModelRule[] = []
  function limit(key: ImageCapabilityParameter, values: false | ImageParameterLimit, reason: string, when?: ImageCapabilityRule['when']) {
    rules.push({ when, params: { [key]: values }, reason })
  }

  const formats = fields.formats ?? (!fields.output_format && base.fixedOutputFormat ? [base.fixedOutputFormat] : IMAGE_PARAMETER_VALUES.output_format)
  if (base.fixedOutputFormat) limit('output_format', { allowed: [base.fixedOutputFormat] }, base.outputFormat!)
  else if (fields.formats) limit('output_format', { allowed: formats }, `当前模型仅支持 ${formats.map((value) => value.toUpperCase()).join('、')} 输出`)
  if (base.gif) limit('output_format', { excluded: ['gif'] }, base.gif)
  if (base.svg) limit('output_format', { excluded: ['svg'] }, base.svg)

  if (profile.codexCli && profile.provider !== 'fal') limit('mask', { allowed: [false] }, 'Codex CLI 不支持遮罩编辑')
  else if (family) limit('mask', { allowed: [false] }, '当前模型不支持遮罩编辑')
  else {
    limit('mask', { allowed: [false] }, 'GIF 不支持遮罩编辑', { output_format: 'gif' })
    if (request && !request.mask) limit('mask', { allowed: [false] }, '当前模型的编辑接口未映射遮罩', { mode: 'edit' })
  }
  const { sizeMode, ratios, resolutions } = sizeOptions
  const pixelSize = '当前配置使用 size 设置具体宽高'
  const allowedRatios = sizeMode === 'seedream' ? [...ratios, 'custom'] : ratios
  limit('aspect_ratio', allowedRatios.length ? { allowed: allowedRatios } : false,
    sizeMode === 'pixels' ? pixelSize : ratios.length ? '当前模型不支持此比例' : '当前接口未映射比例参数')
  limit('resolution', resolutions.length ? { allowed: resolutions } : false,
    sizeMode === 'pixels' ? pixelSize : resolutions.length ? '当前模型不支持此分辨率' : '当前接口不支持分辨率参数')
  if (!sizeOptions.canSetPixels && sizeMode !== 'aspect-ratio') limit('size', false, '当前接口未映射尺寸参数')
  if (request && request.inputLimit < MAX_INPUT_IMAGES) {
    limit('input_image_count', { max: request.inputLimit }, `当前接口最多支持 ${request.inputLimit} 张参考图`, { mode: 'edit' })
  }
  if (base.autoSize) limit('size', { excluded: ['auto'] }, base.autoSize)
  for (const key of ['quality', 'complexity', 'moderation'] as const) {
    if (base[key]) limit(key, false, base[key])
  }
  if (!base.quality) {
    if (fields.qualityOptions) limit('quality', { allowed: fields.qualityOptions }, '当前模型不支持此质量')
    if (base.autoQuality) rules.push({ params: { quality: { excluded: ['auto'] } }, reason: base.autoQuality, normalizeQuality: true })
    if (base.extendedQuality && !family) rules.push({ params: { quality: { allowed: ['auto', 'low', 'medium', 'high'] } }, reason: base.extendedQuality, normalizeQuality: true })
  }

  const search = getImageSearchSupport(profile, request)
  const thinking = getImageThinkingSupport(profile, request)
  if (search.googleSearch) limit('google_search', false, search.googleSearch)
  if (search.imageSearch) limit('image_search', false, search.imageSearch)
  limit('thinking_level', thinking.reason ? false : { allowed: ['auto', ...thinking.levels] }, thinking.reason ?? '当前模型不支持此思考等级')
  const watermark = !fields.watermark ? '当前模型不使用水印参数' : request && !request.watermark ? '当前接口未映射水印参数' : undefined
  if (watermark) limit('watermark', false, watermark)
  if (options.agent) {
    limit('background', family === 'seedream' ? { allowed: ['auto'] } : false, 'Agent 模式不提供背景选项')
    limit('transparent_output', { allowed: [false] }, 'Agent 模式不提供透明背景选项')
  }
  // 原生 Grok 返回 JPEG，开启本地抠图后保存为 PNG。
  if (!getProviderOutputFormat(profile)) rules.push({
    when: { output_format: 'jpeg' },
    params: { background: { excluded: ['transparent'] }, transparent_output: { allowed: [false] } },
    reason: 'JPEG 不支持透明背景',
  })
  for (const [key, label, range] of [
    ['frame_count', '帧数', GIF_FRAME_COUNT_RANGE],
    ['frame_duration_ms', '每帧时长', GIF_FRAME_DURATION_RANGE],
  ] as const) {
    const reason = request && !request.maps(`$params.${key}`) ? `当前接口未映射${label}` : base.gif
    limit(key, reason ? false : range, reason ?? `${label}须为 ${range.min}–${range.max} 的整数`, { output_format: 'gif' })
    limit(key, false, `仅 GIF 输出可设置${label}`, { output_format: IMAGE_PARAMETER_VALUES.output_format.filter((format) => format !== 'gif') })
  }

  const compression = !fields.output_compression ? '当前模型不使用压缩率参数' : profile.provider === 'fal' ? 'fal.ai 不支持压缩率参数'
    : profile.codexCli ? 'Codex CLI 不支持压缩率参数' : request && !request.maps('$params.output_compression') ? '当前接口未映射压缩率参数' : undefined
  if (compression) limit('output_compression', false, compression)
  else {
    limit('output_compression', false, '仅 JPEG 和 WebP 支持压缩率', { output_format: IMAGE_PARAMETER_VALUES.output_format.filter((format) => !supportsOutputCompression(format)) })
    limit('output_compression', OUTPUT_COMPRESSION_RANGE, `压缩率须为 ${OUTPUT_COMPRESSION_RANGE.min}–${OUTPUT_COMPRESSION_RANGE.max} 的整数`, { output_format: IMAGE_PARAMETER_VALUES.output_format.filter(supportsOutputCompression) })
  }

  if (profile.provider === 'fal') {
    limit('n', { max: 4 }, '当前接口最多生成 4 张图片')
    limit('n', { max: 1 }, 'SVG 最多生成 1 张图片', { output_format: 'svg' })
  }
  const max = fields.inputLimit(profile)
  // 服务商可为特定条件声明高于模型默认值的上限，编辑模板的容量仍单独生效。
  const inputRules = model?.capabilityRules?.filter(({ params }) => {
    const limit = params.input_image_count
    return limit === false || limit?.max !== undefined || limit?.allowed !== undefined
  })
  rules.push({
    params: { input_image_count: { max } }, reason: `当前模型最多支持 ${max} 张参考图`,
    unless: inputRules,
  })

  for (const disabled of [model?.disabledParameterValues, request?.submit.disabledParameterValues]) {
    if (!disabled) continue
    for (const key of Object.keys(disabled) as Array<keyof typeof disabled>) {
      const values = disabled[key]
      if (values) rules.push({ params: { [key]: { excluded: values } } })
    }
  }
  return { family, fields, base, sizeOptions, rules: rules.concat(model?.capabilityRules ?? []), formats }
}
