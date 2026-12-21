import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_SETTINGS,
  getActiveApiProfile,
  getAgentImageApiProfile,
  getAgentTextApiProfile,
  normalizeSettings,
} from '../store/settingsSchema'
import {
  DEFAULT_FAL_BASE_URL,
  DEFAULT_IMAGES_MODEL,
  DEFAULT_OPENAI_PROFILE_ID,
  DEFAULT_RESPONSES_MODEL,
  createDefaultFalProfile,
  createDefaultOpenAIProfile,
  getApiProfileContentKey,
  getApiProfileModelGroups,
  getDefaultApiProfileId,
  isPristineNewOpenAIProfile,
  normalizeApiProfile,
  resolveApiProfileModel,
  shouldReturnBase64,
  splitModelList,
  switchApiProfileProvider,
  validateApiProfile,
} from './profileConfig'

const platform = vi.hoisted(() => ({ isTauri: false }))
vi.mock('../lib/platform', () => platform)

afterEach(() => {
  vi.unstubAllEnvs()
  platform.isTauri = false
})

describe('isPristineNewOpenAIProfile', () => {
  const profile = normalizeApiProfile(createDefaultOpenAIProfile({ id: 'new-profile', name: '新配置' }))

  it('allows replacing an untouched new profile during clipboard import', () => {
    expect(isPristineNewOpenAIProfile(profile)).toBe(true)
  })

  it.each([
    { showInModelList: true },
    { responseFormatB64Json: true },
    { responseFormatB64Json: false },
    { selectedModel: profile.model },
    { description: '配置说明' },
    { providerDrafts: { google: { model: 'example-model' } } },
    { apiKey: 'example-key' },
    { timeout: 120 },
    { isDefault: true },
  ])('keeps a configured profile during clipboard import: %j', (patch) => {
    expect(isPristineNewOpenAIProfile(normalizeApiProfile({ ...profile, ...patch }))).toBe(false)
  })
})

describe('validateApiProfile', () => {
  it('allows empty API URL when API proxy is enabled and available', () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')

    expect(validateApiProfile(createDefaultOpenAIProfile({
      baseUrl: '',
      apiKey: 'test-key',
      apiProxy: true,
    }))).toBeNull()
  })

  it('still requires API URL when API proxy is unavailable', () => {
    expect(validateApiProfile(createDefaultOpenAIProfile({
      baseUrl: '',
      apiKey: 'test-key',
      apiProxy: true,
    }))).toBe('缺少 API URL')
  })

  it('returns an unsupported model error for deprecated or mismatched models', () => {
    expect(validateApiProfile(createDefaultOpenAIProfile({
      apiKey: 'test-key',
      model: 'gpt-image-1',
    }))).toBe('仅支持 GPT Image 2 及以上图像模型')
    expect(validateApiProfile(createDefaultOpenAIProfile({
      provider: 'google',
      apiKey: 'test-key',
      model: 'imagen-3.0-generate-002',
    }))).toBe('Google 已下线 Imagen 系列，请改用 Nano Banana')
    expect(validateApiProfile(createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      model: 'gpt-6.2-sol',
      imageGenerationModel: 'gpt-image-1.5',
    }))).toBe('仅支持 GPT Image 2 及以上图像模型')
    expect(validateApiProfile(createDefaultOpenAIProfile({
      apiKey: 'test-key',
      apiMode: 'responses',
      model: 'gpt-6.2-sol',
      imageGenerationModel: 'gemini-4-hydrogen',
    }))).toBe('此模型为文本模型，不支持直接生成图像')
  })
})

describe('normalizeApiProfile', () => {
  it('uses the mode default and preserves the external model field', () => {
    expect(normalizeApiProfile({ apiMode: 'responses' }).model).toBe(DEFAULT_RESPONSES_MODEL)
    expect(normalizeSettings({ apiMode: 'responses' }).model).toBe(DEFAULT_RESPONSES_MODEL)
    expect(normalizeApiProfile({ apiMode: 'responses', model: 'vendor/text' }).model).toBe('vendor/text')
    expect(normalizeApiProfile({ model: 'legacy' }).model).toBe('legacy')
  })

  it('keeps missing restored tool models empty while defaulting newly created profiles', () => {
    expect(normalizeApiProfile({ apiMode: 'responses' }).imageGenerationModel).toBe('')
    expect(normalizeApiProfile(createDefaultOpenAIProfile({ apiMode: 'responses' })).imageGenerationModel).toBe(DEFAULT_IMAGES_MODEL)
    expect(DEFAULT_SETTINGS.profiles[0].imageGenerationModel).toBe(DEFAULT_IMAGES_MODEL)
    expect(normalizeApiProfile({
      apiMode: 'responses',
      imageGenerationModel: 'gpt-image-2.5-flare',
    }).imageGenerationModel).toBe('gpt-image-2.5-flare')
    expect(normalizeApiProfile({ apiMode: 'responses', imageGenerationModel: '   ' }).imageGenerationModel).toBe('')
  })

  it('uses provider defaults and preserves explicit transparent background methods', () => {
    expect(normalizeApiProfile({}).transparentBackgroundMethod).toBe('api')
    expect(normalizeApiProfile({ transparentBackgroundMethod: 'local' }).transparentBackgroundMethod).toBe('local')
    expect(normalizeApiProfile({}, { transparentBackgroundMethod: 'local' }).transparentBackgroundMethod).toBe('local')
    expect(normalizeApiProfile({ transparentBackgroundMethod: 'invalid' }).transparentBackgroundMethod).toBe('api')
    expect(normalizeApiProfile({ provider: 'fal' }).transparentBackgroundMethod).toBe('api')
    expect(normalizeApiProfile({ provider: 'fal', transparentBackgroundMethod: 'api' }).transparentBackgroundMethod).toBe('api')
    expect(normalizeApiProfile({ provider: 'fal', transparentBackgroundMethod: 'invalid' }).transparentBackgroundMethod).toBe('api')
  })
})

describe('normalizeSettings', () => {
  it('falls back to creating a new task for unknown retry modes', () => {
    expect(normalizeSettings({}).retryMode).toBe('new')
    expect(normalizeSettings({ retryMode: 'bogus' }).retryMode).toBe('new')
    expect(normalizeSettings({ retryMode: 'overwriteFailed' }).retryMode).toBe('overwriteFailed')
  })

  it('only keeps overwriting any task while successful tasks show the retry button', () => {
    expect(normalizeSettings({ retryMode: 'overwriteAll' }).retryMode).toBe('overwriteFailed')
    expect(normalizeSettings({ retryMode: 'overwriteAll', alwaysShowRetryButton: true }).retryMode).toBe('overwriteAll')
  })

  it('defaults the save location mode to asking and drops invalid values', () => {
    expect(DEFAULT_SETTINGS.saveLocationMode).toBe('ask')
    expect(normalizeSettings({}).saveLocationMode).toBe('ask')
    expect(normalizeSettings({ saveLocationMode: 'bogus' }).saveLocationMode).toBe('ask')
    expect(normalizeSettings({ saveLocationMode: 'default' }).saveLocationMode).toBe('default')
  })

  it('preserves a non-empty profile description and removes an empty one', () => {
    const settings = normalizeSettings({
      profiles: [
        createDefaultOpenAIProfile({ id: 'described', description: '支持 **Markdown**' }),
        createDefaultOpenAIProfile({ id: 'empty', description: '   ' }),
      ],
    })

    expect(settings.profiles[0].description).toBe('支持 **Markdown**')
    expect(settings.profiles[1].description).toBeUndefined()
  })

  it('keeps valid color modes and falls back to following the system', () => {
    expect(normalizeSettings({ enterSubmit: true }).colorMode).toBe('system')
    expect(normalizeSettings({ colorMode: 'light' }).colorMode).toBe('light')
    expect(normalizeSettings({ colorMode: 'dark' }).colorMode).toBe('dark')
    expect(normalizeSettings({ colorMode: 'bogus' }).colorMode).toBe('system')
  })

  it('defaults language to auto and drops invalid values', () => {
    expect(DEFAULT_SETTINGS.language).toBe('auto')
    expect(normalizeSettings({}).language).toBe('auto')
    expect(normalizeSettings({ language: 'zh-CN' }).language).toBe('zh-CN')
    expect(normalizeSettings({ language: 'en' }).language).toBe('en')
    expect(normalizeSettings({ language: 'auto' }).language).toBe('auto')
    expect(normalizeSettings({ language: 'ja-JP' }).language).toBe('auto')
  })

  it('defaults font settings to following the deployment for old data', () => {
    const settings = normalizeSettings({ enterSubmit: true })

    expect(settings.uiFont).toBe('default')
    expect(settings.uiFontName).toBe('')
    expect(settings.monoFont).toBe('default')
    expect(settings.monoFontName).toBe('')
  })

  it('keeps valid font settings and drops invalid ones', () => {
    const settings = normalizeSettings({ uiFont: 'custom', uiFontName: '  Source Han Sans SC ', monoFont: 'bogus', monoFontName: 42 })

    expect(settings.uiFont).toBe('custom')
    expect(settings.uiFontName).toBe('Source Han Sans SC')
    expect(settings.monoFont).toBe('default')
    expect(settings.monoFontName).toBe('')
    expect(normalizeSettings({ monoFont: 'builtin' }).monoFont).toBe('builtin')
  })

  it('uses API-mode specific streaming defaults and preserves partial image count', () => {
    expect(createDefaultOpenAIProfile().streamImages).toBe(false)
    expect(createDefaultOpenAIProfile({ apiMode: 'responses' }).streamImages).toBe(true)
    expect(createDefaultOpenAIProfile().streamPartialImages).toBe(1)
    expect(DEFAULT_SETTINGS.streamImages).toBe(false)
    expect(DEFAULT_SETTINGS.streamPartialImages).toBe(1)
    expect(DEFAULT_SETTINGS.profiles[0].streamImages).toBe(false)
    expect(DEFAULT_SETTINGS.profiles[0].streamPartialImages).toBe(1)
    expect(normalizeSettings({ apiMode: 'responses' }).streamImages).toBe(true)

    const normalized = normalizeSettings({
      profiles: [
        createDefaultOpenAIProfile({ streamImages: false, streamPartialImages: 3 }),
      ],
    })

    expect(normalized.streamImages).toBe(false)
    expect(normalized.streamPartialImages).toBe(3)
    expect(normalized.profiles[0].streamImages).toBe(false)
    expect(normalized.profiles[0].streamPartialImages).toBe(3)

    const clamped = normalizeSettings({
      profiles: [
        createDefaultOpenAIProfile({ streamPartialImages: 8 }),
      ],
    })

    expect(clamped.profiles[0].streamPartialImages).toBe(3)
  })

  it('normalizes supported reasoning efforts and ignores invalid values', () => {
    const supported = normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ apiMode: 'responses', reasoningEffort: 'max' })],
    })
    const invalid = normalizeSettings({
      profiles: [{ ...createDefaultOpenAIProfile({ apiMode: 'responses' }), reasoningEffort: 'extreme' }],
    })

    expect(supported.profiles[0].reasoningEffort).toBe('max')
    expect(invalid.profiles[0].reasoningEffort).toBeUndefined()
  })

  it('keeps an explicitly empty fal.ai URL', () => {
    const profile = normalizeSettings({
      profiles: [createDefaultFalProfile({ id: 'fal-empty', baseUrl: '' })],
    }).profiles[0]

    expect(profile.baseUrl).toBe('')
  })

  it('enables Agent submit auto scroll by default', () => {
    expect(DEFAULT_SETTINGS.agentScrollToBottomAfterSubmit).toBe(true)
    expect(normalizeSettings({}).agentScrollToBottomAfterSubmit).toBe(true)
    expect(normalizeSettings({ agentScrollToBottomAfterSubmit: false }).agentScrollToBottomAfterSubmit).toBe(false)
  })

  it('enables Agent math formatting prompt by default', () => {
    expect(DEFAULT_SETTINGS.agentMathFormattingPrompt).toBe(true)
    expect(normalizeSettings({}).agentMathFormattingPrompt).toBe(true)
    expect(normalizeSettings({ agentMathFormattingPrompt: false }).agentMathFormattingPrompt).toBe(false)
  })

  it('disables prompt rewrite allowance by default', () => {
    expect(DEFAULT_SETTINGS.allowPromptRewrite).toBe(false)
    expect(normalizeSettings({}).allowPromptRewrite).toBe(false)
    expect(normalizeSettings({ allowPromptRewrite: true }).allowPromptRewrite).toBe(true)
  })

  it('defaults imagePromptHints to true and preserves explicit false', () => {
    expect(DEFAULT_SETTINGS.imagePromptHints).toBe(true)
    expect(normalizeSettings({}).imagePromptHints).toBe(true)
    expect(normalizeSettings({ imagePromptHints: false }).imagePromptHints).toBe(false)
  })

  it('restores OpenAI-compatible URL after switching through fal.ai', () => {
    const openaiProfile = createDefaultOpenAIProfile({
      baseUrl: 'https://api.compat.example.com/v1',
      model: 'custom-openai-model',
      apiProxy: false,
    })

    const falProfile = switchApiProfileProvider(openaiProfile, 'fal')
    const restoredProfile = switchApiProfileProvider(falProfile, 'openai')

    expect(falProfile.baseUrl).toBe(DEFAULT_FAL_BASE_URL)
    expect(restoredProfile.baseUrl).toBe('https://api.compat.example.com/v1')
    expect(restoredProfile.model).toBe('custom-openai-model')
    expect(restoredProfile.apiProxy).toBe(false)
  })
})

describe('default API URL env', () => {
  it.each([undefined, 'runtime-image-model', ''])('uses runtime tool model %s only for new defaults, not old inputs', async (imageGenerationModel) => {
    vi.resetModules()
    const params = new URLSearchParams({ apiMode: 'responses' })
    if (imageGenerationModel !== undefined) params.set('imageGenerationModel', imageGenerationModel)
    vi.stubEnv('VITE_DEFAULT_API_URL', `https://api.example.com?${params}`)
    const apiProfiles = await import('./index')

    expect(apiProfiles.createDefaultOpenAIProfile().imageGenerationModel).toBe(imageGenerationModel ?? DEFAULT_IMAGES_MODEL)
    expect(apiProfiles.DEFAULT_SETTINGS.profiles[0].imageGenerationModel).toBe(imageGenerationModel ?? DEFAULT_IMAGES_MODEL)
    expect(apiProfiles.normalizeApiProfile({ apiMode: 'responses' }).imageGenerationModel).toBe('')
    expect(apiProfiles.normalizeSettings({ apiMode: 'responses' }).profiles[0].imageGenerationModel).toBe('')
  })

  it('applies shared URL params from VITE_DEFAULT_API_URL to the default profile', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_DEFAULT_API_URL', 'https://app.example.com/?apiUrl=https%3A%2F%2Fapi.example.com&apiMode=responses&model=test-image-model&profileName=URL%20Profile&reasoningEffort=xhigh&codexCli=true&streamImages=true&streamPartialImages=3&transparentBackgroundMethod=local')

    const { DEFAULT_SETTINGS, createDefaultOpenAIProfile } = await import('./index')

    expect(createDefaultOpenAIProfile()).toMatchObject({
      id: DEFAULT_OPENAI_PROFILE_ID,
      name: 'URL Profile',
      baseUrl: 'https://api.example.com',
      model: 'test-image-model',
      apiMode: 'responses',
      reasoningEffort: 'xhigh',
      codexCli: true,
      streamImages: true,
      streamPartialImages: 3,
      transparentBackgroundMethod: 'local',
    })
    expect(DEFAULT_SETTINGS.profiles[0]).toMatchObject({
      id: DEFAULT_OPENAI_PROFILE_ID,
      name: 'URL Profile',
      baseUrl: 'https://api.example.com',
      model: 'test-image-model',
      apiMode: 'responses',
      reasoningEffort: 'xhigh',
      codexCli: true,
      streamImages: true,
      streamPartialImages: 3,
      transparentBackgroundMethod: 'local',
    })
  })

  it('keeps settings URLs out of the default API base URL', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_DEFAULT_API_URL', 'https://example.com/?settings={}')

    const { DEFAULT_SETTINGS } = await import('./index')

    expect(DEFAULT_SETTINGS.baseUrl).toBe('')
    expect(DEFAULT_SETTINGS.profiles[0].baseUrl).toBe('')
  })

  it('enables preset-only mode for an embedded config', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_DEFAULT_API_URL', 'embedded-config:e30=')
    vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', 'true')

    const { createDefaultOpenAIProfile } = await import('./index')
    const { isPresetConfigOnlyEnabled, setPresetConfig } = await import('../lib/presetConfig')
    setPresetConfig({ customProviders: [], profiles: [createDefaultOpenAIProfile()] })

    expect(isPresetConfigOnlyEnabled()).toBe(true)
  })

  it('initializes additional default URL configuration fields', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_DEFAULT_API_URL', 'https://example.com?svgModel=svg-author&svgReasoningEffort=high&responseFormatB64Json=false&timeout=120')
    const mod = await import('./index')
    for (const profile of [mod.createDefaultOpenAIProfile(), mod.DEFAULT_SETTINGS.profiles[0]]) {
      expect(profile).toMatchObject({ svgModel: 'svg-author', svgReasoningEffort: 'high', responseFormatB64Json: false, timeout: 120 })
    }
  })
})

describe('default API profile marker', () => {
  it('only recognizes the explicit default preset marker', () => {
    expect(getDefaultApiProfileId(normalizeSettings({ profiles: [{ id: DEFAULT_OPENAI_PROFILE_ID }] }))).toBeNull()
    expect(getDefaultApiProfileId({ profiles: [
      { id: DEFAULT_OPENAI_PROFILE_ID },
      { id: 'deployment-profile', isDefault: true },
    ] })).toBe('deployment-profile')
    expect(getDefaultApiProfileId(normalizeSettings({ profiles: [{ id: 'deployed-default-profile-0' }] }))).toBeNull()
    expect(getDefaultApiProfileId({ profiles: [{ id: 'deployed-default-profile-0-previous-1' }] })).toBeNull()
  })

  it('preserves profile order when marking the deployment default', () => {
    const userProfile = createDefaultFalProfile({ id: 'user-profile' })
    const builtIn = createDefaultOpenAIProfile()
    const deployed = createDefaultOpenAIProfile({ id: 'deployment-profile', isDefault: true })

    expect(normalizeSettings({ profiles: [userProfile, builtIn] }).profiles.map((profile) => profile.id)).toEqual([
      userProfile.id,
      DEFAULT_OPENAI_PROFILE_ID,
    ])
    expect(normalizeSettings({ profiles: [builtIn, userProfile, deployed] }).profiles.map((profile) => profile.id)).toEqual([
      builtIn.id,
      userProfile.id,
      deployed.id,
    ])
    expect(normalizeSettings({ profiles: [builtIn, userProfile, deployed] }).profiles[2].isDefault).toBe(true)
  })
})

describe('model list', () => {
  it('normalizes comma separated models', () => {
    expect(splitModelList('a,b ，c, a,')).toEqual(['a', 'b', 'c'])
    expect(normalizeApiProfile({ model: 'a,b ，c' }).model).toBe('a, b, c')
  })

  it('resolves selected model and falls back to the first one', () => {
    const profile = normalizeApiProfile({ model: 'a, b', selectedModel: 'b' })
    expect(resolveApiProfileModel(profile).model).toBe('b')
    expect(resolveApiProfileModel(profile, 'a').model).toBe('a')
    expect(resolveApiProfileModel({ ...profile, selectedModel: 'x' }).model).toBe('a')
  })

  it('keeps legacy settings and active profile overrides distinct from Agent profile selection', () => {
    const legacy = { apiKey: 'example-legacy', model: 'example-image' }
    expect(getAgentImageApiProfile(legacy)).toMatchObject(legacy)
    const settings = {
      ...legacy,
      profiles: [{ id: 'example', apiKey: 'example-profile', model: 'example-a, example-b', selectedModel: 'example-b' }],
    }
    expect(getActiveApiProfile(settings)).toMatchObject(legacy)
    for (const profile of [getAgentTextApiProfile(settings), getAgentImageApiProfile(settings)]) {
      expect(profile).toMatchObject({ id: 'example', apiKey: 'example-profile', model: 'example-b' })
    }
  })

  it('returns the selected model for the active profile', () => {
    const profile = normalizeApiProfile({ id: 'p1', model: 'a,b', selectedModel: 'b' })
    expect(getActiveApiProfile({ profiles: [profile], activeProfileId: 'p1' }).model).toBe('b')
  })

  it('auto-selects a Gemini text model for New API images profile in hybrid Agent mode', () => {
    const profile = normalizeApiProfile({
      id: 'newapi-img',
      provider: 'new-api',
      apiMode: 'images',
      baseUrl: 'https://example.test',
      model: 'gpt-6.2-sol, gemini-4-hydrogen, gemini-nano-banana-3',
      selectedModel: 'gpt-6.2-sol',
    })
    const hybrid = normalizeSettings({
      profiles: [profile],
      activeProfileId: profile.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: profile.id,
      agentImageProfileId: profile.id,
    })
    expect(getAgentTextApiProfile(hybrid)?.model).toBe('gemini-4-hydrogen')
    expect(getAgentImageApiProfile(hybrid)?.model).toBe('gemini-nano-banana-3')
  })
})

describe('homepage model groups', () => {
  const profile = (id: string, model: string, extra: Record<string, unknown> = {}) => normalizeApiProfile({ id, name: id, model, apiKey: `${id}-key`, ...extra })

  it('lists the active profile and the profiles with quick switch enabled', () => {
    const groups = getApiProfileModelGroups({
      profiles: [profile('a', 'm1,m2'), profile('b', 'm3'), profile('c', 'm4', { showInModelList: true })],
      activeProfileId: 'b',
      showAllProfilesInModelList: false,
    })

    expect(groups.map((group) => group.profileId)).toEqual(['b', 'c'])
    expect(groups[0]).toMatchObject({ name: 'b', models: ['m3'], providerLabel: 'OpenAI' })
    expect(groups[1].models).toEqual(['m4'])
  })

  it('shows all profiles with the active one first only when switching is allowed', () => {
    const settings = {
      profiles: [profile('a', 'm1,m2'), profile('b', 'm3'), profile('c', 'm4', { showInModelList: true })],
      activeProfileId: 'b',
      showAllProfilesInModelList: true,
    }

    expect(getApiProfileModelGroups(settings).map((group) => group.profileId)).toEqual(['b', 'a', 'c'])
    expect(getApiProfileModelGroups(settings, 'a', false).map((group) => group.models)).toEqual([['m1', 'm2']])
  })

  it('keeps the active profile first and keeps configuration order for the rest', () => {
    const groups = getApiProfileModelGroups({
      profiles: [profile('a', 'm1', { showInModelList: true }), profile('b', 'm2'), profile('c', 'm3', { showInModelList: true })],
      activeProfileId: 'b',
    })

    expect(groups.map((group) => group.profileId)).toEqual(['b', 'a', 'c'])
  })

  it('only stores showInModelList when enabled and includes it in the content key', () => {
    expect(normalizeApiProfile({ id: 'a', showInModelList: false }).showInModelList).toBeUndefined()
    expect(normalizeApiProfile({ id: 'a' }).showInModelList).toBeUndefined()
    expect(normalizeApiProfile({ id: 'a', showInModelList: true }).showInModelList).toBe(true)

    const base = normalizeApiProfile({ id: 'a', model: 'm1' })
    expect(getApiProfileContentKey({ ...base, showInModelList: true })).not.toBe(getApiProfileContentKey(base))
  })

  it.each(['native', 'hybrid'] as const)('keeps every model of an unlisted Agent profile in %s mode', (mode) => {
    const settings = normalizeSettings({
      profiles: [profile('a', 'm1', { showInModelList: true }), profile('b', 'm2,m3', { selectedModel: 'm3', apiMode: 'responses' })],
      activeProfileId: 'a',
      agentApiConfigMode: mode,
      agentTextProfileId: 'b',
      agentImageProfileId: 'b',
    })
    const active = getAgentImageApiProfile(settings)!

    expect(active.model).toBe('m3')
    expect(getApiProfileModelGroups(settings, active.id, false)).toEqual([
      { profileId: 'b', name: 'b', provider: 'openai', providerLabel: 'OpenAI', models: ['m2', 'm3'] },
    ])
  })

  it('keeps every model of a temporarily reused profile regardless of homepage visibility', () => {
    const settings = normalizeSettings({
      profiles: [profile('a', 'm1', { showInModelList: true }), profile('b', 'm2,m3')],
      activeProfileId: 'a',
    })
    const active = resolveApiProfileModel(settings.profiles[1], 'm3')

    expect(active.model).toBe('m3')
    expect(getApiProfileModelGroups(settings, active.id, false)).toEqual([
      { profileId: 'b', name: 'b', provider: 'openai', providerLabel: 'OpenAI', models: ['m2', 'm3'] },
    ])
  })
})

describe('native provider Base64 defaults', () => {
  it.each(['xai', 'bytedance'] as const)('enables Base64 for a new %s configuration without leaking into other providers', (provider) => {
    const profile = switchApiProfileProvider(createDefaultOpenAIProfile(), provider)
    expect(shouldReturnBase64(profile)).toBe(true)
    expect(switchApiProfileProvider(profile, 'openai').responseFormatB64Json).toBeUndefined()
    expect(switchApiProfileProvider(profile, 'custom-test', { id: 'custom-test', name: '测试', submit: { path: 'images/generations' } }).responseFormatB64Json).toBeUndefined()
    const disabled = normalizeApiProfile({ ...profile, responseFormatB64Json: false })
    const other = switchApiProfileProvider(disabled, 'openai')
    expect(switchApiProfileProvider(other, provider).responseFormatB64Json).toBeFalsy()
  })

  it('defaults Base64 by official domain and preserves explicit choices', () => {
    for (const baseUrl of ['https://api.x.ai/v1', 'https://ark.cn-beijing.volces.com/api/v3', 'https://ark.ap-southeast.bytepluses.com/api/v3', 'https://ark.eu-west.bytepluses.com/api/v3']) {
      expect(shouldReturnBase64({ baseUrl })).toBe(true)
      expect(shouldReturnBase64(normalizeApiProfile({ baseUrl, responseFormatB64Json: false }))).toBe(false)
    }
    for (const baseUrl of ['https://example.com/v1', 'https://api.x.ai.example.com/v1', 'https://fakevolces.com', 'https://bytepluses.com.example.org', 'invalid']) {
      expect(shouldReturnBase64({ baseUrl })).toBe(false)
    }
  })

  it('keeps automatic defaults and explicit choices distinct across repeated URL changes and reloads', () => {
    for (const choice of [undefined, true, false]) {
      let profile = createDefaultOpenAIProfile({ responseFormatB64Json: choice })
      for (const [baseUrl, automatic] of [
        ['https://example.com/v1', false],
        ['https://ark.eu-west.bytepluses.com/api/v3', true],
        ['https://other.example.com/v1', false],
        ['https://api.x.ai/v1', true],
        ['', false],
        ['https://ark.cn-beijing.volces.com/api/v3', true],
      ] as const) {
        profile = normalizeApiProfile(JSON.parse(JSON.stringify({ ...profile, baseUrl })))
        expect(profile.responseFormatB64Json).toBe(choice)
        expect(shouldReturnBase64(profile)).toBe(choice ?? automatic)
      }
    }
  })

  it('keeps streaming independent of Base64 domain defaults', () => {
    for (const apiMode of ['images', 'responses'] as const) {
      for (const streamImages of [undefined, true, false]) {
        let profile = createDefaultOpenAIProfile({ apiMode, streamImages })
        for (const baseUrl of ['https://api.x.ai/v1', 'https://ark.cn-beijing.volces.com/api/v3', 'https://ark.ap-southeast.bytepluses.com/api/v3', 'https://example.com/v1']) {
          profile = normalizeApiProfile(JSON.parse(JSON.stringify({ ...profile, baseUrl })))
          expect(profile.streamImages).toBe(streamImages ?? (apiMode === 'responses'))
          expect(shouldReturnBase64(profile)).toBe(!baseUrl.includes('example.com'))
        }
      }
    }
  })

  it('does not default to Base64 on desktop but preserves explicit choices', () => {
    platform.isTauri = true
    for (const baseUrl of ['https://api.x.ai/v1', 'https://ark.cn-beijing.volces.com/api/v3', 'https://ark.ap-southeast.bytepluses.com/api/v3']) {
      expect(shouldReturnBase64({ baseUrl })).toBe(false)
      expect(shouldReturnBase64({ baseUrl, responseFormatB64Json: true })).toBe(true)
      expect(shouldReturnBase64({ baseUrl, responseFormatB64Json: false })).toBe(false)
    }
  })
})
