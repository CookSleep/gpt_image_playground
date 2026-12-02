import { IMAGE_PARAMETER_VALUES, type ImageChoiceParameter, type ParamDisabledReasons, type TaskParams } from '../types'
import type { evaluateImageCapabilities } from './imageCapabilityRules'

function getChoiceOptions<K extends ImageChoiceParameter>(
  key: K,
  values: readonly TaskParams[K][],
  valueReason: ReturnType<typeof evaluateImageCapabilities>['valueReason'],
) {
  return values.map((value) => {
    const label = key !== 'output_format' ? value : value === 'webp' ? 'WebP' : value.toUpperCase()
    const disabledReason = valueReason(key, value)
    return { value, label, disabledReason }
  })
}

export function getImageFormatOptions(formats: readonly TaskParams['output_format'][], disabled: ParamDisabledReasons, valueReason: ReturnType<typeof evaluateImageCapabilities>['valueReason']) {
  const options = getChoiceOptions('output_format', formats, valueReason)
  if (!disabled.outputFormat) return options
  const fixed = disabled.fixedOutputFormat ?? options.find((option) => !option.disabledReason)?.value
  return options.map((option) => option.value === fixed || option.disabledReason && !disabled.fixedOutputFormat ? option : { ...option, disabledReason: `当前接口不支持 ${option.value.toUpperCase()} 输出` })
}

export function getImageDetailChoices(qualityOptions: readonly TaskParams['quality'][] | undefined, params: TaskParams, disabled: ParamDisabledReasons, valueReason: ReturnType<typeof evaluateImageCapabilities>['valueReason']) {
  function resolve<K extends 'quality' | 'complexity' | 'moderation'>(
    key: K,
    values: readonly TaskParams[K][],
    fallback: TaskParams[K],
  ) {
    const options = getChoiceOptions(key, values, valueReason)
    if (disabled[key]) return { options, value: undefined, error: undefined, requestedError: undefined }
    const selected = options.find((option) => option.value === params[key])
    const allowed = options.filter((option) => !option.disabledReason)
    const value = selected && !selected.disabledReason ? selected.value
      : allowed.find((option) => option.value === fallback)?.value ?? allowed[0]?.value ?? fallback
    const error = !allowed.length ? `当前接口没有可用的 ${key} 选项` : undefined
    const requestedError = valueReason(key, params[key], true) ? selected?.disabledReason ?? `当前接口不支持 ${key}=${params[key]}` : undefined
    return { options, value, error, requestedError }
  }

  const qualityFallback = disabled.autoQuality || (disabled.extendedQuality && (params.quality === 'max' || params.quality === 'xhigh')) ? 'high' : 'auto'
  return {
    quality: resolve('quality', qualityOptions ?? IMAGE_PARAMETER_VALUES.quality, qualityOptions ? 'auto' : qualityFallback),
    complexity: resolve('complexity', IMAGE_PARAMETER_VALUES.complexity, 'auto'),
    moderation: resolve('moderation', IMAGE_PARAMETER_VALUES.moderation, 'auto'),
  }
}
