import { OUTPUT_IMAGE_COUNT_RANGE, type ApiProfile, type AppSettings, type CustomProviderDefinition, type TaskParams } from '../types'
import { getActiveApiProfile, getCustomProviderDefinition } from './apiProfiles'
import { getProviderOutputFormat, isVectorOrAnimatedFormat, supportsOutputCompression } from './imageModels'
import { getImageSearchPreferences } from './imageSearch'
import { createImageCandidateEvaluator } from './imageParameterCandidate'
import { getImageFormatOptions } from './imageParameterChoices'
import { getInputImageLimitError } from './inputImageLimits'

/** 格式切换只清理继承的草稿值，显式参数保留给请求校验。 */
export function getImageParameterPatch(draft: TaskParams, input: Partial<TaskParams>): Partial<TaskParams> {
  const patch = { ...input }
  if (input.background !== undefined) patch.transparent_output = input.background === 'transparent'
  if (input.output_format === 'jpeg' && patch.transparent_output === undefined) {
    patch.transparent_output = false
    if (draft.background === 'transparent') patch.background = 'opaque'
  }
  if (input.output_format && !supportsOutputCompression(input.output_format) && input.output_compression === undefined) {
    patch.output_compression = null
  }
  return patch
}

export type ImageParameterContext = { hasInputImages?: boolean; inputImageCount?: number; inputImageUrls?: (string | null)[]; hasMask?: boolean; agent?: boolean; formatPolicy?: 'draft' | 'requested' | 'retry'; explicitParams?: Partial<TaskParams>; nativeTransparentBackground?: boolean }

function getModeOptions(profile: ApiProfile, provider: CustomProviderDefinition | null, params: TaskParams, edit: boolean, context: ImageParameterContext = {}) {
  const { evaluate, family, fields, request, sizeOptions, codexCliSize, formats: modelFormats, base } = createImageCandidateEvaluator(profile, provider, params, edit, context)
  const { sizeMode, modelOptions, ratios, resolutions } = sizeOptions
  const ratio = sizeMode === 'seedream' && params.aspect_ratio === 'custom' ? 'custom'
    : ratios.find((value) => value === params.aspect_ratio) ?? ratios[0]
  const resolution = ratio === 'custom' ? undefined : resolutions.find((value) => value === params.resolution?.toUpperCase())
    ?? (family === 'seedream' && !request?.imageSize && resolutions.includes('2K') ? '2K' : !request?.imageSize && resolutions.includes('1K') ? '1K' : resolutions[0])
  const requested = evaluate(ratio, resolution)
  let selected = requested
  // 整理草稿时只替换受限的尺寸选项，保留用作条件的比例或档位。
  if (requested.dimensionError && context.formatPolicy !== 'requested') {
    for (const aspect of requested.ratioError ? ratios : [ratio]) {
      const tiers = aspect === 'custom' ? [undefined] : requested.resolutionError ? resolutions : [resolution]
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
  const { disabled } = selected
  const correctedExplicitSize = (ratio === params.aspect_ratio && ratio !== selected.dimensions.aspect_ratio)
    || (resolution === params.resolution?.toUpperCase() && resolution !== selected.dimensions.resolution)
  const requestedDimensionError = correctedExplicitSize && !context.agent && context.formatPolicy !== 'retry' ? requested.dimensionError : undefined
  const formats = getImageFormatOptions(modelFormats, disabled, selected.valueReason)
  function resolveSizeSelection(next: Partial<TaskParams>, selecting?: 'ratio' | 'tier') {
    const aspect = next.aspect_ratio ?? selected.dimensions.aspect_ratio
    const tier = aspect === 'custom' ? undefined : next.resolution ?? selected.dimensions.resolution
    const candidate = next.size === selected.size && aspect === selected.dimensions.aspect_ratio && tier === selected.dimensions.resolution
      ? selected : evaluate(aspect, tier, next.size)
    const error = (next.size === 'auto' ? base.autoSize : undefined) ?? candidate.invalidSize ?? candidate.dimensionError ?? candidate.disabledReason('size')
      ?? (next.aspect_ratio && next.aspect_ratio !== 'custom' && (!selecting || next.aspect_ratio !== 'auto') ? candidate.disabledReason('aspect_ratio') : undefined)
      ?? (selecting === 'tier' || next.resolution && selecting !== 'ratio' ? candidate.disabledReason('resolution') : undefined)
      ?? candidate.capability.valueReason('size', candidate.promptSize ?? candidate.requestData.size)
    return { params: { size: candidate.size, ...candidate.dimensions }, error }
  }
  return { family, modelFields: fields, request, sizeMode, codexCliSize, modelOptions, ...selected, requestedDimensionError, formats, resolveSizeSelection }
}

function getFormatError(options: ReturnType<typeof getImageFormatOptions>, format: TaskParams['output_format']) {
  const option = options.find((item) => item.value === format)
  return option ? option.disabledReason : `当前接口不支持 ${format.toUpperCase()} 输出`
}

export function getImageOutputOptions(settings: AppSettings, profile: ApiProfile, params: TaskParams, context: ImageParameterContext = {}) {
  const provider = getCustomProviderDefinition(settings, profile.provider)
  const editing = getModeOptions(profile, provider, params, true, context)
  const hasInputImages = context.inputImageCount !== undefined ? context.inputImageCount > 0 : Boolean(context.hasInputImages)
  const mode = hasInputImages ? editing : getModeOptions(profile, provider, params, false, context)
  const { family, request } = mode
  // 固定格式的接口由模型决定普通位图格式，显式选项仍按原值校验。
  const formatOptions = mode.formats
  const useFixedFormat = context.formatPolicy !== undefined || mode.capability.disabledReason('output_format')
    || getProviderOutputFormat(profile) && (params.output_format === 'png' || params.output_format === 'jpeg')
  const fixedFormat = useFixedFormat && mode.disabled.outputFormat ? formatOptions.find((option) => !option.disabledReason)?.value : undefined
  const requested = fixedFormat && !context.explicitParams?.output_format && !isVectorOrAnimatedFormat(params.output_format) && !isVectorOrAnimatedFormat(fixedFormat)
    ? fixedFormat : params.output_format
  const requestedFormatError = getFormatError(formatOptions, requested)
  const editFormatError = getFormatError(editing.formats, requested)
  const checkDraft = context.formatPolicy === 'draft' && !context.agent
  const referencesUnsupported = checkDraft && Boolean(editFormatError) && (hasInputImages
    ? !getFormatError(getModeOptions(profile, provider, params, false).formats, requested) : !requestedFormatError)
  const keepDraftFormat = checkDraft && requestedFormatError && (referencesUnsupported || !mode.disabled.outputFormat)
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
  const { disabled, choices, valueReason, background: selectedBackground, backgroundOptions, requestBackground, transparentReason, thinking, thinkingLevel } = current
  const compressionReason = disabledReason('output_compression')
  const limit = Math.min(OUTPUT_IMAGE_COUNT_RANGE.max, maxOutputImages ?? OUTPUT_IMAGE_COUNT_RANGE.max)
  const search = { googleSearch: disabledReason('google_search'), imageSearch: disabledReason('image_search') }
  const watermarkReason = disabledReason('watermark')
  const urlError = context.inputImageUrls && request?.inputUrlError(context.inputImageUrls)
  const explicit = context.explicitParams ?? (context.agent ? {} : undefined)
  const detailError = (['quality', 'complexity', 'moderation'] as const).map((key) =>
    choices[key].error ?? (!explicit || explicit[key] !== undefined ? choices[key].requestedError : undefined),
  ).find(Boolean)
  const parameterError = current.conflict ?? current.invalidSize ?? (current.promptSize ? current.valueReason('size', current.promptSize) : undefined) ?? detailError ?? current.dimensionError ?? current.requestedDimensionError
    ?? (current.requestedBackground && !context.agent && !disabledReason('background') && !backgroundOptions.length ? '当前接口没有可用的背景选项' : undefined)
    ?? (!thinking.reason && !thinking.levels.length && valueReason('thinking_level', 'auto') ? '当前接口没有可用的思考等级' : undefined)
  return {
    provider, family, fields: current.modelFields, request, canSplit: current.canSplit, concurrent: current.count > 1 && current.canSplit, sizeMode: current.sizeMode, codexCliSize: current.codexCliSize, modelOptions: current.modelOptions,
    dimensions: current.dimensions, size: current.size, promptSize: current.promptSize, resolveSizeSelection: current.resolveSizeSelection, sizeError: (next: Partial<TaskParams>) => current.resolveSizeSelection(next).error,
    ...editSupport, choices, parameterError, urlError, format, formatError, formatOptions, referencesUnsupported,
    background: selectedBackground, backgroundOptions, requestBackground, transparent: current.transparent,
    transparentReason, compressionReason, count: current.count, limit,
    disabled, valueReason, disabledReason, range, requestData: current.requestData,
    capabilityError: current.capability.validate(), searchValues: current.searchValues, search, thinking, thinkingLevel, watermarkReason,
    paramSupport: {
      thinking: thinking.levels.length > 0, complexity: !disabled.complexity,
      disabled: (['size', 'quality', 'moderation', 'background', 'watermark', 'output_compression', 'frame_count', 'frame_duration_ms'] as const)
        .filter((key) => disabledReason(key) || key === 'size' && current.sizeMode === 'aspect-ratio'),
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
  return resolveImageParameters(settings, profile, params, { inputImageCount: count, hasMask, agent, nativeTransparentBackground })
}

export function prepareAgentImageRequest(settings: AppSettings, profile: ApiProfile, params: TaskParams, count: number, hasMask: boolean, inputImageUrls?: (string | null)[]) {
  return resolveImageParameters(settings, profile, params, { inputImageCount: count, inputImageUrls, hasMask, agent: true })
}

export function normalizeParamsForSettings(params: TaskParams, settings: AppSettings, context: ImageParameterContext = {}) {
  return resolveImageParameters(settings, getActiveApiProfile(settings), params, context).params
}

export function resolveImageParameters(settings: AppSettings, profile: ApiProfile, params: TaskParams, context: ImageParameterContext = {}) {
  const output = getImageOutputOptions(settings, profile, params, context)
  const normalized = {
    ...params, ...output.dimensions,
    quality: output.choices.quality.value ?? 'auto',
    complexity: output.choices.complexity.value ?? 'auto',
    moderation: output.choices.moderation.value ?? 'auto',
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
  const error = (maskError ? `${maskError}，请移除遮罩或切换模型／格式` : undefined) ?? output.formatError ?? output.parameterError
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
  return { output, params: normalized, draftChanges, searchPreferences: Object.keys(overrides).length ? overrides : undefined, error }
}
