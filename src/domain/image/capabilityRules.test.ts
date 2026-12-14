import { describe, expect, it } from 'vitest'
import { MAX_INPUT_IMAGES, type ApiProfile, type CustomProviderDefinition, type ImageCapabilityRule } from '../../types'
import { assertImageCapabilityRules, evaluateImageCapabilities } from './capabilityRules'
import {
  customProviderSupportsNativeTransparentBackground, getByPath, getCustomRequestCapabilities,
  getSubmitParamMapping, resolveCustomProviderModel,
} from './customCapabilities'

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
    const trimmed = evaluateImageCapabilities([{ params: { n: { excluded: [1, 3, 5] } } }], data)
    expect(trimmed.range('n', 1, 5)).toEqual({ min: 2, max: 4, allowedValues: [2, 4] })
    expect(trimmed.valueReason('n', 3)).toBeTruthy()
    expect(trimmed.maxOutputImages).toBeUndefined()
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

  it('任一 unless 条件成立时只跳过本条规则', () => {
    const rules: ImageCapabilityRule[] = [{ params: { n: { max: 4 } } }]
    const conditional = {
      when: { input_image_count: { min: 2, max: 3 } },
      unless: [
        { when: { mode: 'generate' }, params: {} },
        { when: { output_format: ['png', 'gif'], mask: true }, params: {} },
      ],
      params: { n: { max: 1 } },
    }
    const selected = (facts: Record<string, unknown>) => evaluateImageCapabilities([...rules, conditional], { ...data, ...facts })
    expect(selected({}).maxOutputImages).toBe(1)
    expect(selected({ input_image_count: 3 }).maxOutputImages).toBe(1)
    for (const count of [1, 4, 2.5, '2', undefined]) {
      expect(selected({ input_image_count: count }).maxOutputImages).toBe(4)
    }
    expect(selected({ mode: 'generate' }).maxOutputImages).toBe(4)
    expect(selected({ mask: true }).maxOutputImages).toBe(4)
    expect(selected({ mask: true, output_format: 'svg' }).maxOutputImages).toBe(1)
  })

  it('提交回落适用于任意参数，其他规则仍可阻止提交', () => {
    const result = evaluateImageCapabilities([
      { allowSubmissionFallback: true, params: { quality: { allowed: ['auto'] }, n: { max: 1 }, mask: false }, reason: '使用默认值' },
      { params: { n: { max: 3 } }, reason: '最多三张' },
    ], { n: 2 })
    expect(result.validate()).toBe('使用默认值')
    for (const [key, value] of [['quality', 'high'], ['n', 2], ['mask', true]] as const) {
      expect(result.valueReason(key, value)).toBe('使用默认值')
      expect(result.valueReason(key, value, true)).toBeUndefined()
    }
    expect(result.valueReason('n', 4, true)).toBe('最多三张')
    expect(result.maxOutputImages).toBe(1)
    expect(result.disabledReason('mask')).toBe('使用默认值')
  })

  it('禁用格式、单张输出、空参考图和关闭遮罩时允许提交', () => {
    const result = evaluateImageCapabilities([{ params: { output_format: false, n: false, input_image_count: false, mask: false } }],
      { output_format: 'webp', n: 1, input_image_count: 0, mask: false })
    expect(result.validate()).toBeUndefined()
    expect(result.disabledReason('output_format')).toBe('当前接口不支持参数 output_format')
    expect(result.range('n', 1, 5)).toEqual({ allowedValues: [] })
    expect(result.range('input_image_count', 0, 5)).toEqual({ min: 0, max: 0 })
    expect(result.maxInputImages).toBe(0)
    expect(result.maxOutputImages).toBe(1)
    for (const [key, value] of [['mask', true], ['n', 2], ['input_image_count', 1]] as const) {
      expect(result.valueReason(key, value)).toBe(`当前接口不支持参数 ${key}`)
    }
  })

  it('返回首个错误，按参数生成默认原因，禁用与必传冲突时仍提示必传', () => {
    const rules: ImageCapabilityRule[] = [{ params: { input_image_count: { max: 2 }, output_format: { excluded: ['svg'] }, mask: { allowed: [false] } } }]
    const result = evaluateImageCapabilities(rules, { input_image_count: 3, output_format: 'svg', mask: true })
    expect(result.maxInputImages).toBe(2)
    expect(result.validate()).toBe('当前模型最多支持 2 张参考图')
    expect(result.valueReason('mask', true)).toBe('当前接口不支持遮罩编辑')
    expect(result.valueReason('output_format', 'svg')).toBe('当前接口不支持 SVG 输出')
    const required = evaluateImageCapabilities([{ params: { n: false } }, { params: { n: { required: true } } }], { n: 1 })
    expect(required.valueReason('n', null)).toBe('当前接口需要参数 n')
    expect(required.validate()).toBe('当前接口需要参数 n')
  })

  it('取多个允许值列表的交集，连续值只返回范围', () => {
    const result = evaluateImageCapabilities([
      { params: { n: { allowed: [5, 3, 5, 4, 2] } } },
      { params: { n: { allowed: [3, 4, 5, 6], excluded: [5] } } },
    ], {})
    expect(result.range('n', 1, 8)).toEqual({ min: 3, max: 4 })
    expect(result.range('n', 6, 8)).toEqual({ allowedValues: [] })
    expect(result.maxInputImages).toBe(MAX_INPUT_IMAGES)
    expect(evaluateImageCapabilities([{ params: { n: { excluded: [1, 2, 5] } } }], {}).range('n', 1, 5)).toEqual({ min: 3, max: 4 })
    expect(evaluateImageCapabilities([{ params: { output_compression: { excluded: [50] } } }], {}).range('output_compression', 0, 100)).toEqual({ min: 0, max: 100 })
    expect(evaluateImageCapabilities([{ params: { frame_duration_ms: { excluded: [500] } } }], {}).range('frame_duration_ms', 20, 2000)).toEqual({ min: 20, max: 2000 })
  })
})

describe('自定义规则 JSON 校验', () => {
  it('接受空规则列表、可选字段及各类型的条件和限制', () => {
    const rules = [{
      when: { mode: ['edit', 'generate'], mask: false, input_image_count: { min: 0 }, frame_count: { max: 4 }, n: [1, 2], size: 'auto' },
      params: { quality: { required: true, excluded: ['auto'] }, frame_duration_ms: { min: 20, max: 20, allowed: [20] }, image_search: { allowed: [false] }, background: false },
      reason: ' 模型限制 ',
    }, { when: {}, params: { mask: false } }, { when: { mode: 'edit', n: { min: 2 } }, params: { quality: { allowed: ['high'] } } }]
    expect(() => assertImageCapabilityRules([])).not.toThrow()
    expect(() => assertImageCapabilityRules(rules)).not.toThrow()
    expect(() => assertImageCapabilityRules([{ params: { n: false } }])).not.toThrow()
  })

  it.each([
    [null, 'capabilityRules 应为数组'],
    [{}, 'capabilityRules 应为数组'],
    [[{}], 'capabilityRules[0].params'],
    [[{ params: { n: false } }, []], 'capabilityRules[1]'],
    [[{ params: {}, extra: true }], 'capabilityRules[0]'],
    [[{ params: {}, unless: [] }], 'capabilityRules[0]'],
    [[{ params: {}, allowSubmissionFallback: true }], 'capabilityRules[0]'],
    [[{ params: {} }], 'capabilityRules[0].params'],
    [[{ params: [] }], 'capabilityRules[0].params'],
    [[{ params: { n: false }, when: null }], 'capabilityRules[0].when'],
    [[{ params: { n: false }, reason: '  ' }], 'capabilityRules[0].reason'],
    [[{ params: { n: false }, reason: false }], 'capabilityRules[0].reason'],
  ] as const)('拒绝无效结构 %j', (input, message) => {
    expect(() => assertImageCapabilityRules(input)).toThrowError(new Error(`模型能力规则无效：${message}`))
  })

  it.each([
    [{ when: { unknown: true } }, 'when.unknown'],
    [{ when: { toString: 'value' } }, 'when.toString'],
    [{ when: { mode: 'video' } }, 'when.mode'],
    [{ when: { mode: ['edit', 'video'] } }, 'when.mode'],
    [{ when: { mask: [] } }, 'when.mask'],
    [{ when: { mask: { allowed: [true] } } }, 'when.mask.allowed'],
    [{ when: { mask: { min: 1 } } }, 'when.mask.min'],
    [{ when: { n: 1 } }, 'when.n 不能同时作为条件和限制目标'],
    [{ when: { n: { min: 2 } }, params: { n: { max: 3 } } }, 'when.n 不能同时作为条件和限制目标'],
    [{ when: { frame_count: { min: 3, max: 2 } } }, 'when.frame_count'],
    [{ when: { frame_count: [1, 2.5] } }, 'when.frame_count'],
    [{ params: { mode: false } }, 'params.mode'],
    [{ params: { unknown: false } }, 'params.unknown'],
    [{ params: { quality: [] } }, 'params.quality'],
    [{ params: { quality: {} } }, 'params.quality'],
    [{ params: { quality: true } }, 'params.quality'],
    [{ params: { n: { min: '1' } } }, 'params.n.min'],
    [{ params: { n: { max: Number.MAX_SAFE_INTEGER + 1 } } }, 'params.n.max'],
    [{ params: { n: { min: 3, max: 2 } } }, 'params.n'],
    [{ params: { quality: { max: 1 } } }, 'params.quality.max'],
    [{ params: { mask: { allowed: [0] } } }, 'params.mask.allowed'],
    [{ params: { mask: { allowed: ['false'] } } }, 'params.mask.allowed'],
    [{ params: { mask: { allowed: false } } }, 'params.mask.allowed'],
    [{ params: { quality: { excluded: [] } } }, 'params.quality.excluded'],
    [{ params: { n: { excluded: [1.5] } } }, 'params.n.excluded'],
    [{ params: { n: { required: false } } }, 'params.n.required'],
    [{ params: { quality: { other: true } } }, 'params.quality.other'],
  ] as const)('报告无效字段的准确路径 %s', (rule, path) => {
    expect(() => assertImageCapabilityRules([Object.assign({ params: { n: false } }, rule)])).toThrowError(new Error(`模型能力规则无效：capabilityRules[0].${path}`))
  })
})

describe('自定义服务商模板', () => {
  const profile: ApiProfile = {
    id: 'example', name: '示例', provider: 'example', baseUrl: '', apiKey: '', model: 'example-image',
    timeout: 60, apiMode: 'images', codexCli: false, apiProxy: false, transparentBackgroundMethod: 'local',
  }
  const provider: CustomProviderDefinition = { id: 'example', name: '示例', submit: { path: '/generate' } }

  it('路径忽略空段，仅数组下标忽略前导零', () => {
    const data = { images: [null, { url: 'second' }], keyed: { '01': 'key' } }
    for (const path of [undefined, '', '..']) expect(getByPath(data, path)).toBe(data)
    expect(getByPath(data, '.images..001.url.')).toBe('second')
    expect(getByPath(data, 'keyed.01')).toBe('key')
    for (const path of ['keyed.1', 'images.0.url', 'images.2.url', 'images.1.url.0']) expect(getByPath(data, path)).toBeUndefined()
  })

  it('模型通配符从头到尾匹配，忽略大小写，按声明顺序取首项', () => {
    const base: CustomProviderDefinition = {
      ...provider,
      editSubmit: { path: '/edit' },
      poll: { path: '/poll', statusPath: 'status', successValues: ['ok'], failureValues: ['error'], result: {} },
      capabilityRules: [{ params: { n: false } }], imageSize: { mode: 'pixels' }, disabledParameterValues: { quality: ['auto'] },
      modelOverrides: [
        { models: ['other', 'ex.+[*]-*'], submit: { path: '/specific' } },
        { models: ['ex*'], submit: { path: '/general' }, editSubmit: { path: '/general/edit' }, capabilityRules: [], disabledParameterValues: {} },
      ],
    }
    const resolved = resolveCustomProviderModel(base, 'EX.+[abc]-v1')
    expect(resolved).toEqual({ ...base, submit: { path: '/specific' }, editSubmit: undefined })
    expect(resolveCustomProviderModel(base, 'exx[abc]-v1')).toMatchObject({
      submit: { path: '/general' }, editSubmit: { path: '/general/edit' }, capabilityRules: [], disabledParameterValues: {},
    })
    expect(resolveCustomProviderModel(base, 'pre-ex.+[abc]-v1')).toBe(base)
    expect(resolveCustomProviderModel(base, 'other-v2')).toBe(base)
    expect(getCustomRequestCapabilities(base, { ...profile, model: 'other' }, true, null)).toMatchObject({
      submit: resolved.submit, poll: base.poll, imageSize: base.imageSize,
    })
    expect(getCustomRequestCapabilities(base, profile, true, null)?.submit.path).toBe('/general/edit')
  })

  it('JSON 递归解析数组、嵌套对象和整组变量，multipart 仅解析标量和数组元素', () => {
    const submit = {
      path: '/', query: { mask: '$mask', resolution: '$resolution.upper' },
      body: { params: [{ item: '$params' }], mixed: [['$inputImages.urls.001'], { ref: '$inputImages.base64.000' }], text: '参数 $size.pixels' },
    }
    const json = getSubmitParamMapping(submit)
    const form = getSubmitParamMapping({ ...submit, contentType: 'multipart' })
    const get = getSubmitParamMapping({ ...submit, method: 'GET' })
    for (const maps of [json, form, get]) {
      expect(maps('$resolution.upper')).toBe(true)
      expect(maps('$mask.dataUrl')).toBe(false)
      expect(maps('$size.pixels')).toBe(false)
    }
    expect(json('$params.watermark')).toBe(true)
    expect(json('$inputImages.base64.0')).toBe(true)
    expect(form('$params.watermark')).toBe(false)
    expect(form('$inputImages.base64.0')).toBe(false)
    expect(form('$inputImages.urls.1')).toBe(true)
    expect(get('$inputImages.urls.1')).toBe(false)
  })

  it('参考图只计连续槽位，可传数据的槽位无需链接', () => {
    const submit = { path: '/', body: { images: ['$inputImages.dataUrls.00', '$inputImages.urls.0', '$inputImages.urls.01', '$inputImages.base64.2', '$inputImages.urls.4'] } }
    const result = getCustomRequestCapabilities({ ...provider, submit }, profile, true, null)!
    expect(result.inputLimit).toBe(3)
    expect([...result.urlSlots]).toEqual([1])
    expect(result.inputUrlError([], 2)).toBe('当前服务商只接受链接参考图，有 1 张参考图不是通过链接添加的。请在输入框的「+ → 添加链接」中添加，或移除这些参考图后重试。')
    expect(result.inputUrlError([null, 'https://example.com/image'])).toBeUndefined()
    expect(result.inputUrlError([null, null], 1)).toBeUndefined()
    expect(result.inputUrlError([])).toBeUndefined()
  })

  it.each(['$inputImages.urls', '$inputImages.base64', '$inputImages.dataUrls', '$inputImages'])('整组参考图变量 %s 使用应用数量上限', (variable) => {
    const submit = { path: '/', body: { images: variable } }
    const result = getCustomRequestCapabilities({ ...provider, submit }, profile, false, null)!
    expect(result.inputLimit).toBe(MAX_INPUT_IMAGES)
    if (variable === '$inputImages.urls') {
      expect(result.urlSlots.size).toBe(MAX_INPUT_IMAGES)
      expect(result.inputUrlError([null, ''])).toContain('有 2 张参考图')
    } else {
      expect(result.urlSlots.size).toBe(0)
      expect(result.inputUrlError([undefined, null])).toBeUndefined()
    }
  })

  it('上传文件只在 multipart 的非 GET 请求中提供参考图和遮罩', () => {
    const editSubmit: CustomProviderDefinition['submit'] = {
      path: '/edit', contentType: 'multipart', files: [{ field: 'images', source: 'inputImages' }, { field: 'mask', source: 'mask' }],
    }
    const base = { ...provider, editSubmit }
    expect(getCustomRequestCapabilities(base, profile, true, null)).toMatchObject({ mask: true, inputLimit: MAX_INPUT_IMAGES, urlSlots: new Set() })
    expect(getCustomRequestCapabilities(base, profile, false, null)).toMatchObject({ mask: false, inputLimit: 0 })
    for (const submit of [{ ...editSubmit, method: 'GET' }, { ...editSubmit, contentType: 'json' }] as const) {
      expect(getCustomRequestCapabilities({ ...provider, submit }, profile, false, null)).toMatchObject({ mask: false, inputLimit: 0 })
    }
    for (const missing of [undefined, null]) expect(getCustomRequestCapabilities(missing, profile, true, null)).toBeUndefined()
  })

  it('结合显式模型族和尺寸模式解析像素、宽高比与分辨率', () => {
    const base = { ...provider, submit: { path: '/', body: { size: '$size.pixels' } } }
    expect(getCustomRequestCapabilities(base, profile, false, 'seedream')).toMatchObject({ pixelSize: true, aspectRatio: true, resolution: true })
    expect(getCustomRequestCapabilities(base, profile, false, null)).toMatchObject({ pixelSize: true, aspectRatio: false, resolution: false })
    expect(getCustomRequestCapabilities({ ...base, imageSize: { mode: 'pixels' } }, profile, false, 'seedream')).toMatchObject({ aspectRatio: false, resolution: false })
    const size = { ...provider, submit: { path: '/', body: { size: '$params.size' } } }
    expect(getCustomRequestCapabilities(size, profile, false, 'gemini')).toMatchObject({ aspectRatio: true, resolution: false })
    expect(getCustomRequestCapabilities({ ...size, imageSize: { mode: 'aspect-ratio', ratios: [], resolutions: [] } }, profile, false, null)?.aspectRatio).toBe(true)
    for (const resolution of ['$resolution.upper', '$resolution.lower', '$params.resolution']) {
      const submit = { path: '/', body: { params: ['$params.aspect_ratio', resolution, '$params.quality', '$params.watermark', '$mask.dataUrl'] } }
      expect(getCustomRequestCapabilities({ ...provider, submit }, profile, false, null)).toMatchObject({
        aspectRatio: true, resolution: true, quality: true, watermark: true, mask: true, pixelSize: false,
      })
    }
  })

  it('透明背景要求生成和编辑均映射背景，省略模型时接受任一支持的模型', () => {
    const submit = { path: '/', body: { background: '$params.background' } }
    const base = { ...provider, submit, editSubmit: provider.submit, modelOverrides: [{ models: ['example-*'], submit }] }
    expect(customProviderSupportsNativeTransparentBackground(base)).toBe(true)
    expect(customProviderSupportsNativeTransparentBackground(base, profile.model)).toBe(true)
    expect(customProviderSupportsNativeTransparentBackground(base, 'other')).toBe(false)
    expect(customProviderSupportsNativeTransparentBackground({ ...provider, editSubmit: submit })).toBe(false)
    expect(customProviderSupportsNativeTransparentBackground({ ...provider, submit, editSubmit: submit })).toBe(true)
  })
})
