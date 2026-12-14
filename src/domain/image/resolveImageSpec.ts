import {
  DEFAULT_PARAMS, MAX_INPUT_IMAGES, type ApiProfile, type AppMode, type AppSettings, type CustomProviderDefinition,
  type ImageCapabilityParameter, type ImageCapabilityRule, type ImageChoiceParameter, type ImageParameterControl,
  type ImageParameterLimit, type TaskParams,
} from '../../types'
import { getActiveApiProfile, getAgentImageApiProfile } from '../../store/settingsSchema'
import { getCustomProviderDefinition, resolveApiProfileModel } from '../../providers/profileConfig'
import { isPresetProfileLocked } from '../../lib/presetConfig'
import { calculateImageSize, normalizeImageSize, parseImageDimensions, SEEDREAM_AUTO_RESOLUTIONS, SIZE_PATTERN, SIZE_RATIOS, SIZE_TIERS } from '../../lib/size'
import { customProviderSupportsNativeTransparentBackground, getCustomRequestCapabilities, type CustomRequestCapabilities } from './customCapabilities'
import { evaluateImageCapabilities, type CapabilityEvaluation, type ImageModelRule } from './capabilityRules'
import {
  DEFAULT_FAL_IMAGE_SIZE, getImageModelFamily, getImageModelFields, getSeedreamSize,
  resolveModelSpec, resolveSizePolicy, supportsResponsesApi, usesResponsesApi, type ImageModelFamily,
} from './modelCatalog'
import { getImageProfileUnsupportedReason } from '../../lib/modelSupportHelpers'
import {
  formatParameterOptionLabel, getImageSearchPreferences, GIF_FRAME_COUNT_RANGE, GIF_FRAME_DURATION_RANGE, IMAGE_BACKGROUNDS,
  IMAGE_PARAMETER_VALUES, IMAGE_SAFETY_TOLERANCES, IMAGE_THINKING_LEVELS, isVectorOrAnimatedFormat, OUTPUT_COMPRESSION_RANGE,
  OUTPUT_IMAGE_COUNT_RANGE, supportsOutputCompression,
} from './parameterSchema'

export function getInputImageLimitError(count: number, limit: number) {
  if (count > 0 && limit === 0) return '当前模型的此输出格式不支持参考图，请移除参考图或切换格式'
  return count > limit ? `当前模型最多支持 ${limit} 张参考图，请移除超限图片或切换模型` : null
}

export function getInputImageProfile(state: {
  settings: AppSettings
  appMode: AppMode
  reusedTaskApiProfileId: string | null
  reusedTaskApiModel: string | null
}) {
  if (state.appMode === 'agent') return getAgentImageApiProfile(state.settings) ?? getActiveApiProfile(state.settings)
  const reused = state.settings.reuseTaskApiProfileTemporarily && state.reusedTaskApiProfileId
    ? state.settings.profiles.find((profile) => profile.id === state.reusedTaskApiProfileId)
    : undefined
  return reused
    ? resolveApiProfileModel(reused, state.reusedTaskApiModel ?? undefined, getCustomProviderDefinition(state.settings, reused.provider))
    : getActiveApiProfile(state.settings)
}

export interface ImageParameterContext {
  hasInputImages?: boolean
  inputImageCount?: number
  inputImageUrls?: (string | null)[]
  hasMask?: boolean
  agent?: boolean
  transparent?: boolean
  formatPolicy?: 'draft' | 'requested' | 'retry'
  explicitParams?: Partial<TaskParams>
  nativeTransparentBackground?: boolean
}

type ExecutionOptions = {
  request: CustomRequestCapabilities | undefined
  maxOutputImages?: number
  requestData: Record<string, unknown>
  rules: ImageModelRule[]
}

export function canSplitImageRequest(profile: ApiProfile, format: TaskParams['output_format'], output: ExecutionOptions) {
  const family = getImageModelFamily(profile)
  // 自定义渠道以请求模板和异步协议为准。
  const split = output.request
    ? output.maxOutputImages === undefined && !output.request.submit.taskIdPath && (profile.codexCli || format === 'svg')
    : profile.provider !== 'fal' && (
      profile.provider === 'google' || profile.provider === 'bytedance'
      || (profile.provider === 'new-api' && (family === 'gemini' || family === 'seedream'))
      || (!family && (profile.apiMode === 'responses' || profile.codexCli || format === 'svg'
        || (profile.streamImages === true && format !== 'gif')))
    )
  return split && !evaluateImageCapabilities(output.rules, { ...output.requestData, n: 1 }).validate()
}

export function getImageSizeMode(family: ImageModelFamily, request?: CustomRequestCapabilities) {
  if (request?.imageSize) return request.imageSize.mode
  const mode = getImageModelFields(family).sizeMode
  if (mode === 'seedream' && request && !request.pixelSize) return request.aspectRatio || request.resolution ? 'aspect-ratio' : 'pixels'
  return mode
}

function getImageModelRules(profile: ApiProfile, request: CustomRequestCapabilities | undefined, edit: boolean, agent: boolean | undefined, transparent: boolean | undefined) {
  const spec = resolveModelSpec(profile, { maps: request?.maps, customImageSize: request?.imageSize })
  const { family, fields } = spec
  const sizeMode = getImageSizeMode(family, request)
  const modelOptions = family === 'seedream' && sizeMode === 'aspect-ratio' && !request?.imageSize
    ? { ...spec.sizeOptions, resolutions: [...SEEDREAM_AUTO_RESOLUTIONS], resolutionChoices: SEEDREAM_AUTO_RESOLUTIONS }
    : spec.sizeOptions
  const ratios = sizeMode !== 'pixels' && (!request || request.aspectRatio) ? modelOptions.ratios : []
  const resolutions = sizeMode !== 'pixels' && (!request || request.resolution) ? modelOptions.resolutions : []
  const canSetPixels = !request || (profile.codexCli ? request.maps('$prompt') : request.pixelSize)
  const sizePolicy = resolveSizePolicy(profile, sizeMode, {
    ...modelOptions, ratios, resolutions, hasCustomImageSize: Boolean(request?.imageSize),
    codexCliSize: profile.codexCli && (supportsResponsesApi(profile.provider) || Boolean(request)),
  })
  const isFal = profile.provider === 'fal'
  const hasExplicitSvg = Boolean(fields.formats?.includes('svg'))
  const codexCli = profile.codexCli && !isFal && !family
  const isResponses = usesResponsesApi(profile)
  const providerFormat = spec.fixedProviderOutputFormat
  const fixedOutputFormat: TaskParams['output_format'] | undefined = providerFormat && !transparent ? providerFormat : codexCli || !fields.output_format ? 'png' : undefined
  const outputFormat = codexCli ? 'Codex CLI 的输出格式固定为 PNG' : providerFormat ? '输出格式由接口决定'
    : fixedOutputFormat ? '当前模型的输出格式固定为 PNG'
    : request && !request.maps('$params.output_format') ? '当前接口未映射输出格式参数' : undefined
  // Agent 的图片会进入对话上下文继续编辑，只用位图格式
  const bitmapReason = codexCli ? outputFormat : agent ? 'Agent 模式只能输出位图格式'
    : spec.supportsGptImage26Plus || hasExplicitSvg ? undefined
    : isResponses ? '当前图像模型不支持此格式' : '当前模型不支持此格式'
  const gif = bitmapReason ?? (fields.gif ? undefined : '当前模型不支持 GIF 输出')
  const svg = bitmapReason ?? (isFal && edit && !hasExplicitSvg ? 'fal.ai 的参考图编辑不支持 SVG' : undefined)
  const falAutoSize = isFal && !family && !edit
  const quality = request && !request.quality ? '当前接口未映射质量参数' : !fields.quality ? '当前模型不使用质量参数'
    : !spec.supportsQuality ? '当前模型不支持质量参数' : codexCli ? 'Codex CLI 不支持质量参数' : undefined
  const moderation = !fields.moderation ? '当前模型不使用审核参数' : isFal ? 'fal.ai 不支持审核参数' : codexCli ? 'Codex CLI 不支持审核参数' : request && !request.maps('$params.moderation') ? '当前接口未映射审核参数' : undefined
  const safetyTolerance = !fields.safety_tolerance ? '当前模型不使用安全容忍度参数' : request && !request.maps('$params.safety_tolerance') ? '当前接口未映射安全容忍度参数' : undefined
  const complexity = !fields.complexity ? '当前模型不使用复杂度参数' : codexCli ? 'Codex CLI 不支持复杂度参数' : request && !request.maps('$params.complexity') ? '当前接口未映射复杂度参数' : spec.supportsGptImage26Plus ? undefined
    : isResponses ? '当前图像模型不支持复杂度参数' : '当前模型不支持复杂度参数'
  const model = request?.model
  const rules: ImageModelRule[] = []
  function limit(key: ImageCapabilityParameter, values: false | ImageParameterLimit, reason: string, when?: ImageCapabilityRule['when']) {
    rules.push({ when, params: { [key]: values }, reason })
  }

  const formats = fields.formats ?? (!fields.output_format && fixedOutputFormat ? [fixedOutputFormat] : IMAGE_PARAMETER_VALUES.output_format)
  if (fixedOutputFormat) limit('output_format', { allowed: [fixedOutputFormat] }, outputFormat!)
  else if (fields.formats) limit('output_format', { allowed: formats }, `当前模型仅支持 ${formats.map((value) => value.toUpperCase()).join('、')} 输出`)
  if (gif) limit('output_format', { excluded: ['gif'] }, gif)
  if (svg) limit('output_format', { excluded: ['svg'] }, svg)

  if (profile.codexCli && profile.provider !== 'fal') limit('mask', { allowed: [false] }, 'Codex CLI 不支持遮罩编辑')
  else if (!fields.mask) limit('mask', { allowed: [false] }, '当前模型不支持遮罩编辑')
  else {
    limit('mask', { allowed: [false] }, 'GIF 不支持遮罩编辑', { output_format: 'gif' })
    if (hasExplicitSvg) limit('mask', { allowed: [false] }, 'SVG 输出不支持遮罩编辑', { output_format: 'svg' })
    if (request && !request.mask) limit('mask', { allowed: [false] }, '当前模型的编辑接口未映射遮罩', { mode: 'edit' })
  }
  const pixelSize = '当前配置使用 size 设置具体宽高'
  const allowedRatios = sizeMode === 'seedream' ? [...ratios, 'custom'] : ratios
  limit('aspect_ratio', allowedRatios.length ? { allowed: allowedRatios } : false,
    sizeMode === 'pixels' ? pixelSize : ratios.length ? '当前模型不支持此比例' : '当前接口未映射比例参数')
  limit('resolution', resolutions.length ? { allowed: resolutions } : false,
    sizeMode === 'pixels' ? pixelSize : resolutions.length ? '当前模型不支持此分辨率' : '当前接口不支持分辨率参数')
  if (sizeMode === 'seedream') limit('resolution', { excluded: ['4K'] }, '自动比例不支持 4K 分辨率', { aspect_ratio: 'auto' })
  if (!canSetPixels && sizeMode !== 'aspect-ratio') limit('size', false, '当前接口未映射尺寸参数')
  if (request && request.inputLimit < MAX_INPUT_IMAGES) {
    limit('input_image_count', { max: request.inputLimit }, `当前接口最多支持 ${request.inputLimit} 张参考图`, { mode: 'edit' })
  }
  if (falAutoSize) limit('size', { excluded: ['auto'] }, '当前模型的文生图模式不支持自动尺寸')
  if (quality) limit('quality', false, quality)
  if (complexity) limit('complexity', false, complexity)
  if (moderation) limit('moderation', false, moderation)
  limit('safety_tolerance', safetyTolerance ? false : { allowed: IMAGE_SAFETY_TOLERANCES }, safetyTolerance ?? '当前模型不支持此安全容忍度')
  if (!quality) {
    if (fields.qualityOptions) limit('quality', { allowed: fields.qualityOptions }, '当前模型不支持此质量')
    if (isFal) rules.push({ params: { quality: { excluded: ['auto'] } }, reason: 'fal.ai 不支持 auto 质量参数', allowSubmissionFallback: true })
    if (!spec.supportsExtendedQuality && !family) rules.push({
      params: { quality: { allowed: ['auto', 'low', 'medium', 'high'] } }, allowSubmissionFallback: true,
      reason: isFal && spec.supportsGptImage26Plus ? 'fal.ai 的 GPT Image 2.6 最高只支持 high'
        : isResponses ? '当前图像模型不支持此质量' : '当前模型不支持此质量',
    })
  }

  const search = spec.searchSupport
  const thinking = spec.thinkingSupport
  if (search.googleSearch) limit('google_search', false, search.googleSearch)
  if (search.imageSearch) limit('image_search', false, search.imageSearch)
  if (hasExplicitSvg) {
    if (fields.google_search) limit('google_search', false, 'SVG 输出不支持搜索工具', { output_format: 'svg' })
    if (fields.image_search) limit('image_search', false, 'SVG 输出不支持搜索工具', { output_format: 'svg' })
    if (fields.background) {
      rules.push({
        when: { output_format: 'svg' },
        params: { background: false, transparent_output: { allowed: [false] } },
        reason: 'SVG 输出不支持背景选项',
      })
    }
  }
  limit('thinking_level', thinking.reason ? false : { allowed: ['auto', ...thinking.levels] }, thinking.reason ?? '当前模型不支持此思考等级')
  const watermark = !fields.watermark ? '当前模型不使用水印参数' : request && !request.watermark ? '当前接口未映射水印参数' : undefined
  if (watermark) limit('watermark', false, watermark)
  if (agent) {
    limit('background', family === 'seedream' ? { allowed: ['auto'] } : false, 'Agent 模式不提供背景选项')
    limit('transparent_output', { allowed: [false] }, 'Agent 模式不提供透明背景选项')
  }
  // 原生 Grok 返回 JPEG，开启本地抠图后保存为 PNG。
  if (!providerFormat) rules.push({
    when: { output_format: 'jpeg' },
    params: { background: { excluded: ['transparent'] }, transparent_output: { allowed: [false] } },
    reason: 'JPEG 不支持透明背景',
  })
  // fal.ai Nano Banana 3 的原生透明背景只接受 output_format='png'；本地后处理仍支持 WebP。
  if (isFal && fields.background && family === 'gemini') rules.push({
    when: { output_format: 'webp' },
    params: { background: { excluded: ['transparent'] } },
    reason: '原生透明背景仅支持 PNG 输出',
  })
  for (const [key, label, range] of [
    ['frame_count', '帧数', GIF_FRAME_COUNT_RANGE],
    ['frame_duration_ms', '每帧时长', GIF_FRAME_DURATION_RANGE],
  ] as const) {
    const reason = request && !request.maps(`$params.${key}`) ? `当前接口未映射${label}` : gif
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
  const max = spec.inputLimit
  // 服务商可为特定条件声明高于模型默认值的上限，编辑模板的容量仍单独生效。
  const inputRules = model?.capabilityRules?.filter(({ params }) => {
    const limit = params.input_image_count
    return limit === false || limit?.max !== undefined || limit?.allowed !== undefined
  })
  rules.push({
    params: { input_image_count: { max } }, reason: `当前模型最多支持 ${max} 张参考图`,
    unless: inputRules,
  })

  const modelCapability = evaluateImageCapabilities(rules, {})
  for (const disabled of [model?.disabledParameterValues, request?.submit.disabledParameterValues]) {
    if (!disabled) continue
    for (const key of Object.keys(disabled) as Array<keyof typeof disabled>) {
      const values = disabled[key]
      if (values) rules.push({ params: { [key]: { excluded: values } } })
    }
  }
  return {
    spec, modelOptions, sizePolicy, ratios, resolutions, canSetPixels, falAutoSize,
    formats, fixedOutputFormat, outputFormat, rules: rules.concat(model?.capabilityRules ?? []),
    modelCapability,
  }
}

function getChoiceOptions<K extends ImageChoiceParameter>(
  key: K,
  values: readonly TaskParams[K][],
  valueReason: CapabilityEvaluation['valueReason'],
) {
  return values.map((value) => {
    const label = formatParameterOptionLabel(key, value)
    const disabledReason = valueReason(key, value)
    return { value, label, disabledReason }
  })
}

function getImageFormatOptions(formats: readonly TaskParams['output_format'][], formatReason: string | undefined, fixedOutputFormat: TaskParams['output_format'] | undefined, valueReason: CapabilityEvaluation['valueReason']) {
  const options = getChoiceOptions('output_format', formats, valueReason)
  if (!formatReason) return options
  const fixed = fixedOutputFormat ?? options.find((option) => !option.disabledReason)?.value
  return options.map((option) => option.value === fixed || option.disabledReason && !fixedOutputFormat ? option : { ...option, disabledReason: `当前接口不支持 ${option.value.toUpperCase()} 输出` })
}

function getImageDetailChoices(qualityOptions: readonly TaskParams['quality'][] | undefined, params: TaskParams, disabledReason: CapabilityEvaluation['disabledReason'], qualityFallback: TaskParams['quality'], valueReason: CapabilityEvaluation['valueReason']) {
  function resolve<K extends 'quality' | 'complexity' | 'moderation'>(
    key: K,
    values: readonly TaskParams[K][],
    fallback: TaskParams[K],
  ) {
    const options = getChoiceOptions(key, values, valueReason)
    if (disabledReason(key)) return { options, value: undefined, error: undefined, requestedError: undefined }
    const selected = options.find((option) => option.value === params[key])
    const allowed = options.filter((option) => !option.disabledReason)
    const value = selected && !selected.disabledReason ? selected.value
      : allowed.find((option) => option.value === fallback)?.value ?? allowed[0]?.value ?? fallback
    const error = !allowed.length ? `当前接口没有可用的 ${key} 选项` : undefined
    const requestedError = valueReason(key, params[key], true) ? selected?.disabledReason ?? `当前接口不支持 ${key}=${params[key]}` : undefined
    return { options, value, error, requestedError }
  }

  return {
    quality: resolve('quality', qualityOptions ?? IMAGE_PARAMETER_VALUES.quality, qualityOptions ? 'auto' : qualityFallback),
    complexity: resolve('complexity', IMAGE_PARAMETER_VALUES.complexity, 'auto'),
    moderation: resolve('moderation', IMAGE_PARAMETER_VALUES.moderation, 'auto'),
  }
}

function getModeOptions(profile: ApiProfile, provider: CustomProviderDefinition | null, params: TaskParams, edit: boolean, context: ImageParameterContext = {}) {
  const request = getCustomRequestCapabilities(provider, profile, edit, getImageModelFamily(profile))
  const model = getImageModelRules(profile, request, edit, context.agent, !context.agent && params.transparent_output)
  const { spec, rules, sizePolicy, modelOptions, ratios, resolutions } = model
  const { family, fields } = spec
  const searchPreferences = getImageSearchPreferences(params)
  const sizeMode = sizePolicy.mode
  const codexCliSize = sizePolicy.codexCliSize
  const count = edit ? Math.max(1, context.inputImageCount ?? 1) : 0
  const mapped = (key: keyof TaskParams) => !request || request.maps(`$params.${key}`)
  const ratioUsesSize = sizeMode === 'aspect-ratio' && request?.maps('$params.size')
  const ratioOnlyUsesSize = ratioUsesSize && !request?.maps('$params.aspect_ratio')
  // 草稿包含各模型共用的默认值，能力规则只读取本次操作实际使用的参数。
  function evaluate(aspect_ratio: string | undefined, resolution: string | undefined, inputSize = params.size) {
    const input = { ...params, aspect_ratio, resolution, size: inputSize }
    const gif = input.output_format === 'gif'
    const compressed = supportsOutputCompression(input.output_format)
    const background = family === 'seedream' ? context.agent ? 'auto' : input.background ?? 'auto'
      : fields.background && !context.agent ? input.background ?? (input.transparent_output ? 'transparent' : 'auto') : undefined
    const transparent = background === undefined ? input.transparent_output : background === 'transparent'
    const mapsBackground = mapped('background')
    const pixels = normalizeImageSize(input.size) || DEFAULT_PARAMS.size
    function resolveDimensions(disabledReason?: (key: string) => string | undefined) {
      const sizeDisabled = disabledReason?.('size')
      const custom = sizeMode === 'seedream' && aspect_ratio === 'custom' && !sizeDisabled
      const ratio = custom || !disabledReason?.('aspect_ratio') && aspect_ratio !== 'custom' ? aspect_ratio : undefined
      const tier = disabledReason?.('resolution') || custom ? undefined : resolution
      const size = sizeDisabled || sizeMode === 'aspect-ratio' || !model.canSetPixels ? 'auto'
        : sizeMode === 'seedream' ? getSeedreamSize({ ...input, aspect_ratio: ratio, resolution: tier })
        : codexCliSize ? sizePolicy.normalizePixels(pixels)
        : model.falAutoSize && pixels === 'auto' ? DEFAULT_FAL_IMAGE_SIZE : pixels
      const concrete = Boolean(parseImageDimensions(size))
      const pixelsOnly = request && !mapped('size') && request.maps('$size.pixels')
      const invalidSize = sizeMode === 'pixels' && size !== 'auto' && !concrete && (!request || pixelsOnly || codexCliSize || SIZE_PATTERN.test(size))
        ? 'size 必须是有效的具体宽高（如 1536x1024）' : undefined
      const requestSize = sizeDisabled ? undefined : sizeMode === 'aspect-ratio' ? ratioUsesSize ? ratio : undefined
        : !profile.codexCli && (mapped('size') || pixelsOnly && concrete) ? size : undefined
      return {
        size, invalidSize, promptSize: codexCliSize && size !== 'auto' ? size : undefined,
        dimensions: { aspect_ratio: ratio, resolution: tier },
        fields: { size: requestSize, aspect_ratio: ratio, resolution: tier },
      }
    }
    const native = context.nativeTransparentBackground ?? (profile.transparentBackgroundMethod === 'api' || isVectorOrAnimatedFormat(input.output_format))
    const singleImage = Boolean(request && !mapped('n'))
    function requestFacts(values: Partial<TaskParams>, dimensions: ReturnType<typeof resolveDimensions>, disabledReason?: (key: string) => string | undefined) {
      const fieldsForRules = {
        ...dimensions.fields,
        quality: model.modelCapability.disabledReason('quality') ? undefined : values.quality,
        moderation: model.modelCapability.disabledReason('moderation') ? undefined : values.moderation,
        safety_tolerance: fields.safety_tolerance && mapped('safety_tolerance') ? values.safety_tolerance : undefined,
        complexity: model.modelCapability.disabledReason('complexity') || values.complexity === 'auto' ? undefined : values.complexity,
        output_compression: compressed && mapped('output_compression') ? input.output_compression ?? undefined : undefined,
        frame_count: gif && mapped('frame_count') ? input.frame_count : undefined,
        frame_duration_ms: gif && mapped('frame_duration_ms') ? input.frame_duration_ms : undefined,
        background: mapsBackground ? values.background : undefined,
        transparent_output: context.agent ? undefined : Boolean(values.transparent_output),
        watermark: fields.watermark && mapped('watermark') ? input.watermark ?? false : undefined,
        google_search: fields.google_search && mapped('google_search') ? values.google_search : undefined,
        image_search: fields.image_search && mapped('image_search') ? values.image_search : undefined,
        thinking_level: fields.thinking_level && mapped('thinking_level') ? values.thinking_level : undefined,
      }
      return {
        mode: edit ? 'edit' : 'generate', input_image_count: count, mask: Boolean(edit && context.hasMask),
        n: context.agent || singleImage ? 1 : values.n, output_format: input.output_format,
        ...Object.fromEntries(Object.entries(fieldsForRules).filter(([key, value]) => value !== undefined && !disabledReason?.(key))),
      }
    }
    const draft: Record<string, unknown> = requestFacts({
      ...input, ...searchPreferences, background: background === 'transparent' && !native ? 'opaque' : background,
    }, resolveDimensions())
    function evaluatePass(facts: Record<string, unknown>) {
      let capability = evaluateImageCapabilities(rules, facts)
      const canSplit = canSplitImageRequest(profile, input.output_format, { request, rules, requestData: facts, maxOutputImages: capability.maxOutputImages })
      if (singleImage && !canSplit) {
        const single: ImageModelRule = { params: { n: { max: 1 } }, reason: '当前接口未映射出图数量参数，每次只能生成 1 张图片' }
        capability = evaluateImageCapabilities([...rules, single], facts)
      }
      const localBackground = !native && fields.background && mapsBackground
        ? (['opaque', 'auto'] as const).find((value) => !capability.valueReason('background', value)) : undefined
      function disabledReason(key: string) {
        const viaSize = key === 'aspect_ratio' && (ratioOnlyUsesSize || sizeMode === 'seedream' && !mapped('aspect_ratio'))
          || key === 'resolution' && sizeMode === 'seedream' && !mapped('resolution') && !request?.maps('$resolution.upper') && !request?.maps('$resolution.lower')
        return capability.disabledReason(key) ?? (viaSize ? capability.disabledReason('size') : undefined)
      }
      function valueReason(key: string, value: unknown, forSubmission = false) {
        const actual = key === 'background' && value === 'transparent' && localBackground ? localBackground : value
        // auto 是省略参数的选项；请求本身按实际提交的备选值校验。
        const omittedAuto = !forSubmission && value === 'auto' && (key === 'complexity' || key === 'thinking_level')
        return capability.valueReason(key, actual, forSubmission) ?? (omittedAuto ? capability.valueReason(key, undefined) : undefined) ?? (key === 'aspect_ratio' && ratioUsesSize && (ratioOnlyUsesSize || !capability.disabledReason('size'))
          ? capability.valueReason('size', value, forSubmission) : undefined)
      }
      const transparentReason = valueReason('transparent_output', true) ?? (!native && !localBackground && fields.background && mapsBackground ? '当前接口没有可用于本地透明处理的背景选项'
        : valueReason('background', 'transparent') ?? (isVectorOrAnimatedFormat(input.output_format) && !mapsBackground
          ? '当前自定义服务商未映射 $params.background，SVG 和 GIF 无法使用透明背景，请关闭透明背景或换用 PNG、WebP' : undefined))
      const backgroundOptions = IMAGE_BACKGROUNDS.filter((value) => !(transparentReason && value === 'transparent') && !valueReason('background', value))
      const selectedBackground = capability.disabledReason('background') ? undefined : background && backgroundOptions.includes(background) ? background
        : background === 'transparent' && backgroundOptions.includes('opaque') ? 'opaque' : background ? backgroundOptions[0] : undefined
      const requestBackground = context.nativeTransparentBackground && !transparentReason && fields.background ? 'transparent'
        : selectedBackground === 'transparent' && !native ? localBackground : selectedBackground
      const qualityFallback = model.modelCapability.valueReason('quality', 'auto') || model.modelCapability.valueReason('quality', input.quality) ? 'high' : 'auto'
      const choices = getImageDetailChoices(fields.qualityOptions, input, disabledReason, qualityFallback, valueReason)
      const thinkingReason = capability.disabledReason('thinking_level')
      const levels = thinkingReason ? [] : IMAGE_THINKING_LEVELS.filter((level) => level !== 'auto' && !valueReason('thinking_level', level))
      const thinking = { levels, reason: thinkingReason }
      const thinkingLevel = levels.find((level) => level === input.thinking_level) ?? (valueReason('thinking_level', 'auto') ? levels[0] : undefined)
      const safetyToleranceReason = capability.disabledReason('safety_tolerance')
      const safetyToleranceOptions = safetyToleranceReason ? [] : IMAGE_SAFETY_TOLERANCES.filter((value) => !valueReason('safety_tolerance', value))
      const safetyTolerance = safetyToleranceReason ? undefined
        : safetyToleranceOptions.find((value) => value === input.safety_tolerance)
          ?? safetyToleranceOptions.find((value) => value === '4')
          ?? safetyToleranceOptions[0]
      const count = context.agent ? 1 : Math.min(OUTPUT_IMAGE_COUNT_RANGE.max, capability.maxOutputImages ?? OUTPUT_IMAGE_COUNT_RANGE.max, Math.max(OUTPUT_IMAGE_COUNT_RANGE.min, Math.trunc(input.n) || DEFAULT_PARAMS.n))
      const selectedTransparent = selectedBackground ? selectedBackground === 'transparent' : transparent
      function searchValue(key: 'google_search' | 'image_search') {
        const preferred = draft[key]
        if (typeof preferred !== 'boolean') return undefined
        if (capability.disabledReason(key)) return undefined
        if (capability.valueReason(key, preferred) && !capability.valueReason(key, !preferred)) return !preferred
        return preferred
      }
      const searchValues = { google_search: searchValue('google_search'), image_search: searchValue('image_search') }
      const dimensions = resolveDimensions(disabledReason)
      const next: Record<string, unknown> = requestFacts({
        ...searchValues, n: count, quality: choices.quality.value, moderation: choices.moderation.value,
        safety_tolerance: safetyTolerance, complexity: choices.complexity.value, background: requestBackground,
        transparent_output: selectedTransparent && !transparentReason, thinking_level: thinkingLevel,
      }, dimensions, disabledReason)
      return {
        dimensions, capability, choices, searchValues, disabledReason, valueReason, count, canSplit,
        background: selectedBackground, backgroundOptions, requestBackground, transparent: selectedTransparent,
        transparentReason, thinking, thinkingLevel, safetyTolerance, safetyToleranceReason, safetyToleranceOptions, next,
      }
    }
    let facts = draft
    let final = evaluatePass(facts)
    // 禁用字段和收窄后的数量会影响条件匹配，最多再按规整后的参数重算两轮。
    for (let pass = 0; pass < 2; pass++) {
      const changed = Object.keys(facts).length !== Object.keys(final.next).length
        || Object.keys(final.next).some((key) => facts[key] !== final.next[key])
      if (!changed) break
      facts = final.next
      final = evaluatePass(facts)
    }
    const ratioError = aspect_ratio && !final.disabledReason('aspect_ratio') ? final.valueReason('aspect_ratio', aspect_ratio) : undefined
    const resolutionError = resolution && !final.disabledReason('resolution') ? final.valueReason('resolution', resolution) : undefined
    return {
      ...final.dimensions, ratioError, resolutionError, dimensionError: ratioError ?? resolutionError,
      requestData: facts, capability: final.capability, choices: final.choices, searchValues: final.searchValues,
      disabledReason: final.disabledReason, valueReason: final.valueReason, count: final.count, canSplit: final.canSplit,
      requestedBackground: background, requestedTransparent: transparent,
      background: final.background, backgroundOptions: final.backgroundOptions, requestBackground: final.requestBackground,
      transparent: final.transparent, transparentReason: final.transparentReason,
      thinking: final.thinking, thinkingLevel: final.thinkingLevel,
      safetyTolerance: final.safetyTolerance, safetyToleranceReason: final.safetyToleranceReason, safetyToleranceOptions: final.safetyToleranceOptions,
    }
  }
  const ratio = sizeMode === 'seedream' && params.aspect_ratio === 'custom' ? 'custom'
    : ratios.find((value) => value === params.aspect_ratio) ?? ratios[0]
  const resolution = ratio === 'custom' ? undefined : resolutions.find((value) => value === params.resolution?.toUpperCase())
    ?? (resolutions.length ? sizePolicy.defaultResolution : undefined)
  const fallbackTiers = sizePolicy.defaultResolution
    ? [sizePolicy.defaultResolution, ...resolutions.filter((tier) => tier !== sizePolicy.defaultResolution)] : resolutions
  const requested = evaluate(ratio, resolution)
  let selected = requested
  // 整理草稿时只替换受限的尺寸选项，保留用作条件的比例或档位。
  if (requested.dimensionError && context.formatPolicy !== 'requested') {
    for (const aspect of requested.ratioError ? ratios : [ratio]) {
      const tiers = aspect === 'custom' ? [undefined] : requested.resolutionError ? fallbackTiers : [resolution]
      for (const tier of tiers) {
        const candidate = evaluate(aspect, tier)
        if (!candidate.dimensionError) {
          selected = candidate
          break
        }
      }
      if (!selected.dimensionError) break
    }
  }
  const formatLockReason = selected.disabledReason('output_format') ?? model.outputFormat
  const correctedExplicitSize = (ratio === params.aspect_ratio && ratio !== selected.dimensions.aspect_ratio)
    || (resolution === params.resolution?.toUpperCase() && resolution !== selected.dimensions.resolution)
  const requestedDimensionError = correctedExplicitSize && !context.agent && context.formatPolicy !== 'retry' ? requested.dimensionError : undefined
  const formats = getImageFormatOptions(model.formats, formatLockReason, model.fixedOutputFormat, selected.valueReason)
  function checkSizeSelection(next: Partial<TaskParams>, selecting?: 'ratio' | 'tier') {
    const aspect = next.aspect_ratio ?? selected.dimensions.aspect_ratio
    const tier = aspect === 'custom' ? undefined : next.resolution ?? selected.dimensions.resolution
    const candidate = next.size === selected.size && aspect === selected.dimensions.aspect_ratio && tier === selected.dimensions.resolution
      ? selected : evaluate(aspect, tier, next.size)
    const error = (next.size === 'auto' && model.falAutoSize ? candidate.valueReason('size', 'auto') : undefined) ?? candidate.invalidSize ?? candidate.dimensionError ?? candidate.disabledReason('size')
      ?? (next.aspect_ratio && next.aspect_ratio !== 'custom' && (!selecting || next.aspect_ratio !== 'auto') ? candidate.disabledReason('aspect_ratio') : undefined)
      ?? (selecting === 'tier' || next.resolution && selecting !== 'ratio' ? candidate.disabledReason('resolution') : undefined)
      ?? candidate.capability.valueReason('size', candidate.promptSize ?? candidate.requestData.size)
    return { params: { size: candidate.size, ...candidate.dimensions }, error }
  }
  function resolveSizeSelection(next: Partial<TaskParams>, selecting?: 'ratio' | 'tier') {
    const selection = checkSizeSelection(next, selecting)
    if (!selection.error || sizeMode !== 'seedream' || selecting !== 'ratio' || next.aspect_ratio !== 'auto') return selection
    for (const tier of fallbackTiers) {
      const candidate = checkSizeSelection({ size: tier, aspect_ratio: 'auto', resolution: tier }, 'tier')
      if (!candidate.error) return candidate
    }
    return selection
  }
  return {
    ...selected, family, modelFields: fields, request, sizePolicy, modelOptions, providerFormat: spec.fixedProviderOutputFormat,
    formatLockReason, requestedDimensionError, formats, resolveSizeSelection,
  }
}

function getFormatError(options: ReturnType<typeof getImageFormatOptions>, format: TaskParams['output_format']) {
  const option = options.find((item) => item.value === format)
  return option ? option.disabledReason : `当前接口不支持 ${format.toUpperCase()} 输出`
}

export function getImageOutputOptions(settings: AppSettings, profile: ApiProfile, params: TaskParams, context: ImageParameterContext = {}) {
  if (context.transparent !== undefined) {
    params = {
      ...params, transparent_output: context.transparent,
      background: context.transparent ? 'transparent' : params.background === 'transparent' ? 'opaque' : params.background,
    }
  }
  const provider = getCustomProviderDefinition(settings, profile.provider)
  const editing = getModeOptions(profile, provider, params, true, context)
  const hasInputImages = context.inputImageCount !== undefined ? context.inputImageCount > 0 : Boolean(context.hasInputImages)
  const mode = hasInputImages ? editing : getModeOptions(profile, provider, params, false, context)
  const { family, request } = mode
  // 固定格式的接口由模型决定普通位图格式，显式选项仍按原值校验。
  const formatOptions = mode.formats
  const useFixedFormat = context.formatPolicy !== undefined || mode.capability.disabledReason('output_format')
    || mode.providerFormat && (params.output_format === 'png' || params.output_format === 'jpeg')
  const fixedFormat = useFixedFormat && mode.formatLockReason ? formatOptions.find((option) => !option.disabledReason)?.value : undefined
  const requested = fixedFormat && !context.explicitParams?.output_format && !isVectorOrAnimatedFormat(params.output_format) && !isVectorOrAnimatedFormat(fixedFormat)
    ? fixedFormat : params.output_format
  const requestedFormatError = getFormatError(formatOptions, requested)
  const editFormatError = getFormatError(editing.formats, requested)
  const checkDraft = context.formatPolicy === 'draft' && !context.agent
  const referencesUnsupported = checkDraft && Boolean(editFormatError) && (hasInputImages
    ? !getFormatError(getModeOptions(profile, provider, params, false).formats, requested) : !requestedFormatError)
  const keepDraftFormat = checkDraft && requestedFormatError && (referencesUnsupported || !mode.formatLockReason)
  const format = context.formatPolicy !== 'requested' && !keepDraftFormat && (requestedFormatError || family === 'seedream' && requested === 'jpeg' && mode.requestedTransparent)
    ? formatOptions.find((option) => !option.disabledReason)?.value ?? 'png' : requested
  const allowBitmapFallback = context.formatPolicy === 'retry' && !isVectorOrAnimatedFormat(requested) && !isVectorOrAnimatedFormat(format)
  const formatError = allowBitmapFallback || (context.agent && !context.explicitParams?.output_format) ? getFormatError(formatOptions, format) : requestedFormatError
  const effectiveParams = format === params.output_format ? params : { ...params, output_format: format }
  const current = effectiveParams === params ? mode : getModeOptions(profile, provider, effectiveParams, hasInputImages, context)
  const editMode = hasInputImages ? current : effectiveParams === params ? editing : getModeOptions(profile, provider, effectiveParams, true, context)
  const editSupport = resolveEditSupport(editMode, format)
  const { range, maxOutputImages } = current.capability
  const disabledReason = current.disabledReason
  const {
    choices, valueReason, background: selectedBackground, backgroundOptions, requestBackground, transparentReason,
    thinking, thinkingLevel, safetyTolerance, safetyToleranceReason, safetyToleranceOptions,
  } = current
  const compressionReason = disabledReason('output_compression')
  const limit = Math.min(OUTPUT_IMAGE_COUNT_RANGE.max, maxOutputImages ?? OUTPUT_IMAGE_COUNT_RANGE.max)
  const search = { googleSearch: disabledReason('google_search'), imageSearch: disabledReason('image_search') }
  const watermarkReason = disabledReason('watermark')
  const urlError = context.inputImageUrls && request?.inputUrlError(context.inputImageUrls)
  const explicit = context.explicitParams ?? (context.agent ? {} : undefined)
  const detailError = (['quality', 'complexity', 'moderation'] as const).map((key) =>
    choices[key].error ?? (!explicit || explicit[key] !== undefined ? choices[key].requestedError : undefined),
  ).find(Boolean)
  const parameterError = current.invalidSize ?? (current.promptSize ? current.valueReason('size', current.promptSize) : undefined) ?? detailError ?? current.dimensionError ?? current.requestedDimensionError
    ?? (current.requestedBackground && !context.agent && !disabledReason('background') && !backgroundOptions.length ? '当前接口没有可用的背景选项' : undefined)
    ?? (!thinking.reason && !thinking.levels.length && valueReason('thinking_level', 'auto') ? '当前接口没有可用的思考等级' : undefined)
    ?? (!safetyToleranceReason && !safetyToleranceOptions.length ? '当前接口没有可用的安全容忍度选项' : undefined)
  return {
    provider, family, fields: current.modelFields, request, canSplit: current.canSplit, concurrent: current.count > 1 && current.canSplit,
    sizeMode: current.sizePolicy.mode, sizePolicy: current.sizePolicy, codexCliSize: current.sizePolicy.codexCliSize, modelOptions: current.modelOptions,
    dimensions: current.dimensions, size: current.size, promptSize: current.promptSize, resolveSizeSelection: current.resolveSizeSelection,
    sizeError: (next: Partial<TaskParams>) => current.resolveSizeSelection(next).error, formatLockReason: current.formatLockReason,
    ...editSupport, choices, parameterError, urlError, format, formatError, formatOptions, referencesUnsupported,
    background: selectedBackground, backgroundOptions, requestBackground, transparent: current.transparent,
    transparentReason, compressionReason, count: current.count, limit,
    valueReason, disabledReason, range, requestData: current.requestData,
    capabilityError: current.capability.validate(), searchValues: current.searchValues, search, thinking, thinkingLevel,
    safetyTolerance, safetyToleranceReason, watermarkReason,
    paramSupport: {
      thinking: thinking.levels.length > 0, complexity: !disabledReason('complexity'),
      disabled: (['size', 'quality', 'moderation', 'safety_tolerance', 'background', 'watermark', 'output_compression', 'frame_count', 'frame_duration_ms'] as const)
        .filter((key) => disabledReason(key) || key === 'size' && current.sizePolicy.mode === 'aspect-ratio'),
    },
  }
}

function resolveEditSupport(editing: ReturnType<typeof getModeOptions>, format: TaskParams['output_format']) {
  const formatError = getFormatError(editing.formats, format)
  const inputImageLimit = formatError ? 0 : editing.capability.maxInputImages
  const maskDisabledReason = editing.capability.valueReason('mask', true) ?? formatError ?? (inputImageLimit === 0 ? '当前输出格式不支持参考图' : undefined)
  return { inputImageLimit, maskDisabledReason, urlSlots: editing.request?.urlSlots }
}

export function getImageEditSupport(profile: ApiProfile, params: TaskParams, settings: AppSettings, agent = false, inputImageCount = 1) {
  return getImageOutputOptions(settings, profile, params, { agent, inputImageCount, formatPolicy: 'draft' })
}

/** 按实际提交方式校验用户选择，再生成任务和请求共用的参数。 */
export function prepareImageRequest(settings: AppSettings, profile: ApiProfile, params: TaskParams, count: number, agent = false, nativeTransparentBackground?: boolean, hasMask = false) {
  return resolveImageSpec(settings, profile, params, { inputImageCount: count, hasMask, agent, nativeTransparentBackground })
}

export function prepareAgentImageRequest(settings: AppSettings, profile: ApiProfile, params: TaskParams, count: number, hasMask: boolean, inputImageUrls?: (string | null)[]) {
  return resolveImageSpec(settings, profile, params, { inputImageCount: count, inputImageUrls, hasMask, agent: true })
}

export function normalizeParamsForSettings(params: TaskParams, settings: AppSettings, context: ImageParameterContext = {}) {
  return resolveImageSpec(settings, getActiveApiProfile(settings), params, context).params
}

export function resolveImageSpec(settings: AppSettings, profile: ApiProfile, params: TaskParams, context: ImageParameterContext = {}) {
  const customProvider = getCustomProviderDefinition(settings, profile.provider)
  const resolvedProfile = resolveApiProfileModel(profile, undefined, customProvider)
  const output = getImageOutputOptions(settings, resolvedProfile, params, context)
  const unsupportedReason = getImageProfileUnsupportedReason(resolvedProfile, { customProvider, outputFormat: output.format })
  const normalized: TaskParams = {
    ...params, ...output.dimensions,
    quality: output.choices.quality.value ?? 'auto',
    complexity: output.choices.complexity.value ?? 'auto',
    moderation: output.choices.moderation.value ?? 'auto',
    safety_tolerance: output.safetyTolerance,
    size: output.size,
    ...output.searchValues,
    thinking_level: output.thinkingLevel,
    background: output.background,
    transparent_output: output.transparent && !output.transparentReason,
    output_format: output.format,
    output_compression: output.compressionReason ? null : params.output_compression,
    watermark: output.fields.watermark && !output.watermarkReason ? params.watermark ?? false : undefined,
    n: output.count,
  }
  const maskError = context.hasMask && output.maskDisabledReason
  const error = unsupportedReason
    ?? (maskError ? `${maskError}，请移除遮罩或切换模型／格式` : undefined) ?? output.formatError ?? output.parameterError
    ?? getInputImageLimitError(context.inputImageCount ?? Number(Boolean(context.hasInputImages)), output.inputImageLimit) ?? output.urlError ?? output.capabilityError ?? null
  const preferred = getImageSearchPreferences(params)
  const overrides: Pick<TaskParams, 'google_search' | 'image_search'> = {}
  for (const key of ['google_search', 'image_search'] as const) {
    if (normalized[key] !== undefined && normalized[key] !== preferred[key]) overrides[key] = preferred[key]
  }
  // 混合 Agent 每次调用工具时才确定参考图，当前面板的取值仅用于预览。
  const draftChanges: Partial<TaskParams> = context.agent && settings.agentApiConfigMode === 'hybrid' ? {} : Object.fromEntries(
    (Object.keys(normalized) as Array<keyof TaskParams>).filter((key) => key !== 'google_search' && key !== 'image_search' && params[key] !== normalized[key])
      .map((key) => [key, normalized[key]]),
  )
  // 提交和恢复任务只需要请求参数，打开面板时才逐项校验尺寸候选。
  let controls: Record<keyof TaskParams, ImageParameterControl> | undefined
  return {
    output, sizePolicy: output.sizePolicy, resolveSizeSelection: output.resolveSizeSelection, sizeError: output.sizeError,
    get controls() { return controls ??= buildControls(resolvedProfile, output, context) },
    params: normalized, draftChanges, searchPreferences: Object.keys(overrides).length ? overrides : undefined, error,
  }
}

function buildControls(profile: ApiProfile, output: ReturnType<typeof getImageOutputOptions>, context: ImageParameterContext) {
  const fields = output.fields
  const provider = output.provider
  const request = output.request
  const sizeMode = output.sizeMode
  const modelOptions = output.modelOptions
  const search = output.search
  const thinking = output.thinking
  const transparentReason = output.transparentReason
  const localBackground = profile.transparentBackgroundMethod === 'local' && (output.format === 'png' || output.format === 'webp')
  const localBackgroundHint = !localBackground ? undefined
    : !isPresetProfileLocked(profile.id) && (!provider || customProviderSupportsNativeTransparentBackground(provider, profile.model))
      ? '当前基于本地后处理，可在「设置 → API 配置」中更改'
      : '当前基于本地后处理'
  const showTransparent = !transparentReason
  const parameters: Record<keyof TaskParams, ImageParameterControl> = {
    size: {
      type: 'string', visible: sizeMode !== 'aspect-ratio',
      disabledReason: sizeMode === 'aspect-ratio' ? '当前配置使用 aspect_ratio 和 resolution' : output.disabledReason('size'),
      options: sizeMode === 'aspect-ratio' ? [] : [
        { label: 'auto', value: 'auto', disabledReason: sizeMode === 'seedream' ? output.resolveSizeSelection({ size: 'auto', aspect_ratio: 'auto' }, 'ratio').error : output.sizeError({ size: 'auto' }) },
        ...(sizeMode === 'seedream' ? modelOptions.resolutions.map((value) => ({ label: value, value, disabledReason: output.resolveSizeSelection({ size: value, aspect_ratio: 'auto', resolution: value }, 'tier').error }))
          : SIZE_TIERS.filter((tier) => output.sizePolicy.resolutions.includes(tier)).flatMap((tier) => SIZE_RATIOS.flatMap((ratio) => {
            const value = calculateImageSize(tier, ratio.value)
            return value ? [{ label: `${tier} ${ratio.label}`, value, disabledReason: output.sizeError({ size: value }) }] : []
          }))),
      ],
      hint: sizeMode === 'aspect-ratio' ? undefined : `可输入具体宽高，例如 1536x1024；options 为常用选项。${output.sizePolicy.limitText}`,
    },
    aspect_ratio: {
      type: 'enum', visible: sizeMode !== 'pixels',
      disabledReason: sizeMode === 'pixels' ? '当前配置使用 size 设置具体宽高'
        : request && !request.aspectRatio ? '当前接口未映射比例参数' : output.disabledReason('aspect_ratio'),
      options: sizeMode === 'pixels' ? [] : modelOptions.ratios.map((value) => ({ label: value, value, disabledReason: output.valueReason('aspect_ratio', value) })),
    },
    resolution: {
      type: 'enum', visible: sizeMode !== 'pixels',
      disabledReason: sizeMode === 'pixels' ? '当前配置使用 size 设置具体宽高' : !modelOptions.resolutions.length || request && !request.resolution ? '当前接口不支持分辨率参数' : output.disabledReason('resolution'),
      options: sizeMode === 'pixels' ? [] : modelOptions.resolutionChoices.map((value) => ({ label: value, value, disabledReason: modelOptions.resolutions.includes(value) ? output.valueReason('resolution', value) : '当前模型不支持此分辨率' })),
    },
    quality: {
      type: 'enum', visible: Boolean(fields.quality),
      disabledReason: output.disabledReason('quality'),
      options: output.choices.quality.options,
    },
    output_format: {
      type: 'enum', visible: Boolean(fields.output_format),
      disabledReason: output.referencesUnsupported && output.formatError ? undefined : output.formatLockReason,
      options: output.formatOptions,
    },
    n: { type: 'integer', visible: true, min: OUTPUT_IMAGE_COUNT_RANGE.min, max: output.limit, disabledReason: context.agent ? 'Agent 模式下数量由模型根据提示词自动决定' : output.disabledReason('n') },
    complexity: { type: 'enum', visible: Boolean(fields.complexity), options: output.choices.complexity.options, disabledReason: output.disabledReason('complexity') },
    output_compression: {
      type: 'integer', visible: Boolean(fields.output_compression) && (!output.compressionReason || !showTransparent), ...OUTPUT_COMPRESSION_RANGE, nullable: !output.valueReason('output_compression', null),
      disabledReason: output.compressionReason,
    },
    moderation: { type: 'enum', visible: Boolean(fields.moderation), options: output.choices.moderation.options, disabledReason: output.disabledReason('moderation') },
    safety_tolerance: {
      type: 'enum', visible: Boolean(fields.safety_tolerance), disabledReason: output.safetyToleranceReason,
      hint: fields.safety_tolerance ? '1 最严格，6 最宽松，默认为 4' : undefined,
      options: IMAGE_SAFETY_TOLERANCES.map((value) => ({ label: value, value, disabledReason: output.valueReason('safety_tolerance', value) })),
    },
    transparent_output: { type: 'boolean', visible: !fields.background && !context.agent, disabledReason: transparentReason, hint: !fields.background ? '使用本地后处理生成透明背景' : undefined },
    background: {
      type: 'enum', visible: Boolean(fields.background) && !context.agent, hint: localBackgroundHint,
      disabledReason: !fields.background ? '当前配置通过 transparent_output 设置透明背景' : context.agent ? 'Agent 模式不提供背景选项' : output.disabledReason('background'),
      options: IMAGE_BACKGROUNDS.map((value) => ({
        label: formatParameterOptionLabel('background', value),
        value,
        disabledReason: value === 'transparent' ? (transparentReason ?? output.valueReason('background', value)) : output.valueReason('background', value),
      })),
    },
    watermark: { type: 'boolean', visible: Boolean(fields.watermark), disabledReason: output.watermarkReason },
    google_search: { type: 'boolean', visible: Boolean(fields.google_search), disabledReason: search.googleSearch },
    image_search: { type: 'boolean', visible: Boolean(fields.image_search), disabledReason: search.imageSearch },
    thinking_level: {
      type: 'enum', visible: Boolean(fields.thinking_level), disabledReason: thinking.reason,
      options: IMAGE_THINKING_LEVELS.map((value) => ({ label: value, value, disabledReason: output.valueReason('thinking_level', value) })),
    },
    frame_count: {
      type: 'integer', visible: Boolean(fields.gif) && output.format === 'gif' && !output.disabledReason('frame_count'),
      ...GIF_FRAME_COUNT_RANGE,
      disabledReason: output.disabledReason('frame_count'),
    },
    frame_duration_ms: {
      type: 'integer', visible: Boolean(fields.gif) && output.format === 'gif' && !output.disabledReason('frame_duration_ms'),
      ...GIF_FRAME_DURATION_RANGE,
      disabledReason: output.disabledReason('frame_duration_ms'),
    },
  }
  for (const [key, label] of [['n', '出图数量'], ['output_compression', '压缩率'], ['frame_count', '帧数'], ['frame_duration_ms', '每帧时长']] as const) {
    const control = parameters[key]
    if (control.disabledReason) continue
    const range = output.range(key, control.min!, control.max!)
    control.min = range.min
    control.max = range.max
    control.allowedValues = range.allowedValues
    if (range.min === undefined) control.disabledReason = `当前条件下没有可用的${label}`
  }
  for (const key of ['watermark', 'transparent_output', 'google_search', 'image_search'] as const) {
    parameters[key].options = [false, true].map((value) => ({ label: String(value), value: String(value), disabledReason: output.valueReason(key, value) }))
  }
  return parameters
}
