import { MAX_INPUT_IMAGES, OUTPUT_IMAGE_COUNT_RANGE, type ImageCapabilityParameter, type ImageCapabilityRange, type ImageCapabilityRule, type ImageCapabilityValue, type ImageParameterLimit } from '../../types'
import { isRecord } from '../../lib/isRecord'

/** 允许在构建请求时按模型规则回落到受支持的参数值。 */
export type ImageModelRule = ImageCapabilityRule & {
  allowSubmissionFallback?: boolean
  unless?: ImageCapabilityRule[]
}

const FIELD_TYPES = {
  mode: 'string', mask: 'boolean', input_image_count: 'number', n: 'number',
  output_format: 'string', size: 'string', resolution: 'string', aspect_ratio: 'string',
  quality: 'string', moderation: 'string', safety_tolerance: 'string', complexity: 'string', background: 'string',
  output_compression: 'number', frame_count: 'number', frame_duration_ms: 'number',
  transparent_output: 'boolean', google_search: 'boolean', image_search: 'boolean', watermark: 'boolean', thinking_level: 'string',
} satisfies Record<ImageCapabilityParameter | 'mode', string>

function invalid(path: string): never {
  throw new Error(`模型能力规则无效：${path}`)
}

export function assertImageCapabilityRules(input: unknown): asserts input is ImageCapabilityRule[] {
  if (!Array.isArray(input)) invalid('capabilityRules 应为数组')
  for (const [index, rule] of input.entries()) {
    const path = `capabilityRules[${index}]`
    if (!isRecord(rule) || Object.keys(rule).some((key) => !['when', 'params', 'reason'].includes(key))) invalid(path)
    if (!isRecord(rule.params) || !Object.keys(rule.params).length) invalid(`${path}.params`)
    if (rule.when !== undefined && !isRecord(rule.when)) invalid(`${path}.when`)
    if (rule.reason !== undefined && (typeof rule.reason !== 'string' || !rule.reason.trim())) invalid(`${path}.reason`)
    for (const group of ['when', 'params'] as const) {
      for (const [key, value] of Object.entries(rule[group] ?? {})) {
        const field = `${path}.${group}.${key}`
        if (!Object.prototype.hasOwnProperty.call(FIELD_TYPES, key) || group === 'params' && key === 'mode') invalid(field)
        const type = FIELD_TYPES[key as keyof typeof FIELD_TYPES]
        function validValue(item: unknown) {
          return typeof item === type && (type !== 'number' || Number.isSafeInteger(item))
            && (key !== 'mode' || item === 'generate' || item === 'edit')
        }
        if (group === 'when') {
          if (Object.prototype.hasOwnProperty.call(rule.params, key)) invalid(`${field} 不能同时作为条件和限制目标`)
          if (Array.isArray(value) ? value.length && value.every(validValue) : validValue(value)) continue
        } else if (value === false) continue
        if (!isRecord(value) || !Object.keys(value).length) invalid(field)
        for (const [name, setting] of Object.entries(value)) {
          if (name === 'min' || name === 'max') {
            if (type !== 'number' || !Number.isSafeInteger(setting)) invalid(`${field}.${name}`)
          } else if (group === 'params' && (name === 'allowed' || name === 'excluded')) {
            if (!Array.isArray(setting) || !setting.length || !setting.every(validValue)) invalid(`${field}.${name}`)
          } else if (group !== 'params' || name !== 'required' || setting !== true) invalid(`${field}.${name}`)
        }
        if (typeof value.min === 'number' && typeof value.max === 'number' && value.min > value.max) invalid(field)
      }
    }
  }
}

function inRange(value: unknown, range: ImageCapabilityRange) {
  return typeof value === 'number' && Number.isSafeInteger(value)
    && (range.min === undefined || value >= range.min) && (range.max === undefined || value <= range.max)
}

export function evaluateImageCapabilities(rules: readonly ImageModelRule[], data: Record<string, unknown>) {
  const limits = new Map<string, Array<{ limit: false | ImageParameterLimit; rule: ImageModelRule }>>()
  function matches(rule: ImageCapabilityRule) {
    return Object.entries(rule.when ?? {}).every(([key, condition]) => {
      const value = data[key]
      if (Array.isArray(condition)) return condition.includes(value)
      if (typeof condition === 'object') return inRange(value, condition as ImageCapabilityRange)
      return value === condition
    })
  }
  for (const rule of rules) {
    if (!matches(rule) || rule.unless?.some(matches)) continue
    for (const [key, limit] of Object.entries(rule.params)) {
      if (!limits.has(key)) limits.set(key, [])
      limits.get(key)!.push({ limit, rule })
    }
  }

  function disabledReason(key: string) {
    const disabled = limits.get(key)?.find((item) => item.limit === false)
    return disabled && (disabled.rule.reason ?? `当前接口不支持参数 ${key}`)
  }

  function valueReason(key: string, value: unknown, forSubmission = false) {
    for (const { limit, rule } of limits.get(key) ?? []) {
      if (forSubmission && rule.allowSubmissionFallback) continue
      if (value == null) {
        if (limit && limit.required) return rule.reason ?? `当前接口需要参数 ${key}`
        continue
      }
      if (limit === false) {
        // 数量、格式描述实际操作，禁用字段只影响选择和发送。
        if (key === 'output_format' || key === 'n' && value === 1) continue
        if (key === 'mask' && value === false || key === 'input_image_count' && value === 0) continue
        return rule.reason ?? `当前接口不支持参数 ${key}`
      }
      const scalar = value as ImageCapabilityValue
      if ((!limit.allowed || limit.allowed.includes(scalar)) && !limit.excluded?.includes(scalar)
        && (limit.min === undefined && limit.max === undefined || inRange(value, limit))) continue
      if (rule.reason) return rule.reason
      if (key === 'input_image_count' && limit.max !== undefined && typeof value === 'number' && value > limit.max) return `当前模型最多支持 ${limit.max} 张参考图`
      if (key === 'mask') return value ? '当前接口不支持遮罩编辑' : '当前接口需要遮罩'
      if (key === 'output_format') return `当前接口不支持 ${String(value).toUpperCase()} 输出`
      return `当前接口不支持 ${key}=${value}`
    }
  }

  function range(key: string, min: number, max: number): { min?: number; max?: number; allowedValues?: number[] } {
    let allowed: number[] | undefined
    const excluded = new Set<number>()
    for (const { limit } of limits.get(key) ?? []) {
      if (limit === false) {
        if (key === 'input_image_count') max = 0
        else return { allowedValues: [] }
        continue
      }
      min = Math.max(min, limit.min ?? min)
      max = Math.min(max, limit.max ?? max)
      if (limit.allowed) {
        const values = limit.allowed.filter((value): value is number => typeof value === 'number')
        allowed = allowed ? allowed.filter((value) => values.includes(value)) : values
      }
      for (const value of limit.excluded ?? []) if (typeof value === 'number') excluded.add(value)
    }
    if (allowed) {
      const valid = [...new Set(allowed)].filter((value) => value >= min && value <= max && !excluded.has(value)).sort((a, b) => a - b)
      if (!valid.length) return { allowedValues: [] }
      const lo = valid[0]
      const hi = valid[valid.length - 1]
      return valid.length === hi - lo + 1 ? { min: lo, max: hi } : { min: lo, max: hi, allowedValues: valid }
    }
    while (min <= max && excluded.has(min)) min++
    while (min <= max && excluded.has(max)) max--
    if (min > max) return { allowedValues: [] }
    if (excluded.size && max - min <= 100) {
      const valid: number[] = []
      for (let value = min; value <= max; value++) {
        if (!excluded.has(value)) valid.push(value)
      }
      if (valid.length < max - min + 1) return { min, max, allowedValues: valid }
    }
    return { min, max }
  }

  return {
    valueReason, disabledReason, range,
    get maxInputImages() { return range('input_image_count', 0, MAX_INPUT_IMAGES).max ?? 0 },
    get maxOutputImages() {
      if (disabledReason('n')) return 1
      const bounded = limits.get('n')?.some(({ limit }) => limit && (limit.max !== undefined || limit.allowed))
      return bounded ? range('n', OUTPUT_IMAGE_COUNT_RANGE.min, OUTPUT_IMAGE_COUNT_RANGE.max).max ?? 0 : undefined
    },
    validate() {
      for (const key of limits.keys()) {
        const error = valueReason(key, data[key]) ?? (disabledReason(key) && valueReason(key, undefined))
        if (error) return error
      }
    },
  }
}

export type CapabilityEvaluation = ReturnType<typeof evaluateImageCapabilities>
