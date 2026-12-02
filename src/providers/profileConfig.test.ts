import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiProfile } from '../types'
import { buildSettingsFromUrlParams } from '../lib/urlSettings'
import * as settings from '../store/settingsSchema'
import * as custom from './customProviderSchema'
import * as merge from './presetMerge'
import * as profiles from './profileConfig'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const manifest = {
  id: 'example',
  name: 'Example',
  modelList: { path: '/v1/models', listPath: 'data' },
  submit: { path: 'example/generate', query: { enabled: true }, body: { prompt: '$prompt' } },
  editSubmit: { path: '/v1/example/edit' },
  imageSize: { mode: 'aspect-ratio', ratios: ['1:1', '0:2'], resolutions: ['2k', '2K'] },
  modelOverrides: [{ models: ['alpha'], submit: { path: 'example/alpha', body: { background: '$params.background' } } }],
}
const config = {
  customProviders: [manifest],
  profiles: [
    { id: 'text', provider: 'openai', apiMode: 'responses', model: 'text', showInModelList: true },
    { id: 'image', provider: 'example', model: 'alpha， beta,alpha', selectedModel: 'beta', isDefault: true },
  ],
  activeProfileId: 'image',
  agentApiConfigMode: 'hybrid',
  agentTextProfileId: 'text',
  agentImageProfileId: 'image',
}

describe('服务商与设置规整', () => {
  it('公开入口提供服务商配置和默认设置', async () => {
    const api = await import('./index')
    expect(api.DEFAULT_SETTINGS.profiles[0]).toMatchObject({
      id: profiles.DEFAULT_OPENAI_PROFILE_ID, model: profiles.DEFAULT_IMAGES_MODEL, timeout: profiles.DEFAULT_API_TIMEOUT,
    })
    expect(api.createDefaultOpenAIProfile).toBe(profiles.createDefaultOpenAIProfile)
    expect(api.normalizeCustomProviderDefinition).toBe(custom.normalizeCustomProviderDefinition)
    expect(api.mergeImportedSettings).toBe(merge.mergeImportedSettings)
  })

  it.each([
    [null, undefined, []],
    [{ template: 'unknown', submit: {} }, undefined, []],
    [manifest, 'example', ['example', 'custom-example']],
    [{ name: 'Example', template: 'openai-compatible' }, 'custom-example-2', ['custom-example', 'custom-example-2']],
    [{ id: 'openai', name: 'Example', template: 'openai-compatible-async', submitQuery: [true, 2], pollIntervalSeconds: -2 }, 'custom-example-2', ['custom-example', 'custom-example-2']],
  ] as const)('保留 Manifest 和旧模板的校验、字段与 ID 分配', (input, id, both) => {
    const ids = new Set(['custom-example'])
    const provider = custom.normalizeCustomProviderDefinition(input, ids)
    expect(provider?.id).toBe(id)
    expect([...ids]).toEqual(id ? ['custom-example', id] : ['custom-example'])
    expect(custom.normalizeCustomProviderDefinitions([input, input]).map((item) => item.id)).toEqual(both)
    if (input === manifest) expect(provider).toMatchObject({
      imageSize: { mode: 'aspect-ratio', ratios: ['1:1'], resolutions: ['2K'] },
      modelOverrides: [{ models: ['alpha'], submit: { path: 'example/alpha' } }],
    })
  })

  const defaultId = profiles.DEFAULT_OPENAI_PROFILE_ID
  const defaultModel = profiles.DEFAULT_IMAGES_MODEL
  it.each([
    [null, defaultId, defaultModel, defaultId, defaultId, [[defaultModel]], null],
    [[], defaultId, defaultModel, defaultId, defaultId, [[defaultModel]], null],
    [{ apiMode: 'responses', model: ' a，b, a ', streamPartialImages: 9, agentMaxToolRounds: '70' }, defaultId, 'a', defaultId, defaultId, [['a', 'b']], null],
    [{ profiles: [null, { provider: 'unknown' }], retryMode: 'overwriteAll', zipDownloadRoutes: ['invalid'] }, defaultId, defaultModel, defaultId, defaultId, [[defaultModel], [defaultModel]], null],
    [{ ...config, agentTextProfileId: 'image', activeProfileId: 'missing', providerOrder: ['example', 'example', 'unknown'] }, 'text', 'text', 'text', 'image', [['text']], 'image'],
    [config, 'image', 'beta', 'text', 'image', [['alpha', 'beta'], ['text']], 'image'],
  ] as const)('保留旧设置、模型选择、默认标记和 Agent 配置回退', (input, active, model, text, image, groups, marked) => {
    expect(settings.normalizeSettings(input).activeProfileId).toBe(active)
    expect(settings.getActiveApiProfile(input)).toMatchObject({ id: active, model })
    expect(settings.getAgentTextApiProfile(input)?.id).toBe(text)
    expect(settings.getAgentImageApiProfile(input)?.id).toBe(image)
    expect(profiles.getApiProfileModelGroups(input).map((group) => group.models)).toEqual(groups)
    expect(settings.getDefaultApiProfileId(input)).toBe(marked)
  })

  it('按部署环境初始化默认配置', async () => {
    vi.stubEnv('VITE_DEFAULT_API_URL', 'https://example.com/v1?apiMode=responses&streamImages=false&timeout=42')
    vi.resetModules()
    const next = await import('../store/settingsSchema')
    expect(next.DEFAULT_SETTINGS.profiles[0]).toMatchObject({ apiMode: 'responses', streamImages: false, timeout: 42 })
  })

  it('跨服务商切换并恢复草稿，按模型解析实际请求配置', () => {
    const provider = custom.normalizeCustomProviderDefinitions([manifest])[0]
    let profile = profiles.createDefaultOpenAIProfile({ apiMode: 'responses', model: 'a, b', selectedModel: 'b' })
    for (const [id, model] of [
      ['google', profiles.NATIVE_IMAGE_PROVIDERS.google.model], ['bytedance', profiles.NATIVE_IMAGE_PROVIDERS.bytedance.model],
      ['xai', profiles.NATIVE_IMAGE_PROVIDERS.xai.model], ['fal', profiles.DEFAULT_FAL_MODEL_LIST],
      ['example', defaultModel], ['sb2api-async', defaultModel], ['openai', 'a, b'], ['example', defaultModel],
    ]) {
      profile = profiles.switchApiProfileProvider(profile, id, id === provider.id ? provider : undefined)
      expect(profile).toMatchObject({ provider: id, model, apiMode: id === 'openai' ? 'responses' : 'images' })
      expect(profiles.normalizeApiProfile(profile).provider).toBe(id === provider.id ? 'openai' : id)
      expect(profiles.validateApiProfile(profile)).toBe('缺少 API Key')
    }
    const saved = settings.normalizeSettings(config)
    for (const model of ['alpha', 'beta', 'missing']) {
      expect(profiles.getProfileById(saved, 'image', model)?.model).toBe(model === 'missing' ? 'beta' : model)
    }
    for (const item of saved.profiles) {
      expect(settings.createSettingsForApiProfile(saved, item)).toMatchObject({ activeProfileId: item.id, model: item.model, apiMode: item.apiMode })
    }
    expect(custom.SUB2API_PROVIDER).toStrictEqual(profiles.getCustomProviderDefinition(saved, 'sb2api-async'))
  })
})

describe('配置去重', () => {
  const saved = profiles.normalizeApiProfile(profiles.createDefaultOpenAIProfile({
    id: 'saved', apiKey: 'example', model: 'alpha, beta', apiMode: 'images',
    codexCli: false, streamImages: false, streamPartialImages: 0, transparentBackgroundMethod: 'api',
  }))
  const options: Partial<ApiProfile>[] = [
    {}, { codexCli: true }, { streamImages: true }, { streamPartialImages: 2 },
    { transparentBackgroundMethod: 'local' }, { showInModelList: true }, { timeout: 11 },
    { responseFormatB64Json: false }, { svgModel: 'example-svg' }, { svgReasoningEffort: 'high' },
    { reasoningEffort: 'high' }, { imageGenerationModel: 'example-image' }, { apiKey: 'other' },
  ]

  it.each(options)('与 URL 参数入口的实际去重结果一致 %j', (patch) => {
    const urlProfile = { ...saved, ...patch, model: 'alpha，beta, alpha' }
    const params = new URLSearchParams({ model: urlProfile.model, apiKey: saved.apiKey, streamPartialImages: String(saved.streamPartialImages) })
    for (const [key, value] of Object.entries(patch)) params.set(key, String(value))
    const result = buildSettingsFromUrlParams({ profiles: [saved] }, params)
    const matches = Object.keys(patch).length === 0
    expect(profiles.getApiProfileDedupKey(urlProfile) === profiles.getApiProfileDedupKey(saved)).toBe(matches)
    expect(result.activeProfileId === saved.id).toBe(matches)
  })

  it.each([...options, { apiKey: '' }, { model: 'alpha，beta' }])('保留导入时的连接匹配和空密钥回退 %j', (patch) => {
    const input = { ...saved, id: 'other', ...patch }
    const matches = Object.keys(patch).every((key) => ['codexCli', 'streamImages', 'streamPartialImages', 'transparentBackgroundMethod'].includes(key)) || patch.apiKey === ''
    expect(merge.findEquivalentApiProfile({ profiles: [saved] }, input)?.id).toBe(matches ? saved.id : undefined)
  })
})

describe('JSON 导入与部署合并', () => {
  it('解析带代码围栏的部署文件，并记录来源字段', () => {
    const json = '```json\n' + JSON.stringify({ ...config, agent: { apiConfigMode: 'hybrid', textProfileId: 'text' } }) + '\n```'
    for (const deploymentConfig of [false, true]) {
      const imported = merge.importCustomProviderSettingsFromJson(json, [], { deploymentConfig })
      expect(imported.profiles.map((profile) => profile.id)).toEqual(['text', 'image'])
      expect(imported.customProviders[0].id).toBe(manifest.id)
      expect(imported.presetProfileFields?.image).toEqual(deploymentConfig ? Object.keys(config.profiles[1]) : undefined)
      expect(imported.agent?.textProfileId).toBe(deploymentConfig ? 'text' : undefined)
    }
  })

  it.each([
    ['invalid', 'JSON 格式无效'],
    [JSON.stringify({ ...manifest, id: 'fal' }), '与内置服务商冲突'],
    [JSON.stringify({ customProviders: [manifest, manifest] }), '重复'],
    [JSON.stringify({ ...manifest, submit: { taskIdPath: 'id' } }), '缺少 poll'],
    [JSON.stringify({ profiles: [{ provider: 'missing' }] }), '引用了不存在的自定义服务商'],
    [JSON.stringify({ profiles: [{ provider: 'openai' }, { provider: 'fal' }] }), '必须且只能有一项'],
    [JSON.stringify({ profiles: [{ provider: 'openai', baseUrl: '[link](https://example.com)' }] }), '包含 Markdown 链接'],
  ])('保留导入失败的原因 %s', (json, message) => {
    expect(() => merge.importCustomProviderSettingsFromJson(json, [], { deploymentConfig: true })).toThrow(message)
  })

  it.each([false, true])('按内部 ID 合并，兼容旧版单配置 preserveInternalIds=%s', (preserveInternalIds) => {
    vi.spyOn(Date, 'now').mockReturnValue(12345)
    vi.spyOn(Math, 'random').mockReturnValue(0.25)
    for (const [input, ids, names] of [
      [{ baseUrl: 'https://example.com', model: 'example' }, ['text', 'image', preserveInternalIds ? 'default-openai' : 'openai-imported-9ix-9'], ['Example']],
      [{ profiles: [config.profiles[0], { id: 'new', provider: 'fal' }] }, ['text', 'image', 'new'], ['Example']],
      [{ customProviders: [{ ...manifest, name: 'Updated' }], profiles: config.profiles }, ['text', 'image'], ['Updated']],
    ] as const) {
      const result = merge.mergeImportedSettings(config, input, { preserveInternalIds })
      expect(result.profiles.map((profile) => profile.id)).toEqual(ids)
      expect(result.customProviders.map((provider) => provider.name)).toEqual(names)
    }
  })

  it.each([false, true])('三向合并保留用户密钥、已用配置及部署快照 lockPresetParams=%s', (lockPresetParams) => {
    const previous = merge.mergePresetImportedSettings(settings.DEFAULT_SETTINGS, config)
    const current = {
      ...previous.settings,
      profiles: previous.settings.profiles.map((profile) => ({ ...profile, name: 'Local', apiKey: 'example-key', timeout: 40 })),
    }
    const next = {
      customProviders: [{ ...manifest, name: 'Updated' }],
      profiles: [{ id: 'image', provider: 'example', name: 'Published' }, { id: 'new', provider: 'fal', isDefault: true }],
    }
    const opts = { lockPresetParams, previousPresetConfig: previous.presetConfig, usedPresetProfileIds: ['text'], dismissedPresetProfileIds: ['new'] }
    const result = merge.mergePresetImportedSettings(current, next, opts)
    expect(result.settings.profiles.map((profile) => [profile.id, profile.name, profile.timeout])).toEqual([
      ['text', 'Local', 40], ['image', 'Published', lockPresetParams ? profiles.DEFAULT_API_TIMEOUT : 40],
    ])
    expect(result.presetConfig.profiles.map((profile) => profile.id)).toEqual(['image', 'new', 'text'])
    expect(result.settings.profiles.find((profile) => profile.id === 'image')?.apiKey).toBe('example-key')
  })
})

it('配置模块可在上层模块不可用时独立加载', async () => {
  const layers = ['./customProviderSchema', './profileConfig', '../store/settingsSchema', './presetMerge']
  const blocked = [...layers, './index', './registry']
  try {
    for (const id of blocked) vi.doMock(id, () => { throw new Error(id) })
    for (const id of layers) {
      vi.resetModules()
      vi.doUnmock(id)
      await import(id)
    }
  } finally {
    for (const id of blocked) vi.doUnmock(id)
    vi.resetModules()
  }
})
