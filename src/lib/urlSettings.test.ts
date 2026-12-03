import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createDefaultFalProfile,
  createDefaultOpenAIProfile,
  DEFAULT_IMAGES_MODEL,
} from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { buildSettingsFromUrlParams, clearUrlSettingParams, getExplicitUrlSettingsIds, hasUrlSettingParams } from './urlSettings'
import { buildApiUrl } from './devProxy'

afterEach(() => {
  vi.unstubAllEnvs()
})

async function importPresetConfigOnlyUrlSettings(options: { locked?: boolean, multiple?: boolean } = {}) {
  vi.resetModules()
  vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', 'true')
  if (options.locked) vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
  vi.stubEnv('VITE_DEFAULT_API_URL', 'https://default.example.com/v1')
  const apiProfiles = await import('../providers')
  const presetConfig = await import('./presetConfig')
  presetConfig.setPresetConfig({
    customProviders: [],
    profiles: options.multiple
      ? [
          apiProfiles.createDefaultOpenAIProfile({ id: 'preset-a', name: 'Preset A', isDefault: true }),
          apiProfiles.createDefaultOpenAIProfile({ id: 'preset-b', name: 'Preset B' }),
        ]
      : [apiProfiles.createDefaultOpenAIProfile()],
  })
  return import('./urlSettings')
}

describe('URL settings params', () => {
  it.each([false, true])('keeps other local settings when importing the initial API profile (changed: %s)', (changed) => {
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      colorMode: 'dark',
      enterSubmit: true,
      uiFont: 'system',
      monoFont: 'system',
      showBatchPrompt: true,
      taskCompletionNotification: true,
    })
    const params = new URLSearchParams({ settings: JSON.stringify({
      profiles: [{ ...current.profiles[0], id: undefined, ...(changed ? { apiKey: 'new-key' } : {}) }],
      colorMode: 'light',
      enterSubmit: false,
    }) })
    const next = normalizeSettings({ ...current, ...buildSettingsFromUrlParams(current, params) })
    expect(next).toEqual(normalizeSettings({
      ...current,
      profiles: next.profiles,
      customProviders: next.customProviders,
      activeProfileId: next.activeProfileId,
    }))
    if (changed) expect(next.profiles[0].apiKey).toBe('new-key')
    else expect(next).toEqual(current)
  })

  it('preserves an existing model when apiMode changes', () => {
    const current = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: 'saved', model: 'vendor/model', imageGenerationModel: '' })] })
    const switched = normalizeSettings(buildSettingsFromUrlParams(current, new URLSearchParams('profileId=saved&apiMode=responses')))
    expect(switched.profiles[0]).toMatchObject({ apiMode: 'responses', model: 'vendor/model', imageGenerationModel: '' })
  })

  it('reports only IDs explicitly included in URL settings and profileId', () => {
    const params = new URLSearchParams('profileId=preset-query-profile')
    params.set('settings', JSON.stringify({
      customProviders: [{ id: 'preset-provider' }, { name: 'No ID' }],
      profiles: [{ id: 'preset-json-profile' }, { provider: 'openai' }],
    }))

    expect(getExplicitUrlSettingsIds(params)).toEqual({
      providerIds: ['preset-provider'],
      profileIds: ['preset-json-profile', 'preset-query-profile'],
    })
  })

  it.each([false, true])('creates and activates a new OpenAI profile for legacy URL params (proxy locked: %s)', (locked) => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    vi.stubEnv('VITE_API_PROXY_LOCKED', String(locked))
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1&apiKey=test-key')),
    })

    expect(next.profiles).toHaveLength(2)
    expect(next.activeProfileId).not.toBe(current.activeProfileId)
    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)).toMatchObject({
      name: 'URL 参数配置',
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      model: DEFAULT_IMAGES_MODEL,
    })
  })

  it('uses and updates the profile ID from an OpenAI share URL', () => {
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const first = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('profileId=shared-openai&apiUrl=https://api.example.com/v1&model=model-v1')),
    })
    const second = normalizeSettings({
      ...first,
      ...buildSettingsFromUrlParams(first, new URLSearchParams('profileId=shared-openai&apiUrl=https://api.example.com/v2&model=model-v2')),
    })

    expect(second.profiles.filter((profile) => profile.id === 'shared-openai')).toHaveLength(1)
    expect(second.profiles.find((profile) => profile.id === 'shared-openai')).toMatchObject({
      baseUrl: 'https://api.example.com/v2/v1',
      model: 'model-v2',
    })
  })

  it('switches an existing proxy profile to direct access when a same-ID share URL includes apiUrl', () => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'false')
    const existingProfile = createDefaultOpenAIProfile({
      id: 'shared-openai',
      name: 'Existing OpenAI',
      baseUrl: 'https://old.example.com/v1',
      apiKey: 'existing-key',
      model: 'existing-responses-model',
      timeout: 900,
      apiMode: 'responses',
      apiProxy: true,
      responseFormatB64Json: true,
    })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultOpenAIProfile(), existingProfile],
      activeProfileId: DEFAULT_SETTINGS.activeProfileId,
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('profileId=shared-openai&apiUrl=https://new.example.com/v1&profileName=Shared')),
    })

    expect(next.activeProfileId).toBe(existingProfile.id)
    expect(next.profiles.find((profile) => profile.id === existingProfile.id)).toMatchObject({
      name: 'Shared',
      baseUrl: 'https://new.example.com/v1',
      apiKey: 'existing-key',
      model: 'existing-responses-model',
      timeout: 900,
      apiMode: 'responses',
      apiProxy: false,
      responseFormatB64Json: true,
    })
  })

  it('generates unique IDs for ID-less profiles in settings URLs', () => {
    const params = new URLSearchParams()
    params.set('settings', JSON.stringify({
      customProviders: [{ id: 'url-provider', name: 'URL Provider', submit: { path: 'generate' } }],
      profiles: [
        { provider: 'url-provider', model: 'model-a' },
        { provider: 'url-provider', model: 'model-b' },
      ],
    }))

    const next = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...buildSettingsFromUrlParams(DEFAULT_SETTINGS, params),
    })
    const ids = next.profiles.map((profile) => profile.id)

    expect(ids).toHaveLength(2)
    expect(new Set(ids).size).toBe(2)
  })

  it('uses model from URL params for OpenAI profiles', () => {
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1&apiKey=test-key&model=custom-image-model')),
    })

    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      model: 'custom-image-model',
      apiMode: 'images',
    })
  })

  it('uses reasoning effort from URL params for Responses profiles', () => {
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiMode=responses&reasoningEffort=max')),
    })

    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)).toMatchObject({
      apiMode: 'responses',
      reasoningEffort: 'max',
    })
  })

  it('uses the image generation model from URL params for Responses profiles', () => {
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiMode=responses&imageGenerationModel=gpt-image-2.5-flare')),
    })

    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)).toMatchObject({
      apiMode: 'responses',
      imageGenerationModel: 'gpt-image-2.5-flare',
    })
  })

  it.each(['', '   ', ' gpt-image-2.5-flare '])('preserves explicit image generation model %j in new and same-ID URL imports', (model) => {
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const params = new URLSearchParams({ apiMode: 'responses', imageGenerationModel: model })
    const created = normalizeSettings(buildSettingsFromUrlParams(current, params))
    expect(created.profiles.find((profile) => profile.id === created.activeProfileId)?.imageGenerationModel).toBe(model.trim())

    const profile = createDefaultOpenAIProfile({ id: 'shared-responses', apiMode: 'responses', imageGenerationModel: 'custom-image-model' })
    const existing = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    params.set('profileId', profile.id)
    const updated = normalizeSettings(buildSettingsFromUrlParams(existing, params))
    expect(updated.profiles).toHaveLength(1)
    expect(updated.profiles[0].imageGenerationModel).toBe(model.trim())
  })

  it.each(['', '   '])('preserves blank image generation model %j in JSON settings imports', (model) => {
    const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [
      createDefaultOpenAIProfile({ id: 'shared-responses', apiMode: 'responses', imageGenerationModel: model }),
    ] }) })
    const next = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, params))
    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)?.imageGenerationModel).toBe('')
  })

  it.each(['query', 'json'])('preserves blank image generation models in preset-only %s imports', async (source) => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings()
    const profile = createDefaultOpenAIProfile({ apiMode: 'responses', imageGenerationModel: 'custom-image-model' })
    const current = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    for (const model of ['', '   ']) {
      const params = new URLSearchParams(source === 'query'
        ? { imageGenerationModel: model }
        : { settings: JSON.stringify({ profiles: [{ provider: 'openai', imageGenerationModel: model }] }) })
      const next = normalizeSettings(buildSettingsFromUrlParams(current, params))
      expect(next.profiles[0].imageGenerationModel).toBe('')
    }
  })

  it('preserves an existing image generation model when the URL omits it', () => {
    const profile = createDefaultOpenAIProfile({ id: 'shared-responses', apiMode: 'responses', imageGenerationModel: 'custom-image-model' })
    const current = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    const next = normalizeSettings(buildSettingsFromUrlParams(current, new URLSearchParams({ profileId: profile.id, apiMode: 'responses' })))
    expect(next.profiles[0].imageGenerationModel).toBe('custom-image-model')
  })

  it('uses profile name from URL params for OpenAI profiles', () => {
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1&apiKey=test-key&profileName=测试配置')),
    })

    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)).toMatchObject({
      name: '测试配置',
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
    })
  })

  it('creates a separate profile when the API URL trailing slash differs', () => {
    const existingProfile = createDefaultOpenAIProfile({
      id: 'existing-openai',
      name: 'Existing OpenAI',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
    })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultOpenAIProfile(), existingProfile],
      activeProfileId: DEFAULT_SETTINGS.activeProfileId,
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1/&apiKey=test-key')),
    })

    expect(next.profiles).toHaveLength(3)
    expect(next.activeProfileId).not.toBe(existingProfile.id)
    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)?.baseUrl).toBe('https://api.example.com/v1/')
  })

  it('creates a separate profile when URL profile name differs', () => {
    const existingProfile = createDefaultOpenAIProfile({
      id: 'existing-openai',
      name: 'Existing OpenAI',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
    })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultOpenAIProfile(), existingProfile],
      activeProfileId: DEFAULT_SETTINGS.activeProfileId,
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1/&apiKey=test-key&profileName=URL Profile')),
    })
    const activeProfile = next.profiles.find((profile) => profile.id === next.activeProfileId)

    expect(next.profiles).toHaveLength(3)
    expect(next.activeProfileId).not.toBe(existingProfile.id)
    expect(activeProfile).toMatchObject({
      name: 'URL Profile',
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1/',
      apiKey: 'test-key',
    })
  })

  it('creates a separate profile when URL codex CLI option differs', () => {
    const existingProfile = createDefaultOpenAIProfile({
      id: 'existing-openai',
      name: 'Existing OpenAI',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      codexCli: false,
    })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultOpenAIProfile(), existingProfile],
      activeProfileId: DEFAULT_SETTINGS.activeProfileId,
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1/&apiKey=test-key&codexCli=true')),
    })
    const activeProfile = next.profiles.find((profile) => profile.id === next.activeProfileId)

    expect(next.profiles).toHaveLength(3)
    expect(next.activeProfileId).not.toBe(existingProfile.id)
    expect(activeProfile).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1/',
      apiKey: 'test-key',
      codexCli: true,
    })
  })

  it('creates a separate profile when URL streaming options differ', () => {
    const existingProfile = createDefaultOpenAIProfile({
      id: 'existing-openai',
      name: 'Existing OpenAI',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      streamImages: true,
      streamPartialImages: 0,
    })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultOpenAIProfile(), existingProfile],
      activeProfileId: DEFAULT_SETTINGS.activeProfileId,
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1/&apiKey=test-key&streamImages=true&streamPartialImages=3')),
    })
    const activeProfile = next.profiles.find((profile) => profile.id === next.activeProfileId)

    expect(next.profiles).toHaveLength(3)
    expect(next.activeProfileId).not.toBe(existingProfile.id)
    expect(activeProfile).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1/',
      apiKey: 'test-key',
      streamImages: true,
      streamPartialImages: 3,
    })
  })

  it('creates an OpenAI profile from legacy params even when fal is active', () => {
    const falProfile = createDefaultFalProfile({ id: 'fal-active', apiKey: 'fal-key' })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [falProfile],
      activeProfileId: falProfile.id,
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1&apiKey=openai-key')),
    })

    expect(next.profiles).toHaveLength(2)
    expect(next.profiles.find((profile) => profile.id === next.activeProfileId)).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'openai-key',
    })
  })

  it('applies the codex CLI query parameter to a requested custom profile', () => {
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [{
        id: 'custom-provider',
        name: 'Custom Provider',
        submit: { path: 'images/generations' },
      }],
      profiles: [{
        ...createDefaultOpenAIProfile({ id: 'custom-profile' }),
        provider: 'custom-provider',
        apiProxy: true,
        codexCli: false,
      }],
      activeProfileId: 'custom-profile',
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('profileId=custom-profile&codexCli=true&apiUrl=https://example.test')),
    })

    expect(next.profiles).toHaveLength(1)
    expect(next.activeProfileId).toBe('custom-profile')
    expect(next.profiles[0]).toEqual({ ...current.profiles[0], apiProxy: true, codexCli: true })
  })

  it('applies the transparent background method to the active fal profile', () => {
    const falProfile = createDefaultFalProfile({ id: 'fal-profile' })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [falProfile],
      activeProfileId: falProfile.id,
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('transparentBackgroundMethod=local')),
    })

    expect(next.profiles[0].transparentBackgroundMethod).toBe('local')
  })

  it('applies the transparent background method to a requested custom profile', () => {
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [{ id: 'custom-provider', name: 'Custom Provider', submit: { path: 'images/generations' } }],
      profiles: [{
        ...createDefaultOpenAIProfile({ id: 'custom-profile' }),
        provider: 'custom-provider',
      }],
      activeProfileId: 'custom-profile',
    })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('profileId=custom-profile&transparentBackgroundMethod=local')),
    })

    expect(next.activeProfileId).toBe('custom-profile')
    expect(next.profiles[0].transparentBackgroundMethod).toBe('local')
  })

  it('clears known URL setting params without touching unrelated params', () => {
    const params = new URLSearchParams('reasoningEffort=high&transparentBackgroundMethod=local&foo=bar')

    expect(hasUrlSettingParams(params)).toBe(true)
    clearUrlSettingParams(params)

    expect(params.toString()).toBe('foo=bar')
  })

  it('imports settings with custom providers from URL params', () => {
    const importedSettings = {
      customProviders: [{
        id: 'custom-json',
        name: 'Custom JSON',
        submit: {
          path: 'images/generations',
          method: 'POST',
          contentType: 'json',
          body: { model: '$profile.model', prompt: '$prompt' },
          result: { imageUrlPaths: ['data.*.url'], b64JsonPaths: [] },
        },
      }],
      profiles: [{
        id: 'custom-profile',
        name: 'Custom Profile',
        provider: 'custom-json',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'custom-key',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
    }
    const params = new URLSearchParams()
    params.set('settings', JSON.stringify(importedSettings))

    const next = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...buildSettingsFromUrlParams(DEFAULT_SETTINGS, params),
    })

    expect(next.customProviders).toHaveLength(1)
    expect(next.customProviders[0]).toMatchObject({ id: 'custom-json', name: 'Custom JSON' })
    expect(next.activeProfileId).toBe('custom-profile')
    expect(next.profiles[0]).toMatchObject({
      id: 'custom-profile',
      provider: 'custom-json',
      apiKey: 'custom-key',
      model: 'custom-model',
    })
  })

  it('activates the first profile imported from URL settings when current settings are customized', () => {
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultOpenAIProfile({
        id: 'current-openai',
        name: 'Current OpenAI',
        baseUrl: 'https://current.example.com/v1',
        apiKey: 'current-key',
        model: 'current-model',
      })],
      activeProfileId: 'current-openai',
    })
    const importedSettings = {
      customProviders: [{
        id: 'custom-json',
        name: 'Custom JSON',
        submit: {
          path: 'images/generations',
          method: 'POST',
          contentType: 'json',
          body: { model: '$profile.model', prompt: '$prompt' },
          result: { imageUrlPaths: ['data.*.url'], b64JsonPaths: [] },
        },
      }],
      profiles: [{
        id: 'custom-profile',
        name: 'Custom Profile',
        provider: 'custom-json',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'custom-key',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
    }
    const params = new URLSearchParams()
    params.set('settings', JSON.stringify(importedSettings))

    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, params),
    })
    const activeProfile = next.profiles.find((profile) => profile.id === next.activeProfileId)

    expect(next.activeProfileId).not.toBe('current-openai')
    expect(activeProfile).toMatchObject({
      provider: 'custom-json',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'custom-key',
      model: 'custom-model',
    })
  })

  it('imports custom provider settings wrapper from URL params', () => {
    const params = new URLSearchParams()
    params.set('settings', JSON.stringify({
      version: 1,
      settings: {
        customProviders: [{
          id: 'wrapped-custom',
          name: 'Wrapped Custom',
          submit: {
            path: 'images/generations',
            method: 'POST',
            contentType: 'json',
            body: { model: '$profile.model', prompt: '$prompt' },
            result: { imageUrlPaths: ['data.*.url'], b64JsonPaths: [] },
          },
        }],
        profiles: [{
          id: 'wrapped-profile',
          name: 'Wrapped Profile',
          provider: 'wrapped-custom',
          baseUrl: 'https://wrapped.example.com/v1',
          apiKey: 'wrapped-key',
          model: 'wrapped-model',
          timeout: 300,
          apiMode: 'images',
          codexCli: false,
          apiProxy: false,
        }],
      },
    }))

    const next = normalizeSettings({
      ...DEFAULT_SETTINGS,
      ...buildSettingsFromUrlParams(DEFAULT_SETTINGS, params),
    })

    expect(next.customProviders).toHaveLength(1)
    expect(next.customProviders[0]).toMatchObject({ id: 'wrapped-custom', name: 'Wrapped Custom' })
    expect(next.profiles).toHaveLength(1)
    expect(next.profiles[0]).toMatchObject({
      id: 'wrapped-profile',
      provider: 'wrapped-custom',
      baseUrl: 'https://wrapped.example.com/v1',
      apiKey: 'wrapped-key',
      model: 'wrapped-model',
    })
  })

  it('patches the active profile instead of creating a new one when only default config is shown', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings()
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('apiUrl=https://api.example.com/v1&apiKey=test-key&model=custom-model&profileName=导入配置&apiMode=responses')),
    })

    expect(next.profiles).toHaveLength(1)
    expect(next.customProviders).toHaveLength(0)
    expect(next.activeProfileId).toBe(current.activeProfileId)
    expect(next.profiles[0]).toMatchObject({
      id: current.activeProfileId,
      provider: 'openai',
      name: '导入配置',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'test-key',
      model: 'custom-model',
      apiMode: 'responses',
    })
  })

  it('ignores imported custom providers and non-default provider profiles when only default config is shown', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings()
    const importedSettings = {
      customProviders: [{
        id: 'custom-json',
        name: 'Custom JSON',
        submit: {
          path: 'images/generations',
          method: 'POST',
          contentType: 'json',
          body: { model: '$profile.model', prompt: '$prompt' },
          result: { imageUrlPaths: ['data.*.url'], b64JsonPaths: [] },
        },
      }],
      profiles: [{
        id: 'custom-profile',
        name: 'Custom Profile',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: 'custom-key',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
    }
    const params = new URLSearchParams()
    params.set('settings', JSON.stringify(importedSettings))

    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, params),
    })

    expect(next.profiles).toHaveLength(1)
    expect(next.customProviders).toHaveLength(0)
    expect(next.activeProfileId).toBe(current.activeProfileId)
    expect(next.profiles[0]).toMatchObject({
      provider: 'openai',
      baseUrl: current.profiles[0].baseUrl,
      apiKey: current.profiles[0].apiKey,
      model: current.profiles[0].model,
    })
  })

  it('patches from a matching imported profile without importing custom providers when only default config is shown', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings()
    const importedSettings = {
      customProviders: [{
        id: 'custom-json',
        name: 'Custom JSON',
        submit: {
          path: 'images/generations',
          method: 'POST',
          contentType: 'json',
          body: { model: '$profile.model', prompt: '$prompt' },
          result: { imageUrlPaths: ['data.*.url'], b64JsonPaths: [] },
        },
      }],
      profiles: [{
        name: 'Custom Profile',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: 'custom-key',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }, {
        name: 'OpenAI Profile',
        provider: 'openai',
        baseUrl: 'https://openai.example.com/v1',
        apiKey: 'openai-key',
        model: 'openai-model',
        timeout: 120,
        apiMode: 'responses',
        codexCli: true,
        apiProxy: true,
      }],
    }
    const params = new URLSearchParams()
    params.set('settings', JSON.stringify(importedSettings))

    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, params),
    })

    expect(next.profiles).toHaveLength(1)
    expect(next.customProviders).toHaveLength(0)
    expect(next.activeProfileId).toBe(current.activeProfileId)
    expect(next.profiles[0]).toMatchObject({
      id: current.activeProfileId,
      provider: 'openai',
      name: 'OpenAI Profile',
      baseUrl: 'https://openai.example.com/v1',
      apiKey: 'openai-key',
      model: 'openai-model',
      timeout: 120,
      apiMode: 'responses',
      codexCli: true,
      apiProxy: true,
    })
  })

  it('does not switch away from the default custom provider when only default config is shown', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings()
    const customProvider = {
      id: 'custom-default',
      name: 'Custom Default',
      submit: {
        path: 'images/generations',
        method: 'POST' as const,
        contentType: 'json' as const,
        body: { model: '$profile.model', prompt: '$prompt' },
        result: { imageUrlPaths: ['data.*.url'], b64JsonPaths: [] },
      },
    }
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [customProvider],
      profiles: [{
        ...createDefaultOpenAIProfile({ id: 'custom-default-profile' }),
        name: 'Custom Default Profile',
        provider: customProvider.id,
        baseUrl: 'https://custom-default.example.com/v1',
        apiKey: 'custom-default-key',
        model: 'custom-default-model',
      }],
      activeProfileId: 'custom-default-profile',
    })
    const policy = await import('./presetConfig')
    policy.setPresetConfig({ customProviders: current.customProviders, profiles: current.profiles })
    const params = new URLSearchParams()
    params.set('settings', JSON.stringify({
      customProviders: [{
        id: 'another-custom',
        name: 'Another Custom',
        submit: customProvider.submit,
      }],
      profiles: [{
        name: 'Ignored OpenAI',
        provider: 'openai',
        baseUrl: 'https://openai.example.com/v1',
        apiKey: 'openai-key',
        model: 'openai-model',
        timeout: 120,
        apiMode: 'responses',
        codexCli: true,
        apiProxy: true,
      }, {
        name: 'Patched Custom Default',
        provider: customProvider.id,
        baseUrl: 'https://patched-custom.example.com/v1',
        apiKey: 'patched-custom-key',
        model: 'patched-custom-model',
        timeout: 240,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
    }))
    params.set('codexCli', 'true')

    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, params),
    })

    expect(next.customProviders).toHaveLength(1)
    expect(next.customProviders[0].id).toBe(customProvider.id)
    expect(next.profiles).toHaveLength(1)
    expect(next.activeProfileId).toBe(current.activeProfileId)
    expect(next.profiles[0]).toMatchObject({
      id: current.activeProfileId,
      provider: customProvider.id,
      name: 'Patched Custom Default',
      baseUrl: 'https://patched-custom.example.com/v1',
      apiKey: 'patched-custom-key',
      model: 'patched-custom-model',
      timeout: 240,
      apiMode: 'images',
      codexCli: true,
    })
  })

  it('patches and activates the preset profile selected by profileId', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings({ multiple: true })
    const profileA = createDefaultOpenAIProfile({
      id: 'preset-a',
      name: 'Preset A',
      apiKey: 'key-a',
      model: 'model-a',
      isDefault: true,
    })
    const profileB = createDefaultOpenAIProfile({
      id: 'preset-b',
      name: 'Preset B',
      apiKey: 'key-b',
      model: 'model-b',
    })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [profileA, profileB],
      activeProfileId: profileA.id,
    })
    const params = new URLSearchParams('profileId=preset-b&apiUrl=https://preset-b.example.com/v1')
    params.set('settings', JSON.stringify({
      profiles: [{
        id: 'preset-b',
        provider: 'openai',
        model: 'patched-model-b',
        timeout: 240,
        transparentBackgroundMethod: 'local',
      }],
    }))

    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, params),
    })

    expect(next.activeProfileId).toBe(profileB.id)
    expect(next.profiles.find((profile) => profile.id === profileA.id)).toMatchObject({
      name: 'Preset A',
      apiKey: 'key-a',
      model: 'model-a',
    })
    expect(next.profiles.find((profile) => profile.id === profileB.id)).toMatchObject({
      name: 'Preset B',
      baseUrl: 'https://preset-b.example.com/v1',
      apiKey: '',
      model: 'patched-model-b',
      timeout: 240,
      transparentBackgroundMethod: 'local',
    })
  })

  it('applies the transparent background method in preset-only mode', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings()
    const current = normalizeSettings(DEFAULT_SETTINGS)
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams('transparentBackgroundMethod=local')),
    })

    expect(next.profiles[0].transparentBackgroundMethod).toBe('local')
  })

  it.each([
    ['google', 'https://example.com', 'https://example.com', 'https://example.com/v1beta/models/example:generateContent'],
    ['google', 'https://example.com/proxy', 'https://example.com/proxy/v1beta', 'https://example.com/proxy/v1beta/models/example:generateContent'],
    ['google', 'https://example.com/v1beta', 'https://example.com/v1beta', 'https://example.com/v1beta/models/example:generateContent'],
    ['google', 'https://example.com/proxy/', 'https://example.com/proxy/', 'https://example.com/proxy/models/example:generateContent'],
    ['openai', 'https://example.com/proxy', 'https://example.com/proxy/v1', 'https://example.com/proxy/v1/images/generations'],
  ] as const)('uses the target provider API version for preset-only URL imports: %s %s', async (provider, baseUrl, expectedBaseUrl, expectedRequestUrl) => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings()
    const presetConfig = await import('./presetConfig')
    const profile = createDefaultOpenAIProfile({ id: 'preset-target', provider })
    presetConfig.setPresetConfig({ customProviders: [], profiles: [profile] })
    const current = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    const next = normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams({ profileId: profile.id, apiUrl: baseUrl })),
    })

    expect(next.profiles).toHaveLength(1)
    expect(next.activeProfileId).toBe(profile.id)
    expect(next.profiles[0]).toMatchObject({ provider, baseUrl: expectedBaseUrl })
    expect(buildApiUrl(next.profiles[0].baseUrl, provider === 'google' ? 'models/example:generateContent' : 'images/generations', null, false, provider === 'google' ? 'v1beta' : 'v1')).toBe(expectedRequestUrl)
  })

  it('preserves a trailing slash when overriding a custom preset API URL', async () => {
    vi.resetModules()
    vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', 'true')
    const apiProfiles = await import('../providers')
    const presetConfig = await import('./presetConfig')
    const provider = {
      id: 'custom-preset',
      name: 'Custom Preset',
      submit: { path: 'custom/image-tasks' },
    }
    const profile = apiProfiles.createDefaultOpenAIProfile({
      id: 'custom-preset-profile',
      provider: provider.id,
      baseUrl: 'https://old.example.com/',
      apiMode: 'images',
    })
    presetConfig.setPresetConfig({ customProviders: [provider], profiles: [profile] })
    const { buildSettingsFromUrlParams } = await import('./urlSettings')
    const current = apiProfiles.normalizeSettings({
      ...apiProfiles.DEFAULT_SETTINGS,
      customProviders: [provider],
      profiles: [profile],
      activeProfileId: profile.id,
    })

    const next = apiProfiles.normalizeSettings({
      ...current,
      ...buildSettingsFromUrlParams(current, new URLSearchParams(
        'profileId=custom-preset-profile&apiUrl=https://new.example.com/',
      )),
    })

    expect(next.profiles[0].baseUrl).toBe('https://new.example.com/')
  })

  it('ignores a same-ID settings profile with a conflicting provider in preset-only mode', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings({ multiple: true })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [
        createDefaultOpenAIProfile({ id: 'preset-a', isDefault: true }),
        createDefaultOpenAIProfile({ id: 'preset-b', model: 'original-model' }),
      ],
      activeProfileId: 'preset-a',
    })
    const params = new URLSearchParams('profileId=preset-b&apiKey=query-key')
    params.set('settings', JSON.stringify({
      profiles: [{
        id: 'preset-b',
        provider: 'fal',
        apiKey: 'json-key',
        model: 'conflicting-model',
      }],
    }))

    expect(buildSettingsFromUrlParams(current, params)).toEqual({})
  })

  it('does not fall back to another settings profile when the requested preset ID is missing', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings({ multiple: true })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [
        createDefaultOpenAIProfile({ id: 'preset-a', isDefault: true }),
        createDefaultOpenAIProfile({ id: 'preset-b', model: 'original-model' }),
      ],
      activeProfileId: 'preset-a',
    })
    const params = new URLSearchParams('profileId=preset-b&apiKey=query-key')
    params.set('settings', JSON.stringify({
      profiles: [{
        id: 'other-profile',
        provider: 'openai',
        apiKey: 'json-key',
        model: 'fallback-model',
      }],
    }))

    expect(buildSettingsFromUrlParams(current, params)).toEqual({})
  })

  it('ignores an invalid explicit profileId in preset-only mode', async () => {
    const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings({ multiple: true })
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [
        createDefaultOpenAIProfile({ id: 'preset-a', apiKey: 'key-a', isDefault: true }),
        createDefaultOpenAIProfile({ id: 'preset-b', apiKey: 'key-b' }),
      ],
      activeProfileId: 'preset-a',
    })

    expect(buildSettingsFromUrlParams(current, new URLSearchParams(
      'profileId=missing-preset&apiKey=changed-key',
    ))).toEqual({})
  })
})

describe('additional profile URL parameters', () => {
  const query = 'svgModel=svg-author&svgReasoningEffort=high&responseFormatB64Json=false&timeout=120'
  const expected = { svgModel: 'svg-author', svgReasoningEffort: 'high', responseFormatB64Json: false, timeout: 120 }

  it('imports and reuses equivalent profiles without discarding parameter differences', () => {
    const first = normalizeSettings(buildSettingsFromUrlParams(DEFAULT_SETTINGS, new URLSearchParams(query)))
    expect(first.profiles.find((p) => p.id === first.activeProfileId)).toMatchObject(expected)
    const second = normalizeSettings(buildSettingsFromUrlParams(first, new URLSearchParams(query)))
    expect(second.activeProfileId).toBe(first.activeProfileId)
    expect(second.profiles).toHaveLength(first.profiles.length)
    const changed = normalizeSettings(buildSettingsFromUrlParams(second, new URLSearchParams(query.replace('high', 'low'))))
    expect(changed.activeProfileId).not.toBe(second.activeProfileId)
    expect(changed.profiles.find((p) => p.id === changed.activeProfileId)?.svgReasoningEffort).toBe('low')
  })

  it('patches selected profiles and ignores malformed values', () => {
    const profile = createDefaultOpenAIProfile({ id: 'selected', ...expected, svgReasoningEffort: 'high' })
    const current = normalizeSettings({ profiles: [profile] })
    const params = new URLSearchParams('profileId=selected&svgModel=&svgReasoningEffort=&responseFormatB64Json=oops&timeout=NaN')
    const result = normalizeSettings(buildSettingsFromUrlParams(current, params))
    expect(result.profiles[0]).toMatchObject({ responseFormatB64Json: false, timeout: 120 })
    expect(result.profiles[0].svgModel).toBeUndefined()
    expect(result.profiles[0].svgReasoningEffort).toBeUndefined()
  })

  it.each([false, true])('respects preset parameter locking: %s', async (locked) => {
    const mod = await importPresetConfigOnlyUrlSettings({ locked })
    const profiles = await import('../providers')
    const current = profiles.normalizeSettings({ profiles: [profiles.createDefaultOpenAIProfile()] })
    const result = profiles.normalizeSettings({ ...current, ...mod.buildSettingsFromUrlParams(current, new URLSearchParams(query)) })
    if (locked) expect(result.profiles[0]).toEqual(current.profiles[0])
    else expect(result.profiles[0]).toMatchObject(expected)
  })

  it('recognizes and removes all additional URL keys', () => {
    const params = new URLSearchParams(query + '&keep=1')
    expect(hasUrlSettingParams(params)).toBe(true)
    clearUrlSettingParams(params)
    expect(params.toString()).toBe('keep=1')
  })
})

it.each([false, true])('预置配置拒绝 provider 不匹配的链接，参数锁定 %s', async (locked) => {
  const { buildSettingsFromUrlParams } = await importPresetConfigOnlyUrlSettings({ locked, multiple: true })
  const current = normalizeSettings({ profiles: [{ id: 'preset-a' }, { id: 'preset-b', apiKey: 'saved' }] })
  const params = new URLSearchParams({ profileId: 'preset-b', provider: 'new-api', apiKey: 'example', model: 'example',
    settings: JSON.stringify({ profiles: [{ id: 'preset-b', provider: 'openai', apiKey: 'json-key' }] }) })
  expect(buildSettingsFromUrlParams(current, params)).toEqual({})
})

it.each([true, false])('同 ID 配置切换到显式指定的 New API，链接包含地址 %s', (includeUrl) => {
  const current = normalizeSettings({ profiles: [{ id: 'saved', provider: 'openai', baseUrl: 'https://example.test/v1/tenant/v1beta/' }] })
  const params = new URLSearchParams({ profileId: 'saved', provider: 'new-api' })
  if (includeUrl) params.set('apiUrl', 'https://example.test/v1/other/v1beta')
  const next = buildSettingsFromUrlParams(current, params)
  expect(next.profiles).toHaveLength(1)
  expect(next.profiles?.[0]).toMatchObject({
    id: 'saved', provider: 'new-api', baseUrl: includeUrl ? 'https://example.test/v1/other' : '',
  })
})

it('忽略无效的显式 provider，且 ?settings= 混用平铺 apiKey 不新建多余配置', () => {
  const current = normalizeSettings({ profiles: [{ id: 'saved', provider: 'openai', baseUrl: 'https://a.example.test/v1' }] })
  expect(buildSettingsFromUrlParams(current, new URLSearchParams({ provider: 'googel', model: 'example' }))).toEqual({})

  const mixed = new URLSearchParams({
    settings: JSON.stringify({ profiles: [{ name: 'Google', provider: 'google', baseUrl: 'https://g.example.test/v1beta', model: 'gemini-nano-banana-2.1' }] }),
    apiKey: 'AIza-test',
  })
  const next = buildSettingsFromUrlParams(current, mixed)
  expect(next.profiles).toHaveLength(2)
  expect(next.profiles?.find((p) => p.id === next.activeProfileId)).toMatchObject({ provider: 'google', apiKey: 'AIza-test' })
})

it.each([false, true])('锁定预置仅接受同一连接目标的 Key，仅预置 %s', async (only) => {
  vi.resetModules()
  vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
  vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', String(only))
  const policy = await import('./presetConfig')
  const urls = await import('./urlSettings')
  const { describeImportLink } = await import('./importLink')
  const same = 'https://preset.example.test/gateway/v1'
  const other = 'https://other.example.test/gateway/v1'
  const current = normalizeSettings({ profiles: [{ id: 'target', provider: 'new-api', baseUrl: same, apiKey: 'saved' }] })
  policy.setPresetConfig({ customProviders: [], profiles: current.profiles })
  for (const address of [undefined, 'https://preset.example.test/gateway', other, 'https://preset.example.test/other']) {
    const accepted = address === undefined || address === 'https://preset.example.test/gateway'
    const target = { id: 'target', provider: 'new-api', baseUrl: address, apiKey: 'replacement' }
    const settings = JSON.stringify({ profiles: [target] })
    for (const params of [
      new URLSearchParams({ profileId: 'target', provider: 'new-api', apiKey: 'replacement', ...(address !== undefined && { apiUrl: address }) }),
      new URLSearchParams({ settings }),
      new URLSearchParams({ settings, profileId: 'target' }),
      new URLSearchParams({ profileId: 'target', apiKey: 'replacement', settings: JSON.stringify({ profiles: [{ baseUrl: address }] }) }),
      new URLSearchParams({ settings: JSON.stringify({ profiles: [{ id: 'target', baseUrl: address, apiKey: 'replacement' }] }) }),
    ]) {
      const patch = urls.buildSettingsFromUrlParams(current, params)
      if (accepted) expect(patch.profiles?.[0]).toMatchObject({ provider: 'new-api', baseUrl: same, apiKey: 'replacement' })
      else {
        expect(patch).toEqual({})
        expect(describeImportLink(params, current).hasConfigChanges).toBe(false)
      }
    }
  }
  for (const [json, flat] of [[same, other], [other, same]]) {
    const params = new URLSearchParams({ apiKey: 'replacement', apiUrl: flat,
      settings: JSON.stringify({ profiles: [{ id: 'target', provider: 'new-api', baseUrl: json }] }) })
    expect(urls.buildSettingsFromUrlParams(current, params)).toEqual({})
  }
  for (const query of ['apiKey=replacement', 'profileId=target&apiKey=replacement']) {
    expect(urls.buildSettingsFromUrlParams(current, new URLSearchParams(query)).profiles?.[0])
      .toMatchObject({ provider: 'new-api', apiKey: 'replacement' })
  }
})

it('锁定预置配置拒绝不同服务商的显式更新，避免写入错误凭据', async () => {
  vi.resetModules()
  vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
  const presetConfig = await import('./presetConfig')
  const settingsSchema = await import('../store/settingsSchema')
  const urlSettings = await import('./urlSettings')
  const preset = settingsSchema.normalizeSettings({ profiles: [{ id: 'preset-g', name: 'Google', provider: 'google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-nano-banana-2.1' }] }).profiles[0]
  presetConfig.setPresetConfig({ customProviders: [], profiles: [preset] })
  try {
    const current = settingsSchema.normalizeSettings({ profiles: [{ ...preset, apiKey: 'keep-me' }] })
    const params = new URLSearchParams({ profileId: 'preset-g', provider: 'openai', apiKey: 'wrong-key' })
    expect(urlSettings.buildSettingsFromUrlParams(current, params)).toEqual({})
  } finally {
    presetConfig.setPresetConfig(null)
    vi.unstubAllEnvs()
  }
})

describe('全部内置服务商的 URL 配置', () => {
  it.each([
    ['openai', 'relay', 'relay/v1'], ['google', 'relay', 'relay/v1beta'], ['xai', 'relay', 'relay/v1'],
    ['bytedance', 'relay', 'relay/v3'], ['new-api', 'relay/api/v3/', 'relay'],
    ['sb2api-async', 'relay', 'relay/v1'], ['fal', 'relay///', 'relay'],
  ])('按 %s 的地址规则定向更新、导入并清理查询参数', (provider, path, expected) => {
    const base = 'https://example.test/'
    const initial = normalizeSettings({ profiles: [{ id: 'target', provider: provider === 'openai' ? 'fal' : 'openai', baseUrl: base + path, apiKey: 'saved' }] })
    const params = new URLSearchParams({ profileId: 'target', provider, keep: '1', apiUrl: base + path })
    expect(buildSettingsFromUrlParams(initial, params).profiles).toEqual([
      expect.objectContaining({ id: 'target', provider, baseUrl: base + expected, apiKey: 'saved' }),
    ])
    params.delete('profileId')
    const created = normalizeSettings(buildSettingsFromUrlParams(initial, params))
    expect(created.profiles.find((item) => item.id === created.activeProfileId)).toMatchObject({ provider, baseUrl: base + expected })
    params.set('profileId', 'target')
    params.set('apiKey', 'replacement')
    expect(buildSettingsFromUrlParams(initial, params).profiles).toMatchObject([{ id: 'target', provider, apiKey: 'replacement' }])
    clearUrlSettingParams(params)
    expect(params.toString()).toBe('keep=1')
  })

  it('显式指定同一服务商时规整已有地址，并保留链接省略的字段', () => {
    const current = normalizeSettings({ profiles: [{ id: 'existing', provider: 'new-api', baseUrl: 'https://example.test/relay/v1', model: 'saved' }] })
    const next = buildSettingsFromUrlParams(current, new URLSearchParams('profileId=existing&provider=new-api&apiKey=example'))
    expect(next.profiles?.[0]).toMatchObject({ provider: 'new-api', baseUrl: 'https://example.test/relay', model: 'saved', apiKey: 'example' })
  })

  it('仅通过 profileId 更新非 Responses 配置的可选项', () => {
    const current = normalizeSettings({ profiles: [{ id: 'saved', provider: 'fal', model: 'example', apiKey: 'saved-key' }] })
    const next = buildSettingsFromUrlParams(current, new URLSearchParams('profileId=saved&timeout=42&showInModelList=true&transparentBackgroundMethod=local'))
    expect(next.profiles).toEqual([{ ...current.profiles[0], timeout: 42, showInModelList: true, transparentBackgroundMethod: 'local' }])
  })

  it.each([false, true])('仅预置模式按目标服务商和参数锁定状态更新，锁定 %s', async (locked) => {
    const urls = await importPresetConfigOnlyUrlSettings({ locked, multiple: true })
    for (const provider of ['openai', 'google', 'xai', 'bytedance', 'new-api', 'sb2api-async', 'fal']) {
      const current = normalizeSettings({ profiles: [{ id: 'preset-a' }, { id: 'preset-b', provider, apiKey: 'saved', timeout: 120 }] })
      const policy = await import('./presetConfig')
      policy.setPresetConfig({ profiles: current.profiles, customProviders: [] })
      const params = new URLSearchParams({ provider, profileId: 'preset-b', apiKey: 'replacement', timeout: '42' })
      const patched = urls.buildSettingsFromUrlParams(current, params)
      expect(patched.activeProfileId).toBe('preset-b')
      expect(patched.profiles?.[1]).toMatchObject({ provider, apiKey: 'replacement', timeout: locked ? 120 : 42 })
      params.set('provider', provider === 'fal' ? 'openai' : 'fal')
      expect(urls.buildSettingsFromUrlParams(current, params)).toEqual({})
    }
  })
})

it.each([false, true])('锁定配置按各服务商的实际端点接受 Key，仅预置 %s', async (only) => {
  vi.resetModules()
  vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
  vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', String(only))
  const policy = await import('./presetConfig')
  const urls = await import('./urlSettings')
  const host = 'https://api.example.test'
  for (const [provider, path, equivalent, different] of [
    ['openai', '/v1', '/v1/', '/custom/'],
    ['openai', '/custom', '/custom/v1/', '/custom/'],
    ['new-api', '/custom/v1', '/custom/api/v3/', '/other/'],
    ['google', '/custom', '/custom/v1beta/', '/custom/v1/'],
    ['xai', '/custom', '/custom/v1/', '/custom/'],
    ['bytedance', '/custom', '/custom/v3/', '/custom/v1/'],
    ['sb2api-async', '/custom', '/custom/v1/', '/custom/'],
    ['fal', '/custom', '/custom///', '/custom/v1'],
  ]) {
    const current = normalizeSettings({ profiles: [{ id: 'target', provider, baseUrl: host + path, apiKey: 'saved' }] })
    policy.setPresetConfig({ profiles: current.profiles, customProviders: [] })
    for (const address of [equivalent, different]) {
      const params = new URLSearchParams({ profileId: 'target', apiUrl: host + address, apiKey: 'replacement' })
      const patch = urls.buildSettingsFromUrlParams(current, params)
      if (address === equivalent) expect(patch.profiles?.[0]).toMatchObject({ baseUrl: host + path, apiKey: 'replacement' })
      else expect(patch).toEqual({})
    }
  }
})

it.each([true, false])('仅预置模式用 JSON 的显式 ID 选择唯一目标，锁定 %s', async (locked) => {
  const urls = await importPresetConfigOnlyUrlSettings({ locked, multiple: true })
  const policy = await import('./presetConfig')
  const current = normalizeSettings({ activeProfileId: 'a', profiles: [
    { id: 'a', provider: 'openai', baseUrl: 'https://a.example.test/v1', apiKey: 'key-a' },
    { id: 'b', provider: 'openai', baseUrl: 'https://b.example.test/v1', apiKey: 'key-b' },
  ] })
  policy.setPresetConfig({ profiles: current.profiles, customProviders: [] })
  const target = { id: 'b', provider: 'openai', baseUrl: 'https://b.example.test/v1/', apiKey: 'json-key' }
  const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ provider: 'openai', apiKey: 'anonymous' }, target] }) })
  expect(urls.buildSettingsFromUrlParams(current, params)).toMatchObject({
    activeProfileId: 'b', profiles: [current.profiles[0], { id: 'b', apiKey: 'json-key' }],
  })
  params.set('apiKey', 'flat-key')
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[1].apiKey).toBe('flat-key')
  for (const profiles of [[{ ...target, id: 'local' }], [target, { id: 'a' }], [target, { id: 'local' }], [{ ...target, provider: 'fal' }]]) {
    params.set('settings', JSON.stringify({ profiles }))
    expect(urls.buildSettingsFromUrlParams(current, params)).toEqual({})
  }
  params.set('settings', JSON.stringify({ profiles: [target] }))
  params.set('profileId', 'a')
  expect(urls.buildSettingsFromUrlParams(current, params)).toEqual({})
  params.delete('profileId')
  params.set('provider', 'google')
  expect(urls.buildSettingsFromUrlParams(current, params)).toEqual({})
  if (locked) {
    params.delete('provider')
    params.set('apiUrl', current.profiles[0].baseUrl)
    expect(urls.buildSettingsFromUrlParams(current, params)).toEqual({})
  }
})

it('仅预置模式合并 JSON 和平铺参数后按最终端点保留或清除 Key', async () => {
  const urls = await importPresetConfigOnlyUrlSettings()
  const profile = createDefaultOpenAIProfile({ baseUrl: 'https://api.example.test/custom', apiKey: 'saved' })
  const current = normalizeSettings({ profiles: [profile] })
  const other = profile.baseUrl + '/'
  const same = profile.baseUrl + '/v1/'
  const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ id: profile.id, baseUrl: other }] }) })
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('')
  params.set('apiUrl', same)
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('saved')
  params.set('apiUrl', other)
  params.set('settings', JSON.stringify({ profiles: [{ id: profile.id, apiKey: 'json-key' }] }))
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0]).toMatchObject({ baseUrl: other, apiKey: 'json-key' })
  params.set('apiKey', '')
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('')
})

it.each([true, false])('仅预置模式按实际代理状态处理已保存的 Key，原代理开关 %s', async (apiProxy) => {
  const urls = await importPresetConfigOnlyUrlSettings()
  const profile = createDefaultOpenAIProfile({ apiProxy, apiKey: 'saved' })
  const current = normalizeSettings({ profiles: [profile] })
  const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ id: profile.id, apiProxy: !apiProxy }] }) })
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0]).toMatchObject({ apiProxy: !apiProxy, apiKey: '' })
  params.set('apiKey', 'replacement')
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('replacement')
  params.delete('apiKey')
  vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('saved')
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'false')
  expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('saved')
})

it.each([false, true])('常规模式区分 JSON 中缺省和显式传入的 Key，锁定预置 %s', async (locked) => {
  vi.resetModules()
  vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', String(locked))
  const policy = await import('./presetConfig')
  const urls = await import('./urlSettings')
  const baseUrl = 'https://example.test/relay/v1'
  const profile = { id: 'target', provider: 'new-api', baseUrl, apiProxy: false }
  const current = normalizeSettings({ profiles: [{ ...profile, apiKey: 'saved' }] })
  policy.setPresetConfig({ customProviders: [], profiles: current.profiles })
  try {
    for (const apiKey of [undefined, '', 'replacement']) {
      const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ ...profile, baseUrl: 'https://example.test/relay', apiKey }] }) })
      expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe(apiKey ?? 'saved')
      params.set('apiKey', '')
      expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('')
    }
    if (locked) {
      const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ id: profile.id }] }) })
      expect(urls.buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('saved')
    }
  } finally {
    policy.setPresetConfig(null)
  }
})

it('常规模式导入无 Key 的 JSON 时按最终服务商、端点和代理状态匹配', () => {
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
  const profile = createDefaultOpenAIProfile({ id: 'target', baseUrl: 'https://example.test/v1', apiProxy: false })
  const current = normalizeSettings({ profiles: [{ ...profile, apiKey: 'saved' }] })
  for (const change of [{ provider: 'new-api' }, { baseUrl: 'https://other.example.test' }, { apiProxy: true }]) {
    const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ ...profile, apiKey: undefined, ...change }] }) })
    expect(buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('')
  }
  const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ ...profile, apiKey: undefined }] }), apiUrl: 'https://other.example.test' })
  expect(buildSettingsFromUrlParams(current, params).profiles?.[0].apiKey).toBe('')
})

it.each([false, true])('锁定代理预置拒绝直连分享的 Key，仅预置 %s', async (only) => {
  vi.resetModules()
  vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
  vi.stubEnv('VITE_SHOW_PRESET_CONFIG_ONLY', String(only))
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
  const policy = await import('./presetConfig')
  const urls = await import('./urlSettings')
  const profile = createDefaultOpenAIProfile({ id: 'target', apiProxy: true, baseUrl: 'https://example.test/v1', apiKey: 'saved' })
  const current = normalizeSettings({ profiles: [profile] })
  policy.setPresetConfig({ customProviders: [], profiles: current.profiles })
  for (const locked of [false, true]) {
    vi.stubEnv('VITE_API_PROXY_LOCKED', String(locked))
    const direct = { id: profile.id, baseUrl: profile.baseUrl, apiProxy: false, apiKey: 'replacement' }
    for (const params of [
      new URLSearchParams({ profileId: profile.id, apiUrl: profile.baseUrl, apiKey: 'replacement' }),
      new URLSearchParams({ settings: JSON.stringify({ profiles: [direct] }) }),
      new URLSearchParams({ settings: JSON.stringify({ profiles: [{ ...direct, apiProxy: undefined }] }) }),
    ]) {
      expect(urls.buildSettingsFromUrlParams(current, params)).toEqual({})
    }
    for (const params of [
      new URLSearchParams({ apiKey: 'replacement' }),
      new URLSearchParams({ profileId: profile.id, apiKey: 'replacement' }),
      new URLSearchParams({ settings: JSON.stringify({ profiles: [{ id: profile.id, apiKey: 'replacement' }] }) }),
      new URLSearchParams({ settings: JSON.stringify({ profiles: [{ ...direct, apiProxy: true, baseUrl: 'https://other.example.test/v1' }] }) }),
    ]) {
      expect(urls.buildSettingsFromUrlParams(current, params).profiles).toEqual([{ ...current.profiles[0], apiKey: 'replacement' }])
    }
  }
})

it('常规模式导入同代理配置时保留省略的 Key', () => {
  vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
  const profile = createDefaultOpenAIProfile({ id: 'target', apiProxy: true, baseUrl: 'https://example.test/v1', apiKey: 'saved' })
  const current = normalizeSettings({ profiles: [profile] })
  const baseUrl = 'https://other.example.test/v1'
  const params = new URLSearchParams({ settings: JSON.stringify({ profiles: [{ ...profile, baseUrl, apiKey: undefined }] }) })
  expect(buildSettingsFromUrlParams(current, params).profiles).toMatchObject([{ id: profile.id, baseUrl, apiProxy: true, apiKey: 'saved' }])
})
