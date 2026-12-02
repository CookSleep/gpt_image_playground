import { describe, expect, it } from 'vitest'
import type { ImageCapabilityRule } from '../types'
import { assertImageCapabilityRules, evaluateImageCapabilities } from './imageCapabilityRules'

describe('模型能力规则', () => {
  const data = { mode: 'edit', output_format: 'png', n: 4, input_image_count: 2, mask: false }

  it('触发条件保持可选，仅约束声明的目标参数', () => {
    const rules: ImageCapabilityRule[] = [
      { params: { n: { max: 4 } } },
      { when: { mode: 'edit', output_format: ['svg', 'gif'], input_image_count: { min: 2 } }, params: { n: { max: 1 } }, reason: '编辑时最多生成 1 张图片' },
    ]
    const png = evaluateImageCapabilities(rules, data)
    expect(png.maxOutputImages).toBe(4)
    expect(png.valueReason('output_format', 'gif')).toBeUndefined()
    const gif = { ...data, output_format: 'gif' }
    const selected = evaluateImageCapabilities(rules, gif)
    expect(selected.maxOutputImages).toBe(1)
    expect(selected.valueReason('output_format', 'gif')).toBeUndefined()
    expect(selected.validate()).toBe('编辑时最多生成 1 张图片')
    expect(evaluateImageCapabilities(rules, { ...gif, input_image_count: 1 }).validate()).toBeUndefined()
    expect(evaluateImageCapabilities(rules, { ...gif, mode: 'generate' }).validate()).toBeUndefined()
  })

  it('缺省的上下文字段不匹配 false，遮罩的开关值可分别限制', () => {
    const rules: ImageCapabilityRule[] = [{ when: { google_search: false }, params: { mask: { allowed: [true] } } }]
    expect(evaluateImageCapabilities(rules, data).validate()).toBeUndefined()
    expect(evaluateImageCapabilities(rules, { ...data, google_search: false }).validate()).toBe('当前接口需要遮罩')
    expect(evaluateImageCapabilities([{ params: { mask: false } }], data).validate()).toBeUndefined()
  })

  it('数值范围、允许值和排除值取交集，交换顺序得到相同结果', () => {
    const rules: ImageCapabilityRule[] = [
      { params: { n: { min: 2, max: 8 } } },
      { params: { n: { allowed: [1, 3, 5, 6, 9] } } },
      { params: { n: { excluded: [6] } } },
    ]
    for (const order of [rules, [...rules].reverse()]) {
      const result = evaluateImageCapabilities(order, data)
      expect(result.range('n', 1, 10)).toEqual({ min: 3, max: 5, allowedValues: [3, 5] })
      expect(result.maxOutputImages).toBe(5)
      expect(result.valueReason('n', 4)).toBe(result.validate())
      expect(result.valueReason('n', 5)).toBeUndefined()
    }
    const holes = evaluateImageCapabilities([{ params: { n: { excluded: [1, 3, 5] } } }], data)
    expect(holes.range('n', 1, 5)).toEqual({ min: 2, max: 4, allowedValues: [2, 4] })
    expect(holes.maxOutputImages).toBeUndefined()
    const empty = evaluateImageCapabilities([...rules, { params: { n: { min: 7 } } }], data)
    expect(empty.range('n', 1, 10)).toEqual({ allowedValues: [] })
    expect(empty.maxOutputImages).toBe(0)
  })

  it('区分参数禁用、只允许 false 和必传参数', () => {
    const rules: ImageCapabilityRule[] = [{ params: { quality: false, image_search: { allowed: [false], required: true } } }]
    const query = evaluateImageCapabilities(rules, data)
    expect(query.disabledReason('quality')).toBeTruthy()
    expect(query.disabledReason('image_search')).toBeUndefined()
    expect(query.validate()).toContain('需要参数 image_search')
    expect(query.valueReason('image_search', false)).toBeUndefined()
    expect(query.valueReason('image_search', true)).toBeTruthy()
    expect(evaluateImageCapabilities(rules, { ...data, image_search: false }).validate()).toBeUndefined()
  })

  it('配置导入检查字段、范围和参数值类型，并指出出错位置', () => {
    expect(() => assertImageCapabilityRules([])).not.toThrow()
    expect(() => assertImageCapabilityRules([{ when: { mode: 'edit', n: { min: 2 } }, params: { quality: { allowed: ['high'] } }, reason: '示例' }])).not.toThrow()
    for (const [rule, field] of [
      [{ when: { mode: 'video' }, params: { n: false } }, 'when.mode'],
      [{ params: { unknown: false } }, 'params.unknown'],
      [{ params: { mask: { allowed: ['false'] } } }, 'params.mask.allowed'],
      [{ params: { n: { min: 4, max: 2 } } }, 'params.n'],
      [{ params: { n: { min: 'one' } } }, 'params.n.min'],
      [{ when: { n: { min: 2 } }, params: { n: { max: 3 } } }, 'when.n'],
    ] as const) {
      expect(() => assertImageCapabilityRules([rule])).toThrow(field)
    }
  })
})
