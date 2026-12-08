import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, type TaskParams } from '../../types'
import {
  IMAGE_PARAMETER_KEYS, IMAGE_PARAMETER_SCHEMA, IMAGE_PARAMETER_VALUES, PARAMETER_DEFS,
  formatParameterOptionLabel, getImageParameterPatch, getImageSearchPreferences, isImageParameterValue,
  isVectorOrAnimatedFormat, normalizeStoredTaskParams, parseCliParameterPatch, pickActualParams,
  supportsOutputCompression,
} from './parameterSchema'

const params = {
  size: '1536x1024', aspect_ratio: '3:2', resolution: '2K',
  quality: 'xhigh', complexity: 'medium', output_format: 'webp', output_compression: 72,
  moderation: 'low', safety_tolerance: '5', n: 3, transparent_output: true, background: 'transparent', watermark: false,
  google_search: true, image_search: false, thinking_level: 'minimal', frame_count: 7, frame_duration_ms: 120,
} satisfies Required<TaskParams>

describe('图像参数定义', () => {
  it('每个参数都具有唯一的键、名称和对应的默认值', () => {
    expect(IMAGE_PARAMETER_KEYS).toHaveLength(18)
    expect([...IMAGE_PARAMETER_KEYS].sort()).toEqual(Object.keys(params).sort())
    for (const key of IMAGE_PARAMETER_KEYS) {
      const def = IMAGE_PARAMETER_SCHEMA[key]
      expect(def.key).toBe(key)
      expect(def.label).toBeTruthy()
      expect(def.defaultValue).toBe(DEFAULT_PARAMS[key])
      if (def.kind === 'enum') expect(def.choices).toBe(PARAMETER_DEFS.enums[key as keyof typeof PARAMETER_DEFS.enums])
      if (def.kind === 'integer') expect(def.range).toBe(PARAMETER_DEFS.ranges[key as keyof typeof PARAMETER_DEFS.ranges])
    }
    expect(IMAGE_PARAMETER_SCHEMA.output_compression.nullable).toBe(true)
    expect(IMAGE_PARAMETER_SCHEMA.complexity.omitAuto).toBe(true)
    expect(IMAGE_PARAMETER_SCHEMA.thinking_level.omitAuto).toBe(true)
    expect(IMAGE_PARAMETER_SCHEMA.safety_tolerance.omitAuto).toBeUndefined()
    expect(IMAGE_PARAMETER_SCHEMA.safety_tolerance.defaultValue).toBeUndefined()
  })

  it('展示格式和背景选项，并保留其他参数的原始标签', () => {
    expect(IMAGE_PARAMETER_VALUES.output_format.map((value) => formatParameterOptionLabel('output_format', value)))
      .toEqual(['PNG', 'JPEG', 'WebP', 'SVG', 'GIF'])
    expect(PARAMETER_DEFS.enums.background.map((value) => formatParameterOptionLabel('background', value)))
      .toEqual(['自动', '透明', '不透明'])
    expect(formatParameterOptionLabel('aspect_ratio', '3:2')).toBe('3:2')
    expect(isImageParameterValue(IMAGE_PARAMETER_VALUES.quality, 'max')).toBe(true)
    expect(isImageParameterValue(IMAGE_PARAMETER_VALUES.quality, 'MAX')).toBe(false)
    expect(isImageParameterValue(IMAGE_PARAMETER_VALUES.quality, null)).toBe(false)
  })

  it('独立保留两项搜索偏好，缺失时使用 false', () => {
    expect(getImageSearchPreferences({})).toStrictEqual({ google_search: false, image_search: false })
    expect(getImageSearchPreferences({ image_search: true })).toStrictEqual({ google_search: false, image_search: true })
    expect(getImageSearchPreferences(params)).toStrictEqual({ google_search: true, image_search: false })
  })
})

describe('normalizeStoredTaskParams', () => {
  it('逐项读取历史值，保留原始字符串', () => {
    const stored = { ...params, size: '', resolution: ' 2k ' }
    expect(normalizeStoredTaskParams({ ...stored, unknown: true }, DEFAULT_PARAMS)).toStrictEqual(stored)
  })

  it('缺失或非法字段使用传入的回退值，未设置水印时保留 undefined', () => {
    const fallback = { ...params, watermark: true }
    const expected = { ...fallback, watermark: undefined }
    expect(normalizeStoredTaskParams({}, fallback)).toStrictEqual(expected)
    const invalid = Object.fromEntries(IMAGE_PARAMETER_KEYS.map((key) => [key, {}]))
    expect(normalizeStoredTaskParams(invalid, fallback)).toStrictEqual(expected)
    expect(normalizeStoredTaskParams({}, DEFAULT_PARAMS)).toStrictEqual({
      ...DEFAULT_PARAMS, aspect_ratio: undefined, resolution: undefined, safety_tolerance: undefined, thinking_level: undefined, watermark: undefined,
    })
    expect(normalizeStoredTaskParams({ safety_tolerance: 'auto' }, DEFAULT_PARAMS).safety_tolerance).toBeUndefined()
    expect(normalizeStoredTaskParams({ safety_tolerance: '7' }, DEFAULT_PARAMS).safety_tolerance).toBeUndefined()
    expect(normalizeStoredTaskParams({ safety_tolerance: '6' }, DEFAULT_PARAMS).safety_tolerance).toBe('6')
  })

  it('数量和压缩率接受有限数值，压缩率也接受 null', () => {
    for (const value of [-1.5, 0, 100.5]) {
      expect(normalizeStoredTaskParams({ output_compression: value, n: value }, params))
        .toMatchObject({ output_compression: value, n: value })
    }
    for (const value of [Infinity, NaN, -Infinity, '2']) {
      expect(normalizeStoredTaskParams({ output_compression: value, n: value }, params))
        .toMatchObject({ output_compression: 72, n: 3 })
    }
    expect(normalizeStoredTaskParams({ output_compression: null, n: null }, params))
      .toMatchObject({ output_compression: null, n: 3 })
  })

  it.each([['frame_count', 2, 16], ['frame_duration_ms', 20, 2000]] as const)('%s 只恢复范围内的整数', (key, min, max) => {
    for (const value of [min, max]) expect(normalizeStoredTaskParams({ [key]: value }, params)[key]).toBe(value)
    for (const value of [min - 1, max + 1, min + 0.5, NaN, null, String(min)]) {
      expect(normalizeStoredTaskParams({ [key]: value }, params)[key]).toBe(params[key])
    }
  })
})

describe('parseCliParameterPatch', () => {
  it('解析完整参数，修剪尺寸和比例并将分辨率转成大写', () => {
    const { size, ...rest } = params
    expect(parseCliParameterPatch({ ...rest, resolution: ' 2k ', aspect_ratio: ' 3:2 ' })).toStrictEqual(rest)
    expect(parseCliParameterPatch({ size: ' 1536x1024 ' })).toStrictEqual({ size })
    expect(parseCliParameterPatch({ resolution: ' ', aspect_ratio: '' })).toStrictEqual({ resolution: '', aspect_ratio: '' })
    expect(parseCliParameterPatch({ other: true, quality: undefined })).toStrictEqual({})
  })

  it.each([
    [{ size: '', resolution: null }, 'size 与 aspect_ratio、resolution 请分开设置'],
    [{ size: 'auto', aspect_ratio: '' }, 'size 与 aspect_ratio、resolution 请分开设置'],
    [{ size: '  ' }, 'size 必须是非空字符串'],
    [{ size: null }, 'size 必须是非空字符串'],
    [{ aspect_ratio: false }, 'aspect_ratio 必须是字符串'],
    [{ resolution: 2 }, 'resolution 必须是字符串'],
    [{ background: 'opaque', transparent_output: true }, 'background 与 transparent_output 的设置冲突'],
    [{ background: 'auto', transparent_output: true }, 'background 与 transparent_output 的设置冲突'],
    [{ background: 'transparent', transparent_output: false }, 'background 与 transparent_output 的设置冲突'],
    [{ output_format: null, quality: null }, 'output_format 只能是 png、jpeg、webp、svg、gif'],
    [{ background: 'auto', transparent_output: true, google_search: 1 }, 'background 与 transparent_output 的设置冲突'],
  ] as const)('对 %j 返回对应的首个错误', (args, message) => {
    expect(() => parseCliParameterPatch(args)).toThrowError(new Error(message))
  })

  it.each([
    ['output_format', 'png、jpeg、webp、svg、gif'], ['quality', 'auto、low、medium、high、xhigh、max'],
    ['complexity', 'auto、low、medium、high'], ['moderation', 'auto、low'], ['safety_tolerance', '1、2、3、4、5、6'],
    ['thinking_level', 'auto、minimal、low、medium、high'], ['background', 'auto、transparent、opaque'],
  ])('%s 严格匹配枚举值并列出可用选项', (key, list) => {
    for (const value of list.split('、')) expect(parseCliParameterPatch({ [key]: value })).toStrictEqual({ [key]: value })
    for (const value of ['AUTO', null, 0]) {
      expect(() => parseCliParameterPatch({ [key]: value })).toThrowError(new Error(`${key} 只能是 ${list}`))
    }
  })

  it('safety_tolerance 接受 JSON 整数并转为字符串，拒绝越界整数与小数', () => {
    for (const value of [1, 4, 6]) {
      expect(parseCliParameterPatch({ safety_tolerance: value })).toStrictEqual({ safety_tolerance: String(value) })
    }
    for (const value of [0, 7, 6.5, -1]) {
      expect(() => parseCliParameterPatch({ safety_tolerance: value })).toThrowError(new Error('safety_tolerance 只能是 1、2、3、4、5、6'))
    }
  })

  it.each(['transparent_output', 'watermark', 'google_search', 'image_search'])('%s 只接受布尔值', (key) => {
    for (const value of [true, false]) expect(parseCliParameterPatch({ [key]: value })).toStrictEqual({ [key]: value })
    for (const value of ['false', null, 0]) {
      expect(() => parseCliParameterPatch({ [key]: value })).toThrowError(new Error(`${key} 必须是 true 或 false`))
    }
  })

  it.each([['frame_count', 2, 16], ['frame_duration_ms', 20, 2000], ['output_compression', 0, 100]] as const)(
    '%s 接受整数边界并拒绝越界值', (key, min, max) => {
      for (const value of [min, max]) expect(parseCliParameterPatch({ [key]: value })).toStrictEqual({ [key]: value })
      const nullable = key === 'output_compression'
      const error = new Error(`${key} 必须是 ${min}–${max} 的整数${nullable ? '或 null' : ''}`)
      for (const value of [min - 1, max + 1, min + 0.5, String(min), Infinity, NaN]) {
        expect(() => parseCliParameterPatch({ [key]: value })).toThrowError(error)
      }
      if (nullable) expect(parseCliParameterPatch({ [key]: null })).toStrictEqual({ [key]: null })
      else expect(() => parseCliParameterPatch({ [key]: null })).toThrowError(error)
    },
  )

  it('数量接受超过参考上限的正整数', () => {
    for (const n of [1, 10, 11]) expect(parseCliParameterPatch({ n })).toStrictEqual({ n })
    for (const n of [-1, 0, null, '1', 1.5, Infinity, NaN]) {
      expect(() => parseCliParameterPatch({ n })).toThrowError(new Error('n 必须是正整数'))
    }
  })
})

describe('参数联动和格式能力', () => {
  it.each(['auto', 'opaque', 'transparent'] as const)('按 %s 背景同步透明开关', (background) => {
    const expected = { background, transparent_output: background === 'transparent' }
    expect(getImageParameterPatch(params, { background, transparent_output: !expected.transparent_output })).toStrictEqual(expected)
    expect(parseCliParameterPatch(expected)).toStrictEqual(expected)
    expect(getImageParameterPatch(params, { transparent_output: false })).toStrictEqual({ transparent_output: false })
  })

  it('切换 JPEG 时清理草稿中的透明背景，保留显式设置', () => {
    expect(getImageParameterPatch(params, { output_format: 'jpeg' }))
      .toStrictEqual({ output_format: 'jpeg', transparent_output: false, background: 'opaque' })
    expect(getImageParameterPatch(DEFAULT_PARAMS, { output_format: 'jpeg' }))
      .toStrictEqual({ output_format: 'jpeg', transparent_output: false })
    const explicit = { output_format: 'jpeg', transparent_output: true } as const
    expect(getImageParameterPatch(params, explicit)).toStrictEqual(explicit)
  })

  it.each([
    ['png', false, false], ['jpeg', false, true], ['webp', false, true], ['svg', true, false], ['gif', true, false],
  ] as const)('识别 %s 的格式能力，并按需清理压缩率', (format, vectorOrAnimated, compressible) => {
    expect(isVectorOrAnimatedFormat(format)).toBe(vectorOrAnimated)
    expect(supportsOutputCompression(format)).toBe(compressible)
    const patch = getImageParameterPatch(params, { output_format: format })
    if (compressible) expect(patch).not.toHaveProperty('output_compression')
    else expect(patch.output_compression).toBeNull()
    expect(getImageParameterPatch(params, { output_format: format, output_compression: 0 }).output_compression).toBe(0)
  })

  it('对缺省和未知格式返回 false', () => {
    for (const format of [undefined, 'GIF', 'pdf']) expect(isVectorOrAnimatedFormat(format)).toBe(false)
  })
})

describe('pickActualParams', () => {
  it('只提取 API 返回的六项参数', () => {
    expect(pickActualParams(params)).toStrictEqual({
      size: '1536x1024', quality: 'xhigh', output_format: 'webp', output_compression: 72, moderation: 'low', n: 3,
    })
    expect(pickActualParams({ size: '', output_compression: Infinity, n: NaN }))
      .toStrictEqual({ size: '', output_compression: Infinity, n: NaN })
  })

  it('略过无效类型和未知枚举', () => {
    for (const value of [null, undefined, [], false, 1, 'png',
      { size: 2, quality: 'HIGH', output_format: 'jpg', output_compression: null, moderation: '', n: '1' }]) {
      expect(pickActualParams(value)).toStrictEqual({})
    }
  })
})
