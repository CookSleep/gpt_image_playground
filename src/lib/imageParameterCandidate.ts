import { DEFAULT_PARAMS, IMAGE_BACKGROUNDS, IMAGE_THINKING_LEVELS, OUTPUT_IMAGE_COUNT_RANGE, type ApiProfile, type CustomProviderDefinition, type TaskParams } from '../types'
import { getCustomRequestCapabilities } from './customProviderCapabilities'
import { isVectorOrAnimatedFormat, supportsOutputCompression } from './imageModels'
import { getImageSearchPreferences } from './imageSearch'
import { getSeedreamSize } from './imageModelParams'
import { getImageModelRules } from './imageModelRules'
import { canSplitImageRequest } from './imageRequestExecution'
import { evaluateImageCapabilities, type ImageModelRule } from './imageCapabilityRules'
import { getImageDetailChoices } from './imageParameterChoices'
import { normalizeCodexCliImageSize, normalizeImageSize, parseImageDimensions, SIZE_PATTERN } from './size'

const DEFAULT_FAL_IMAGE_SIZE = '1360x1024'

export function createImageCandidateEvaluator(profile: ApiProfile, provider: CustomProviderDefinition | null, params: TaskParams, edit: boolean, context: { agent?: boolean; inputImageCount?: number; hasMask?: boolean; nativeTransparentBackground?: boolean } = {}) {
  const request = getCustomRequestCapabilities(provider, profile, edit)
  const { family, fields, sizeOptions, base, rules, formats } = getImageModelRules(profile, request, {
    hasInputImages: edit, agent: context.agent, transparent: !context.agent && params.transparent_output,
  })
  const searchPreferences = getImageSearchPreferences(params)
  const { sizeMode } = sizeOptions
  const codexCliSize = sizeMode === 'pixels' && profile.codexCli && (profile.provider === 'openai' || Boolean(request))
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
      const size = sizeDisabled || sizeMode === 'aspect-ratio' || !sizeOptions.canSetPixels ? 'auto'
        : sizeMode === 'seedream' ? getSeedreamSize({ ...input, aspect_ratio: ratio, resolution: tier })
        : codexCliSize ? normalizeCodexCliImageSize(pixels)
        : base.autoSize && pixels === 'auto' ? DEFAULT_FAL_IMAGE_SIZE : pixels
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
        quality: base.quality ? undefined : values.quality,
        moderation: base.moderation ? undefined : values.moderation,
        complexity: base.complexity || values.complexity === 'auto' ? undefined : values.complexity,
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
    let facts = draft
    const seen = new Set<string>()
    for (;;) {
      let capability = evaluateImageCapabilities(rules, facts)
      const canSplit = canSplitImageRequest(profile, input.output_format, { request, rules, requestData: facts, maxOutputImages: capability.maxOutputImages })
      if (singleImage && !canSplit) {
        const single: ImageModelRule = { params: { n: { max: 1 } }, reason: '当前接口未映射出图数量参数，每次只能生成 1 张图片' }
        capability = evaluateImageCapabilities([...rules, single], facts)
      }
      const disabled = {
        ...base,
        outputFormat: capability.disabledReason('output_format') ?? base.outputFormat,
        quality: capability.disabledReason('quality'), complexity: capability.disabledReason('complexity'), moderation: capability.disabledReason('moderation'),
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
      const choices = getImageDetailChoices(fields.qualityOptions, input, disabled, valueReason)
      const thinkingReason = capability.disabledReason('thinking_level')
      const levels = thinkingReason ? [] : IMAGE_THINKING_LEVELS.filter((level) => level !== 'auto' && !valueReason('thinking_level', level))
      const thinking = { levels, reason: thinkingReason }
      const thinkingLevel = levels.find((level) => level === input.thinking_level) ?? (valueReason('thinking_level', 'auto') ? levels[0] : undefined)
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
        complexity: choices.complexity.value, background: requestBackground,
        transparent_output: selectedTransparent && !transparentReason, thinking_level: thinkingLevel,
      }, dimensions, disabledReason)
      const changed = Object.keys(facts).length !== Object.keys(next).length || Object.keys(next).some((key) => facts[key] !== next[key])
      // 数量、可选字段和默认质量都可能是另一条规则的条件。
      const state = changed ? JSON.stringify(next) : undefined
      if (!state || seen.has(state)) {
        const ratioError = aspect_ratio && !disabledReason('aspect_ratio') ? valueReason('aspect_ratio', aspect_ratio) : undefined
        const resolutionError = resolution && !disabledReason('resolution') ? valueReason('resolution', resolution) : undefined
        return {
          ...dimensions, ratioError, resolutionError, dimensionError: ratioError ?? resolutionError,
          requestData: facts, capability, choices, searchValues, disabled, disabledReason, valueReason, count, canSplit,
          requestedBackground: background, requestedTransparent: transparent,
          background: selectedBackground, backgroundOptions, requestBackground, transparent: selectedTransparent,
          transparentReason, thinking, thinkingLevel, conflict: state ? '当前模型的参数限制冲突' : undefined,
        }
      }
      seen.add(state)
      facts = next
    }
  }
  return { evaluate, family, fields, request, sizeOptions, codexCliSize, formats, base }
}
