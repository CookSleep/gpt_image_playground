import type { TaskParams } from '../../types'
import defs from './parameterDefs.json'

export const PARAMETER_DEFS = {
  ranges: defs.ranges,
  enums: {
    output_format: ['png', 'jpeg', 'webp', 'svg', 'gif'],
    quality: ['auto', 'low', 'medium', 'high', 'xhigh', 'max'],
    complexity: ['auto', 'low', 'medium', 'high'],
    moderation: ['auto', 'low'],
    safety_tolerance: ['1', '2', '3', '4', '5', '6'],
    thinking_level: ['auto', 'minimal', 'low', 'medium', 'high'],
    background: ['auto', 'transparent', 'opaque'],
  },
} as const

export const OUTPUT_FORMATS = PARAMETER_DEFS.enums.output_format
export const IMAGE_COMPLEXITIES = PARAMETER_DEFS.enums.complexity
export const IMAGE_PARAMETER_VALUES = {
  output_format: OUTPUT_FORMATS,
  quality: PARAMETER_DEFS.enums.quality,
  complexity: IMAGE_COMPLEXITIES,
  moderation: PARAMETER_DEFS.enums.moderation,
} as const
export const IMAGE_SAFETY_TOLERANCES = PARAMETER_DEFS.enums.safety_tolerance
export const IMAGE_THINKING_LEVELS = PARAMETER_DEFS.enums.thinking_level
export const IMAGE_BACKGROUNDS = PARAMETER_DEFS.enums.background
export const OUTPUT_IMAGE_COUNT_RANGE = PARAMETER_DEFS.ranges.n
export const OUTPUT_COMPRESSION_RANGE = PARAMETER_DEFS.ranges.output_compression
export const GIF_FRAME_COUNT_RANGE = PARAMETER_DEFS.ranges.frame_count
export const GIF_FRAME_DURATION_RANGE = PARAMETER_DEFS.ranges.frame_duration_ms

export type ImageParameterKind = 'string' | 'enum' | 'boolean' | 'integer'
export interface ImageParameterDef<K extends keyof TaskParams> {
  key: K
  label: string
  kind: ImageParameterKind
  choices?: readonly string[]
  range?: { min: number; max: number }
  nullable?: boolean
  omitAuto?: boolean
  defaultValue: TaskParams[K]
  formatValue?: (value: TaskParams[K]) => string
}

type ImageParameterSchema = { [K in keyof TaskParams]-?: ImageParameterDef<K> }

// 定义顺序也是 CLI 同时收到多个无效参数时的报错顺序。
const schema = {
  size: { key: 'size', label: '尺寸', kind: 'string', defaultValue: 'auto' },
  aspect_ratio: { key: 'aspect_ratio', label: '比例', kind: 'string', defaultValue: undefined },
  resolution: { key: 'resolution', label: '分辨率', kind: 'string', defaultValue: undefined },
  output_format: {
    key: 'output_format', label: '输出格式', kind: 'enum', choices: OUTPUT_FORMATS, defaultValue: 'png',
    formatValue: (value: string) => value === 'webp' ? 'WebP' : value.toUpperCase(),
  },
  quality: { key: 'quality', label: '质量', kind: 'enum', choices: IMAGE_PARAMETER_VALUES.quality, defaultValue: 'auto' },
  complexity: { key: 'complexity', label: '复杂度', kind: 'enum', choices: IMAGE_COMPLEXITIES, defaultValue: 'auto', omitAuto: true },
  moderation: { key: 'moderation', label: '审核等级', kind: 'enum', choices: IMAGE_PARAMETER_VALUES.moderation, defaultValue: 'auto' },
  safety_tolerance: { key: 'safety_tolerance', label: '安全容忍度', kind: 'enum', choices: IMAGE_SAFETY_TOLERANCES, defaultValue: undefined },
  frame_count: { key: 'frame_count', label: '帧数', kind: 'integer', range: GIF_FRAME_COUNT_RANGE, defaultValue: 9 },
  frame_duration_ms: { key: 'frame_duration_ms', label: '每帧时长', kind: 'integer', range: GIF_FRAME_DURATION_RANGE, defaultValue: 200 },
  output_compression: { key: 'output_compression', label: '压缩率', kind: 'integer', range: OUTPUT_COMPRESSION_RANGE, defaultValue: null, nullable: true },
  n: { key: 'n', label: '数量', kind: 'integer', range: OUTPUT_IMAGE_COUNT_RANGE, defaultValue: 1 },
  transparent_output: { key: 'transparent_output', label: '透明背景', kind: 'boolean', defaultValue: false },
  watermark: { key: 'watermark', label: '水印', kind: 'boolean', defaultValue: undefined },
  background: {
    key: 'background', label: '背景', kind: 'enum', choices: IMAGE_BACKGROUNDS, defaultValue: 'auto',
    formatValue: (value?: string) => value === 'auto' ? '自动' : value === 'transparent' ? '透明' : value === 'opaque' ? '不透明' : value ?? '',
  },
  google_search: { key: 'google_search', label: 'Google Search', kind: 'boolean', defaultValue: false },
  image_search: { key: 'image_search', label: 'Image Search', kind: 'boolean', defaultValue: false },
  thinking_level: { key: 'thinking_level', label: '思考等级', kind: 'enum', choices: IMAGE_THINKING_LEVELS, defaultValue: undefined, omitAuto: true },
} satisfies ImageParameterSchema

export const IMAGE_PARAMETER_SCHEMA: ImageParameterSchema = schema
export const IMAGE_PARAMETER_KEYS: readonly (keyof TaskParams)[] = Object.values(schema).map((def) => def.key)

export function isImageParameterValue<T extends string>(choices: readonly T[], value: unknown): value is T {
  return choices.some((choice) => choice === value)
}

export function isVectorOrAnimatedFormat(format: string | undefined) {
  return format === 'svg' || format === 'gif'
}

export function supportsOutputCompression(format: TaskParams['output_format']) {
  return format === 'jpeg' || format === 'webp'
}

export function getImageSearchPreferences(params: Pick<TaskParams, 'google_search' | 'image_search'>) {
  return { google_search: params.google_search === true, image_search: params.image_search === true }
}

export function formatParameterOptionLabel(key: keyof TaskParams, value: string): string {
  const def = schema[key]
  return 'formatValue' in def ? def.formatValue(value) : value
}

export function normalizeStoredTaskParams(value: Record<string, unknown>, fallback: TaskParams): TaskParams {
  const params = {} as TaskParams
  for (const key of IMAGE_PARAMETER_KEYS) {
    const def = schema[key]
    const raw = value[key]
    let valid: boolean
    switch (def.kind) {
      case 'string':
        valid = typeof raw === 'string'
        break
      case 'boolean':
        valid = typeof raw === 'boolean'
        break
      case 'enum':
        valid = isImageParameterValue(def.choices, raw)
        break
      case 'integer':
        // 历史任务中的数量和压缩率保留原始数值，GIF 参数须符合整数范围。
        if (def.key === 'n' || def.key === 'output_compression') {
          valid = ('nullable' in def && raw === null) || (typeof raw === 'number' && Number.isFinite(raw))
        } else {
          valid = typeof raw === 'number' && Number.isInteger(raw) && raw >= def.range.min && raw <= def.range.max
        }
        break
    }
    const missing = key === 'watermark' ? undefined : fallback[key]
    Object.assign(params, { [key]: valid ? raw : missing })
  }
  return params
}

export function parseCliParameterPatch(args: Record<string, unknown>): Partial<TaskParams> {
  if (args.size !== undefined && (args.aspect_ratio !== undefined || args.resolution !== undefined)) {
    throw new Error('size 与 aspect_ratio、resolution 请分开设置')
  }
  const patch: Partial<TaskParams> = {}
  for (const key of IMAGE_PARAMETER_KEYS) {
    const def = schema[key]
    const value = args[key]
    if (value === undefined) continue
    switch (def.kind) {
      case 'string':
        if (key === 'size' && (typeof value !== 'string' || !value.trim())) throw new Error('size 必须是非空字符串')
        if (typeof value !== 'string') throw new Error(`${key} 必须是字符串`)
        patch[def.key] = key === 'resolution' ? value.trim().toUpperCase() : value.trim()
        break
      case 'enum': {
        const normalized = typeof value === 'number' && Number.isInteger(value) ? String(value) : value
        if (!isImageParameterValue(def.choices, normalized)) throw new Error(`${key} 只能是 ${def.choices.join('、')}`)
        if (key === 'background' && patch.transparent_output !== undefined && patch.transparent_output !== (normalized === 'transparent')) {
          throw new Error('background 与 transparent_output 的设置冲突')
        }
        Object.assign(patch, { [key]: normalized })
        break
      }
      case 'integer':
        if ('nullable' in def && value === null) {
          patch[def.key] = null
          break
        }
        if (typeof value !== 'number' || !Number.isInteger(value) || value < def.range.min || (key !== 'n' && value > def.range.max)) {
          if (key === 'n') throw new Error('n 必须是正整数')
          const suffix = 'nullable' in def ? '或 null' : ''
          throw new Error(`${key} 必须是 ${def.range.min}–${def.range.max} 的整数${suffix}`)
        }
        patch[def.key] = value
        break
      case 'boolean':
        if (typeof value !== 'boolean') throw new Error(`${key} 必须是 true 或 false`)
        patch[def.key] = value
        break
    }
  }
  return patch
}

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

export function pickActualParams(source: unknown): Partial<TaskParams> {
  if (!source || typeof source !== 'object') return {}
  const record = source as Record<string, unknown>
  const actualParams: Partial<TaskParams> = {}

  if (typeof record.size === 'string') actualParams.size = record.size
  if (isImageParameterValue(IMAGE_PARAMETER_VALUES.quality, record.quality)) actualParams.quality = record.quality
  if (isImageParameterValue(IMAGE_PARAMETER_VALUES.output_format, record.output_format)) actualParams.output_format = record.output_format
  if (typeof record.output_compression === 'number') actualParams.output_compression = record.output_compression
  if (isImageParameterValue(IMAGE_PARAMETER_VALUES.moderation, record.moderation)) actualParams.moderation = record.moderation
  if (typeof record.n === 'number') actualParams.n = record.n

  return actualParams
}
