import { OUTPUT_IMAGE_COUNT_RANGE, OUTPUT_COMPRESSION_RANGE, IMAGE_THINKING_LEVELS, GIF_FRAME_COUNT_RANGE, GIF_FRAME_DURATION_RANGE, type ApiProfile, type AppSettings, type ImageParameterControl, type TaskParams } from '../types'
import { customProviderSupportsNativeTransparentBackground } from './customProviderCapabilities'
import { resolveImageParameters, type ImageParameterContext } from './paramCompatibility'
import { isPresetProfileLocked } from './presetConfig'
import { calculateImageSize, SIZE_TIERS, SIZE_RATIOS, SIZE_LIMIT_TEXT, CODEX_CLI_SIZE_LIMIT_TEXT, SEEDREAM_SIZE_LIMIT_TEXT } from './size'

/** 参数面板和 CLI 共用的选项；上下文只影响查询结果，不修改配置。 */
export function getImageParameterControls(settings: AppSettings, profile: ApiProfile, params: TaskParams, context: ImageParameterContext = {}) {
  const resolved = resolveImageParameters(settings, profile, params, context)
  const output = resolved.output
  const fields = output.fields
  const provider = output.provider
  const request = output.request
  const sizeMode = output.sizeMode
  const modelOptions = output.modelOptions
  const disabled = output.disabled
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
          : SIZE_TIERS.filter((tier) => !output.codexCliSize || tier === '1K').flatMap((tier) => SIZE_RATIOS.flatMap((ratio) => {
            const value = calculateImageSize(tier, ratio.value)
            return value ? [{ label: `${tier} ${ratio.label}`, value, disabledReason: output.sizeError({ size: value }) }] : []
          }))),
      ],
      hint: sizeMode === 'aspect-ratio' ? undefined : `可输入具体宽高，例如 1536x1024；options 为常用选项。${sizeMode === 'seedream' ? SEEDREAM_SIZE_LIMIT_TEXT : output.codexCliSize ? CODEX_CLI_SIZE_LIMIT_TEXT : SIZE_LIMIT_TEXT}`,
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
      disabledReason: disabled.quality,
      options: output.choices.quality.options,
    },
    output_format: {
      type: 'enum', visible: Boolean(fields.output_format),
      disabledReason: output.referencesUnsupported && output.formatError ? undefined : disabled.outputFormat,
      options: output.formatOptions,
    },
    n: { type: 'integer', visible: true, min: OUTPUT_IMAGE_COUNT_RANGE.min, max: output.limit, disabledReason: context.agent ? 'Agent 模式下数量由模型根据提示词自动决定' : output.disabledReason('n') },
    complexity: { type: 'enum', visible: Boolean(fields.complexity), options: output.choices.complexity.options, disabledReason: disabled.complexity },
    output_compression: {
      type: 'integer', visible: Boolean(fields.output_compression) && (!output.compressionReason || !showTransparent), ...OUTPUT_COMPRESSION_RANGE, nullable: !output.valueReason('output_compression', null),
      disabledReason: output.compressionReason,
    },
    moderation: { type: 'enum', visible: Boolean(fields.moderation), options: output.choices.moderation.options, disabledReason: disabled.moderation },
    transparent_output: { type: 'boolean', visible: !fields.background && !context.agent, disabledReason: transparentReason, hint: !fields.background ? '使用本地后处理生成透明背景' : undefined },
    background: {
      type: 'enum', visible: Boolean(fields.background) && !context.agent, hint: localBackgroundHint,
      disabledReason: !fields.background ? '当前配置通过 transparent_output 设置透明背景' : context.agent ? 'Agent 模式不提供背景选项' : output.disabledReason('background'),
      options: output.backgroundOptions.map((value) => ({ label: value === 'auto' ? '自动' : value === 'transparent' ? '透明' : '不透明', value, disabledReason: output.valueReason('background', value) })),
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
  return { ...resolved, sizeMode, disabledReasons: disabled, parameters }
}
