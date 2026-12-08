import { describe, expect, it } from 'vitest'
import { resolveCustomProviderModel } from '../domain/image'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { CUSTOM_PROVIDER_LLM_PROMPT, DEFAULT_CUSTOM_PROVIDER_JSON, serializeCustomProviderManifest } from '../lib/settingsCustomProvider'
import {
  DEFAULT_IMAGES_MODEL,
  createDefaultFalProfile,
  createDefaultOpenAIProfile,
  getApiProviderLabel,
  getCustomProviderDefinition,
  switchApiProfileProvider,
} from './profileConfig'
import { importCustomProviderSettingsFromJson, normalizePresetAgent } from './providerImport'

describe('providerImport', () => {
  it('generates profile IDs when creating settings from ordinary JSON', () => {
    const imported = importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'provider-a', name: 'Provider A', submit: { path: 'a' } }],
      profiles: [
        { provider: 'provider-a', model: 'model-a' },
        { provider: 'provider-a', model: 'model-b' },
      ],
    }))

    expect(imported.profiles.map((profile) => profile.id)).toEqual([
      expect.stringMatching(/^provider-a-imported-/),
      expect.stringMatching(/^provider-a-imported-/),
    ])
    expect(new Set(imported.profiles.map((profile) => profile.id)).size).toBe(2)
  })

  it('rejects duplicate profile IDs', () => {
    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'provider-a', name: 'Provider A', submit: { path: 'a' } }],
      profiles: [
        { id: 'profile-a', provider: 'provider-a', model: 'model-a' },
        { id: 'profile-a', provider: 'provider-a', model: 'model-b' },
      ],
    }))).toThrow('API 配置的 id「profile-a」重复')
  })

  it('rejects profiles that reference an unknown provider', () => {
    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{ id: 'provider-a', name: 'Provider A', submit: { path: 'a' } }],
      profiles: [{ id: 'profile-a', provider: 'provider-missing', model: 'model-a' }],
    }))).toThrow('API 配置「profile-a」引用了不存在的自定义服务商')
  })

  it('rejects duplicate provider IDs before normalization', () => {
    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [
        { id: 'provider-a', name: 'Provider A', submit: { path: 'a' } },
        { id: 'provider-a', name: 'Provider B', submit: { path: 'b' } },
      ],
      profiles: [],
    }), [], { deploymentConfig: true })).toThrow('自定义服务商的 id「provider-a」重复')
  })

  it('rejects imported profiles containing unsupported models', () => {
    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      profiles: [{ name: '旧模型', provider: 'openai', model: 'dall-e-3' }],
    }))).toThrow('API 配置「旧模型」包含不支持的模型：dall-e-3')

    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      profiles: [{ name: 'Google Imagen', provider: 'google', model: 'imagen-3.0-generate-002' }],
    }))).toThrow('API 配置「Google Imagen」包含不支持的模型：imagen-3.0-generate-002')
  })

  it('validates preset agent textProfileId with unified Agent text model rules', () => {
    const newApiImagesNonGemini = createDefaultOpenAIProfile({
      id: 'newapi-img-gpt',
      provider: 'new-api',
      apiMode: 'images',
      baseUrl: 'https://newapi.example.com',
      model: 'gpt-6.2-sol',
    })
    const newApiImagesGemini = createDefaultOpenAIProfile({
      id: 'newapi-img-gemini',
      provider: 'new-api',
      apiMode: 'images',
      baseUrl: 'https://newapi.example.com',
      model: 'gemini-4-hydrogen',
    })
    const respImageOnly = createDefaultOpenAIProfile({
      id: 'resp-img-only',
      provider: 'openai',
      apiMode: 'responses',
      model: 'gpt-image-2.6-sunburst',
    })
    const respLegacyText = createDefaultOpenAIProfile({
      id: 'resp-legacy',
      provider: 'openai',
      apiMode: 'responses',
      model: 'gpt-4o',
    })
    const profiles = [newApiImagesNonGemini, newApiImagesGemini, respImageOnly, respLegacyText]

    expect(normalizePresetAgent({ apiConfigMode: 'hybrid', textProfileId: 'newapi-img-gemini' }, profiles)).toEqual({
      apiConfigMode: 'hybrid',
      textProfileId: 'newapi-img-gemini',
    })
    expect(() => normalizePresetAgent({ apiConfigMode: 'hybrid', textProfileId: 'newapi-img-gpt' }, profiles)).toThrow('agent.textProfileId')
    expect(() => normalizePresetAgent({ apiConfigMode: 'native', textProfileId: 'newapi-img-gemini' }, profiles)).toThrow('agent.textProfileId')
    expect(() => normalizePresetAgent({ apiConfigMode: 'hybrid', textProfileId: 'resp-img-only' }, profiles)).toThrow('agent.textProfileId')
    expect(() => normalizePresetAgent({ apiConfigMode: 'native', textProfileId: 'resp-img-only' }, profiles)).toThrow('agent.textProfileId')
    expect(() => normalizePresetAgent({ apiConfigMode: 'native', textProfileId: 'resp-legacy' }, profiles)).toThrow('agent.textProfileId')
  })
})

describe('custom providers', () => {
  it('provides the built-in sub2api async manifest', () => {
    const settings = normalizeSettings({
      profiles: [{
        ...createDefaultOpenAIProfile(),
        provider: 'sb2api-async',
        baseUrl: 'https://sub2api.example.com/v1',
        apiProxy: true,
      }],
    })
    const provider = getCustomProviderDefinition(settings, 'sb2api-async')

    expect(settings.profiles[0]).toMatchObject({
      provider: 'sb2api-async',
      apiMode: 'images',
      apiProxy: false,
      streamImages: false,
    })
    expect(provider).toMatchObject({
      id: 'sb2api-async',
      name: 'sub2api（异步）',
      submit: {
        path: 'images/generations/async',
        body: { background: '$params.background' },
        taskIdPath: 'task_id',
      },
      editSubmit: {
        path: 'images/edits/async',
        body: { background: '$params.background' },
        taskIdPath: 'task_id',
      },
      poll: {
        path: 'images/tasks/{task_id}',
        intervalSeconds: 3,
        statusPath: 'status',
        successValues: ['completed'],
        failureValues: ['failed'],
        errorPath: 'error.message',
        result: { imageUrlPaths: ['result.data.*.url'] },
      },
    })
    expect(getApiProviderLabel(settings, 'sb2api-async')).toBe('sub2api（异步）')
  })

  it('includes native transparent backgrounds in the default custom provider templates', () => {
    const provider = JSON.parse(DEFAULT_CUSTOM_PROVIDER_JSON)

    expect(provider.submit.body.background).toBe('$params.background')
    expect(provider.editSubmit.body.background).toBe('$params.background')
    expect(CUSTOM_PROVIDER_LLM_PROMPT).toContain('$params.background')
  })

  it.each(['POST', 'GET'] as const)('defaults custom profiles based on the background mapping sent by %s', (method) => {
    const background = { background: '$params.background' }
    const prompt = { prompt: '$prompt' }
    const native = method === 'GET' ? { method, query: background, body: prompt } : { method, body: background }
    const local = method === 'GET' ? { method, query: prompt, body: background } : { method, body: prompt }
    const settings = normalizeSettings({
      customProviders: [
        { id: 'custom-local', name: 'Custom Local', submit: { path: 'generate', ...local } },
        { id: 'custom-native', name: 'Custom Native', submit: { path: 'generate', ...native } },
        {
          id: 'custom-partial',
          name: 'Custom Partial',
          submit: { path: 'generate', ...native },
          editSubmit: { path: 'edit', ...local },
        },
      ],
      profiles: [
        { ...createDefaultOpenAIProfile({ id: 'local-profile' }), provider: 'custom-local', transparentBackgroundMethod: 'api' },
        { ...createDefaultOpenAIProfile({ id: 'native-profile' }), provider: 'custom-native', transparentBackgroundMethod: undefined },
        { ...createDefaultOpenAIProfile({ id: 'partial-profile' }), provider: 'custom-partial', transparentBackgroundMethod: undefined },
        {
          ...createDefaultOpenAIProfile({ id: 'draft-profile' }),
          providerDrafts: {
            'custom-local': { transparentBackgroundMethod: 'api' },
            'custom-native': {},
          },
        },
      ],
    })

    expect(settings.profiles.find((profile) => profile.id === 'local-profile')?.transparentBackgroundMethod).toBe('local')
    expect(settings.profiles.find((profile) => profile.id === 'native-profile')?.transparentBackgroundMethod).toBe('api')
    expect(settings.profiles.find((profile) => profile.id === 'partial-profile')?.transparentBackgroundMethod).toBe('local')
    expect(settings.profiles.find((profile) => profile.id === 'draft-profile')?.providerDrafts?.['custom-local']?.transparentBackgroundMethod).toBe('local')
    expect(settings.profiles.find((profile) => profile.id === 'draft-profile')?.providerDrafts?.['custom-native']?.transparentBackgroundMethod).toBe('api')
  })

  it('normalizes custom provider definitions and keeps custom profiles', () => {
    const settings = normalizeSettings({
      customProviders: [{
        id: 'custom-async',
        name: 'Custom Async',
        template: 'openai-compatible-async',
        generationPath: '/v1/images/generations',
        editPath: '/v1/images/edits',
        taskPath: '/v1/images/tasks/{task_id}',
      }],
      profiles: [{
        id: 'profile-custom',
        name: 'Custom Profile',
        provider: 'custom-async',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'key',
        model: 'model',
        timeout: 60,
        apiMode: 'images',
        codexCli: false,
        apiProxy: false,
      }],
      activeProfileId: 'profile-custom',
    })

    expect(settings.customProviders[0]).toMatchObject({
      id: 'custom-async',
      template: 'http-image',
      submit: {
        path: 'images/generations',
        query: { async: 'true' },
        taskIdPath: 'data',
      },
      editSubmit: {
        path: 'images/edits',
        query: { async: 'true' },
        taskIdPath: 'data',
      },
      poll: {
        path: 'images/tasks/{task_id}',
      },
    })
    expect(settings.profiles[0].provider).toBe('custom-async')
  })

  it('normalizes an Example-style task manifest', () => {
    const [provider] = importCustomProviderSettingsFromJson(JSON.stringify({
      name: 'Example GPT-Image-2',
      template: 'http-image',
      submit: {
        path: '/v1/images/generations',
        method: 'POST',
        contentType: 'json',
        body: {
          model: '$profile.model',
          prompt: '$prompt',
          n: '$params.n',
          size: '$params.size',
          resolution: '2k',
          image_urls: '$inputImages.dataUrls',
        },
        taskIdPath: 'data.0.task_id',
      },
      poll: {
        path: '/v1/tasks/{task_id}',
        method: 'GET',
        query: { language: 'zh' },
        statusPath: 'data.status',
        successValues: ['completed'],
        failureValues: ['failed', 'cancelled'],
        result: {
          imageUrlPaths: ['data.result.images.*.url.*'],
        },
      },
    })).customProviders

    expect(provider).toMatchObject({
      template: 'http-image',
      submit: {
        path: 'images/generations',
        taskIdPath: 'data.0.task_id',
      },
      poll: {
        path: 'tasks/{task_id}',
        query: { language: 'zh' },
        successValues: ['completed'],
        result: {
          imageUrlPaths: ['data.result.images.*.url.*'],
        },
      },
    })
  })

  it('imports wrapped custom provider settings with profiles', () => {
    const imported = importCustomProviderSettingsFromJson(JSON.stringify({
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
        name: 'Custom JSON',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        model: 'custom-model',
        apiMode: 'images',
      }],
    }))

    expect(imported.customProviders[0]).toMatchObject({ id: 'custom-json', name: 'Custom JSON' })
    expect(imported.profiles[0]).toMatchObject({
      name: 'Custom JSON',
      provider: 'custom-json',
      baseUrl: 'https://custom.example.com/v1',
      apiKey: '',
      model: 'custom-model',
      apiMode: 'images',
    })
  })

  it('imports wrapped custom provider settings from a json code block', () => {
    const imported = importCustomProviderSettingsFromJson(`\`\`\`json
{"customProviders":[{"id":"custom-json","name":"Custom JSON","submit":{"path":"images/generations","method":"POST","contentType":"json","body":{"model":"$profile.model","prompt":"$prompt"},"result":{"imageUrlPaths":["data.result.images.*.url.*"],"b64JsonPaths":[]}}}],"profiles":[{"name":"Custom JSON","provider":"custom-json","baseUrl":"https://custom.example.com/v1","model":"custom-model","apiMode":"images"}]}
\`\`\``)

    expect(imported.customProviders[0]).toMatchObject({ id: 'custom-json' })
    expect(imported.customProviders[0].submit.result).toMatchObject({
      imageUrlPaths: ['data.result.images.*.url.*'],
    })
    expect(imported.profiles[0]).toMatchObject({
      provider: 'custom-json',
      baseUrl: 'https://custom.example.com/v1',
    })
  })

  it('rejects markdown-corrupted profile fields when importing wrapped settings', () => {
    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      customProviders: [{
        id: 'custom-example',
        name: 'Example',
        submit: { path: 'images/generations' },
      }],
      profiles: [{
        name: 'Example',
        provider: 'custom-example',
        baseUrl: '[https://api.example.com/v1',
        model: 'example-image',
        apiMode: 'images](https://api.example.com/v1%22,%22model%22:%22example-image%22,%22apiMode%22:%22images)',
      }],
    }))).toThrow('JSON 包含 Markdown 链接')
  })

  it('does not inherit fal URL and model when switching to a custom provider', () => {
    const [provider] = importCustomProviderSettingsFromJson(JSON.stringify({
      name: 'Custom Provider',
      template: 'http-image',
      submit: { path: 'images/generations' },
    })).customProviders
    const profile = switchApiProfileProvider(createDefaultFalProfile(), provider.id, provider)

    expect(profile.provider).toBe(provider.id)
    expect(profile.baseUrl).toBe(DEFAULT_SETTINGS.baseUrl)
    expect(profile.model).toBe(DEFAULT_IMAGES_MODEL)
    expect(profile.transparentBackgroundMethod).toBe('api')
  })

  it('rejects task mappings without poll configuration', () => {
    expect(() => importCustomProviderSettingsFromJson(JSON.stringify({
      name: 'Invalid Async',
      submit: {
        path: 'images/generations',
        taskIdPath: 'task_id',
      },
    }))).toThrow('配置了 taskIdPath，但缺少 poll')
  })

  it('restores custom provider draft settings', () => {
    const [provider] = importCustomProviderSettingsFromJson(JSON.stringify({
      name: 'Custom Provider',
      submit: { path: 'images/generations' },
    })).customProviders
    const customProfile = switchApiProfileProvider(createDefaultOpenAIProfile(), provider.id, provider)
    const openAIProfile = switchApiProfileProvider({ ...customProfile, codexCli: true, transparentBackgroundMethod: 'local' }, 'openai')
    const restoredProfile = switchApiProfileProvider(openAIProfile, provider.id, provider)

    expect(restoredProfile.codexCli).toBe(true)
    expect(restoredProfile.transparentBackgroundMethod).toBe('local')
    expect(openAIProfile.transparentBackgroundMethod).toBe('api')
  })

  it('normalizes custom providers to Images API mode', () => {
    const settings = normalizeSettings({
      customProviders: [{ id: 'custom-json', name: 'Custom JSON', submit: { path: 'images/generations' } }],
      profiles: [{
        id: 'custom-profile',
        name: 'Custom Profile',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: 'custom-key',
        model: 'custom-model',
        apiMode: 'responses',
        streamImages: true,
      }],
    })

    expect(settings.profiles[0]).toMatchObject({
      provider: 'custom-json',
      apiMode: 'images',
      streamImages: false,
    })
  })

  it('keeps provider order usable when custom providers are added after manual sorting', () => {
    const settings = normalizeSettings({
      providerOrder: ['fal', 'openai'],
      customProviders: [
        { id: 'custom-alpha', name: '示例服务商 A', submit: { path: 'images/generations' } },
        { id: 'custom-beta', name: '示例服务商 B', submit: { path: 'images/generations' } },
      ],
    })

    expect(settings.providerOrder).toEqual(['fal', 'openai', 'google', 'xai', 'bytedance', 'new-api', 'sb2api-async', 'custom-alpha', 'custom-beta'])
  })

  it('keeps active custom providers in Images API mode when legacy apiMode is responses', () => {
    const settings = normalizeSettings({
      apiMode: 'responses',
      customProviders: [{ id: 'custom-json', name: 'Custom JSON', submit: { path: 'images/generations' } }],
      activeProfileId: 'custom-profile',
      profiles: [{
        id: 'custom-profile',
        name: 'Custom Profile',
        provider: 'custom-json',
        baseUrl: 'https://custom.example.com/v1',
        apiKey: 'custom-key',
        model: 'custom-model',
      }],
    })

    const activeProfile = getActiveApiProfile({ ...settings, apiMode: 'responses', streamImages: true })
    expect(activeProfile.apiMode).toBe('images')
    expect(activeProfile.streamImages).toBe(false)
  })

  it('keeps non-OpenAI providers in Images API mode when switching providers', () => {
    const provider = { id: 'custom-json', name: 'Custom JSON', submit: { path: 'images/generations' } }
    const openaiProfile = createDefaultOpenAIProfile({ apiMode: 'responses', streamImages: true })

    const falProfile = switchApiProfileProvider(openaiProfile, 'fal')
    const customProfile = switchApiProfileProvider(openaiProfile, provider.id, provider)

    expect(falProfile).toMatchObject({ provider: 'fal', apiMode: 'images', streamImages: false, transparentBackgroundMethod: 'api' })
    expect(customProfile).toMatchObject({ provider: provider.id, apiMode: 'images', streamImages: false })
  })

  it('编辑或粘贴单份 Manifest 后再保存会保留尺寸和模型覆盖', () => {
    const manifest = {
      id: 'custom-example', name: '示例', submit: { path: 'generate' },
      imageSize: { mode: 'aspect-ratio', ratios: ['1:1'], resolutions: ['2K'] },
      modelOverrides: [{ models: ['example-*'], submit: { path: 'other' } }],
    }
    const [provider] = importCustomProviderSettingsFromJson(JSON.stringify(manifest)).customProviders
    const draft = JSON.parse(serializeCustomProviderManifest(provider))
    const modelList = { path: 'models', listPath: 'data', idPath: 'id' }
    const [saved] = importCustomProviderSettingsFromJson(JSON.stringify({ ...draft, id: provider.id, modelList })).customProviders
    expect(saved).toEqual({ ...provider, modelList })
  })

  it('导入、编辑和导出模型规则时区分继承、覆盖和清除', () => {
    const submit = { path: 'example' }
    const limits = [{ when: { output_format: 'svg' }, params: { n: { max: 1 } } }]
    const edit = [{
      when: { mode: 'edit', resolution: '2K' },
      params: { aspect_ratio: { allowed: ['match_input_image'] }, quality: false, mask: { allowed: [false] }, n: { max: 1 } },
    }]
    const config = {
      name: 'Example', submit, capabilityRules: limits,
      modelOverrides: [
        { models: ['example-inherit'], submit },
        { models: ['example-edit'], submit, capabilityRules: edit },
        { models: ['example-clear'], submit, capabilityRules: [] },
      ],
    }
    const [imported] = importCustomProviderSettingsFromJson(JSON.stringify(config)).customProviders
    const [saved] = importCustomProviderSettingsFromJson(serializeCustomProviderManifest(imported)).customProviders
    expect(saved).toEqual(imported)
    expect(resolveCustomProviderModel(saved, 'example-inherit').capabilityRules).toEqual(limits)
    expect(resolveCustomProviderModel(saved, 'example-edit').capabilityRules).toEqual(edit)
    expect(resolveCustomProviderModel(saved, 'example-clear').capabilityRules).toEqual([])
  })

  it('导入时指出不合法的模型能力规则', () => {
    const submit = { path: 'example' }
    const capabilityRules = [{ params: { n: { max: 'one' } } }]
    for (const fields of [{ capabilityRules }, { modelOverrides: [{ models: ['example'], submit, capabilityRules }] }]) {
      const config = { name: 'Example', submit, ...fields }
      expect(() => importCustomProviderSettingsFromJson(JSON.stringify(config))).toThrow(/规则/)
    }
  })
})
