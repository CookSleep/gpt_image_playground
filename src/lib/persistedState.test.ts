import { describe, expect, it } from 'vitest'
import type { AgentConversation, AppSettings, FavoriteCollection } from '../types'
import { DEFAULT_PARAMS } from '../types'
import { DEFAULT_IMAGES_MODEL, switchApiProfileProvider } from '../providers/profileConfig'
import { DEFAULT_SETTINGS } from '../store/settingsSchema'
import { DEFAULT_FAVORITE_COLLECTION_ID } from './favoriteState'
import { createPersistedState, mergePersistedAgentConversations, migratePersistedState, normalizePersistedState } from './persistedState'

const imageA = { id: 'image-a', dataUrl: 'data:image/png;base64,image-a' }
const collectionA: FavoriteCollection = { id: 'collection-a', name: '收藏夹 A', createdAt: 1, updatedAt: 1 }

function conversation(patch: Partial<AgentConversation> = {}): AgentConversation {
  return {
    id: 'conversation-a',
    title: '对话 A',
    activeRoundId: null,
    createdAt: 1,
    updatedAt: 1,
    rounds: [],
    messages: [],
    ...patch,
  }
}

function source(settings: AppSettings = DEFAULT_SETTINGS) {
  return {
    settings,
    params: { ...DEFAULT_PARAMS },
    prompt: '画廊输入',
    inputImages: [imageA],
    maskDraft: null,
    maskEditorImageId: null,
    dismissedCodexCliPrompts: [],
    appMode: 'gallery' as const,
    galleryInputDraft: null,
    agentConversations: [conversation()],
    activeAgentConversationId: 'conversation-a',
    agentInputDrafts: {},
    agentSidebarCollapsed: true,
    agentAssetTab: 'outputs' as const,
    agentAssetPanelCollapsed: false,
    favoriteCollections: [collectionA],
    defaultFavoriteCollectionId: collectionA.id,
    supportPromptDismissed: false,
    supportPromptOpen: false,
    supportPromptSkippedForImportedData: false,
    imageSourceUrls: {},
  }
}

function fallback() {
  return {
    settings: DEFAULT_SETTINGS,
    params: { ...DEFAULT_PARAMS },
    dismissedCodexCliPrompts: ['current'],
    agentConversations: [conversation({ id: 'indexed-conversation' })],
    favoriteCollections: [collectionA],
    defaultFavoriteCollectionId: collectionA.id,
  }
}

describe('persisted state codec', () => {
  it.each([undefined, 'custom-image-model', '', '   '])('restores profile and legacy top-level tool model %s without autofilling', (imageGenerationModel) => {
    const profile = { apiMode: 'responses', model: 'legacy-text-model', ...(imageGenerationModel === undefined ? {} : { imageGenerationModel }) }
    for (const settings of [profile, { profiles: [profile] }]) {
      const result = normalizePersistedState({ settings }, fallback(), 100)!
      expect(result.state.settings.profiles[0]).toMatchObject({
        model: 'legacy-text-model',
        imageGenerationModel: imageGenerationModel?.trim() ?? '',
      })
    }
  })

  it.each([undefined, 'draft-image-model', ''])('restores saved provider tool model %s instead of inheriting the active model', (imageGenerationModel) => {
    const result = normalizePersistedState({ settings: { profiles: [{
      provider: 'fal',
      imageGenerationModel: DEFAULT_IMAGES_MODEL,
      providerDrafts: { openai: { apiMode: 'responses', model: 'saved-text-model', ...(imageGenerationModel === undefined ? {} : { imageGenerationModel }) } },
    }] } }, fallback(), 100)!
    expect(switchApiProfileProvider(result.state.settings.profiles[0], 'openai')).toMatchObject({
      apiMode: 'responses',
      model: 'saved-text-model',
      imageGenerationModel: imageGenerationModel ?? '',
    })
  })

  it('旧草稿的搜索开关默认关闭，已保存的偏好保持原值', () => {
    expect(normalizePersistedState({ params: {} }, fallback())!.state.params).toMatchObject({ google_search: false, image_search: false })
    expect(normalizePersistedState({ params: { google_search: true, image_search: false } }, fallback())!.state.params)
      .toMatchObject({ google_search: true, image_search: false })
  })

  it('retains new defaults when no settings were persisted', () => {
    expect(normalizePersistedState({}, fallback(), 100)!.state.settings.profiles[0].imageGenerationModel).toBe(DEFAULT_IMAGES_MODEL)
  })

  it.each(['xhigh', 'max'] as const)('restores the %s GPT Image 2.5 quality level', (quality) => {
    const result = normalizePersistedState({ params: { ...DEFAULT_PARAMS, quality } }, fallback(), 100)!

    expect(result.state.params.quality).toBe(quality)
  })

  it('keeps only http(s) reference image source URLs', () => {
    const result = normalizePersistedState({
      imageSourceUrls: { a: 'https://example.com/a.png', b: 'data:image/png;base64,AA', c: 1 },
    }, fallback(), 100)!

    expect(result.state.imageSourceUrls).toEqual({ a: 'https://example.com/a.png' })
    expect(normalizePersistedState({ imageSourceUrls: [] }, fallback(), 100)!.state.imageSourceUrls).toEqual({})
  })

  it('rejects non-record unknown data and falls back field-by-field for an invalid record', () => {
    class ExternalState {}

    expect(normalizePersistedState(null, fallback(), 100)).toBeNull()
    expect(normalizePersistedState([], fallback(), 100)).toBeNull()
    expect(normalizePersistedState(new Date(), fallback(), 100)).toBeNull()
    expect(normalizePersistedState(new Map(), fallback(), 100)).toBeNull()
    expect(normalizePersistedState(new ExternalState(), fallback(), 100)).toBeNull()

    const result = normalizePersistedState({
      params: { quality: 'invalid', n: Number.NaN },
      dismissedCodexCliPrompts: 'invalid',
      favoriteCollections: 'invalid',
      appMode: 'invalid',
      setPrompt: 'external action must not escape the codec',
    }, fallback(), 100)!

    expect(result.state.params).toEqual(DEFAULT_PARAMS)
    expect(result.state.dismissedCodexCliPrompts).toEqual(['current'])
    expect(result.state.favoriteCollections).toEqual([collectionA])
    expect(result.state.agentConversations.map((item) => item.id)).toEqual(['indexed-conversation'])
    expect(result.state.appMode).toBe('gallery')
    expect(result.state).not.toHaveProperty('setPrompt')
  })

  it('migrates old Agent conversations without retaining generated image payloads', () => {
    const legacy = conversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '画一张图',
        inputImageIds: [],
        outputTaskIds: [],
        responseOutput: [
          { type: 'image_generation_call', id: 'image-call-a', result: 'legacy-base64-a' },
          { type: 'image_generation_call', id: 'image-call-b', result: { b64_json: 'legacy-base64-b', base64: 'legacy-base64-c' } },
        ],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
    })

    const migrated = migratePersistedState({ agentConversations: [legacy] }, 1)
    const serialized = JSON.stringify(migrated)
    expect(serialized).toContain('image_generation_call')
    expect(serialized).not.toContain('legacy-base64')
    expect(migratePersistedState('invalid', 1)).toBe('invalid')
  })

  it('migrates Google streamImages and transparentBackgroundMethod defaults only for persisted versions < 3', () => {
    const raw = {
      settings: {
        profiles: [
          { id: 'g', provider: 'google', streamImages: false, transparentBackgroundMethod: 'local' },
          {
            id: 'o',
            provider: 'openai',
            streamImages: false,
            transparentBackgroundMethod: 'local',
            providerDrafts: { google: { streamImages: false, transparentBackgroundMethod: 'local' } },
          },
        ],
      },
      previousPresetConfig: {
        profiles: [
          { id: 'g', provider: 'google', streamImages: false, transparentBackgroundMethod: 'local' },
        ],
      },
    }
    const migrated = migratePersistedState(raw, 2) as typeof raw
    expect(migrated.settings.profiles[0]).toMatchObject({ streamImages: true, transparentBackgroundMethod: 'api' })
    expect(migrated.settings.profiles[1]).toMatchObject({ streamImages: false, transparentBackgroundMethod: 'local' })
    expect(migrated.settings.profiles[1].providerDrafts?.google).toMatchObject({ streamImages: true, transparentBackgroundMethod: 'api' })
    expect(migrated.previousPresetConfig.profiles[0]).toMatchObject({ streamImages: true, transparentBackgroundMethod: 'api' })

    const current = migratePersistedState(raw, 3) as typeof raw
    expect(current.settings.profiles[0]).toMatchObject({ streamImages: false, transparentBackgroundMethod: 'local' })
    expect(current.settings.profiles[1].providerDrafts?.google).toMatchObject({ streamImages: false, transparentBackgroundMethod: 'local' })
    expect(current.previousPresetConfig.profiles[0]).toMatchObject({ streamImages: false, transparentBackgroundMethod: 'local' })
  })

  it('normalizes legacy conversations, active ID, and top-level Agent draft fallback', () => {
    const result = normalizePersistedState({
      settings: DEFAULT_SETTINGS,
      appMode: 'agent',
      agentConversations: [{
        ...conversation(),
        rounds: [{
          id: 'round-a',
          userMessageId: 'user-a',
          prompt: '旧轮次',
          status: 'running',
        }],
      }],
      activeAgentConversationId: 'conversation-a',
      prompt: '旧版 Agent 草稿',
      inputImages: [imageA],
    }, fallback(), 100)!

    expect(result.hasLegacyAgentConversations).toBe(true)
    expect(result.shouldMigrateAgentConversations).toBe(true)
    expect(result.state.activeAgentConversationId).toBe('conversation-a')
    expect(result.state.agentConversations[0].rounds[0]).toMatchObject({ status: 'error', error: '上次请求已中断' })
    expect(result.state.agentInputDrafts['conversation-a']).toMatchObject({ prompt: '旧版 Agent 草稿', inputImages: [imageA] })
    expect(result.state.prompt).toBe('旧版 Agent 草稿')
    expect(result.state.galleryInputDraft).toBeNull()
  })

  it('restores the shared input from a legacy Agent session before its first send', () => {
    const restored = normalizePersistedState({
      appMode: 'agent', agentConversations: [], prompt: '第一条消息', inputImages: [imageA],
    }, fallback())!.state
    expect(restored).toMatchObject({ activeAgentConversationId: null, prompt: '第一条消息', inputImages: [imageA], galleryInputDraft: null })
  })

  it('keeps the gallery draft out of an empty Agent composer on reload', () => {
    const state = { ...source(), appMode: 'agent' as const, prompt: '', inputImages: [],
      galleryInputDraft: { prompt: '画廊输入', inputImages: [imageA], maskDraft: null, maskEditorImageId: null },
    }
    const stored = createPersistedState(state)
    expect(stored.prompt).toBe('画廊输入')
    for (const activeAgentConversationId of [state.activeAgentConversationId, null]) {
      const restored = normalizePersistedState({ ...stored, activeAgentConversationId }, { ...fallback(), agentConversations: [] })!.state
      expect(restored).toMatchObject({ prompt: '', inputImages: [], agentInputDrafts: {}, galleryInputDraft: { prompt: '画廊输入' } })
    }
  })

  it('persists gallery and Agent drafts only when input persistence is enabled', () => {
    const previousPresetConfig = {
      customProviders: [],
      profiles: [DEFAULT_SETTINGS.profiles[0]],
    }
    const enabled = createPersistedState({
      ...source(),
      previousPresetConfig,
      agentInputDrafts: {
        'conversation-a': {
          prompt: 'Agent 草稿',
          inputImages: [imageA],
          maskDraft: null,
          maskEditorImageId: null,
          updatedAt: 1,
        },
      },
    })
    const disabled = createPersistedState({
      ...source({ ...DEFAULT_SETTINGS, persistInputOnRestart: false }),
      appMode: 'agent',
      prompt: '不应持久化的可见 Agent 输入',
      agentInputDrafts: {
        'conversation-a': {
          prompt: '不应持久化的 Agent 草稿',
          inputImages: [imageA],
          maskDraft: null,
          maskEditorImageId: null,
        },
      },
    })
    const legacyConversation = conversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '旧轮次',
        inputImageIds: [],
        outputTaskIds: [],
        responseOutput: [{ type: 'image_generation_call', result: 'legacy-conversation-base64' }],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
    })
    const withLegacyConversation = createPersistedState({ ...source(), agentConversations: [legacyConversation] }, true)

    expect(enabled.prompt).toBe('画廊输入')
    expect(enabled.inputImages).toEqual([{ id: imageA.id, dataUrl: '' }])
    expect(enabled.galleryInputDraft?.inputImages).toEqual([{ id: imageA.id, dataUrl: '' }])
    expect(enabled.agentInputDrafts['conversation-a'].inputImages).toEqual([{ id: imageA.id, dataUrl: '' }])
    expect(enabled.previousPresetConfig).toEqual(previousPresetConfig)
    expect(disabled).not.toHaveProperty('prompt')
    expect(disabled).not.toHaveProperty('inputImages')
    expect(disabled.galleryInputDraft).toBeNull()
    expect(disabled.agentInputDrafts).toEqual({})
    expect(JSON.stringify(withLegacyConversation.agentConversations)).not.toContain('legacy-conversation-base64')
  })

  it('preserves an empty deployed profile snapshot when restoring persisted state', () => {
    const result = normalizePersistedState({
      previousPresetConfig: {
        customProviders: [{ id: 'provider-a', name: 'Provider A', submit: { path: 'generate' } }],
        profiles: [],
      },
    }, fallback())!

    expect(result.state.previousPresetConfig?.profiles).toEqual([])
    expect(result.state.previousPresetConfig?.customProviders).toEqual([
      expect.objectContaining({ id: 'provider-a' }),
    ])
  })

  it('does not restore Agent drafts or legacy top-level input when input persistence is disabled', () => {
    const result = normalizePersistedState({
      settings: { ...DEFAULT_SETTINGS, persistInputOnRestart: false },
      appMode: 'agent',
      activeAgentConversationId: 'indexed-conversation',
      prompt: '旧版顶层 Agent 输入',
      inputImages: [imageA],
      galleryInputDraft: { prompt: '画廊草稿', inputImages: [imageA] },
      agentInputDrafts: {
        'indexed-conversation': { prompt: 'Agent 草稿', inputImages: [imageA] },
      },
    }, fallback(), 100)!

    expect(result.state.activeAgentConversationId).toBe('indexed-conversation')
    expect(result.state.galleryInputDraft).toBeNull()
    expect(result.state.agentInputDrafts).toEqual({})
    expect(result.state.prompt).toBe('')
    expect(result.state.inputImages).toEqual([])
    expect(result.state.maskDraft).toBeNull()
    expect(result.state.maskEditorImageId).toBeNull()
  })

  it('filters malformed external response output before later payload stripping', () => {
    const result = normalizePersistedState({
      agentConversations: [{
        ...conversation(),
        activeRoundId: 'round-a',
        rounds: [{
          id: 'round-a',
          userMessageId: 'user-a',
          responseOutput: [
            null,
            [],
            'invalid',
            {},
            { type: '' },
            { type: 'message', content: 'invalid' },
            { type: 'message', content: [
              null,
              { type: 'output_text', text: 123 },
              { type: 'output_text', text: '安全文本' },
              { type: 'refusal', refusal: '拒绝文本' },
              { type: 'future_content_part', custom: true },
            ] },
            { type: 'function_call', call_id: 'bad-call', name: 'tool', arguments: null },
            { type: 'function_call_output', call_id: 'bad-call', output: null },
            { type: 'function_call', call_id: 'paired', name: 'tool', arguments: '{}' },
            { type: 'function_call_output', call_id: 'paired', output: '{}' },
            { type: 'function_call', call_id: 'content-output', name: 'tool', arguments: '{}' },
            { type: 'function_call_output', call_id: 'content-output', output: [
              { type: 'input_text', text: '数组工具输出' },
              { type: 'future_input_part', custom: true },
            ] },
            { type: 'future_response_item', custom: true },
            { type: 'image_generation_call', result: 'external-base64' },
            { type: 'image_generation_call', id: 'pending-image', result: null },
          ],
        }],
      }],
    }, fallback(), 100)!
    const encoded = createPersistedState({
      ...source(),
      agentConversations: result.state.agentConversations,
    }, true)

    expect(result.state.agentConversations[0].rounds[0].responseOutput).toEqual([
      { type: 'message', content: [
        { type: 'output_text', text: '安全文本' },
        { type: 'refusal', refusal: '拒绝文本' },
        { type: 'future_content_part', custom: true },
      ] },
      { type: 'function_call', call_id: 'paired', name: 'tool', arguments: '{}' },
      { type: 'function_call_output', call_id: 'paired', output: '{}' },
      { type: 'function_call', call_id: 'content-output', name: 'tool', arguments: '{}' },
      { type: 'function_call_output', call_id: 'content-output', output: [
        { type: 'input_text', text: '数组工具输出' },
        { type: 'future_input_part', custom: true },
      ] },
      { type: 'future_response_item', custom: true },
      { type: 'image_generation_call', result: 'external-base64' },
      { type: 'image_generation_call', id: 'pending-image', result: null },
    ])
    expect(JSON.stringify(encoded.agentConversations)).not.toContain('external-base64')
    expect(encoded.agentConversations?.[0].rounds[0].responseOutput).toContainEqual({
      type: 'function_call_output',
      call_id: 'content-output',
      output: [
        { type: 'input_text', text: '数组工具输出' },
        { type: 'future_input_part', custom: true },
      ],
    })
    expect(encoded.agentConversations?.[0].rounds[0].responseOutput).toContainEqual({ type: 'image_generation_call', id: 'pending-image', result: null })
  })

  it('restores old gallery and keyed Agent drafts while normalizing favorites and default ID', () => {
    const gallery = normalizePersistedState({
      settings: DEFAULT_SETTINGS,
      prompt: '旧画廊草稿',
      inputImages: [{ id: imageA.id, dataUrl: 123 }],
      favoriteCollections: [
        { id: '', name: '无效' },
        { id: 'collection-b', name: '  收藏夹 B  ', createdAt: 2, updatedAt: 3 },
      ],
      defaultFavoriteCollectionId: 'missing',
    }, fallback(), 100)!
    const agent = normalizePersistedState({
      settings: DEFAULT_SETTINGS,
      appMode: 'agent',
      activeAgentConversationId: 'indexed-conversation',
      agentInputDrafts: {
        'indexed-conversation': { prompt: 'IndexedDB 对话草稿', inputImages: [imageA], updatedAt: 1 },
        orphan: { prompt: '兼容保留的 keyed 草稿', inputImages: [], updatedAt: 1 },
      },
    }, fallback(), 100)!
    const emptyFavorites = normalizePersistedState({ favoriteCollections: [] }, fallback(), 100)!

    expect(gallery.state.galleryInputDraft).toMatchObject({ prompt: '旧画廊草稿', inputImages: [{ id: imageA.id, dataUrl: '' }] })
    expect(gallery.state.favoriteCollections).toEqual([{ id: 'collection-b', name: '收藏夹 B', createdAt: 2, updatedAt: 3 }])
    expect(gallery.state.defaultFavoriteCollectionId).toBe('collection-b')
    expect(agent.state.activeAgentConversationId).toBe('indexed-conversation')
    expect(agent.state.prompt).toBe('IndexedDB 对话草稿')
    expect(Object.keys(agent.state.agentInputDrafts)).toEqual(['indexed-conversation', 'orphan'])
    expect(emptyFavorites.state.favoriteCollections[0].id).toBe(DEFAULT_FAVORITE_COLLECTION_ID)
    expect(emptyFavorites.state.defaultFavoriteCollectionId).toBe(DEFAULT_FAVORITE_COLLECTION_ID)
  })

  it('plans legacy and IndexedDB conversation merging by freshness and creation order', () => {
    const merged = mergePersistedAgentConversations(
      [conversation({ id: 'same', createdAt: 2, updatedAt: 5, title: 'IndexedDB' })],
      [
        conversation({ id: 'same', createdAt: 2, updatedAt: 6, title: 'legacy' }),
        conversation({ id: 'first', createdAt: 1, updatedAt: 1 }),
      ],
    )

    expect(merged.map((item) => item.id)).toEqual(['first', 'same'])
    expect(merged[1].title).toBe('legacy')
  })
})

it('旧设置及预置快照为服务商引用和任务迁移保留同一个可用 ID', () => {
  const legacy = { id: 'new-api', name: '旧服务商', submit: {} }
  const previous = { customProviders: [legacy], profiles: [{ provider: 'new-api' }] }
  const raw = { settings: { ...previous, customProviders: [legacy, { ...legacy, id: 'custom-new-api' }] },
    previousPresetConfig: previous, dismissedPresetProviderIds: ['new-api', 'other'] }
  const restored = normalizePersistedState(raw, fallback(), 100)!.state
  expect(restored.settings.profiles[0].provider).toBe('custom-new-api-2')
  expect(restored.previousPresetConfig?.profiles[0].provider).toBe('custom-new-api-2')
  expect(restored.dismissedPresetProviderIds).toEqual(['custom-new-api-2', 'other'])
  expect(restored.pendingTaskProviderMigration).toEqual({ providers: { 'new-api': 'custom-new-api-2' } })
  const persisted = createPersistedState(restored)
  expect(normalizePersistedState(persisted, fallback(), 200)?.state.pendingTaskProviderMigration).toEqual(restored.pendingTaskProviderMigration)
  expect(normalizePersistedState({ settings: { profiles: [{ provider: 'new-api' }] } }, fallback())?.state.pendingTaskProviderMigration).toBeUndefined()
})
