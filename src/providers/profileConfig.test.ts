import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiProfile } from '../types'
import { buildSettingsFromUrlParams } from '../lib/urlSettings'
import { getAgentTextModelUnsupportedReason, getHybridPreferredImageModel, hasSupportedAgentTextModel } from '../lib/modelSupportHelpers'
import * as settings from '../store/settingsSchema'
import * as custom from './customProviderSchema'
import * as merge from './presetMerge'
import * as profiles from './profileConfig'
import { getProfileOptions } from './providerOptions'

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
    [{ name: 'Example', template: 'openai-compatible-async', submitQuery: [true, 2], pollIntervalSeconds: -2 }, 'custom-example-2', ['custom-example', 'custom-example-2']],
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
    [{ profiles: [null, { provider: 'unknown' }], retryMode: 'overwriteAll', zipDownloadRoutes: ['invalid'] }, defaultId, defaultModel, defaultId, defaultId, [[defaultModel]], null],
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

  it.each(['openai', 'new-api'])('按部署环境初始化 %s 默认配置', async (provider) => {
    vi.stubEnv('VITE_DEFAULT_API_URL', `https://example.com/v1?provider=${provider}&apiMode=responses&streamImages=false&timeout=42`)
    vi.resetModules()
    const next = await import('../store/settingsSchema')
    expect(next.DEFAULT_SETTINGS.profiles[0]).toMatchObject({ provider, baseUrl: provider === 'new-api' ? 'https://example.com' : 'https://example.com/v1', apiMode: 'responses', streamImages: false, timeout: 42 })
  })

  it('does not treat a deployment profile explicitly named 默认 as the stock profile', async () => {
    vi.stubEnv('VITE_DEFAULT_API_URL', 'https://example.com/v1?profileName=%E9%BB%98%E8%AE%A4')
    vi.resetModules()
    const config = await import('./profileConfig')
    const profile = config.normalizeApiProfile(config.createDefaultDeploymentProfile())
    expect(profile.name).toBe('默认')
    expect(config.isDefaultOpenAIProfile(profile)).toBe(true)
    expect(config.getApiProfileNameKey(profile)).toBeUndefined()
  })

  it('旧排序中补入 New API，保留用户已有的排序和自定义配置', () => {
    const order = ['fal', 'sb2api-async', 'xai', 'openai', 'google', 'bytedance']
    expect(settings.normalizeSettings({ providerOrder: order }).providerOrder).toEqual([...order, 'new-api'])
    const sorted = ['new-api', ...order]
    expect(settings.normalizeSettings({ providerOrder: sorted }).providerOrder).toEqual(sorted)
  })

  it.each(['gemini-example-image', 'grok-imagine-image', 'seedream-5.5', 'openai/gpt-image-2.6'])('独立 Agent 配置在画廊选中 %s 时保留文本模型', (selectedModel) => {
    const item = { id: 'mixed', provider: 'new-api', model: `${selectedModel}, text-first, text-second`, apiMode: 'responses', streamImages: true }
    const config = settings.normalizeSettings({ profiles: [{ ...item, id: 'other' }, { ...item, selectedModel }],
      activeProfileId: 'mixed', agentApiConfigMode: 'native', agentTextProfileId: 'mixed' })
    expect(config.agentTextProfileId).toBe('mixed')
    expect(settings.getActiveApiProfile(config).model).toBe(selectedModel)
    expect(settings.getAgentTextApiProfile(config)).toMatchObject({ id: 'mixed', model: 'text-first', apiMode: 'responses', streamImages: true })
    expect(settings.getAgentImageApiProfile(config)?.model).toBe('text-first')
    const selected = settings.normalizeSettings({ ...config, profiles: [{ ...item, selectedModel: 'text-second' }] })
    expect(settings.getAgentTextApiProfile(selected)?.model).toBe('text-second')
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
      expect(profiles.normalizeApiProfile(profile).provider).toBe(id)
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

it.each([...profiles.BUILT_IN_PROVIDER_IDS])('拒绝使用内置 ID %s 的单个 Manifest、配置包和部署配置', (id) => {
  const provider = { ...manifest, id: ` ${id} ` }
  const wrapped = { customProviders: [provider], profiles: [{ provider: id }] }
  for (const payload of [provider, wrapped]) {
    for (const deploymentConfig of [false, true]) {
      expect(() => merge.importCustomProviderSettingsFromJson(JSON.stringify(payload), [], { deploymentConfig }))
        .toThrow(`id「${id}」与内置服务商冲突，请修改`)
    }
  }
  expect(() => merge.mergePresetImportedSettings(config, wrapped)).toThrow('与内置服务商冲突')
})

it('New API 根地址和版本地址在 JSON 与查询参数导入时复用同一配置', () => {
  const root = 'https://newapi.example.com/'
  const params = new URLSearchParams({ provider: 'new-api', apiUrl: root, model: 'text-example' })
  const saved = settings.normalizeSettings(buildSettingsFromUrlParams(settings.DEFAULT_SETTINGS, params))
  const profile = saved.profiles.find((item) => item.id === saved.activeProfileId)!
  const local = settings.normalizeSettings({ profiles: [{ ...profile, baseUrl: root }] })
  params.set('apiUrl', root + 'v1')
  const query = buildSettingsFromUrlParams(local, params)
  const json = buildSettingsFromUrlParams(local, new URLSearchParams({ settings: JSON.stringify({ profiles: [{ ...profile, id: undefined }] }) }))
  for (const result of [query, json]) {
    expect(result.profiles).toHaveLength(1)
    expect(result.activeProfileId).toBe(profile.id)
  }
  expect(merge.findEquivalentApiProfile(local, { ...profile, id: 'import' })?.id).toBe(profile.id)
})

it.each([
  ['openai', 'v1'], ['google', 'v1beta'], ['xai', 'v1'], ['bytedance', 'v3'],
  ['new-api', ''], ['sb2api-async', 'v1'], ['fal', ''],
])('部署默认配置采用 %s 的地址、模型和能力', async (provider, version) => {
  const params = new URLSearchParams({
    provider, apiUrl: 'https://example.test/relay', apiKey: 'deployment-key',
    apiMode: 'responses', streamImages: 'true', codexCli: 'true', profileName: '部署配置',
  })
  vi.stubEnv('VITE_DEFAULT_API_URL', `https://app.example.test/?${params}`)
  vi.resetModules()
  const config = await import('./profileConfig')
  const responses = provider === 'openai' || provider === 'new-api'
  const native = provider === 'google' || provider === 'bytedance' || provider === 'xai' ? config.NATIVE_IMAGE_PROVIDERS[provider] : undefined
  const model = native?.model ?? (provider === 'fal' ? config.DEFAULT_FAL_MODEL_LIST : config.getDefaultModelForMode(responses ? 'responses' : 'images'))
  expect(config.createDefaultDeploymentProfile()).toMatchObject({
    provider, id: config.DEFAULT_OPENAI_PROFILE_ID, name: '部署配置', apiKey: 'deployment-key',
    baseUrl: 'https://example.test/relay' + (version ? '/' + version : ''), model,
    apiMode: responses ? 'responses' : 'images', streamImages: responses || provider === 'google', codexCli: responses || provider === 'sb2api-async',
  })
  if (provider !== 'openai') expect(config.createDefaultOpenAIProfile().apiKey).toBe('')
})

it('本地升级同时迁移多个保留 ID，并保留服务商顺序、草稿、密钥和协议', () => {
  const ids = [...profiles.BUILT_IN_PROVIDER_IDS]
  const raw = {
    customProviders: [...ids, 'custom-openai'].map((id) => ({ id, submit: { path: `legacy/${id}` } })),
    profiles: ids.map((id) => ({ id, provider: id, apiKey: id, providerDrafts: { [id]: { model: 'example' } } })),
    providerOrder: ids,
  }
  const saved = settings.normalizeSettings(raw)
  for (const p of saved.profiles) {
    expect(p.provider).toBe(p.id === 'openai' ? 'custom-openai-2' : `custom-${p.id}`)
    expect(p.apiKey).toBe(p.id)
    expect(p.providerDrafts?.[p.provider]?.model).toBe('example')
    expect(profiles.getCustomProviderDefinition(saved, p.provider)?.submit.path).toBe(`legacy/${p.id}`)
  }
  expect(saved.providerOrder?.slice(0, ids.length)).toEqual(saved.profiles.map((p) => p.provider))
  expect(settings.normalizeSettings(saved)).toEqual(saved)
})

it('分享链接中的保留 ID 在合并配置前报错', () => {
  const raw = { customProviders: [{ id: 'fal', submit: {} }], profiles: [{ provider: 'fal', apiKey: 'example' }] }
  expect(() => buildSettingsFromUrlParams(settings.DEFAULT_SETTINGS, new URLSearchParams({ settings: JSON.stringify(raw) })))
    .toThrow('id「fal」与内置服务商冲突')
})

it('恢复缺少或重复 ID 的本地配置时保留显式 ID 和引用', () => {
  const id = profiles.DEFAULT_OPENAI_PROFILE_ID
  const saved = settings.normalizeSettings({ profiles: [
    { provider: 'openai' }, { id, provider: 'fal' }, { id, provider: 'google' },
  ], activeProfileId: id })
  expect(new Set(saved.profiles.map((p) => p.id)).size).toBe(3)
  expect(settings.getActiveApiProfile(saved).provider).toBe('fal')
  expect(settings.normalizeSettings(saved)).toEqual(saved)
})

it.each([
  ['new-api', false, false], ['new-api', false, true], ['new-api', true, true], ['openai', true, true],
] as const)('首次下发 %s 迁移本地配置和 Agent 引用，仅预置 %s，参数锁定 %s', async (provider, only, locked) => {
  vi.resetModules()
  vi.stubEnv('VITE_DEFAULT_API_URL', `https://preset.example.test/v1?provider=${provider}`)
  vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', String(only))
  vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', String(locked))
  const api = await import('./index')
  const policy = await import('../lib/presetConfig')
  const local = api.createDefaultOpenAIProfile({ apiKey: 'local-key', apiMode: 'responses', name: '本机', baseUrl: 'https://local.example.test' })
  const preset = { ...api.createDefaultDeploymentProfile(), isDefault: true }
  const deployment = { profiles: [preset], customProviders: [] }
  policy.setPresetConfig(deployment)
  const current = api.normalizeSettings({ profiles: [local], activeProfileId: local.id, agentApiConfigMode: 'hybrid' })
  const merged = api.mergePresetImportedSettings(current, deployment, { lockPresetParams: locked })
  const next = api.normalizeSettings(policy.enforcePresetConfigPolicy(merged.settings))
  const migrated = next.profiles.find((p) => p.id === merged.migratedProfileIds.get(local.id))!
  expect(migrated).toEqual({ ...current.profiles[0], id: expect.any(String) })
  expect(migrated.id).not.toBe(local.id)
  expect(next.profiles).toHaveLength(2)
  expect(merged.presetConfig.profiles).toEqual([expect.objectContaining({ id: local.id, provider, apiKey: '' })])
  expect(next.profiles.find((p) => p.id === local.id)).toMatchObject({ ...preset, apiKey: '' })
  expect(next.activeProfileId).toBe(only ? preset.id : migrated.id)
  expect(next.agentImageProfileId).toBe(only ? preset.id : migrated.id)
  expect(next.agentTextProfileId).toBe(only ? null : migrated.id)
  expect(policy.isPresetProfileLocked(preset.id)).toBe(locked)
  expect(api.mergePresetImportedSettings(next, deployment, { previousPresetConfig: merged.presetConfig }).settings.profiles).toEqual(next.profiles)
})

it('已有预置快照时迁走新 ID 对应的本地配置并保留其 Key', () => {
  const id = profiles.DEFAULT_OPENAI_PROFILE_ID
  const local = { profiles: [{ id, provider: 'openai', apiKey: 'local-key' }] }
  const deployment = { profiles: [{ id, provider: 'google' }] }
  const first = merge.mergePresetImportedSettings(local, deployment, { previousPresetConfig: { profiles: [], customProviders: [] } })
  expect(first.settings.profiles).toMatchObject([
    { id: first.migratedProfileIds.get(id), provider: 'openai', apiKey: 'local-key' },
    { id, provider: 'google', apiKey: '' },
  ])
})

it.each([false, true])('已发布的 default-openai 切换到 new-api 时保留本地 Key，锁定 %s', (lockPresetParams) => {
  const id = profiles.DEFAULT_OPENAI_PROFILE_ID
  const previous = merge.mergePresetImportedSettings(settings.DEFAULT_SETTINGS, { profiles: [{ id, provider: 'openai' }] })
  const local = { profiles: [{ ...previous.settings.profiles[0], apiKey: 'local-key' }] }
  const preset = { id, provider: 'new-api', model: 'new-model', apiKey: 'deployed-key' }
  const next = merge.mergePresetImportedSettings(local, { profiles: [preset] }, {
    previousPresetConfig: previous.presetConfig, lockPresetParams,
  })
  expect(next.settings.profiles).toMatchObject([{ ...preset, apiKey: 'local-key' }])
  expect(next.presetConfig.profiles).toMatchObject([preset])
})

it('预置保留用户改过说明的初始配置', () => {
  const current = { profiles: [profiles.createDefaultOpenAIProfile({ description: '本机配置说明' })] }
  expect(merge.mergePresetImportedSettings(current, { profiles: [{ provider: 'fal' }] }).settings.profiles[0])
    .toMatchObject({ description: '本机配置说明', provider: 'openai' })
})

it('损坏的旧 Manifest 保留配置和密钥，阻止其回退到内置服务商', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const saved = settings.normalizeSettings({
    customProviders: [{ id: 'openai', submit: {}, capabilityRules: '无效' }],
    profiles: [{ provider: 'openai', apiKey: 'local-key' }],
  })
  expect(saved.customProviders).toEqual([])
  expect(saved.profiles[0]).toMatchObject({ provider: 'custom-openai', apiKey: 'local-key' })
  const { getProviderAdapter } = await import('./registry')
  expect(() => getProviderAdapter(saved, saved.profiles[0].provider)).toThrow('找不到服务商')
})

it('新预置与本地配置使用相同 ID 时保护已有地址、Key 和 Manifest', () => {
  const local = settings.normalizeSettings({ customProviders: [manifest], profiles: [
    { id: 'local', provider: 'openai', baseUrl: 'https://local.example.test', apiKey: 'example' },
  ] })
  const migrated = merge.mergePresetImportedSettings(local, { profiles: [
    { id: 'local', provider: 'openai', baseUrl: 'https://other.example.test' },
  ] })
  expect(migrated.settings.profiles).toMatchObject([
    { id: migrated.migratedProfileIds.get('local'), baseUrl: 'https://local.example.test', apiKey: 'example' },
    { id: 'local', baseUrl: 'https://other.example.test', apiKey: '' },
  ])
  expect(() => merge.mergePresetImportedSettings(local, { customProviders: [{ ...manifest, submit: { path: 'other' } }] }, {
    previousPresetConfig: { profiles: [], customProviders: [] }, lockPresetParams: true,
  })).toThrow('已被本地服务商使用')
})

it.each([true, false])('首次部署同服务商时按实际端点决定是否迁走 default-openai，锁定 %s', (lockPresetParams) => {
  const baseUrl = 'https://api.example.test/custom'
  const id = profiles.DEFAULT_OPENAI_PROFILE_ID
  for (const apiKey of ['saved', '']) {
    const current = settings.normalizeSettings({ profiles: [{ id, provider: 'openai', baseUrl, apiKey, name: '本机配置' }] })
    const deployment = { profiles: [{ id, provider: 'openai', baseUrl: baseUrl + '/', name: '部署配置', isDefault: true }] }
    const result = merge.mergePresetImportedSettings(current, deployment, { lockPresetParams })
    const moved = result.migratedProfileIds.get(id)
    expect(moved).toBeTruthy()
    expect(result.settings.profiles).toEqual([
      { ...current.profiles[0], id: moved },
      result.presetConfig.profiles[0],
    ])
    expect(result.settings.profiles[1]).toMatchObject({ id, name: '部署配置', baseUrl: baseUrl + '/', apiKey: '', isDefault: true })
    const equivalent = merge.mergePresetImportedSettings(current, { profiles: [{ ...deployment.profiles[0], baseUrl: baseUrl + '/v1/' }] }, { lockPresetParams })
    expect(equivalent.migratedProfileIds.size).toBe(0)
    expect(equivalent.settings.profiles).toMatchObject([{ id, apiKey }])
  }
})

it.each([true, false])('首次部署代理与直连冲突时迁走本地配置，锁定 %s', (lockPresetParams) => {
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
  for (const apiProxy of [false, true]) {
    const profile = { id: 'target', provider: 'openai', baseUrl: 'https://example.test/v1', apiProxy }
    const local = { profiles: [{ ...profile, apiKey: 'saved' }] }
    const preset = { profiles: [{ ...profile, apiProxy: !apiProxy }] }
    const result = merge.mergePresetImportedSettings(local, preset, { lockPresetParams })
    expect(result.settings.profiles).toMatchObject([
      { id: result.migratedProfileIds.get(profile.id), apiProxy, apiKey: 'saved' },
      { id: profile.id, apiProxy: !apiProxy, apiKey: '' },
    ])
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
    const lockedProxy = merge.mergePresetImportedSettings(local, preset, { lockPresetParams })
    expect(lockedProxy.settings.profiles).toMatchObject([{ id: profile.id, apiKey: 'saved' }])
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'false')
  }
})

it.each([false, true])('首次部署同代理预置时忽略闲置地址并保留本地 Key，锁定 %s', (lockPresetParams) => {
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
  const profile = { id: 'target', provider: 'openai', apiProxy: true }
  const local = { profiles: [{ ...profile, baseUrl: 'https://local.example.test/v1', apiKey: 'saved' }] }
  const baseUrl = 'https://preset.example.test/v1'
  const result = merge.mergePresetImportedSettings(local, { profiles: [{ ...profile, baseUrl }] }, { lockPresetParams })
  expect(result.migratedProfileIds.size).toBe(0)
  expect(result.settings.profiles).toMatchObject([{ ...profile, baseUrl, apiKey: 'saved' }])
})

describe('Agent 混合模式与 Gemini 文本/图像自动选择', () => {
  it('按模式判断 Agent 文本配置可用性，并自动选择受支持的文本或图像模型', () => {
    const googleMixed = profiles.normalizeApiProfile({
      id: 'google-mixed',
      provider: 'google',
      apiKey: 'AIza-key',
      model: 'gemini-4-hydrogen, gemini-nano-banana-3',
      selectedModel: 'gemini-4-hydrogen',
    })
    const googleImageOnly = profiles.normalizeApiProfile({
      id: 'google-img',
      provider: 'google',
      apiKey: 'AIza-key',
      model: 'gemini-nano-banana-3',
    })
    const newApiGemini = profiles.normalizeApiProfile({
      id: 'newapi-gemini',
      provider: 'new-api',
      baseUrl: 'https://example.test',
      apiKey: 'sk-key',
      apiMode: 'images',
      model: 'gemini-4-hydrogen, gemini-nano-banana-3',
      selectedModel: 'gemini-nano-banana-3',
    })
    const newApiMixedResponses = profiles.normalizeApiProfile({
      id: 'newapi-resp',
      provider: 'new-api',
      baseUrl: 'https://example.test',
      apiKey: 'sk-key',
      apiMode: 'responses',
      model: 'gemini-4-hydrogen, gpt-6.2-sol, gemini-nano-banana-3',
      selectedModel: 'gemini-4-hydrogen',
    })

    expect(profiles.isAgentTextApiProfile(googleMixed, 'hybrid')).toBe(true)
    expect(profiles.isAgentTextApiProfile(googleMixed, 'native')).toBe(false)
    expect(profiles.isAgentTextApiProfile(googleImageOnly, 'hybrid')).toBe(false)
    expect(profiles.isAgentTextApiProfile(newApiGemini, 'hybrid')).toBe(true)
    expect(profiles.isAgentTextApiProfile(newApiGemini, 'native')).toBe(false)
    expect([googleMixed, newApiMixedResponses].filter(profiles.isAgentTextApiProfile).map((p) => p.id)).toEqual(['newapi-resp'])

    const hybridGoogle = settings.normalizeSettings({
      profiles: [googleMixed],
      activeProfileId: googleMixed.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: googleMixed.id,
      agentImageProfileId: googleMixed.id,
    })
    expect(hybridGoogle.agentTextProfileId).toBe(googleMixed.id)
    expect(settings.getAgentTextApiProfile(hybridGoogle)?.model).toBe('gemini-4-hydrogen')
    expect(settings.getAgentImageApiProfile(hybridGoogle)?.model).toBe('gemini-nano-banana-3')

    const hybridNewApi = settings.normalizeSettings({
      profiles: [newApiGemini],
      activeProfileId: newApiGemini.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: newApiGemini.id,
      agentImageProfileId: newApiGemini.id,
    })
    expect(settings.getAgentTextApiProfile(hybridNewApi)?.model).toBe('gemini-4-hydrogen')
    expect(settings.getAgentImageApiProfile(hybridNewApi)?.model).toBe('gemini-nano-banana-3')

    const nativeNewApi = settings.normalizeSettings({
      profiles: [newApiMixedResponses],
      activeProfileId: newApiMixedResponses.id,
      agentApiConfigMode: 'native',
      agentTextProfileId: newApiMixedResponses.id,
    })
    expect(settings.getAgentTextApiProfile(nativeNewApi)?.model).toBe('gpt-6.2-sol')
    expect(settings.getAgentImageApiProfile(nativeNewApi)?.model).toBe('gpt-6.2-sol')

    // off 模式下保留用户显式选中的模型，不静默替换，由校验逻辑给出明确提示
    const offLegacy = settings.normalizeSettings({
      profiles: [{ ...newApiMixedResponses, model: 'gpt-4o, gpt-6.2-sol, gemini-nano-banana-3', selectedModel: 'gpt-4o' }],
      activeProfileId: newApiMixedResponses.id,
      agentApiConfigMode: 'off',
    })
    expect(settings.getAgentTextApiProfile(offLegacy)?.model).toBe('gpt-4o')
    const offImage = settings.normalizeSettings({
      profiles: [{ ...newApiMixedResponses, model: 'gpt-6.2-sol, gemini-nano-banana-3', selectedModel: 'gemini-nano-banana-3' }],
      activeProfileId: newApiMixedResponses.id,
      agentApiConfigMode: 'off',
    })
    expect(settings.getAgentTextApiProfile(offImage)?.model).toBe('gemini-nano-banana-3')
  })

  it('混合模式不会将 fal、自定义服务商或 Images 模式的第三方图像模型误判为文本模型并替换', () => {
    const text = profiles.createDefaultOpenAIProfile({ id: 'text', apiMode: 'responses', apiKey: 'sk-key', model: 'gpt-6.2-sol' })
    const fal = profiles.createDefaultFalProfile({
      id: 'fal-third-party',
      apiKey: 'fal-key',
      model: 'fal-ai/flux-pro/v1.1, google/nano-banana-3',
      selectedModel: 'fal-ai/flux-pro/v1.1',
    })
    const custom = profiles.createDefaultOpenAIProfile({
      id: 'custom-third-party',
      provider: manifest.id,
      apiKey: 'custom-key',
      model: 'flux-pro, gemini-nano-banana-3',
      selectedModel: 'flux-pro',
    })
    const openaiImages = profiles.createDefaultOpenAIProfile({
      id: 'openai-third-party',
      apiMode: 'images',
      apiKey: 'sk-key',
      model: 'midjourney-v7, gpt-image-2.6-sunburst',
      selectedModel: 'midjourney-v7',
    })

    for (const imageProfile of [fal, custom, openaiImages]) {
      const hybrid = settings.normalizeSettings({
        customProviders: [manifest],
        profiles: [text, imageProfile],
        activeProfileId: text.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: text.id,
        agentImageProfileId: imageProfile.id,
      })
      expect(settings.getAgentImageApiProfile(hybrid)?.model).toBe(imageProfile.selectedModel)
    }
  })

  it('resolveApiProfileModel 为原生 Gemini 保留流式，并为 Nano Banana 3 保留原生透明背景设置', () => {
    const googleNb3 = profiles.normalizeApiProfile({
      provider: 'google',
      model: 'gemini-nano-banana-3, gemini-3.1-flash-image',
      selectedModel: 'gemini-nano-banana-3',
      transparentBackgroundMethod: 'api',
    })
    expect(googleNb3.streamImages).toBe(true)
    expect(profiles.resolveApiProfileModel(googleNb3, 'gemini-nano-banana-3')).toMatchObject({
      streamImages: true,
      transparentBackgroundMethod: 'api',
    })
    expect(profiles.resolveApiProfileModel(googleNb3, 'gemini-3.1-flash-image')).toMatchObject({
      streamImages: true,
      transparentBackgroundMethod: 'local',
    })
  })

  it('validateApiProfile 放行覆盖 imageSize 的自定义服务商，switchApiProfileProvider 保留 Google reasoningEffort 草稿且去重忽略 Google streamPartialImages', () => {
    const customWithSize = { id: 'custom-sized', name: 'Sized', imageSize: { mode: 'pixels' as const }, submit: { path: 'generate' } }
    const customWithoutSize = { id: 'custom-builtin', name: 'Builtin', submit: { path: 'generate' } }
    const profileWithSize = profiles.createDefaultOpenAIProfile({ provider: 'custom-sized', apiKey: 'k', model: 'gpt-image-1' })
    const profileWithoutSize = profiles.createDefaultOpenAIProfile({ provider: 'custom-builtin', apiKey: 'k', model: 'gpt-image-1' })
    expect(profiles.validateApiProfile(profileWithSize, customWithSize)).toBeNull()
    expect(profiles.validateApiProfile(profileWithoutSize, customWithoutSize)).toBe('仅支持 GPT Image 2 及以上图像模型')

    const openaiProfile = profiles.createDefaultOpenAIProfile({ apiMode: 'responses', reasoningEffort: 'xhigh', streamPartialImages: 3 })
    const toGoogle = profiles.switchApiProfileProvider(openaiProfile, 'google')
    expect(toGoogle.reasoningEffort).toBeUndefined()
    expect(toGoogle.streamPartialImages).toBe(1)

    const googleWithHigh = { ...toGoogle, reasoningEffort: 'high' as const }
    const backToOpenAI = profiles.switchApiProfileProvider(googleWithHigh, 'openai')
    expect(backToOpenAI.reasoningEffort).toBe('xhigh')
    const backToGoogle = profiles.switchApiProfileProvider(backToOpenAI, 'google')
    expect(backToGoogle.reasoningEffort).toBe('high')

    // OpenAI 草稿为默认（undefined）时，往返 Google 后仍恢复为 undefined；首次从 Google 切 OpenAI 也不泄漏 reasoningEffort
    const openaiDefault = profiles.createDefaultOpenAIProfile({ apiMode: 'responses', reasoningEffort: undefined })
    const googleEdited = { ...profiles.switchApiProfileProvider(openaiDefault, 'google'), reasoningEffort: 'high' as const }
    expect(profiles.switchApiProfileProvider(googleEdited, 'openai').reasoningEffort).toBeUndefined()
    const freshGoogle = profiles.createDefaultOpenAIProfile({ provider: 'google', reasoningEffort: 'high' })
    expect(profiles.switchApiProfileProvider(freshGoogle, 'openai').reasoningEffort).toBeUndefined()

    expect(profiles.getApiProfileDedupKey({ ...googleWithHigh, streamPartialImages: 3 })).toBe(
      profiles.getApiProfileDedupKey({ ...googleWithHigh, streamPartialImages: 0 }),
    )

    // sb2api-async 对 Nano Banana 3 与内置服务商保持一致，回退本地透明背景
    const sb2Nb3 = profiles.createDefaultOpenAIProfile({
      provider: 'sb2api-async',
      apiKey: 'k',
      model: 'gemini-nano-banana-3',
      transparentBackgroundMethod: 'api',
    })
    const sb2CustomProvider = profiles.getCustomProviderDefinition({ customProviders: [] }, 'sb2api-async')
    expect(profiles.resolveApiProfileModel(sb2Nb3, undefined, sb2CustomProvider).transparentBackgroundMethod).toBe('local')

    // 多模型 Responses 配置选中 GPT Image 模型时自动按 images 模式校验，不误拦残留的 imageGenerationModel
    const multiResp = profiles.createDefaultOpenAIProfile({
      apiMode: 'responses',
      apiKey: 'k',
      model: 'gpt-6.2-sol, gpt-image-2.6-sunburst',
      selectedModel: 'gpt-image-2.6-sunburst',
      imageGenerationModel: 'gpt-image-1',
    })
    expect(profiles.validateApiProfile(multiResp)).toBeNull()
  })

  it('providerOptions 准确声明推理强度、流式部分图和 SVG 能力，并驱动 URL 去重', () => {
    expect(getProfileOptions('openai')).toMatchObject({ reasoningEffort: true, streamPartialImages: true, supportsSvgModel: true, supportsSvgOptions: true })
    expect(getProfileOptions('new-api')).toMatchObject({ reasoningEffort: true, streamPartialImages: true, supportsSvgModel: true, supportsSvgOptions: true })
    expect(getProfileOptions('google')).toMatchObject({ reasoningEffort: true, streamPartialImages: false, supportsSvgModel: false, supportsSvgOptions: false })
    expect(getProfileOptions('xai')).toMatchObject({ reasoningEffort: false, streamPartialImages: false, supportsSvgModel: false, supportsSvgOptions: false })
    expect(getProfileOptions('bytedance')).toMatchObject({ reasoningEffort: false, streamPartialImages: false, supportsSvgModel: false, supportsSvgOptions: false })
    expect(getProfileOptions('fal')).toMatchObject({ reasoningEffort: false, streamPartialImages: false, supportsSvgModel: true, supportsSvgOptions: false })
    expect(getProfileOptions('sb2api-async')).toMatchObject({ reasoningEffort: false, streamPartialImages: false, supportsSvgModel: true, supportsSvgOptions: true })
    expect(getProfileOptions('custom-example')).toMatchObject({ reasoningEffort: false, streamPartialImages: false, supportsSvgModel: true, supportsSvgOptions: true })

    for (const provider of ['google', 'xai', 'bytedance'] as const) {
      const clean = profiles.normalizeApiProfile({ provider, apiKey: 'k' })
      const withLeftoverSvg = { ...clean, svgModel: 'gpt-6.2-sol', svgReasoningEffort: 'high' as const, streamPartialImages: 3 }
      expect(profiles.getApiProfileDedupKey(withLeftoverSvg)).toBe(profiles.getApiProfileDedupKey(clean))
    }

    const falBase = profiles.normalizeApiProfile({ provider: 'fal', apiKey: 'k' })
    expect(profiles.getApiProfileDedupKey({ ...falBase, svgModel: 'gpt-6.2-sol' })).not.toBe(profiles.getApiProfileDedupKey(falBase))
    expect(profiles.getApiProfileDedupKey({ ...falBase, svgReasoningEffort: 'high', reasoningEffort: 'high' })).toBe(profiles.getApiProfileDedupKey(falBase))
  })

  it('统一 Agent 文本模型准入与混合模式专用图像模型选择', () => {
    const newApiImages = profiles.normalizeApiProfile({
      provider: 'new-api',
      apiMode: 'images',
      baseUrl: 'https://example.test',
      model: 'gpt-6.2-sol, gemini-4-hydrogen, gemini-nano-banana-3',
    })
    expect(getAgentTextModelUnsupportedReason(newApiImages, 'gemini-4-hydrogen', 'hybrid')).toBeNull()
    expect(getAgentTextModelUnsupportedReason(newApiImages, 'gpt-6.2-sol', 'hybrid')).toContain('仅支持 Gemini 文本模型')
    expect(getAgentTextModelUnsupportedReason(newApiImages, 'gemini-nano-banana-3', 'hybrid')).toContain('图像模型')
    expect(getAgentTextModelUnsupportedReason(newApiImages, 'gemini-4-hydrogen', 'native')).toContain('支持 Responses API')
    expect(hasSupportedAgentTextModel(newApiImages, 'hybrid')).toBe(true)
    expect(hasSupportedAgentTextModel(newApiImages, 'native')).toBe(false)
    expect(getHybridPreferredImageModel(newApiImages)).toBe('gemini-nano-banana-3')

    const openaiResp = profiles.normalizeApiProfile({
      provider: 'openai',
      apiMode: 'responses',
      model: 'gemini-3-pro, gpt-6.2-sol',
    })
    expect(getAgentTextModelUnsupportedReason(openaiResp, 'gemini-3-pro', 'native')).toContain('原生 Agent 模式仅支持 Responses API 文本模型')
    expect(getAgentTextModelUnsupportedReason(openaiResp, 'gemini-3-pro', 'hybrid')).toBeNull()
    expect(getAgentTextModelUnsupportedReason(openaiResp, 'gpt-4o', 'native')).toContain('不支持过旧的文本模型')
    expect(getHybridPreferredImageModel(openaiResp)).toBeUndefined()
  })
})
