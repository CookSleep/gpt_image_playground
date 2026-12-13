import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultFalProfile, createDefaultOpenAIProfile, DEFAULT_RESPONSES_MODEL } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from './settingsSchema'
import { getSelectedImageMentionLabel } from '../lib/promptImageMentions'
import { cleanStaleAgentInputDrafts } from '../lib/inputDraftState'
import { normalizePersistedState } from '../lib/persistedState'
import { setPresetConfig } from '../lib/presetConfig'
import { setLanguage } from '../lib/i18n'

vi.mock('../lib/db', async () => (await import('../test/storeTestHarness')).dbMock)
vi.mock('../providers/registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/registry')>(),
  ...(await import('../test/storeTestHarness')).registryMock,
}))
vi.mock('../providers/fal', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/fal')>(),
  ...(await import('../test/storeTestHarness')).falMock,
}))
vi.mock('../lib/transparentImage', async () => (await import('../test/storeTestHarness')).transparentImageMock)
vi.mock('../lib/agentApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/agentApi')>(),
  ...(await import('../test/storeTestHarness')).agentApiMock,
}))
vi.mock('../lib/browserNotification', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/browserNotification')>(),
  ...(await import('../test/storeTestHarness')).browserNotificationMock,
}))

import { showBrowserNotification } from '../lib/browserNotification'
import { callImageApi } from '../providers/registry'
import { clearData, editAgentRoundMessage, getErrorToastMessage, getPersistedState, restoreExplicitPresetConfig, setPresetImportedSettings, submitTask, useStore } from './index'
import { getAgentProfileValidationError, translateAgentProfileValidationError } from './state'
import { agentConversation, deferred, imageA, imageB, resetStoreTestState, task } from '../test/storeTestHarness'

describe('error toast messages', () => {
  it('drops long error detail after the failure title', () => {
    expect(getErrorToastMessage('Agent 请求失败：接口拒绝了很长的提示词内容')).toBe('Agent 请求失败')
  })

  it.each([
    ['zh-CN', '操作失败', '操作失败，请查看详情', 90],
    ['en', 'Operation failed', 'Operation failed. See details', 210],
  ] as const)('uses localized fallbacks for empty and long raw errors (%s)', (language, empty, long, padding) => {
    vi.stubGlobal('localStorage', { setItem: vi.fn() })
    try {
      setLanguage(language)
      expect(getErrorToastMessage(' ')).toBe(empty)
      expect(getErrorToastMessage(`invalid request ${'x'.repeat(padding)}`)).toBe(long)
    } finally {
      setLanguage('zh-CN')
      vi.unstubAllGlobals()
    }
  })

  it('preserves clear single-line English guidance toasts while truncating long or multiline raw errors', () => {
    vi.stubGlobal('localStorage', { setItem: vi.fn() })
    try {
      setLanguage('en')

      const incompleteApi = 'Complete the API configuration first: API key is required'
      const incompleteAgent = 'Complete the Agent API configuration first: Native Agent mode requires a text model configuration that supports the Responses API. You can switch to Hybrid mode in Settings → Agent configuration.'
      const clipboardGuide = 'Could not read the clipboard. Grant clipboard access or paste directly into the field.'
      const skillUpdate = 'Could not update these skills automatically: Claude Code, Codex. Update them in Settings → Skill'
      const exportReason = 'Export failed: Insufficient disk space'

      expect(getErrorToastMessage(incompleteApi)).toBe(incompleteApi)
      expect(getErrorToastMessage(incompleteAgent)).toBe(incompleteAgent)
      expect(getErrorToastMessage(clipboardGuide)).toBe(clipboardGuide)
      expect(getErrorToastMessage(skillUpdate)).toBe(skillUpdate)
      expect(getErrorToastMessage(exportReason)).toBe(exportReason)

      expect(getErrorToastMessage(`Export failed: ${'x'.repeat(210)}`)).toBe('Export failed')
      expect(getErrorToastMessage('Could not save reference image: Error: quota exceeded\n    at db.ts:42')).toBe('Could not save reference image')
    } finally {
      setLanguage('zh-CN')
      vi.unstubAllGlobals()
    }
  })
})

describe('input persistence setting', () => {
  beforeEach(async () => {
    await resetStoreTestState({
      prompt: 'prompt',
      inputImages: [imageA],
    })
  })

  it('persists input when restart input restore is enabled', () => {
    const persisted = getPersistedState(useStore.getState())

    expect(persisted.prompt).toBe('prompt')
    expect(persisted.inputImages).toEqual([{ id: imageA.id, dataUrl: '' }])
  })

  it('omits input when restart input restore is disabled', () => {
    const conversation = agentConversation()
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, persistInputOnRestart: false },
      appMode: 'agent',
      prompt: '不应持久化的可见 Agent 输入',
      inputImages: [imageA],
      galleryInputDraft: {
        prompt: '不应持久化的画廊草稿',
        inputImages: [imageA],
        maskDraft: null,
        maskEditorImageId: null,
      },
      agentConversations: [conversation],
      activeAgentConversationId: conversation.id,
      agentInputDrafts: {
        [conversation.id]: {
          prompt: '不应持久化的 Agent 草稿',
          inputImages: [imageA],
          maskDraft: null,
          maskEditorImageId: null,
        },
      },
    })

    const persisted = getPersistedState(useStore.getState())

    expect(persisted).not.toHaveProperty('prompt')
    expect(persisted).not.toHaveProperty('inputImages')
    expect(persisted.galleryInputDraft).toBeNull()
    expect(persisted.agentInputDrafts).toEqual({})
  })

  it('writes empty input when persisted input is cleared', () => {
    useStore.setState({ prompt: '', inputImages: [] })

    const persisted = getPersistedState(useStore.getState())

    expect(persisted.prompt).toBe('')
    expect(persisted.inputImages).toEqual([])
  })

  it('persists and restores normalized dismissed preset provider IDs', () => {
    useStore.setState({
      dismissedPresetProfileIds: ['profile-a'],
      dismissedPresetProviderIds: ['provider-a'],
    })

    const persisted = getPersistedState(useStore.getState())
    const restored = normalizePersistedState({
      ...persisted,
      dismissedPresetProviderIds: ['provider-a', 1, null, 'provider-b'],
    }, useStore.getState())!

    expect(persisted.dismissedPresetProviderIds).toEqual(['provider-a'])
    expect(restored.state.dismissedPresetProviderIds).toEqual(['provider-a', 'provider-b'])
  })
})

describe('preset deletion state', () => {
  afterEach(() => {
    setPresetConfig(null)
    useStore.setState({ previousPresetConfig: null })
  })

  it('removes an untouched preset after deployment removes it', async () => {
    const providers = [
      { id: 'preset-provider-a', name: 'Provider A', submit: { path: 'a' } },
      { id: 'preset-provider-b', name: 'Provider B', submit: { path: 'b' } },
    ]
    const profiles = [
      createDefaultOpenAIProfile({ id: 'preset-profile-a', provider: providers[0].id, isDefault: true }),
      createDefaultOpenAIProfile({ id: 'preset-profile-b', provider: providers[1].id }),
    ]
    const previous = { customProviders: providers, profiles }
    const next = { customProviders: [providers[0]], profiles: [profiles[0]] }
    useStore.setState({
      settings: normalizeSettings(DEFAULT_SETTINGS),
      previousPresetConfig: null,
      tasks: [],
    })
    setPresetConfig(previous)
    await setPresetImportedSettings(previous)

    setPresetConfig(next)
    await setPresetImportedSettings(next)

    const state = useStore.getState()
    expect(state.settings.profiles.map((profile) => profile.id)).toEqual(['preset-profile-a'])
    expect(state.settings.customProviders.map((provider) => provider.id)).toEqual(['preset-provider-a'])
  })

  it('removes untouched presets when deployment removes the entire preset config', async () => {
    const provider = { id: 'preset-provider', name: 'Preset Provider', submit: { path: 'generate' } }
    const profile = createDefaultOpenAIProfile({ id: 'preset-profile', provider: provider.id, isDefault: true })
    const preset = { customProviders: [provider], profiles: [profile] }
    useStore.setState({
      settings: normalizeSettings(DEFAULT_SETTINGS),
      previousPresetConfig: null,
      tasks: [],
    })
    setPresetConfig(preset)
    await setPresetImportedSettings(preset)

    setPresetConfig(null)
    await setPresetImportedSettings({ customProviders: [], profiles: [] })

    const state = useStore.getState()
    expect(state.settings.profiles.map((item) => item.id)).toEqual([DEFAULT_SETTINGS.profiles[0].id])
    expect(state.settings.customProviders).toEqual([])
    expect(state.previousPresetConfig).toBeNull()
  })

  it('clearData clears both dismissal lists and reapplies the current preset', async () => {
    const provider = { id: 'preset-provider', name: 'Preset Provider', submit: { path: 'generate' } }
    const profile = createDefaultOpenAIProfile({
      id: 'preset-profile',
      isDefault: true,
      provider: provider.id,
      model: 'preset-model',
    })
    const preset = { customProviders: [provider], profiles: [profile] }
    setPresetConfig(preset)
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        customProviders: [],
        profiles: [createDefaultFalProfile({ id: 'user-profile' })],
        activeProfileId: 'user-profile',
      }),
      dismissedPresetProfileIds: [profile.id],
      dismissedPresetProviderIds: [provider.id],
      dismissedCodexCliPrompts: ['prompt-a'],
    })

    await clearData({ clearConfig: true, clearTasks: false })

    const state = useStore.getState()
    expect(state.dismissedPresetProfileIds).toEqual([])
    expect(state.dismissedPresetProviderIds).toEqual([])
    expect(state.dismissedCodexCliPrompts).toEqual([])
    expect(state.settings.customProviders).toEqual([expect.objectContaining({ id: provider.id })])
    expect(state.settings.profiles).toEqual([expect.objectContaining({ id: profile.id, provider: provider.id })])
  })

  it('restores an explicitly reimported preset provider', () => {
    const provider = { id: 'preset-provider', name: 'Preset Provider', submit: { path: 'generate' } }
    const profile = createDefaultOpenAIProfile({ id: 'preset-profile', provider: provider.id })
    setPresetConfig({ customProviders: [provider], profiles: [profile] })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        customProviders: [],
        profiles: [{ ...profile, provider: 'openai' }],
      }),
      dismissedPresetProviderIds: [provider.id],
    })

    const state = useStore.getState()
    state.restorePresetProvider(provider.id)
    state.setSettings({ customProviders: [provider], profiles: [profile] })

    expect(useStore.getState().dismissedPresetProviderIds).toEqual([])
    expect(useStore.getState().settings.customProviders).toEqual([expect.objectContaining({ id: provider.id })])
    expect(useStore.getState().settings.profiles[0].provider).toBe(provider.id)
  })

  it('restores only preset IDs explicitly selected by a URL import', async () => {
    const providers = [
      { id: 'preset-provider-a', name: 'Preset Provider A', submit: { path: 'generate-a' } },
      { id: 'preset-provider-b', name: 'Preset Provider B', submit: { path: 'generate-b' } },
    ]
    const profiles = [
      createDefaultOpenAIProfile({ id: 'preset-profile-a', provider: providers[0].id, isDefault: true }),
      createDefaultOpenAIProfile({ id: 'preset-profile-b', provider: providers[1].id }),
    ]
    setPresetConfig({ customProviders: providers, profiles })
    useStore.setState({
      settings: normalizeSettings(DEFAULT_SETTINGS),
      dismissedPresetProviderIds: providers.map((provider) => provider.id),
      dismissedPresetProfileIds: profiles.map((profile) => profile.id),
    })

    const restored = await restoreExplicitPresetConfig({
      providerIds: [providers[0].id, 'not-a-preset'],
      profileIds: [profiles[0].id, 'not-a-preset'],
    })

    const state = useStore.getState()
    expect(restored).toBe(true)
    expect(state.dismissedPresetProviderIds).toEqual([providers[1].id])
    expect(state.dismissedPresetProfileIds).toEqual([profiles[1].id])
    expect(state.settings.customProviders).toEqual([expect.objectContaining({ id: providers[0].id })])
    expect(state.settings.profiles).toEqual(expect.arrayContaining([expect.objectContaining({ id: profiles[0].id })]))
  })
})

describe('agent conversation creation', () => {
  beforeEach(async () => {
    await resetStoreTestState({
      agentSidebarCollapsed: false,
    })
  })

  it('attaches the restored legacy Agent draft to the first conversation', () => {
    const restored = normalizePersistedState({
      appMode: 'agent', agentConversations: [], prompt: '第一条消息', inputImages: [imageA],
    }, useStore.getState())!.state
    useStore.setState(restored)
    const id = useStore.getState().createAgentConversation()
    const state = useStore.getState()
    expect(state).toMatchObject({ activeAgentConversationId: id, prompt: '第一条消息', inputImages: [imageA], galleryInputDraft: null })
    expect(state.agentInputDrafts[id]).toMatchObject({ prompt: '第一条消息', inputImages: [imageA] })
  })

  it('refreshes the latest empty conversation instead of creating another one', () => {
    const olderEmpty = agentConversation({ id: 'older-empty', createdAt: 1_000, updatedAt: 1_000 })
    const latestEmpty = agentConversation({ id: 'latest-empty', createdAt: 2_000, updatedAt: 2_000 })
    const now = vi.spyOn(Date, 'now').mockReturnValue(3_000)
    useStore.setState({
      agentConversations: [olderEmpty, latestEmpty],
      activeAgentConversationId: olderEmpty.id,
      agentSidebarCollapsed: false,
      agentEditingRoundId: 'editing-round',
    })

    const id = useStore.getState().createAgentConversation()

    const state = useStore.getState()
    expect(id).toBe(latestEmpty.id)
    expect(state.activeAgentConversationId).toBe(latestEmpty.id)
    expect(state.agentConversations).toHaveLength(2)
    expect(state.agentConversations.find((item) => item.id === latestEmpty.id)).toMatchObject({
      createdAt: 3_000,
      updatedAt: 3_000,
    })
    expect(state.agentConversations.find((item) => item.id === olderEmpty.id)).toEqual(olderEmpty)
    expect(state.agentSidebarCollapsed).toBe(true)
    expect(state.agentEditingRoundId).toBeNull()
    now.mockRestore()
  })

  it('creates a new conversation when the latest conversation has messages', () => {
    const olderEmpty = agentConversation({ id: 'older-empty', createdAt: 1_000, updatedAt: 1_000 })
    const latestUsed = agentConversation({
      id: 'latest-used',
      activeRoundId: 'round-a',
      createdAt: 2_000,
      updatedAt: 2_000,
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'message-a',
        prompt: 'prompt',
        inputImageIds: [],
        outputTaskIds: [],
        status: 'done',
        error: null,
        createdAt: 2_000,
        finishedAt: 2_000,
      }],
      messages: [{ id: 'message-a', role: 'user', content: 'prompt', roundId: 'round-a', createdAt: 2_000 }],
    })
    const now = vi.spyOn(Date, 'now').mockReturnValue(3_000)
    useStore.setState({ agentConversations: [olderEmpty, latestUsed], activeAgentConversationId: latestUsed.id })

    const id = useStore.getState().createAgentConversation()

    const state = useStore.getState()
    expect(id).not.toBe(olderEmpty.id)
    expect(id).not.toBe(latestUsed.id)
    expect(state.agentConversations).toHaveLength(3)
    expect(state.agentConversations[state.agentConversations.length - 1]).toMatchObject({ id, createdAt: 3_000, updatedAt: 3_000, messages: [], rounds: [] })
    expect(state.activeAgentConversationId).toBe(id)
    now.mockRestore()
  })
})

describe('agent draft lifecycle', () => {
  const responsesProfile = createDefaultOpenAIProfile({ id: 'openai-responses', apiKey: 'openai-key', apiMode: 'responses' })
  const draftState = {
    prompt: `参考 ${getSelectedImageMentionLabel(0)} 生成`,
    inputImages: [imageA],
    maskDraft: {
      targetImageId: imageA.id,
      maskDataUrl: 'data:image/png;base64,mask',
      updatedAt: 1,
    },
    maskEditorImageId: imageA.id,
    agentEditingRoundId: null,
  }

  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      appMode: 'agent',
      agentConversations: [
        agentConversation({ id: 'conversation-a' }),
        agentConversation({ id: 'conversation-b' }),
      ],
      activeAgentConversationId: 'conversation-a',
      agentSidebarCollapsed: false,
      agentAssetPanelCollapsed: false,
      ...draftState,
    })
  })

  it('restores the followup draft when switching back to a branch', () => {
    const state = useStore.getState()
    state.setActiveAgentRoundId('conversation-a', 'round-a')
    state.setPrompt('参考 @第2轮图1')
    state.setInputImages([imageA])
    state.setActiveAgentRoundId('conversation-a', 'round-b')
    expect(useStore.getState()).toMatchObject({ prompt: '', inputImages: [] })
    state.setPrompt('追问 B')
    state.setActiveAgentRoundId('conversation-a', 'round-a')
    expect(useStore.getState()).toMatchObject({ prompt: '参考 @第2轮图1', inputImages: [imageA] })
  })

  it('discards the visible draft when editing a different message', () => {
    const state = useStore.getState()
    state.setAgentEditingRoundId('round-a')
    expect(useStore.getState()).toMatchObject({ prompt: '', inputImages: [], maskDraft: null, maskEditorImageId: null })
    state.setPrompt('编辑 A')
    state.setInputImages([imageA])
    state.setAgentEditingRoundId('round-b')
    expect(useStore.getState()).toMatchObject({ prompt: '', inputImages: [], agentInputDrafts: {} })
    state.setAgentEditingRoundId('round-a')
    expect(useStore.getState().prompt).toBe('')
  })

  it.each(['改过的消息', ''])('reopens the same edit after visiting the gallery, including cleared text (%s)', async (prompt) => {
    const state = useStore.getState()
    const round = { id: 'round-b', index: 1, userMessageId: 'user-b', prompt: '原文', inputImageIds: [], outputTaskIds: [],
      status: 'done' as const, error: null, createdAt: 1, finishedAt: 2 }
    useStore.setState({ agentConversations: [agentConversation({ rounds: [round], activeRoundId: round.id })] })
    await editAgentRoundMessage('conversation-a', round, round.prompt)
    expect(useStore.getState().prompt).toBe(round.prompt)
    state.setPrompt(prompt)
    if (prompt) state.setInputImages([imageB])
    state.setAppMode('gallery')
    state.setPrompt('画廊草稿')
    state.setAppMode('agent')
    await editAgentRoundMessage('conversation-a', round, round.prompt)
    expect(useStore.getState()).toMatchObject({ prompt, inputImages: prompt ? [imageB] : [], agentEditingRoundId: round.id })
    state.setAgentEditingRoundId(null)
    await editAgentRoundMessage('conversation-a', round, round.prompt)
    expect(useStore.getState()).toMatchObject({ prompt: round.prompt, inputImages: [] })
  })

  it('clears visible input but keeps the agent draft when returning to gallery mode', () => {
    useStore.getState().setAppMode('gallery')

    const state = useStore.getState()
    expect(state.appMode).toBe('gallery')
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.agentInputDrafts['conversation-a']).toMatchObject({
      prompt: draftState.prompt,
      inputImages: draftState.inputImages,
      maskDraft: draftState.maskDraft,
      maskEditorImageId: imageA.id,
    })
  })

  it('restores the agent draft when switching back from gallery mode', () => {
    useStore.getState().setAppMode('gallery')
    useStore.getState().setAppMode('agent')

    const state = useStore.getState()
    expect(state.appMode).toBe('agent')
    expect(state.prompt).toBe(draftState.prompt)
    expect(state.inputImages).toEqual(draftState.inputImages)
    expect(state.maskDraft).toEqual(draftState.maskDraft)
    expect(state.maskEditorImageId).toBe(imageA.id)
    expect(state.agentEditingRoundId).toBeNull()
  })

  it('keeps the gallery draft when switching into agent mode and back', () => {
    const galleryPrompt = `画廊 ${getSelectedImageMentionLabel(0)} 草稿`
    useStore.setState({
      appMode: 'gallery',
      prompt: galleryPrompt,
      inputImages: [imageB],
      maskDraft: null,
      maskEditorImageId: null,
      galleryInputDraft: null,
      agentInputDrafts: {
        'conversation-a': {
          prompt: draftState.prompt,
          inputImages: draftState.inputImages,
          maskDraft: draftState.maskDraft,
          maskEditorImageId: imageA.id,
        },
      },
    })

    useStore.getState().setAppMode('agent')

    let state = useStore.getState()
    expect(state.appMode).toBe('agent')
    expect(state.galleryInputDraft).toMatchObject({ prompt: galleryPrompt, inputImages: [imageB] })
    expect(state.prompt).toBe(draftState.prompt)

    useStore.getState().setAppMode('gallery')

    state = useStore.getState()
    expect(state.appMode).toBe('gallery')
    expect(state.prompt).toBe(galleryPrompt)
    expect(state.inputImages).toEqual([imageB])
  })

  it('persists the gallery draft while agent mode is active', () => {
    const galleryPrompt = 'gallery draft'
    useStore.setState({
      appMode: 'agent',
      galleryInputDraft: {
        prompt: galleryPrompt,
        inputImages: [imageB],
        maskDraft: null,
        maskEditorImageId: null,
      },
    })

    const persisted = getPersistedState(useStore.getState())

    expect(persisted.prompt).toBe(galleryPrompt)
    expect(persisted.inputImages).toEqual([{ id: imageB.id, dataUrl: '' }])
  })

  it('clears stale mentions in the visible input when switching conversations', () => {
    useStore.getState().setActiveAgentConversationId('conversation-b')

    const state = useStore.getState()
    expect(state.activeAgentConversationId).toBe('conversation-b')
    expect(state.prompt).toBe('')
    expect(state.inputImages).toEqual([])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.agentInputDrafts['conversation-a']?.prompt).toBe(draftState.prompt)
  })

  it('restores the previous conversation draft when switching back', () => {
    useStore.getState().setActiveAgentConversationId('conversation-b')
    useStore.getState().setActiveAgentConversationId('conversation-a')

    const state = useStore.getState()
    expect(state.activeAgentConversationId).toBe('conversation-a')
    expect(state.prompt).toBe(draftState.prompt)
    expect(state.inputImages).toEqual(draftState.inputImages)
    expect(state.maskDraft).toEqual(draftState.maskDraft)
    expect(state.maskEditorImageId).toBe(imageA.id)
    expect(state.agentEditingRoundId).toBeNull()
  })

  it('keeps the current draft when selecting the already active conversation', () => {
    useStore.getState().setActiveAgentConversationId('conversation-a')

    const state = useStore.getState()
    expect(state.prompt).toBe(draftState.prompt)
    expect(state.inputImages).toEqual(draftState.inputImages)
    expect(state.maskDraft).toEqual(draftState.maskDraft)
    expect(state.maskEditorImageId).toBe(imageA.id)
  })

  it('persists agent drafts separately from the gallery input draft', () => {
    const persisted = getPersistedState(useStore.getState())

    expect(persisted).not.toHaveProperty('prompt')
    expect(persisted.agentInputDrafts['conversation-a']).toMatchObject({
      prompt: draftState.prompt,
      inputImages: [{ id: imageA.id, dataUrl: '' }],
      maskDraft: draftState.maskDraft,
      maskEditorImageId: imageA.id,
    })
    expect(persisted.agentInputDrafts['conversation-a']?.updatedAt).toEqual(expect.any(Number))
  })

  it('removes stale agent drafts except the last active conversation', () => {
    const now = 10 * 24 * 60 * 60 * 1000
    const staleUpdatedAt = now - 3 * 24 * 60 * 60 * 1000 - 1
    const recentUpdatedAt = now - 3 * 24 * 60 * 60 * 1000
    const activeDraft = { prompt: 'active', inputImages: [], maskDraft: null, maskEditorImageId: null, updatedAt: staleUpdatedAt }
    const staleDraft = { prompt: 'stale', inputImages: [], maskDraft: null, maskEditorImageId: null, updatedAt: staleUpdatedAt }
    const recentDraft = { prompt: 'recent', inputImages: [], maskDraft: null, maskEditorImageId: null, updatedAt: recentUpdatedAt }

    const cleaned = cleanStaleAgentInputDrafts({
      'conversation-a': activeDraft,
      'conversation-b': staleDraft,
      'conversation-c': recentDraft,
    }, 'conversation-a', now)

    expect(cleaned).toEqual({
      'conversation-a': activeDraft,
      'conversation-c': recentDraft,
    })
  })

})

describe('privacy mode', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
  })

  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        taskCompletionNotification: true,
      }),
      prompt: 'secret prompt',
      inputImages: [imageA],
      agentInputDrafts: { 'conversation-a': { prompt: 'agent draft', inputImages: [], maskDraft: null, maskEditorImageId: null, updatedAt: 1 } },
      tasks: [task({ id: 'old-task', createdAt: 1 })],
      agentConversations: [agentConversation({ id: 'conversation-a', messages: [{ id: 'm', role: 'user', content: 'hi', roundId: 'r', createdAt: 1 }] })],
      activeAgentConversationId: 'conversation-a',
      searchQuery: 'secret',
      filterFavorite: true,
      showSettings: true,
      detailTaskId: 'old-task',
      detailTaskSource: { type: 'gallery' },
      detailTaskImageIndex: 2,
      confirmDialog: { title: '确认', message: '内容' },
      showToast: vi.fn(),
    })
  })

  afterEach(() => {
    useStore.setState({ privacyMode: null })
  })

  it('clears views and input on entry, keeps the previous input persisted, and restores it on exit', () => {
    const epoch = useStore.getState().privacyModeEpoch
    useStore.getState().togglePrivacyMode()

    const state = useStore.getState()
    expect(state.privacyMode).not.toBeNull()
    expect(state.privacyModeEpoch).toBe(epoch + 1)
    expect(state).toMatchObject({
      prompt: '',
      inputImages: [],
      agentInputDrafts: {},
      activeAgentConversationId: null,
      searchQuery: '',
      filterFavorite: false,
      showSettings: false,
      detailTaskId: null,
      detailTaskSource: null,
      detailTaskImageIndex: 0,
      confirmDialog: null,
    })
    const persisted = getPersistedState(state)
    expect(persisted.prompt).toBe('secret prompt')
    expect(persisted.agentInputDrafts['conversation-a']?.prompt).toBe('agent draft')

    useStore.getState().setPrompt('typed in privacy mode')
    useStore.getState().togglePrivacyMode()

    expect(useStore.getState().privacyMode).toBeNull()
    expect(useStore.getState().prompt).toBe('secret prompt')
    expect(useStore.getState().inputImages).toEqual([imageA])
    expect(useStore.getState().agentInputDrafts['conversation-a']?.prompt).toBe('agent draft')
  })

  it('drops notifications of tasks started before entry and keeps those of new tasks', async () => {
    const pending = deferred<never>()
    vi.mocked(callImageApi).mockReturnValueOnce(pending.promise)
    useStore.setState({ tasks: [], inputImages: [] })
    await submitTask()
    const oldTaskId = useStore.getState().tasks[0].id

    useStore.getState().togglePrivacyMode()
    pending.reject(new Error('接口报错'))
    await vi.waitFor(() => expect(useStore.getState().tasks.find((item) => item.id === oldTaskId)?.status).toBe('error'))
    expect(showBrowserNotification).not.toHaveBeenCalled()
    expect(useStore.getState().detailTaskId).toBeNull()

    vi.mocked(callImageApi).mockRejectedValueOnce(new Error('接口报错'))
    useStore.getState().setPrompt('new prompt')
    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))
    expect(showBrowserNotification).toHaveBeenCalledOnce()
    expect(useStore.getState().detailTaskId).toBe(useStore.getState().tasks[0].id)
  })
})

describe('lightbox reference context', () => {
  afterEach(() => useStore.getState().setLightboxImageId(null))

  it('keeps markup and comments per task for the same image, and plain previews inherit no markup', () => {
    const open = useStore.getState().setLightboxImageId
    open('original', ['original'], 'comment A', { original: 'markup-a' })
    expect(useStore.getState().lightboxMarkupIds).toEqual({ original: 'markup-a' })
    open('original', ['original'], 'comment B', { original: 'markup-b' })
    expect(useStore.getState().lightboxMarkupIds).toEqual({ original: 'markup-b' })
    expect(useStore.getState().lightboxCommentPrompt).toBe('comment B')
    open('original')
    expect(useStore.getState().lightboxMarkupIds).toEqual({})
    expect(useStore.getState().lightboxCommentPrompt).toBeNull()
  })

  it('clears markup context when the lightbox closes', () => {
    useStore.getState().setLightboxImageId('original', ['original'], null, { original: 'markup' })
    useStore.getState().setLightboxImageId(null)
    expect(useStore.getState().lightboxMarkupIds).toEqual({})
  })
})

it.each(['off', 'native', 'hybrid'] as const)('Agent 在 %s 模式遇到纯图像配置时提示选择文本模型', (agentApiConfigMode) => {
  for (const selectedModel of ['gemini-example-image', 'gpt-image-2']) {
    const profile = createDefaultOpenAIProfile({ id: 'mixed', provider: 'new-api', apiMode: 'responses', baseUrl: 'https://example.test',
      apiKey: 'example', model: 'gemini-example-image, gpt-image-2', selectedModel })
    useStore.setState({ settings: normalizeSettings({ profiles: [profile], agentApiConfigMode }), appMode: 'gallery',
      confirmDialog: null, setConfirmDialog: useStore.getInitialState().setConfirmDialog })
    useStore.getState().setAppMode('agent')
    expect(useStore.getState().appMode).toBe('gallery')
    expect(useStore.getState().confirmDialog?.message).toContain('请选择文本模型')
  }
})

describe('getAgentProfileValidationError', () => {
  it('允许混合模式使用同一 Google 或 New API 配置中的 Gemini 文本与图像模型', () => {
    const google = createDefaultOpenAIProfile({
      id: 'google-both',
      provider: 'google',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: 'AIza-key',
      model: 'gemini-4-hydrogen, gemini-nano-banana-3',
      selectedModel: 'gemini-4-hydrogen',
    })
    const googleSettings = normalizeSettings({
      profiles: [google],
      activeProfileId: google.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: google.id,
      agentImageProfileId: google.id,
    })
    expect(getAgentProfileValidationError(googleSettings)).toBeNull()

    const newApi = createDefaultOpenAIProfile({
      id: 'newapi-both',
      provider: 'new-api',
      baseUrl: 'https://example.test',
      apiKey: 'sk-key',
      apiMode: 'images',
      model: 'gemini-4-hydrogen, gemini-nano-banana-3',
      selectedModel: 'gemini-nano-banana-3',
    })
    const newApiSettings = normalizeSettings({
      profiles: [newApi],
      activeProfileId: newApi.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: newApi.id,
      agentImageProfileId: newApi.id,
    })
    expect(getAgentProfileValidationError(newApiSettings)).toBeNull()
  })

  it('原生模式拒绝 Gemini 文本模型，并拦截过旧文本或图像模型', () => {
    const geminiResponses = createDefaultOpenAIProfile({
      id: 'gemini-resp',
      provider: 'new-api',
      apiMode: 'responses',
      baseUrl: 'https://example.test',
      apiKey: 'sk-key',
      model: 'gemini-4-hydrogen',
    })
    const nativeSettings = normalizeSettings({
      profiles: [geminiResponses],
      activeProfileId: geminiResponses.id,
      agentApiConfigMode: 'native',
      agentTextProfileId: geminiResponses.id,
    })
    expect(nativeSettings.agentTextProfileId).toBeNull()
    expect(getAgentProfileValidationError(nativeSettings)?.message).toContain('原生 Agent 模式需要使用支持 Responses API')
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [geminiResponses],
      activeProfileId: geminiResponses.id,
      agentApiConfigMode: 'off',
    }))?.message).toContain('原生 Agent 模式仅支持 Responses API 文本模型')

    const legacyText = createDefaultOpenAIProfile({
      id: 'legacy-text',
      apiMode: 'responses',
      apiKey: 'sk-key',
      model: 'gpt-4o',
    })
    const legacyImage = createDefaultOpenAIProfile({
      id: 'legacy-image',
      provider: 'bytedance',
      apiKey: 'ark-key',
      model: 'doubao-seedream-4-0',
    })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [legacyText],
      activeProfileId: legacyText.id,
      agentApiConfigMode: 'native',
      agentTextProfileId: legacyText.id,
    }))?.message).toContain('不支持过旧的文本模型')
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'text', apiMode: 'responses', apiKey: 'sk-key' }), legacyImage],
      activeProfileId: 'text',
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: 'text',
      agentImageProfileId: legacyImage.id,
    }))?.message).toContain('仅支持 Seedream 5.5 及以上模型')

    const customWithSize = { id: 'custom-sized', name: 'Sized', imageSize: { mode: 'pixels' as const }, submit: { path: 'generate' } }
    const customLegacyImage = createDefaultOpenAIProfile({ id: 'custom-img', provider: 'custom-sized', apiKey: 'sk-key', model: 'gpt-image-1' })
    expect(getAgentProfileValidationError(normalizeSettings({
      customProviders: [customWithSize],
      profiles: [createDefaultOpenAIProfile({ id: 'text', apiMode: 'responses', apiKey: 'sk-key' }), customLegacyImage],
      activeProfileId: 'text',
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: 'text',
      agentImageProfileId: customLegacyImage.id,
    }))).toBeNull()

    const openaiProxyGemini = createDefaultOpenAIProfile({ id: 'proxy-gem', provider: 'openai', apiMode: 'responses', apiKey: 'sk-key', model: 'gemini-3.1-pro-preview' })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'text', apiMode: 'responses', apiKey: 'sk-key' }), openaiProxyGemini],
      activeProfileId: 'text',
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: 'text',
      agentImageProfileId: openaiProxyGemini.id,
    }))).toBeNull()

    const openaiImagesGemini = createDefaultOpenAIProfile({ id: 'img-gem', provider: 'openai', apiMode: 'images', apiKey: 'sk-key', model: 'gemini-3.1-pro-preview' })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [createDefaultOpenAIProfile({ id: 'text', apiMode: 'responses', apiKey: 'sk-key' }), openaiImagesGemini],
      activeProfileId: 'text',
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: 'text',
      agentImageProfileId: openaiImagesGemini.id,
    }))?.message).toContain('不支持直接生成图像')

    // 混合模式下 textProfile 残留未使用的旧 imageGenerationModel 不应误拦
    const textWithLegacyImgGen = createDefaultOpenAIProfile({
      id: 'text-legacy-img',
      apiMode: 'responses',
      apiKey: 'sk-key',
      model: 'gpt-6.2-sol',
      imageGenerationModel: 'gpt-image-1',
    })
    const nb3 = createDefaultOpenAIProfile({ id: 'nb3', provider: 'google', apiKey: 'AIza-key', model: 'gemini-nano-banana-3' })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [textWithLegacyImgGen, nb3],
      activeProfileId: textWithLegacyImgGen.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: textWithLegacyImgGen.id,
      agentImageProfileId: nb3.id,
    }))).toBeNull()

    // 混合模式下图像配置指向 Google 文本模型时返回带配置名的操作引导
    const googleTextOnly = createDefaultOpenAIProfile({ id: 'g-text', name: 'Google 文本', provider: 'google', apiKey: 'AIza-key', model: 'gemini-4-hydrogen' })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [textWithLegacyImgGen, googleTextOnly],
      activeProfileId: textWithLegacyImgGen.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: textWithLegacyImgGen.id,
      agentImageProfileId: googleTextOnly.id,
    }))?.message).toContain('「Google 文本」当前使用文本模型，无法用于生成图像')

    // 混合模式下 new-api Responses 图像配置不含独立图像模型时，回退选中同配置内可用的 Responses 模型
    const newApiFallbackImage = createDefaultOpenAIProfile({
      id: 'newapi-fallback-img',
      provider: 'new-api',
      apiMode: 'responses',
      apiKey: 'sk-key',
      model: 'gemini-3-pro, gpt-6.2-sol',
    })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [googleTextOnly, newApiFallbackImage],
      activeProfileId: newApiFallbackImage.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: googleTextOnly.id,
      agentImageProfileId: newApiFallbackImage.id,
    }))).toBeNull()

    // off 模式下不支持原生 Agent 的图像配置应提示切换 Responses API 或混合模式
    const imagesOnly = createDefaultOpenAIProfile({ id: 'img-only', provider: 'openai', apiMode: 'images', apiKey: 'sk-key', model: 'gpt-image-2.6-sunburst' })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [imagesOnly],
      activeProfileId: imagesOnly.id,
      agentApiConfigMode: 'off',
    }))?.message).toContain('原生 Agent 模式需要使用支持 Responses API 的文本模型配置')

    // Responses 配置选中过旧图像模型时优先报模型不受支持，而非仅提示切换到文本模型
    const respLegacyImage = createDefaultOpenAIProfile({ id: 'resp-old-img', apiMode: 'responses', apiKey: 'sk-key', model: 'gpt-image-1' })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [respLegacyImage],
      activeProfileId: respLegacyImage.id,
      agentApiConfigMode: 'native',
      agentTextProfileId: respLegacyImage.id,
    }))?.message).toContain('仅支持 GPT Image 2 及以上图像模型')

    // 混合模式下 Google 图像配置使用过旧 Gemini 文本模型时，直接报版本不受支持
    const googleLegacyText = createDefaultOpenAIProfile({ id: 'g-old', provider: 'google', apiKey: 'AIza-key', model: 'gemini-2.5-pro' })
    expect(getAgentProfileValidationError(normalizeSettings({
      profiles: [textWithLegacyImgGen, googleLegacyText],
      activeProfileId: textWithLegacyImgGen.id,
      agentApiConfigMode: 'hybrid',
      agentTextProfileId: textWithLegacyImgGen.id,
      agentImageProfileId: googleLegacyText.id,
    }))?.message).toContain('仅支持 Gemini 3 及以上文本模型')

    // 混合模式下 new-api Images 配置仅含非 Gemini 文本模型时，文本侧校验给出明确提示
    const newApiImagesGpt = createDefaultOpenAIProfile({
      id: 'newapi-img-gpt',
      provider: 'new-api',
      apiMode: 'images',
      baseUrl: 'https://example.test',
      apiKey: 'sk-key',
      model: 'gpt-6.2-sol',
    })
    const hybridWithNewApiImages = normalizeSettings({
      profiles: [newApiImagesGpt, nb3],
      activeProfileId: nb3.id,
      agentApiConfigMode: 'hybrid',
      agentImageProfileId: nb3.id,
    })
    expect(getAgentProfileValidationError(hybridWithNewApiImages, newApiImagesGpt, nb3)?.message).toContain('仅支持 Gemini 文本模型')

    // 显式传入覆写的 textProfile 时直接校验其自身 apiMode，不误读 settings.profiles 中同 id 的旧 apiMode
    const savedResp = createDefaultOpenAIProfile({ id: 'same-id', apiMode: 'responses', apiKey: 'sk-key', model: 'gpt-6.2-sol' })
    const savedRespSettings = normalizeSettings({ profiles: [savedResp], activeProfileId: savedResp.id, agentApiConfigMode: 'native' })
    expect(getAgentProfileValidationError(savedRespSettings, { ...savedResp, apiMode: 'images' })?.message)
      .toContain('原生 Agent 模式需要使用支持 Responses API 的文本模型配置')
  })
})

it.each([
  ['openai', 'images', 'gpt-image-2.6-sunburst'],
  ['google', 'images', 'gemini-nano-banana-3'],
  ['fal', 'images', 'openai/gpt-image-2.6/sunburst'],
  ['xai', 'images', 'grok-imagine-image-2.0'],
  ['bytedance', 'images', 'doubao-seedream-5-5-260825'],
  ['new-api', 'responses', 'gemini-3-pro'],
] as const)('off 模式下 %s (%s / %s) 切入 Agent 时引导切换混合模式并直达 Agent 配置页', (provider, apiMode, model) => {
  const profile = createDefaultOpenAIProfile({
    id: `p-${provider}`,
    provider,
    apiMode,
    apiKey: 'test-key',
    model,
  })
  const setShowSettings = vi.fn()
  useStore.setState({
    settings: normalizeSettings({ profiles: [profile], activeProfileId: profile.id, agentApiConfigMode: 'off' }),
    appMode: 'gallery',
    confirmDialog: null,
    setConfirmDialog: useStore.getInitialState().setConfirmDialog,
    setShowSettings,
  })
  useStore.getState().setAppMode('agent')
  const dialog = useStore.getState().confirmDialog
  expect(useStore.getState().appMode).toBe('gallery')
  expect(dialog?.title).toBe('当前配置不支持原生 Agent 模式')
  expect(dialog?.message).toContain('设置 → Agent 配置')
  expect(dialog?.message).toContain('混合')
  expect(dialog?.message).toContain('文本模型配置驱动当前图像模型')
  expect(dialog?.confirmText).toBe('前往 Agent 配置')
  dialog?.action?.()
  expect(setShowSettings).toHaveBeenCalledWith(true, 'agent')
})

it('off 模式下多模型配置与 Google 文本配置切入 Agent 时按实际选中模型给出准确弹窗与引导', () => {
  const setShowSettings = vi.fn()

  // new-api 多模型配置选中 gemini-3-pro：弹出不支持原生 Agent 引导并直达 agent 页签
  const newApiMulti = createDefaultOpenAIProfile({
    id: 'newapi-multi',
    provider: 'new-api',
    apiMode: 'responses',
    apiKey: 'sk-key',
    model: 'gpt-6.2-sol, gemini-3-pro',
    selectedModel: 'gemini-3-pro',
  })
  useStore.setState({
    settings: normalizeSettings({ profiles: [newApiMulti], activeProfileId: newApiMulti.id, agentApiConfigMode: 'off' }),
    appMode: 'gallery',
    confirmDialog: null,
    setConfirmDialog: useStore.getInitialState().setConfirmDialog,
    setShowSettings,
  })
  useStore.getState().setAppMode('agent')
  expect(useStore.getState().confirmDialog?.title).toBe('当前配置不支持原生 Agent 模式')
  expect(useStore.getState().confirmDialog?.message).toContain('切换为支持 Responses API 的文本模型')
  useStore.getState().confirmDialog?.action?.()
  expect(setShowSettings).toHaveBeenLastCalledWith(true, 'agent')

  // new-api 多模型配置选中 gpt-6.2-sol 但缺 apiKey：应按配置不完整提示并跳 api 页签
  const newApiNoKey = createDefaultOpenAIProfile({
    id: 'newapi-nokey',
    provider: 'new-api',
    apiMode: 'responses',
    apiKey: '',
    model: 'gemini-3-pro, gpt-6.2-sol',
    selectedModel: 'gpt-6.2-sol',
  })
  useStore.setState({
    settings: normalizeSettings({ profiles: [newApiNoKey], activeProfileId: newApiNoKey.id, agentApiConfigMode: 'off' }),
    confirmDialog: null,
  })
  useStore.getState().setAppMode('agent')
  expect(useStore.getState().confirmDialog?.title).toBe('Agent API 配置不完整')
  expect(useStore.getState().confirmDialog?.message).toContain('缺少 API Key')

  // Google 文本配置不应建议“在当前配置中切换 Responses API 文本模型”
  const googleText = createDefaultOpenAIProfile({
    id: 'google-text',
    provider: 'google',
    apiKey: 'AIza-key',
    model: 'gemini-3-pro',
  })
  useStore.setState({
    settings: normalizeSettings({ profiles: [googleText], activeProfileId: googleText.id, agentApiConfigMode: 'off' }),
    confirmDialog: null,
  })
  useStore.getState().setAppMode('agent')
  expect(useStore.getState().confirmDialog?.title).toBe('当前配置不支持原生 Agent 模式')
  expect(useStore.getState().confirmDialog?.message).toContain('所属的服务商不支持原生 Agent 模式')
  expect(useStore.getState().confirmDialog?.message).not.toContain('切换为支持 Responses API 的文本模型')
})

it('localizes the stock name in Agent setup guidance without changing the profile', () => {
  const previous = useStore.getState()
  try {
    useStore.setState({
      settings: normalizeSettings(DEFAULT_SETTINGS), appMode: 'gallery', confirmDialog: null,
      setConfirmDialog: useStore.getInitialState().setConfirmDialog,
    })
    setLanguage('en')
    useStore.getState().setAppMode('agent')
    expect(useStore.getState().confirmDialog?.message).toContain('**Default** uses the Images API')
    setLanguage('zh-CN')
    useStore.getState().setAppMode('agent')
    expect(useStore.getState().confirmDialog?.message).toContain('当前配置「默认」')
    expect(useStore.getState().settings.profiles[0].name).toBe('默认')
  } finally {
    setLanguage('zh-CN')
    useStore.setState(previous, true)
  }
})

it('localizes the stock profile name in the dialog while validation keeps the saved name', () => {
  const previous = useStore.getState()
  const profile = createDefaultOpenAIProfile({ provider: 'new-api', apiMode: 'responses', apiKey: 'example', model: 'gpt-image-2' })
  const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, agentApiConfigMode: 'off' })
  try {
    setLanguage('en')
    useStore.setState({ settings, appMode: 'gallery', confirmDialog: null, setConfirmDialog: useStore.getInitialState().setConfirmDialog })
    useStore.getState().setAppMode('agent')
    expect(useStore.getState().confirmDialog?.message).toContain('“Default” uses an image model')
    const validationError = getAgentProfileValidationError(settings)!
    expect(validationError.message).toContain('「默认」当前使用图像模型')
    expect(translateAgentProfileValidationError(validationError)).toContain('“Default” uses an image model')
  } finally {
    setLanguage('zh-CN')
    useStore.setState(previous, true)
  }
})

it.each([
  ['off', 'images', 'This configuration does not support native Agent mode', '**我的配置** uses the Images API', 'Agent settings', 'agent'],
  ['off', 'responses', 'Agent API configuration is incomplete', 'API key is required', 'Open settings', 'api'],
  ['native', 'images', 'Agent API configuration is incomplete', 'Native Agent mode requires a text model configuration', 'Open settings', 'agent'],
] as const)('opens localized Agent setup guidance for %s with %s', (mode, apiMode, title, reason, confirmText, tab) => {
  const previous = useStore.getState()
  const openSettings = vi.fn()
  const profile = createDefaultOpenAIProfile({
    name: '我的配置', apiMode, apiKey: '', model: apiMode === 'images' ? 'gpt-image-2.6-sunburst' : DEFAULT_RESPONSES_MODEL,
  })
  try {
    setLanguage('en')
    useStore.setState({
      settings: normalizeSettings({ profiles: [profile], activeProfileId: profile.id, agentApiConfigMode: mode }),
      appMode: 'gallery', confirmDialog: null, setConfirmDialog: useStore.getInitialState().setConfirmDialog, setShowSettings: openSettings,
    })
    useStore.getState().setAppMode('agent')
    const dialog = useStore.getState().confirmDialog!
    expect(dialog).toMatchObject({ title, message: expect.stringContaining(reason), confirmText, cancelText: 'Cancel' })
    expect(dialog.message.replace(profile.name, '')).not.toMatch(/\p{Script=Han}/u)
    expect(dialog.message).toContain('Settings → Agent configuration')
    expect(useStore.getState().appMode).toBe('gallery')
    dialog.action?.()
    expect(openSettings).toHaveBeenCalledWith(true, tab)
  } finally {
    setLanguage('zh-CN')
    useStore.setState(previous, true)
  }
})
