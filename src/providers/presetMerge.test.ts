import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import {
  DEFAULT_FAL_BASE_URL,
  DEFAULT_FAL_MODEL_LIST,
  DEFAULT_IMAGES_MODEL,
  DEFAULT_OPENAI_PROFILE_ID,
  createDefaultFalProfile,
  createDefaultOpenAIProfile,
  switchApiProfileProvider,
} from './profileConfig'
import {
  findEquivalentApiProfile,
  importCustomProviderSettingsFromJson,
  mergeImportedSettings,
  mergePresetImportedSettings as mergeDefaultImportedSettings,
} from './presetMerge'

describe('mergeImportedSettings', () => {
  it('replaces the default OpenAI profile with legacy imported settings when current settings are untouched', () => {
    const merged = mergeImportedSettings(DEFAULT_SETTINGS, {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'imported-key',
      model: 'imported-model',
      timeout: 120,
      apiMode: 'responses',
      codexCli: true,
      apiProxy: true,
    })

    expect(merged.profiles).toHaveLength(1)
    expect(merged.activeProfileId).toBe(DEFAULT_OPENAI_PROFILE_ID)
    expect(merged.profiles[0]).toMatchObject({
      id: DEFAULT_OPENAI_PROFILE_ID,
      provider: 'openai',
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'imported-key',
      model: 'imported-model',
      timeout: 120,
      apiMode: 'responses',
      codexCli: true,
      apiProxy: true,
    })
  })

  it('does not replace a default profile whose transparent background method was changed', () => {
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, transparentBackgroundMethod: 'local' })),
    })

    const merged = mergeImportedSettings(current, {
      baseUrl: 'https://api.example.com/v1',
      apiKey: 'imported-key',
      model: 'imported-model',
    })

    expect(merged.profiles.find((profile) => profile.id === DEFAULT_OPENAI_PROFILE_ID)?.transparentBackgroundMethod).toBe('local')
  })

  it('replaces the default provider list with imported profiles when current settings are untouched', () => {
    const merged = mergeImportedSettings(DEFAULT_SETTINGS, {
      profiles: [
        {
          id: 'imported-openai',
          name: 'Imported OpenAI',
          provider: 'openai',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'openai-key',
          model: DEFAULT_IMAGES_MODEL,
          timeout: 300,
          apiMode: 'images',
          codexCli: false,
          apiProxy: false,
        },
        {
          id: 'imported-fal',
          name: 'Imported fal',
          provider: 'fal',
          baseUrl: DEFAULT_FAL_BASE_URL,
          apiKey: 'fal-key',
          model: DEFAULT_FAL_MODEL_LIST,
          timeout: 300,
          apiMode: 'images',
          codexCli: false,
          apiProxy: false,
        },
      ],
      activeProfileId: 'imported-fal',
    })

    expect(merged.profiles.map((profile) => profile.id)).toEqual(['imported-openai', 'imported-fal'])
    expect(merged.activeProfileId).toBe('imported-fal')
  })

  it('preserves different imported profile IDs with matching connections', () => {
    const merged = mergeImportedSettings(DEFAULT_SETTINGS, {
      profiles: [
        {
          id: 'imported-openai-a',
          name: 'Imported OpenAI A',
          provider: 'openai',
          baseUrl: 'https://api.example.com/v1',
          apiKey: 'openai-key',
          model: DEFAULT_IMAGES_MODEL,
          timeout: 300,
          apiMode: 'images',
          codexCli: false,
          apiProxy: false,
        },
        {
          id: 'imported-openai-b',
          name: 'Imported OpenAI B',
          provider: 'openai',
          baseUrl: 'https://api.example.com/v1/',
          apiKey: 'openai-key',
          model: DEFAULT_IMAGES_MODEL,
          timeout: 600,
          apiMode: 'images',
          codexCli: true,
          apiProxy: true,
        },
      ],
      activeProfileId: 'imported-openai-b',
    })

    expect(merged.profiles.map((profile) => profile.id)).toEqual(['imported-openai-a', 'imported-openai-b'])
    expect(merged.activeProfileId).toBe('imported-openai-b')
  })

  it('appends imported legacy settings as a new profile when current settings are customized', () => {
    const current = mergeImportedSettings(DEFAULT_SETTINGS, {
      baseUrl: 'https://current.example.com/v1',
      apiKey: 'current-key',
      model: 'current-model',
    })
    const merged = mergeImportedSettings(current, {
      baseUrl: 'https://imported.example.com/v1',
      apiKey: 'imported-key',
      model: 'imported-model',
    })

    expect(merged.profiles).toHaveLength(2)
    expect(merged.activeProfileId).toBe(DEFAULT_OPENAI_PROFILE_ID)
    expect(merged.profiles[0]).toMatchObject({ apiKey: 'current-key', model: 'current-model' })
    expect(merged.profiles[1]).toMatchObject({
      provider: 'openai',
      baseUrl: 'https://imported.example.com/v1',
      apiKey: 'imported-key',
      model: 'imported-model',
    })
    expect(merged.profiles[1].id).not.toBe(DEFAULT_OPENAI_PROFILE_ID)
  })

  it('appends imported profiles as new profiles when current settings are customized', () => {
    const current = mergeImportedSettings(DEFAULT_SETTINGS, {
      baseUrl: 'https://current.example.com/v1',
      apiKey: 'current-key',
      model: 'current-model',
    })
    const merged = mergeImportedSettings(current, {
      profiles: [
        {
          id: 'imported-openai',
          name: 'Imported OpenAI',
          provider: 'openai',
          baseUrl: 'https://imported.example.com/v1',
          apiKey: 'imported-key',
          model: DEFAULT_IMAGES_MODEL,
          timeout: 300,
          apiMode: 'images',
          codexCli: false,
          apiProxy: false,
        },
        {
          id: 'imported-fal',
          name: 'Imported fal',
          provider: 'fal',
          baseUrl: DEFAULT_FAL_BASE_URL,
          apiKey: 'fal-key',
          model: DEFAULT_FAL_MODEL_LIST,
          timeout: 300,
          apiMode: 'images',
          codexCli: false,
          apiProxy: false,
        },
      ],
      activeProfileId: 'imported-fal',
    })

    expect(merged.profiles).toHaveLength(3)
    expect(merged.activeProfileId).toBe(DEFAULT_OPENAI_PROFILE_ID)
    expect(merged.profiles[0]).toMatchObject({ apiKey: 'current-key', model: 'current-model' })
    expect(merged.profiles[1]).toMatchObject({ name: 'Imported OpenAI', provider: 'openai', apiKey: 'imported-key' })
    expect(merged.profiles[2]).toMatchObject({ name: 'Imported fal', provider: 'fal', apiKey: 'fal-key' })
    expect(new Set(merged.profiles.map((profile) => profile.id)).size).toBe(3)
  })

  it('preserves a new ID even when its connection matches an existing profile', () => {
    const current = mergeImportedSettings(DEFAULT_SETTINGS, {
      baseUrl: 'https://current.example.com/v1',
      apiKey: 'current-key',
      model: 'current-model',
    })
    const merged = mergeImportedSettings(current, {
      profiles: [
        {
          id: 'duplicate-openai',
          name: 'Duplicate OpenAI',
          provider: 'openai',
          baseUrl: 'https://current.example.com/v1/',
          apiKey: 'current-key',
          model: 'current-model',
          timeout: 600,
          apiMode: 'images',
          codexCli: true,
          apiProxy: true,
        },
        {
          id: 'new-fal',
          name: 'New fal',
          provider: 'fal',
          baseUrl: DEFAULT_FAL_BASE_URL,
          apiKey: 'fal-key',
          model: DEFAULT_FAL_MODEL_LIST,
          timeout: 300,
          apiMode: 'images',
          codexCli: false,
          apiProxy: false,
        },
      ],
    })

    expect(merged.profiles).toHaveLength(3)
    expect(merged.profiles[0]).toMatchObject({ apiKey: 'current-key', model: 'current-model' })
    expect(merged.profiles[1]).toMatchObject({ id: 'duplicate-openai', apiKey: 'current-key', model: 'current-model' })
    expect(merged.profiles[2]).toMatchObject({ provider: 'fal', apiKey: 'fal-key', model: DEFAULT_FAL_MODEL_LIST })
  })

  it('preserves an imported custom profile ID when its connection matches an existing profile', () => {
    const current = mergeImportedSettings(DEFAULT_SETTINGS, {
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
        id: 'existing-custom',
        name: 'Existing Custom',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: 'existing-key',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
      activeProfileId: 'existing-custom',
    })
    const imported = normalizeSettings({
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
        id: 'imported-custom',
        name: 'Imported Custom',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: '',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
    })
    const merged = mergeImportedSettings(current, imported)
    const match = findEquivalentApiProfile(merged, imported.profiles[0], imported.customProviders)

    expect(merged.profiles).toHaveLength(2)
    expect(match?.id).toBe('imported-custom')
  })

  it('does not replace existing custom providers when only the default profile remains', () => {
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: [{
        id: 'custom-existing',
        name: 'Existing Provider',
        submit: { path: 'images/generations' },
      }],
    })
    const merged = mergeImportedSettings(current, {
      customProviders: [{
        id: 'custom-imported',
        name: 'Imported Provider',
        submit: { path: 'images/generations' },
      }],
      profiles: [{
        id: 'imported-custom',
        name: 'Imported Custom',
        provider: 'custom-imported',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: '',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
    })

    expect(merged.customProviders.map((provider) => provider.id)).toEqual(['custom-existing', 'custom-imported'])
    expect(merged.profiles).toHaveLength(2)
  })

  it('appends imported custom providers and keeps imported custom profile references', () => {
    const current = mergeImportedSettings(DEFAULT_SETTINGS, {
      baseUrl: 'https://current.example.com/v1',
      apiKey: 'current-key',
      model: 'current-model',
    })
    const merged = mergeImportedSettings(current, {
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
        id: 'imported-custom',
        name: 'Imported Custom',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: 'custom-key',
        model: 'custom-model',
        timeout: 300,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
    })

    expect(merged.customProviders).toHaveLength(1)
    expect(merged.customProviders[0]).toMatchObject({ id: 'custom-json', name: 'Custom JSON' })
    expect(merged.profiles).toHaveLength(2)
    expect(merged.profiles[1]).toMatchObject({
      name: 'Imported Custom',
      provider: 'custom-json',
      apiKey: 'custom-key',
      model: 'custom-model',
    })
  })

  it('strips the default preset marker from ordinary imports', () => {
    const merged = mergeImportedSettings(DEFAULT_SETTINGS, {
      customProviders: [{
        id: 'import-provider',
        name: 'Imported Provider',
        submit: { path: 'generate' },
      }],
      profiles: [{
        ...createDefaultOpenAIProfile(),
        id: 'import-profile',
        isDefault: true,
        provider: 'import-provider',
      }],
      activeProfileId: 'import-profile',
    })

    expect(merged.profiles[0].isDefault).toBeUndefined()
  })

  it('preserves distinct profile IDs in trusted backup imports', () => {
    const profileA = createDefaultOpenAIProfile({ id: 'backup-profile-a', apiKey: 'same-key' })
    const profileB = createDefaultOpenAIProfile({ id: 'backup-profile-b', apiKey: 'same-key' })
    const merged = mergeImportedSettings(DEFAULT_SETTINGS, {
      ...DEFAULT_SETTINGS,
      profiles: [profileA, profileB],
      activeProfileId: profileA.id,
    }, { preserveInternalIds: true })

    expect(merged.profiles.map((profile) => profile.id)).toEqual([profileA.id, profileB.id])
  })

  it('strips the default preset marker from trusted backup imports', () => {
    const profile = createDefaultOpenAIProfile({ id: 'backup-profile', isDefault: true })
    const merged = mergeImportedSettings(DEFAULT_SETTINGS, {
      ...DEFAULT_SETTINGS,
      profiles: [profile],
      activeProfileId: profile.id,
    }, { preserveInternalIds: true })

    expect(merged.profiles[0]).toMatchObject({ id: profile.id, isDefault: undefined })
  })

  it('preserves distinct provider and profile IDs with identical content', () => {
    const providerA = { id: 'provider-a', name: 'Same Provider', submit: { path: 'generate' } }
    const providerB = { id: 'provider-b', name: 'Same Provider', submit: { path: 'generate' } }
    const profileA = createDefaultOpenAIProfile({ id: 'profile-a', provider: providerA.id, apiKey: 'same-key' })
    const profileB = createDefaultOpenAIProfile({ id: 'profile-b', provider: providerB.id, apiKey: 'same-key' })
    const merged = mergeImportedSettings(DEFAULT_SETTINGS, {
      customProviders: [providerA, providerB],
      profiles: [profileA, profileB],
      activeProfileId: profileA.id,
    })

    expect(merged.customProviders.map((provider) => provider.id)).toEqual([providerA.id, providerB.id])
    expect(merged.profiles.map((profile) => profile.id)).toEqual([profileA.id, profileB.id])
    expect(merged.profiles.map((profile) => profile.provider)).toEqual([providerA.id, providerB.id])
  })

  it('imports portable preferences when importPreferences is enabled even if local profiles already exist', () => {
    const current = normalizeSettings({
      colorMode: 'light',
      language: 'en',
      enterSubmit: false,
      saveLocationMode: 'default',
      writeLogFile: false,
      profiles: [createDefaultOpenAIProfile({ id: 'local-1', apiKey: 'sk-local' })],
      activeProfileId: 'local-1',
    })
    const backup = normalizeSettings({
      colorMode: 'dark',
      language: 'zh-CN',
      enterSubmit: true,
      agentWebSearch: true,
      saveLocationMode: 'ask',
      writeLogFile: true,
      profiles: [createDefaultOpenAIProfile({ id: 'backup-1', apiKey: 'sk-backup' })],
      activeProfileId: 'backup-1',
    })

    const merged = mergeImportedSettings(current, backup, { preserveInternalIds: true, importPreferences: true })
    expect(merged.colorMode).toBe('dark')
    expect(merged.language).toBe('zh-CN')
    expect(merged.enterSubmit).toBe(true)
    expect(merged.agentWebSearch).toBe(true)
    expect(merged.saveLocationMode).toBe('default')
    expect(merged.writeLogFile).toBe(false)
    expect(merged.profiles.map((p) => p.id)).toEqual(['local-1', 'backup-1'])

    // 导入不含 language 的旧版备份时，无论本地是否已有自定义配置，都保留本机当前语言
    const legacyBackup = {
      colorMode: 'dark' as const,
      profiles: [createDefaultOpenAIProfile({ id: 'legacy-1', apiKey: 'sk-legacy' })],
      activeProfileId: 'legacy-1',
    }
    const mergedLegacyWithLocal = mergeImportedSettings(current, legacyBackup, { preserveInternalIds: true, importPreferences: true })
    expect(mergedLegacyWithLocal.colorMode).toBe('dark')
    expect(mergedLegacyWithLocal.language).toBe('en')

    const freshLocal = normalizeSettings({ ...DEFAULT_SETTINGS, language: 'en', colorMode: 'light' })
    const mergedLegacyOnDefault = mergeImportedSettings(freshLocal, legacyBackup, { preserveInternalIds: true, importPreferences: true })
    expect(mergedLegacyOnDefault.colorMode).toBe('dark')
    expect(mergedLegacyOnDefault.language).toBe('en')

    // 未启用偏好导入时，无论本地是否为初始默认配置，都不覆盖本机 language 与其他偏好
    const withoutPrefsWithLocal = mergeImportedSettings(current, backup, { preserveInternalIds: true, importPreferences: false })
    expect(withoutPrefsWithLocal.language).toBe('en')
    expect(withoutPrefsWithLocal.colorMode).toBe('light')

    const withoutPrefsOnDefault = mergeImportedSettings(freshLocal, backup, { preserveInternalIds: true, importPreferences: false })
    expect(withoutPrefsOnDefault.language).toBe('en')
    expect(withoutPrefsOnDefault.colorMode).toBe('light')
    expect(withoutPrefsOnDefault.profiles.map((p) => p.id)).toEqual(['backup-1'])
  })

  it('连接相同但能力规则不同的自定义服务商可分别导入', () => {
    const config = {
      customProviders: [{ id: 'custom-example', name: 'Example', submit: { path: 'generate' } }],
      profiles: [{ id: 'example', provider: 'custom-example', baseUrl: 'https://example.com', model: 'example' }],
    }
    const imported = normalizeSettings({
      customProviders: [{ ...config.customProviders[0], id: 'custom-other', capabilityRules: [{ when: { mask: true }, params: { n: { max: 1 } } }] }],
      profiles: [{ ...config.profiles[0], id: 'other', provider: 'custom-other' }],
    })
    expect(findEquivalentApiProfile(config, imported.profiles[0], imported.customProviders)).toBeNull()
  })
})

describe('mergePresetImportedSettings', () => {
  const createConfig = (model: string, path: string) => ({
    customProviders: [{
      id: 'source-provider',
      name: 'Deployed Provider',
      submit: { path },
    }],
    profiles: [{
      id: 'source-profile',
      name: 'Deployed Profile',
      provider: 'source-provider',
      baseUrl: 'https://api.example.com/v1',
      apiKey: '',
      model,
      timeout: 300,
      apiMode: 'images' as const,
      codexCli: false,
      apiProxy: false,
    }],
  })

  it('applies each deployment change once and then keeps later local edits', () => {
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, createConfig('model-v1', 'old/generate'))
    const previous = initial.settings
    previous.profiles[0].baseUrl = 'https://local.example.com/v1'
    previous.profiles[0].model = 'local-model'
    previous.profiles[0].timeout = 900
    const current = normalizeSettings({
      ...previous,
      profiles: [
        ...previous.profiles,
        createDefaultFalProfile({ id: 'user-profile', name: 'User Profile' }),
      ],
    })
    const nextConfig = createConfig('model-v2', 'v2/generate')
    nextConfig.profiles[0].baseUrl = 'https://new.example.com/v1'
    nextConfig.profiles[0].timeout = 600
    const result = mergeDefaultImportedSettings(current, nextConfig, { previousPresetConfig: initial.presetConfig })
    const merged = result.settings

    expect(merged.profiles[0]).toMatchObject({
      baseUrl: 'https://new.example.com/v1',
      model: 'model-v2',
      timeout: 600,
    })
    expect(merged.customProviders[0]).toMatchObject({ submit: { path: 'v2/generate' } })

    merged.profiles[0].baseUrl = 'https://later-local.example.com/v1'
    merged.profiles[0].model = 'later-local-model'
    merged.profiles[0].timeout = 1200
    merged.customProviders[0].submit.path = 'later-local/generate'
    const repeated = mergeDefaultImportedSettings(merged, nextConfig, { previousPresetConfig: result.presetConfig })
    const lastConfig = createConfig('model-v3', 'v2/generate')
    lastConfig.customProviders[0].name = 'Updated Provider'
    lastConfig.profiles[0].baseUrl = 'https://new.example.com/v1'
    lastConfig.profiles[0].timeout = 600
    const changedAgain = mergeDefaultImportedSettings(repeated.settings, lastConfig, { previousPresetConfig: repeated.presetConfig })

    expect(merged.activeProfileId).toBe('source-profile')
    expect(merged.profiles.map((profile) => profile.model)).toEqual(['later-local-model', DEFAULT_FAL_MODEL_LIST])
    expect(merged.profiles[0]).toMatchObject({
      id: 'source-profile',
      baseUrl: 'https://later-local.example.com/v1',
      timeout: 1200,
      isDefault: true,
    })
    expect(merged.customProviders).toHaveLength(1)
    expect(repeated.settings.profiles[0]).toMatchObject({
      baseUrl: 'https://later-local.example.com/v1',
      model: 'later-local-model',
      timeout: 1200,
    })
    expect(repeated.settings.customProviders[0]).toMatchObject({ id: 'source-provider', submit: { path: 'later-local/generate' } })
    expect(changedAgain.settings.profiles[0]).toMatchObject({
      baseUrl: 'https://later-local.example.com/v1',
      model: 'model-v3',
      timeout: 1200,
    })
    expect(changedAgain.settings.customProviders[0]).toMatchObject({
      name: 'Updated Provider',
      submit: { path: 'v2/generate' },
    })
  })

  it('updates matching preset parameters when parameters are locked', () => {
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, createConfig('model-v1', 'old/generate')).settings
    const merged = mergeDefaultImportedSettings(current, createConfig('model-v2', 'v2/generate'), {
      lockPresetParams: true,
    }).settings

    expect(merged.profiles[0]).toMatchObject({ id: 'source-profile', model: 'model-v2' })
    expect(merged.customProviders[0]).toMatchObject({ id: 'source-provider', submit: { path: 'v2/generate' } })
  })

  it('syncs a changed SVG authoring model from the deployment', () => {
    const withSvgModel = (svgModel: string) => {
      const config = createConfig('model-v1', 'old/generate')
      return { ...config, profiles: [{ ...config.profiles[0], provider: 'openai', svgModel }], customProviders: [] }
    }
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, withSvgModel('svg-v1'))
    expect(initial.settings.profiles[0].svgModel).toBe('svg-v1')

    const unlocked = mergeDefaultImportedSettings(initial.settings, withSvgModel('svg-v2'), { previousPresetConfig: initial.presetConfig })
    expect(unlocked.settings.profiles[0].svgModel).toBe('svg-v2')

    const locked = mergeDefaultImportedSettings(unlocked.settings, withSvgModel('svg-v3'), { previousPresetConfig: unlocked.presetConfig, lockPresetParams: true })
    expect(locked.settings.profiles[0].svgModel).toBe('svg-v3')
  })

  it('keeps the local API key while updating other locked preset parameters', () => {
    const initialConfig = createConfig('model-v1', 'old/generate')
    initialConfig.profiles[0].apiKey = 'deployed-key'
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, initialConfig, { lockPresetParams: true }).settings
    expect(current.profiles[0].apiKey).toBe('deployed-key')

    current.profiles[0].apiKey = 'user-key'
    const nextConfig = createConfig('model-v2', 'v2/generate')
    nextConfig.profiles[0].apiKey = 'new-deployed-key'
    const updated = mergeDefaultImportedSettings(current, nextConfig, { lockPresetParams: true }).settings
    nextConfig.profiles[0].apiKey = ''
    const cleared = mergeDefaultImportedSettings(updated, nextConfig, { lockPresetParams: true }).settings

    expect(updated.profiles[0]).toMatchObject({ apiKey: 'user-key', model: 'model-v2' })
    expect(cleared.profiles[0].apiKey).toBe('user-key')
  })

  it('preserves the saved profile order while updating locked presets by ID', () => {
    const previousConfig = {
      customProviders: [],
      profiles: [
        createDefaultOpenAIProfile({ id: 'preset-a', model: 'model-a', isDefault: true }),
        createDefaultOpenAIProfile({ id: 'preset-b', model: 'model-b' }),
      ],
    }
    const previous = mergeDefaultImportedSettings(DEFAULT_SETTINGS, previousConfig).settings
    const user = createDefaultFalProfile({ id: 'user-profile' })
    const current = normalizeSettings({
      ...previous,
      profiles: [previous.profiles[0], user, previous.profiles[1]],
    })
    const nextConfig = {
      customProviders: [],
      profiles: [
        createDefaultOpenAIProfile({ id: 'preset-b', model: 'model-b-v2' }),
        createDefaultOpenAIProfile({ id: 'preset-a', model: 'model-a-v2', isDefault: true }),
      ],
    }

    const merged = mergeDefaultImportedSettings(current, nextConfig, { lockPresetParams: true }).settings

    expect(merged.profiles.map((profile) => profile.id)).toEqual(['preset-a', 'user-profile', 'preset-b'])
    expect(merged.profiles.find((profile) => profile.id === 'preset-a')?.model).toBe('model-a-v2')
    expect(merged.profiles.find((profile) => profile.id === 'preset-b')?.model).toBe('model-b-v2')
  })

  it('keeps a user API key without duplicating an unchanged deployed config', () => {
    const config = createConfig('model-v1', 'old/generate')
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, config).settings
    current.profiles[0].apiKey = 'user-key'
    const result = mergeDefaultImportedSettings(current, createConfig('model-v1', 'old/generate'))

    expect(result.settings.profiles).toHaveLength(1)
    expect(result.settings.profiles[0].apiKey).toBe('user-key')
    expect(result.settings.customProviders).toHaveLength(1)
    expect(result.settings.profiles[0].id).toBe('source-profile')
  })

  it('updates model list visibility only when the deployment changes it', () => {
    const deploy = (showInModelList?: boolean) => importCustomProviderSettingsFromJson(JSON.stringify({
      profiles: [{ id: 'default-openai', provider: 'openai', showInModelList }],
    }), [], { deploymentConfig: true })
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, deploy())
    expect(initial.settings.profiles[0].showInModelList).toBeUndefined()
    const enabled = mergeDefaultImportedSettings(initial.settings, deploy(true), { previousPresetConfig: initial.presetConfig })
    expect(enabled.settings.profiles[0].showInModelList).toBe(true)
    const disabled = mergeDefaultImportedSettings(enabled.settings, deploy(false), { previousPresetConfig: enabled.presetConfig })
    expect(disabled.settings.profiles[0].showInModelList).toBeUndefined()
    disabled.settings.profiles[0].showInModelList = true
    expect(mergeDefaultImportedSettings(disabled.settings, deploy(false), {
      previousPresetConfig: disabled.presetConfig,
    }).settings.profiles[0].showInModelList).toBe(true)
  })

  it('keeps omitted profile fields when the deployed provider type is unchanged', () => {
    const previousConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'source-provider', name: 'Deployed Provider', submit: { path: 'generate' } }],
      profiles: [{
        id: 'source-profile',
        name: 'Deployed Profile',
        provider: 'source-provider',
        baseUrl: 'https://old.example.com/v1',
        apiKey: '',
        model: 'model-v1',
        timeout: 300,
        apiProxy: false,
      }],
    }), [], { deploymentConfig: true })
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, previousConfig)
    const current = initial.settings
    current.profiles[0] = {
      ...current.profiles[0],
      name: '本地名称',
      baseUrl: 'https://local.example.com/v1',
      apiKey: 'user-key',
      timeout: 900,
      apiProxy: true,
    }
    const nextConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'source-provider', name: 'Renamed Provider', submit: { path: 'v2/generate' } }],
      profiles: [{
        id: 'source-profile',
        provider: 'source-provider',
        baseUrl: 'https://new.example.com/v1',
        model: 'model-v2',
      }],
    }), [], { deploymentConfig: true })

    const merged = mergeDefaultImportedSettings(current, nextConfig, {
      previousPresetConfig: initial.presetConfig,
    }).settings

    expect(merged.profiles[0]).toMatchObject({
      name: '本地名称',
      baseUrl: 'https://new.example.com/v1',
      apiKey: 'user-key',
      model: 'model-v2',
      timeout: 900,
      apiProxy: true,
    })
  })

  it('uses new provider defaults when a deployment changes the provider type', () => {
    const initialConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'source-provider', name: 'Provider', submit: { path: 'generate' } }],
      profiles: [{
        id: 'source-profile',
        provider: 'source-provider',
        baseUrl: 'https://custom.example.com/v1',
        model: 'custom-model',
      }],
    }), [], { deploymentConfig: true })
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, initialConfig)
    const nextConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [],
      profiles: [{ id: 'source-profile', provider: 'fal' }],
    }), [], { deploymentConfig: true })

    const merged = mergeDefaultImportedSettings(initial.settings, nextConfig, {
      previousPresetConfig: initial.presetConfig,
    }).settings

    expect(merged.profiles[0]).toMatchObject({
      provider: 'fal',
      baseUrl: DEFAULT_FAL_BASE_URL,
      model: DEFAULT_FAL_MODEL_LIST,
    })
  })

  it('does not restore an explicitly empty API key while parameters are unlocked', () => {
    const previousConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'provider', name: 'Provider', submit: { path: 'generate' } }],
      profiles: [{ id: 'profile', provider: 'provider', apiKey: 'deployed-key', model: 'model-v1' }],
    }))
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, previousConfig).settings
    current.profiles[0].apiKey = 'user-key'
    const nextConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'provider', name: 'Provider', submit: { path: 'generate' } }],
      profiles: [{ id: 'profile', provider: 'provider', apiKey: '', model: 'model-v1' }],
    }))

    const merged = mergeDefaultImportedSettings(current, nextConfig).settings

    expect(merged.profiles[0].apiKey).toBe('user-key')
  })

  it('updates every deployed entry by ID regardless of array order', () => {
    const previousConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [
        { id: 'provider-a', name: 'Provider A', submit: { path: 'a' } },
        { id: 'provider-b', name: 'Provider B', submit: { path: 'b' } },
      ],
      profiles: [
        { id: 'profile-a', provider: 'provider-a', model: 'model-a', timeout: 111, isDefault: true },
        { id: 'profile-b', provider: 'provider-b', model: 'model-b', timeout: 222 },
      ],
    }))
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, previousConfig).settings
    const nextConfig = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [
        { id: 'provider-b', name: 'Provider B2', submit: { path: 'b-v2' } },
        { id: 'provider-a', name: 'Provider A2', submit: { path: 'a-v2' } },
      ],
      profiles: [
        { id: 'profile-b', provider: 'provider-b', model: 'model-b-v2', timeout: 333, isDefault: true },
        { id: 'profile-a', provider: 'provider-a', model: 'model-a-v2', timeout: 444 },
      ],
    }))

    const merged = mergeDefaultImportedSettings(current, nextConfig, { lockPresetParams: true }).settings

    expect(merged.profiles.map((profile) => ({ id: profile.id, model: profile.model, timeout: profile.timeout }))).toEqual([
      { id: 'profile-a', model: 'model-a-v2', timeout: 444 },
      { id: 'profile-b', model: 'model-b-v2', timeout: 333 },
    ])
    expect(merged.customProviders.map((provider) => ({ id: provider.id, name: provider.name }))).toEqual([
      { id: 'provider-b', name: 'Provider B2' },
      { id: 'provider-a', name: 'Provider A2' },
    ])
  })

  it('treats changed IDs as removed and newly added entries', () => {
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, createConfig('model-v1', 'v1')).settings
    const merged = mergeDefaultImportedSettings(current, {
      customProviders: [{ id: 'provider-v2', name: 'Provider V2', submit: { path: 'v2' } }],
      profiles: [{ id: 'profile-v2', provider: 'provider-v2', model: 'model-v2' }],
    }).settings

    expect(merged.profiles).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'profile-v2' }),
      expect.objectContaining({ id: 'source-profile' }),
    ]))
    expect(merged.customProviders).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'provider-v2' }),
      expect.objectContaining({ id: 'source-provider' }),
    ]))
  })

  it('generates stable content-based IDs for ID-less preset profiles', () => {
    const config = {
      customProviders: [{ id: 'provider-a', name: 'Provider A', submit: { path: 'a' } }],
      profiles: [{ provider: 'provider-a', model: 'model-a' }],
    }
    const first = mergeDefaultImportedSettings(DEFAULT_SETTINGS, config).settings
    const second = mergeDefaultImportedSettings(first, config).settings
    const changed = mergeDefaultImportedSettings(second, {
      ...config,
      profiles: [{ provider: 'provider-a', model: 'model-b' }],
    }).settings

    expect(first.profiles[0].id).toMatch(/^provider-a-preset-/)
    expect(second.profiles).toHaveLength(1)
    expect(second.profiles[0].id).toBe(first.profiles[0].id)
    expect(changed.profiles).toHaveLength(2)
  })

  it('only preselects the new deployment default for first-time users', () => {
    const google = { id: 'google-profile', provider: 'google' }
    const xai = { id: 'xai-profile', provider: 'xai' }
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, { profiles: [{ ...google, isDefault: true }, xai] })
    const updated = { profiles: [google, { ...xai, isDefault: true }] }
    const existing = mergeDefaultImportedSettings(initial.settings, updated, { previousPresetConfig: initial.presetConfig })

    expect(existing.settings.activeProfileId).toBe(google.id)
    expect(mergeDefaultImportedSettings(DEFAULT_SETTINGS, updated).settings.activeProfileId).toBe(xai.id)
  })

  it('selects the first remaining profile when the active preset is removed', () => {
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, {
      profiles: [{ id: 'default-openai', provider: 'openai' }],
    })
    const next = mergeDefaultImportedSettings(initial.settings, {
      profiles: [
        { id: 'google-profile', provider: 'google' },
        { id: 'xai-profile', provider: 'xai', isDefault: true },
      ],
    }, { previousPresetConfig: initial.presetConfig }).settings

    expect(next.profiles.map((profile) => profile.id)).toEqual(['google-profile', 'xai-profile'])
    expect(next.activeProfileId).toBe('google-profile')
  })

  it('keeps the active user profile when updating the deployed config', () => {
    const previous = mergeDefaultImportedSettings(DEFAULT_SETTINGS, createConfig('model-v1', 'old/generate')).settings
    const userProfile = createDefaultFalProfile({ id: 'user-profile', name: 'User Profile' })
    const current = normalizeSettings({
      ...previous,
      profiles: [...previous.profiles, userProfile],
      activeProfileId: userProfile.id,
    })
    const merged = mergeDefaultImportedSettings(current, createConfig('model-v2', 'v2/generate')).settings

    expect(merged.activeProfileId).toBe(userProfile.id)
  })

  it('uses matching IDs without overwriting local parameters when unlocked', () => {
    const config = createConfig('model-v2', 'v2/generate')
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      customProviders: config.customProviders,
      profiles: [{ ...config.profiles[0], apiKey: 'user-key' }],
      activeProfileId: config.profiles[0].id,
    })

    const merged = mergeDefaultImportedSettings(current, config).settings

    expect(merged.profiles[0].apiKey).toBe('user-key')
  })

  it('keeps removed preset entries and reuses the same IDs when they return', () => {
    const first = mergeDefaultImportedSettings(DEFAULT_SETTINGS, {
      customProviders: [
        { id: 'provider-a', name: 'Provider A', submit: { path: 'a' } },
        { id: 'provider-b', name: 'Provider B', submit: { path: 'b' } },
      ],
      profiles: [
        { id: 'profile-a', provider: 'provider-a', model: 'model-a', isDefault: true },
        { id: 'profile-b', provider: 'provider-b', model: 'model-b' },
      ],
    }).settings
    const removed = mergeDefaultImportedSettings(first, {
      customProviders: [{ id: 'provider-a', name: 'Provider A', submit: { path: 'a-v2' } }],
      profiles: [{ id: 'profile-a', provider: 'provider-a', model: 'model-a-v2' }],
    }).settings

    expect(removed.profiles[1]).toMatchObject({ id: 'profile-b', model: 'model-b' })
    expect(removed.customProviders[1]).toMatchObject({ id: 'provider-b', submit: { path: 'b' } })

    const restored = mergeDefaultImportedSettings(removed, {
      customProviders: [
        { id: 'provider-a', name: 'Provider A', submit: { path: 'a-v3' } },
        { id: 'provider-b', name: 'Provider B', submit: { path: 'b-v2' } },
      ],
      profiles: [
        { id: 'profile-a', provider: 'provider-a', model: 'model-a-v3', isDefault: true },
        { id: 'profile-b', provider: 'provider-b', model: 'model-b-v2' },
      ],
    }, { lockPresetParams: true }).settings

    expect(restored.profiles[1]).toMatchObject({ id: 'profile-b', model: 'model-b-v2' })
    expect(restored.customProviders[1]).toMatchObject({ id: 'provider-b', submit: { path: 'b-v2' } })
  })

  it('removes an unchanged deployed preset without history when it disappears from deployment', () => {
    const previousConfig = {
      customProviders: [
        { id: 'provider-a', name: 'Provider A', submit: { path: 'a' } },
        { id: 'provider-b', name: 'Provider B', submit: { path: 'b' } },
      ],
      profiles: [
        createDefaultOpenAIProfile({ id: 'profile-a', provider: 'provider-a', isDefault: true }),
        createDefaultOpenAIProfile({ id: 'profile-b', provider: 'provider-b' }),
      ],
    }
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, previousConfig)
    const current = initial.settings
    const previousPresetConfig = initial.presetConfig
    const nextConfig = {
      customProviders: [previousConfig.customProviders[0]],
      profiles: [previousConfig.profiles[0]],
    }

    const removed = mergeDefaultImportedSettings(current, nextConfig, {
      previousPresetConfig,
    }).settings
    const retainedForHistory = mergeDefaultImportedSettings(current, nextConfig, {
      previousPresetConfig,
      usedPresetProfileIds: ['profile-b'],
    })
    const removedAfterHistoryCleared = mergeDefaultImportedSettings(retainedForHistory.settings, nextConfig, {
      previousPresetConfig: retainedForHistory.presetConfig,
    }).settings
    const modified = mergeDefaultImportedSettings(normalizeSettings({
      ...current,
      profiles: current.profiles.map((profile) => profile.id === 'profile-b' ? { ...profile, model: 'user-model' } : profile),
    }), nextConfig, {
      previousPresetConfig,
    }).settings
    const visibilityChanged = mergeDefaultImportedSettings({
      ...current,
      profiles: current.profiles.map((profile) => profile.id === 'profile-b' ? { ...profile, showInModelList: true } : profile),
    }, nextConfig, { previousPresetConfig }).settings
    expect(visibilityChanged.profiles[1]).toMatchObject({ id: 'profile-b', showInModelList: true })

    const modifiedProvider = mergeDefaultImportedSettings(normalizeSettings({
      ...current,
      customProviders: current.customProviders.map((provider) =>
        provider.id === 'provider-b' ? { ...provider, submit: { ...provider.submit, path: 'user-b' } } : provider,
      ),
    }), nextConfig, {
      previousPresetConfig,
    }).settings

    expect(removed.profiles.map((profile) => profile.id)).toEqual(['profile-a'])
    expect(removed.customProviders.map((provider) => provider.id)).toEqual(['provider-a'])
    expect(retainedForHistory.settings.profiles.map((profile) => profile.id)).toEqual(['profile-a', 'profile-b'])
    expect(retainedForHistory.settings.customProviders.map((provider) => provider.id)).toEqual(['provider-a', 'provider-b'])
    expect(removedAfterHistoryCleared.profiles.map((profile) => profile.id)).toEqual(['profile-a'])
    expect(removedAfterHistoryCleared.customProviders.map((provider) => provider.id)).toEqual(['provider-a'])
    expect(modified.profiles[1]).toMatchObject({ id: 'profile-b', model: 'user-model' })
    expect(modified.customProviders.map((provider) => provider.id)).toEqual(['provider-a', 'provider-b'])
    expect(modifiedProvider.profiles.map((profile) => profile.id)).toEqual(['profile-a', 'profile-b'])
    expect(modifiedProvider.customProviders[1]).toMatchObject({ id: 'provider-b', submit: { path: 'user-b' } })
  })

  it('removes an untouched unlocked preset after applying a deployment update', () => {
    const initialConfig = {
      customProviders: [
        { id: 'provider-a', name: 'Provider A', submit: { path: 'a-v1' } },
        { id: 'provider-b', name: 'Provider B', submit: { path: 'b-v1' } },
      ],
      profiles: [
        createDefaultOpenAIProfile({ id: 'profile-a', provider: 'provider-a', isDefault: true }),
        createDefaultOpenAIProfile({ id: 'profile-b', provider: 'provider-b', model: 'model-v1' }),
      ],
    }
    const initial = mergeDefaultImportedSettings(DEFAULT_SETTINGS, initialConfig)
    const updatedConfig = {
      customProviders: [
        initialConfig.customProviders[0],
        { ...initialConfig.customProviders[1], submit: { path: 'b-v2' } },
      ],
      profiles: [
        initialConfig.profiles[0],
        { ...initialConfig.profiles[1], model: 'model-v2' },
      ],
    }
    const updated = mergeDefaultImportedSettings(initial.settings, updatedConfig, {
      previousPresetConfig: initial.presetConfig,
    })
    const removed = mergeDefaultImportedSettings(updated.settings, {
      customProviders: [updatedConfig.customProviders[0]],
      profiles: [updatedConfig.profiles[0]],
    }, {
      previousPresetConfig: updated.presetConfig,
    }).settings

    expect(updated.settings.profiles[1].model).toBe('model-v2')
    expect(updated.settings.customProviders[1].submit.path).toBe('b-v2')
    expect(removed.profiles.map((profile) => profile.id)).toEqual(['profile-a'])
    expect(removed.customProviders.map((provider) => provider.id)).toEqual(['provider-a'])
  })

  it('does not import preset profiles dismissed by the user', () => {
    const current = normalizeSettings({
      ...DEFAULT_SETTINGS,
      profiles: [createDefaultFalProfile({ id: 'user-profile' })],
      activeProfileId: 'user-profile',
    })
    const merged = mergeDefaultImportedSettings(current, {
      customProviders: [],
      profiles: [createDefaultOpenAIProfile({ id: 'preset-a', isDefault: true })],
    }, { dismissedPresetProfileIds: ['preset-a'] }).settings

    expect(merged.profiles.map((profile) => profile.id)).toEqual(['user-profile'])
    expect(merged.activeProfileId).toBe('user-profile')
  })

  it('keeps a dismissed preset provider deleted while preset parameters are unlocked', () => {
    const config = createConfig('preset-model', 'generate')
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, config).settings
    const switched = switchApiProfileProvider(current.profiles[0], 'openai')
    const deleted = normalizeSettings({
      ...current,
      customProviders: [],
      profiles: [{ ...switched, model: 'local-openai-model' }],
    })

    const merged = mergeDefaultImportedSettings(deleted, config, {
      dismissedPresetProviderIds: ['source-provider'],
    }).settings

    expect(merged.customProviders).toEqual([])
    expect(merged.profiles[0]).toMatchObject({
      id: 'source-profile',
      provider: 'openai',
      model: 'local-openai-model',
    })
  })

  it('respects a filtered preset provider dismissal when locking is enabled', () => {
    const config = createConfig('preset-model', 'generate')
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, config).settings
    const user = createDefaultFalProfile({ id: 'user-profile' })
    const deleted = normalizeSettings({
      ...current,
      customProviders: [],
      profiles: [user],
      activeProfileId: user.id,
    })

    const merged = mergeDefaultImportedSettings(deleted, config, {
      lockPresetParams: true,
      dismissedPresetProfileIds: ['source-profile'],
      dismissedPresetProviderIds: ['source-provider'],
    }).settings

    expect(merged.customProviders).toEqual([])
    expect(merged.profiles).toEqual([user])
  })

  it('requires exactly one default when deploying multiple profiles', () => {
    const providers = [
      { id: 'provider-a', name: 'Provider A', submit: { path: 'a' } },
      { id: 'provider-b', name: 'Provider B', submit: { path: 'b' } },
    ]

    expect(() => mergeDefaultImportedSettings(DEFAULT_SETTINGS, {
      customProviders: providers,
      profiles: [
        { id: 'profile-a', provider: 'provider-a', isDefault: false },
        { id: 'profile-b', provider: 'provider-b', isDefault: false },
      ],
    })).toThrow('部署文件包含多个 API 配置时，必须且只能有一项设置 isDefault: true')

    expect(() => mergeDefaultImportedSettings(DEFAULT_SETTINGS, {
      customProviders: providers,
      profiles: [
        { id: 'profile-a', provider: 'provider-a', isDefault: true },
        { id: 'profile-b', provider: 'provider-b', isDefault: true },
      ],
    })).toThrow('部署文件包含多个 API 配置时，必须且只能有一项设置 isDefault: true')
  })

  it('uses isDefault instead of array position for multiple deployed profiles', () => {
    const merged = mergeDefaultImportedSettings(DEFAULT_SETTINGS, {
      customProviders: [
        { id: 'provider-a', name: 'Provider A', submit: { path: 'a' } },
        { id: 'provider-b', name: 'Provider B', submit: { path: 'b' } },
      ],
      profiles: [
        { id: 'profile-a', provider: 'provider-a' },
        { id: 'profile-b', provider: 'provider-b', isDefault: true },
      ],
    }).settings

    expect(merged.profiles.map((profile) => ({ id: profile.id, isDefault: profile.isDefault }))).toEqual([
      { id: 'profile-a', isDefault: undefined },
      { id: 'profile-b', isDefault: true },
    ])
  })

  it('keeps legacy fixed slots without matching them by array position', () => {
    const legacyProvider = { id: 'deployed-default-provider-0', name: 'Legacy Provider', submit: { path: 'old' } }
    const legacyProfile = createDefaultOpenAIProfile({
      id: 'deployed-default-profile-0',
      provider: legacyProvider.id,
      model: 'legacy-model',
    })
    const current = normalizeSettings({ ...DEFAULT_SETTINGS, customProviders: [legacyProvider], profiles: [legacyProfile] })
    const merged = mergeDefaultImportedSettings(current, createConfig('model-v2', 'v2')).settings

    expect(merged.profiles).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'source-profile', model: 'model-v2' }),
      expect.objectContaining({ id: legacyProfile.id, model: 'legacy-model' }),
    ]))
    expect(merged.customProviders).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'source-provider' }),
      expect.objectContaining({ id: legacyProvider.id }),
    ]))
  })

  it('keeps every existing profile when the new preset list is empty', () => {
    const current = mergeDefaultImportedSettings(DEFAULT_SETTINGS, createConfig('model-v1', 'generate')).settings
    const merged = mergeDefaultImportedSettings(current, {
      customProviders: current.customProviders.map((provider) => ({ ...provider, submit: { path: 'v2/generate' } })),
      profiles: [],
    }).settings

    expect(merged.profiles).toHaveLength(1)
    expect(merged.profiles[0]).toMatchObject({ id: 'source-profile', isDefault: undefined })
  })
})
