import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUILT_IN_PROVIDER_IDS, createDefaultOpenAIProfile, DEFAULT_FAL_BASE_URL, normalizeApiProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { importCustomProviderSettingsFromJson } from '../providers/presetMerge'
import { setLanguage } from './i18n'
import { createProfileImportUrl } from './profileImportUrl'
import { buildSettingsFromUrlParams } from './urlSettings'
import { parseDefaultApiUrl } from './defaultApiUrl'
import { describeImportLink, parseImportLink } from './importLink'

const SHARE_OPTIONS = { includeApiKey: true, useNewApiAddress: false, useNewApiKey: false, useNewApiModel: false }

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('New API 配置导入', () => {
  it('通过聊天系统变量导入，可定向更新同一配置', () => {
    const params = new URLSearchParams({ provider: 'new-api', apiUrl: 'https://example.test/prefix/', apiKey: 'example', model: 'gemini-3.1-flash-image' })
    const settings = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, params))
    const profile = settings.profiles.find((item) => item.id === settings.activeProfileId)!
    expect(profile).toMatchObject({ provider: 'new-api', model: 'gemini-3.1-flash-image', baseUrl: 'https://example.test/prefix' })
    const patch = new URLSearchParams({ profileId: profile.id, apiMode: 'responses', model: 'text-example', imageGenerationModel: 'gpt-image-2.6-example', reasoningEffort: 'high' })
    const updated = normalizeSettings(buildSettingsFromUrlParams(settings, patch))
    expect(updated.profiles.find((item) => item.id === profile.id)).toMatchObject({ provider: 'new-api', apiMode: 'responses', model: 'text-example', apiKey: 'example', reasoningEffort: 'high' })
    const shared = new URL(createProfileImportUrl('https://example.test', updated.profiles.find((item) => item.id === profile.id)!, undefined, SHARE_OPTIONS))
    expect(shared.searchParams.get('provider')).toBe('new-api')
    const imported = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, shared.searchParams))
    expect(imported.profiles.find((item) => item.id === imported.activeProfileId)).toMatchObject({ provider: 'new-api', apiMode: 'responses', imageGenerationModel: 'gpt-image-2.6-example', baseUrl: profile.baseUrl })
  })
})

describe('createProfileImportUrl', () => {
  it.each(['google', 'xai', 'custom'])('matches %s profiles by their model list visibility', (provider) => {
    const customProviders = provider === 'custom' ? [{ id: provider, name: 'Custom', submit: { path: 'generate' } }] : []
    const current = normalizeSettings({ customProviders, profiles: [{ id: 'saved', provider, isDefault: true, description: '示例配置' }] })
    for (const enabled of [true, false]) {
      const profile = current.profiles[0]
      const source = { ...profile, showInModelList: enabled || undefined }
      const params = new URL(createProfileImportUrl('https://example.com', source, customProviders[0], SHARE_OPTIONS)).searchParams
      const payload = JSON.parse(params.get('settings')!)
      expect(payload.profiles[0].showInModelList).toBe(enabled)
      const local = normalizeSettings({ ...current, profiles: [{ ...profile, showInModelList: !enabled }] })
      const next = normalizeSettings(buildSettingsFromUrlParams(local, params))
      expect(next.profiles).toHaveLength(2)
      expect(next.profiles[0]).toEqual(local.profiles[0])
      expect(next.activeProfileId).toBe(next.profiles[1].id)
      expect(Boolean(next.profiles[1].showInModelList)).toBe(enabled)
      expect(describeImportLink(params, next).hasConfigChanges).toBe(false)

      delete payload.profiles[0].showInModelList
      params.set('settings', JSON.stringify(payload))
      const legacy = normalizeSettings(buildSettingsFromUrlParams(next, params))
      expect(legacy.profiles).toEqual(next.profiles)
      expect(legacy.activeProfileId).toBe(next.profiles.find((item) => !item.showInModelList)?.id)
    }
  })

  it.each([undefined, [], [{ id: 'custom-provider' }]])('分享链接缺少有效的自定义服务商时拒绝导入 %j', (customProviders) => {
    const current = normalizeSettings({
      customProviders: [{ id: 'custom-provider', name: 'Custom', submit: { path: 'generate' } }],
      profiles: [createDefaultOpenAIProfile({ id: 'saved', provider: 'custom-provider', apiKey: 'key' })],
    })
    const params = new URLSearchParams({ settings: JSON.stringify({
      customProviders,
      profiles: [{ ...current.profiles[0], id: undefined }],
    }) })
    expect(() => buildSettingsFromUrlParams(current, params)).toThrow('不存在的服务商「custom-provider」')
    expect(() => describeImportLink(params, current)).toThrow('不存在的服务商「custom-provider」')
  })

  it('does not give ID-less profiles an ID set explicitly in the same payload', () => {
    const profile = createDefaultOpenAIProfile({ id: 'saved', apiKey: 'key' })
    const current = normalizeSettings({ profiles: [profile] })
    const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [
      { ...profile, id: undefined },
      { ...profile, timeout: 42 },
    ] }) })
    const next = normalizeSettings({ ...current, ...buildSettingsFromUrlParams(current, params) })
    expect(next.profiles).toHaveLength(2)
    expect(next.profiles.find((item) => item.id === 'saved')?.timeout).toBe(42)
    expect(next.activeProfileId).not.toBe('saved')
    expect(next.profiles.find((item) => item.id === next.activeProfileId)?.timeout).toBe(profile.timeout)
  })

  it.each([false, true])('reuses an identical saved profile and keeps its default flag (custom provider: %s)', (custom) => {
    const provider = custom ? { id: 'custom-provider', name: 'Custom', submit: { path: 'generate' } } : undefined
    const current = normalizeSettings({
      customProviders: provider ? [provider] : [],
      profiles: [
        createDefaultOpenAIProfile({ id: 'other', apiKey: 'other-key' }),
        createDefaultOpenAIProfile({ id: 'saved', provider: provider?.id ?? 'openai', apiKey: 'key', isDefault: true }),
      ],
      activeProfileId: 'other',
    })
    const profile = current.profiles[1]
    const params = new URL(createProfileImportUrl('https://example.com', profile, current.customProviders[0], SHARE_OPTIONS)).searchParams
    expect(describeImportLink(params, current).hasConfigChanges).toBe(false)
    const next = normalizeSettings({ ...current, ...buildSettingsFromUrlParams(current, params) })
    expect(next.profiles).toEqual(current.profiles)
    expect(next.activeProfileId).toBe('saved')
    expect(describeImportLink(params, next).hasConfigChanges).toBe(false)
    expect(buildSettingsFromUrlParams(next, params).profiles).toEqual(current.profiles)
  })

  it.each([{ timeout: 42 }, { apiKey: 'different' }, { apiProxy: true }, { description: 'different' }])('creates a new profile when fields differ: %j', (patch) => {
    const profile = createDefaultOpenAIProfile({ id: 'saved', apiKey: 'key' })
    const current = normalizeSettings({ profiles: [profile] })
    const params = new URL(createProfileImportUrl('https://example.com', { ...profile, ...patch }, undefined, SHARE_OPTIONS)).searchParams
    expect(describeImportLink(params, current).hasConfigChanges).toBe(true)
    expect(buildSettingsFromUrlParams(current, params).profiles).toHaveLength(2)
  })

  it('omits unused providers from built-in profile links and imports them normally', () => {
    const profile = createDefaultOpenAIProfile({ id: 'built-in', apiKey: 'key', description: '示例配置' })
    const url = new URL(createProfileImportUrl('https://playground.example.com', profile, undefined, SHARE_OPTIONS))
    const json = url.searchParams.get('settings')!
    expect(JSON.parse(json)).not.toHaveProperty('customProviders')
    expect(importCustomProviderSettingsFromJson(json).profiles).toHaveLength(1)
    expect(buildSettingsFromUrlParams(DEFAULT_SETTINGS, url.searchParams).profiles).toHaveLength(1)

    const legacy = JSON.stringify({ customProviders: [], profiles: JSON.parse(json).profiles })
    expect(importCustomProviderSettingsFromJson(legacy).profiles).toHaveLength(1)
    expect(buildSettingsFromUrlParams(DEFAULT_SETTINGS, new URLSearchParams({ settings: legacy })).profiles).toHaveLength(1)
  })

  it('does not include the source profile ID in the shared URL', () => {
    const provider = { id: 'custom-provider', name: 'Custom Provider', submit: { path: 'generate' } }
    const profile = createDefaultOpenAIProfile({
      id: 'custom-profile',
      provider: provider.id,
      apiKey: 'secret-key',
      model: 'custom-model',
    })

    const result = createProfileImportUrl(
      'https://playground.example.com/app?old=value#section',
      profile,
      provider,
      { includeApiKey: false, useNewApiAddress: false, useNewApiKey: true, useNewApiModel: false },
    )
    const url = new URL(result.replace('{key}', '%7Bkey%7D'))
    const settings = JSON.parse(url.searchParams.get('settings')!)

    expect(url.origin + url.pathname).toBe('https://playground.example.com/app')
    expect(url.hash).toBe('')
    expect(url.searchParams.has('profileId')).toBe(false)
    expect(settings.customProviders).toEqual([provider])
    expect(settings.profiles).toEqual([expect.objectContaining({
      provider: provider.id,
      apiKey: '{key}',
      model: 'custom-model',
    })])
    expect(settings.profiles[0]).not.toHaveProperty('id')
  })

  it('imports the shared custom profile without converting it to OpenAI', () => {
    const provider = { id: 'custom-provider', name: 'Custom Provider', submit: { path: 'generate' } }
    const profile = createDefaultOpenAIProfile({
      id: 'custom-profile',
      provider: provider.id,
      apiKey: 'secret-key',
      model: 'custom-model',
    })
    const url = new URL(createProfileImportUrl(
      'https://playground.example.com',
      profile,
      provider,
      SHARE_OPTIONS,
    ))
    const next = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...buildSettingsFromUrlParams(DEFAULT_SETTINGS, url.searchParams),
    })

    expect(next.activeProfileId).not.toBe(profile.id)
    expect(next.customProviders).toEqual([expect.objectContaining({
      id: provider.id,
      submit: expect.objectContaining({ path: 'generate' }),
    })])
    expect(next.profiles[0]).toMatchObject({
      provider: provider.id,
      apiKey: 'secret-key',
      model: 'custom-model',
    })
  })
})

describe('OpenAI share defaults', () => {
  it.each([true, false])('keeps model list visibility in deployment and import links: %s', (enabled) => {
    const source = createDefaultOpenAIProfile({ apiKey: 'example', showInModelList: enabled })
    const url = new URL(createProfileImportUrl('https://example.com', source, undefined, SHARE_OPTIONS))
    expect(parseDefaultApiUrl(url.href).showInModelList).toBe(enabled)
    const current = normalizeSettings({ profiles: [{ ...source, showInModelList: !enabled }] })
    const imported = normalizeSettings(buildSettingsFromUrlParams(current, url.searchParams))
    expect(imported.profiles).toHaveLength(2)
    expect(imported.profiles[0]).toEqual(current.profiles[0])
    expect(Boolean(imported.profiles[1].showInModelList)).toBe(enabled)
    expect(imported.activeProfileId).toBe(imported.profiles[1].id)
    expect(normalizeSettings(buildSettingsFromUrlParams(imported, url.searchParams)).profiles).toEqual(imported.profiles)
  })

  it('explicitly restores defaults and disabled values in an existing profile', () => {
    const source = createDefaultOpenAIProfile({ apiMode: 'responses', streamImages: false, imageGenerationModel: '' })
    const params = new URL(createProfileImportUrl('https://example.com', source, undefined, SHARE_OPTIONS)).searchParams
    for (const key of ['reasoningEffort', 'svgModel', 'svgReasoningEffort', 'responseFormatB64Json', 'imageGenerationModel']) expect(params.get(key)).toBe('')
    expect(params.get('codexCli')).toBe('false')
    expect(params.get('streamImages')).toBe('false')
    expect(params.has('apiProxy')).toBe(false)
    const current = normalizeSettings({ profiles: [createDefaultOpenAIProfile({
      id: 'target', apiMode: 'responses', reasoningEffort: 'high', svgModel: 'author', svgReasoningEffort: 'high', responseFormatB64Json: true,
      codexCli: true, streamImages: true, streamPartialImages: 3, transparentBackgroundMethod: 'local',
    })] })
    params.set('profileId', 'target')
    const next = normalizeSettings(buildSettingsFromUrlParams(current, params)).profiles[0]
    for (const key of ['reasoningEffort', 'svgModel', 'svgReasoningEffort', 'responseFormatB64Json', 'codexCli', 'streamImages', 'streamPartialImages', 'transparentBackgroundMethod', 'imageGenerationModel'] as const) expect(next[key]).toEqual(source[key])
    const omitted = normalizeSettings(buildSettingsFromUrlParams(current, new URLSearchParams('profileId=target&timeout=120'))).profiles[0]
    expect(omitted).toMatchObject({ reasoningEffort: 'high', svgModel: 'author', svgReasoningEffort: 'high', responseFormatB64Json: true, codexCli: true })
  })

  it('does not inherit deployment defaults when the shared values are explicitly empty', async () => {
    const source = createDefaultOpenAIProfile({ apiMode: 'responses', imageGenerationModel: '', streamImages: false })
    const params = new URL(createProfileImportUrl('https://example.com', source, undefined, SHARE_OPTIONS)).searchParams
    vi.resetModules()
    vi.stubEnv('VITE_DEFAULT_API_URL', 'https://api.example.com?reasoningEffort=high&svgModel=author&svgReasoningEffort=high&responseFormatB64Json=true&codexCli=true&streamImages=true&streamPartialImages=3&transparentBackgroundMethod=local')
    try {
      const api = await import('../providers')
      const urls = await import('./urlSettings')
      const result = api.normalizeSettings(urls.buildSettingsFromUrlParams(api.DEFAULT_SETTINGS, params))
      const next = result.profiles.find((p) => p.id === result.activeProfileId)!
      expect(next).toMatchObject({ reasoningEffort: undefined, svgModel: undefined, svgReasoningEffort: undefined, responseFormatB64Json: undefined, codexCli: false, streamImages: false, transparentBackgroundMethod: 'api' })
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })
})

describe('内置服务商分享链接', () => {
  it.each([...BUILT_IN_PROVIDER_IDS])('%s 支持复制、识别、导入和重复导入', (provider) => {
    const responses = provider === 'openai' || provider === 'new-api'
    const profile = normalizeApiProfile({
      id: 'source', provider, name: '分享配置', apiKey: 'example-key', showInModelList: true, timeout: 42,
      ...(responses ? { apiMode: 'responses', reasoningEffort: 'high', imageGenerationModel: 'example-image', streamImages: true, streamPartialImages: 3 } : {}),
      ...(['xai', 'bytedance', 'sb2api-async'].includes(provider) ? { responseFormatB64Json: false } : {}),
      ...(provider === 'sb2api-async' ? { codexCli: true } : {}),
    })
    const page = 'https://app.example.test/path?old=1#tab'
    const options = { includeApiKey: true, useNewApiAddress: true, useNewApiKey: true, useNewApiModel: true }
    const link = createProfileImportUrl(page, profile, undefined, options)
    const params = parseImportLink(link)!
    expect(params.has('settings')).toBe(false)
    expect(params.get('provider')).toBe(provider === 'openai' ? null : provider)
    expect(parseDefaultApiUrl(link).baseUrl).toBe(profile.baseUrl)
    expect(params.get('apiKey')).toBe(profile.apiKey)
    expect(params.get('model')).toBe(profile.model)
    for (const key of ['apiMode', 'imageGenerationModel']) {
      expect(params.has(key)).toBe(responses)
    }
    expect(params.has('reasoningEffort')).toBe(responses || provider === 'google')
    if (provider === 'google') {
      const withEffort = { ...profile, model: 'gemini-4-hydrogen', reasoningEffort: 'high' as const }
      const effortUrl = new URL(createProfileImportUrl('https://example.com', withEffort, undefined, { includeApiKey: true, useNewApiAddress: false, useNewApiKey: false, useNewApiModel: false }))
      expect(effortUrl.searchParams.get('reasoningEffort')).toBe('high')
      const importedEffort = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, effortUrl.searchParams))
      expect(importedEffort.profiles.find((item) => item.id === importedEffort.activeProfileId)?.reasoningEffort).toBe('high')
    }
    expect(params.has('streamImages')).toBe(responses || provider === 'google')
    expect(params.has('streamPartialImages')).toBe(responses)
    expect(params.has('codexCli')).toBe(responses || provider === 'sb2api-async')
    expect(params.has('responseFormatB64Json')).toBe(!['google', 'fal'].includes(provider))
    expect(params.has('svgReasoningEffort')).toBe(responses)
    const next = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, params))
    const imported = next.profiles.find((item) => item.id === next.activeProfileId)!
    expect({ ...imported, id: profile.id }).toEqual(profile)
    expect(buildSettingsFromUrlParams(next, params)).toEqual(next)
    const original = normalizeSettings({ profiles: [{ ...profile, isDefault: true }] })
    expect(buildSettingsFromUrlParams(original, params)).toEqual(original)

    const template = createProfileImportUrl(page, profile, undefined, { ...options, includeApiKey: false })
    expect(template).not.toContain(profile.apiKey)
    expect(template).toContain('apiUrl={address}')
    expect(template).toContain('apiKey={key}')
    expect(template).toContain('model={model}')
    const filled = template.replace('{address}', 'https://relay.example.test/prefix').replace('{key}', 'replacement-key').replace('{model}', 'replacement-model')
    const fromTemplate = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, parseImportLink(filled)!))
    expect(fromTemplate.profiles.find((item) => item.id === fromTemplate.activeProfileId)).toMatchObject({
      provider, apiKey: 'replacement-key', model: 'replacement-model', baseUrl: parseDefaultApiUrl(filled).baseUrl,
    })
    expect(new URL(createProfileImportUrl(page, profile, undefined, { ...SHARE_OPTIONS, includeApiKey: false })).searchParams.has('apiKey')).toBe(false)
  })

  it.each(['', DEFAULT_FAL_BASE_URL, 'https://example.test/relay///'])('保留 fal 地址 %j 的请求行为', (baseUrl) => {
    const profile = normalizeApiProfile({ provider: 'fal', baseUrl })
    const params = new URL(createProfileImportUrl('https://example.test', profile, undefined, SHARE_OPTIONS)).searchParams
    const next = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, params))
    expect(next.profiles.find((item) => item.id === next.activeProfileId)?.baseUrl).toBe(profile.baseUrl)
  })

  it.each([{ description: '配置说明' }, { selectedModel: 'second' }, { apiProxy: true }, { providerDrafts: { fal: { model: 'example' } } }])('通过 JSON 保留复杂字段 %j', (patch) => {
    const source = normalizeApiProfile({ provider: 'openai', model: 'first, second', apiKey: 'example', ...patch })
    const params = new URL(createProfileImportUrl('https://example.test', source, undefined, SHARE_OPTIONS)).searchParams
    expect(JSON.parse(params.get('settings')!).profiles[0]).toMatchObject(patch)
    const next = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, params))
    expect(next.profiles.find((item) => item.id === next.activeProfileId)).toMatchObject(patch)
  })

  it.each(['google', 'xai', 'bytedance'] as const)('%s 分享链接不带出切换前残留的 svgModel 与不支持的推理/流式字段', (provider) => {
    const source = normalizeApiProfile({
      id: 'native-leftover',
      provider,
      apiKey: 'example-key',
      svgModel: 'gpt-6.2-sol',
      svgReasoningEffort: 'high',
      reasoningEffort: 'high',
      streamPartialImages: 3,
    })
    const params = new URL(createProfileImportUrl('https://example.test', source, undefined, SHARE_OPTIONS)).searchParams
    expect(params.has('svgModel')).toBe(false)
    expect(params.has('svgReasoningEffort')).toBe(false)
    expect(params.has('streamPartialImages')).toBe(false)
    expect(params.has('reasoningEffort')).toBe(provider === 'google')

    const existing = normalizeSettings({ profiles: [source] })
    const reimported = normalizeSettings(buildSettingsFromUrlParams(existing, params))
    expect(reimported.profiles).toHaveLength(1)
    expect(reimported.activeProfileId).toBe(source.id)

    const crafted = new URLSearchParams({ provider, apiKey: 'example-key', svgModel: 'gpt-6.2-sol', svgReasoningEffort: 'high', reasoningEffort: 'high', streamPartialImages: '3' })
    const parsed = parseDefaultApiUrl(`https://example.test/?${crafted}`)
    expect(parsed.svgModel).toBeUndefined()
    expect(parsed.svgReasoningEffort).toBeUndefined()
    expect(parsed.streamPartialImages).toBeUndefined()
    expect(parsed.reasoningEffort).toBe(provider === 'google' ? 'high' : undefined)
  })

  it('fal 分享链接保留 svgModel 但忽略不支持的 svgReasoningEffort 与 reasoningEffort', () => {
    const source = normalizeApiProfile({
      id: 'fal-svg',
      provider: 'fal',
      apiKey: 'fal-key',
      svgModel: 'gpt-6.2-sol',
      svgReasoningEffort: 'high',
      reasoningEffort: 'high',
    })
    const params = new URL(createProfileImportUrl('https://example.test', source, undefined, SHARE_OPTIONS)).searchParams
    expect(params.get('svgModel')).toBe('gpt-6.2-sol')
    expect(params.has('svgReasoningEffort')).toBe(false)
    expect(params.has('reasoningEffort')).toBe(false)
    const imported = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, params))
    expect(imported.profiles.find((item) => item.id === imported.activeProfileId)).toMatchObject({
      provider: 'fal',
      svgModel: 'gpt-6.2-sol',
      svgReasoningEffort: undefined,
      reasoningEffort: undefined,
    })
  })
})

it('部署 Key 仅用于初始配置，无 Key 的分享链接预览和导入均为空', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_DEFAULT_API_URL', 'https://deployment.example.test/v1?apiKey=deployment-key')
  const { DEFAULT_SETTINGS, createDefaultOpenAIProfile, normalizeSettings } = await import('../providers')
  const { describeImportLink } = await import('./importLink')
  const { buildSettingsFromUrlParams } = await import('./urlSettings')
  const { createProfileImportUrl } = await import('./profileImportUrl')
  expect(DEFAULT_SETTINGS.profiles[0].apiKey).toBe('deployment-key')
  expect(createDefaultOpenAIProfile().apiKey).toBe('')

  for (const provider of ['openai', 'custom-example']) {
    const source = normalizeSettings({
      customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'image' } }],
      profiles: [{ provider, description: '分享配置', baseUrl: 'https://other.example.test', apiKey: 'sender-key' }],
    })
    const link = createProfileImportUrl('https://example.test', source.profiles[0], source.customProviders.find((p) => p.id === provider), {
      includeApiKey: false, useNewApiAddress: false, useNewApiKey: false, useNewApiModel: false,
    })
    const params = new URL(link).searchParams
    expect(JSON.parse(params.get('settings')!).profiles[0]).not.toHaveProperty('apiKey')
    const preview = describeImportLink(params, DEFAULT_SETTINGS)
    expect(preview.groups[0].rows).toContainEqual({ label: 'API Key', note: '链接中未包含 API Key' })
    const next = buildSettingsFromUrlParams(DEFAULT_SETTINGS, params)
    expect(next.profiles?.find((p) => p.id === next.activeProfileId)).toMatchObject({ provider, apiKey: '' })
  }
})

describe('默认配置名与手动中文名的分享导入', () => {
  afterEach(() => {
    setLanguage('zh-CN')
  })

  it('省略自动生成的默认/新配置名，英文导入按当前语言展示默认名，手动填写的中文名原样保留', () => {
    setLanguage('en')
    const stockDefault = createDefaultOpenAIProfile({ baseUrl: 'https://share.example.test/v1', apiKey: 'k1' })
    const stockNew = createDefaultOpenAIProfile({ id: 'openai-m42gt5-abc12', name: '新配置', baseUrl: 'https://share.example.test/v1', apiKey: 'k2' })

    for (const source of [stockDefault, stockNew]) {
      const flatUrl = new URL(createProfileImportUrl('https://example.test', source, undefined, SHARE_OPTIONS))
      expect(flatUrl.searchParams.has('profileName')).toBe(false)
      const imported = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, flatUrl.searchParams))
      const added = imported.profiles.find((p) => p.id === imported.activeProfileId)!
      expect(added.name).toBe('URL parameter configuration')
      // 再次导入或导回原配置均复用已有配置
      expect(describeImportLink(flatUrl.searchParams, imported).hasConfigChanges).toBe(false)
      expect(describeImportLink(flatUrl.searchParams, normalizeSettings({ profiles: [source] })).hasConfigChanges).toBe(false)

      const provider = { id: 'custom-share', name: 'Custom Share', submit: { path: 'generate' } }
      const customSource = { ...source, provider: provider.id }
      const jsonUrl = new URL(createProfileImportUrl('https://example.test', customSource, provider, SHARE_OPTIONS))
      expect(JSON.parse(jsonUrl.searchParams.get('settings')!).profiles[0]).not.toHaveProperty('name')
      const importedJson = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, jsonUrl.searchParams))
      const addedJson = importedJson.profiles.find((p) => p.id === importedJson.activeProfileId)!
      expect(addedJson.name).toBe('URL parameter configuration')
      expect(describeImportLink(jsonUrl.searchParams, importedJson).hasConfigChanges).toBe(false)
      expect(describeImportLink(jsonUrl.searchParams, normalizeSettings({ customProviders: [provider], profiles: [customSource] })).hasConfigChanges).toBe(false)
    }

    // 用户手动填写的中文名（含“默认”“我的配置”）保留原名，不误翻译
    for (const [id, name] of [['custom-id', '默认'], ['default-openai', '我的配置']] as const) {
      const manual = createDefaultOpenAIProfile({ id, name, baseUrl: 'https://manual.example.test/v1', apiKey: 'k3' })
      const url = new URL(createProfileImportUrl('https://example.test', manual, undefined, SHARE_OPTIONS))
      expect(url.searchParams.get('profileName')).toBe(name)
      const imported = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, url.searchParams))
      expect(imported.profiles.find((p) => p.id === imported.activeProfileId)?.name).toBe(name)
    }
  })
})
