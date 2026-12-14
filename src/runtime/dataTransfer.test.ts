import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import type { AgentConversation, TaskRecord } from '../types'
import { createDefaultFalProfile, createDefaultOpenAIProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { getSelectedImageMentionLabel } from '../lib/promptImageMentions'
import { hasActiveDataOperations, hasInterruptibleOperations, runExclusiveDataOperation, trackDataTransfer } from '../lib/dataOperations'
import { cancelDataProgress, useDataProgress, useSettingsDataTransfer } from '../lib/dataProgress'
import * as exportImages from '../lib/exportImages'
import { getLanguage, getLanguageMode, setLanguage } from '../lib/i18n'
import { agentDraftKey } from '../lib/inputDraftState'
import { normalizePersistedState } from '../lib/persistedState'
import { setPresetConfig } from '../lib/presetConfig'
import * as save from '../lib/saveFile'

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

import { clearAgentConversations, clearImages, clearTasks, commitTaskDeletion, deleteImage as deleteDbImage, getAllAgentConversations, getAllImageIds, getAllTasks, getImage, getStoredImageThumbnail, putAgentConversation, putImage, putImageThumbnail, putTask as putDbTask, updateAgentConversations } from '../lib/db'
import { getFalQueuedImageResult } from '../providers/fal'
import { clearData, deleteAgentConversation, deleteAgentRound, editAgentRoundMessage, exportData, getPersistedState, getTaskApiProfile, importData, initStore, setPresetImportedSettings, useStore } from '../store'
import { agentConversation, deferred, imageA, imageB, importFile, resetStoreTestState, task } from '../test/storeTestHarness'

it('emits localized stage labels throughout a multipart export', async () => {
  await resetStoreTestState({ showToast: vi.fn() })
  const sizes = vi.spyOn(exportImages, 'getExportImageSizes').mockResolvedValue([
    { id: 'image-a', bytes: 200_000_000 },
    { id: 'image-b', bytes: 200_000_000 },
  ])
  const read = vi.spyOn(exportImages, 'readExportImages').mockImplementation(async (ids, onProgress) => {
    onProgress?.(ids.length)
    return { images: [], thumbnailsByImageId: new Map() }
  })
  const saveFile = vi.spyOn(save, 'saveFile').mockImplementation(async (_data, path, opts) => {
    opts?.onProgress?.(500, 500)
    return path
  })
  const stages: string[] = []
  const unsubscribe = useDataProgress.subscribe(({ progress }, previous) => {
    if (typeof progress?.stage === 'function' && progress.stage !== previous.progress?.stage) stages.push(progress.stage())
  })
  try {
    setLanguage('en')
    await exportData({ exportConfig: false, exportTasks: true })
    expect(stages).toEqual([
      'Reading images (part 1 / 2)', 'Packaging (part 1 / 2)', 'Saving files (part 1 / 2)',
      'Reading images (part 2 / 2)', 'Packaging (part 2 / 2)', 'Saving files (part 2 / 2)',
    ])
    expect(saveFile).toHaveBeenCalledTimes(2)
  } finally {
    unsubscribe()
    sizes.mockRestore()
    read.mockRestore()
    saveFile.mockRestore()
    setLanguage('zh-CN')
  }
})

it('exports only existing images referenced by persisted tasks or agent conversations', async () => {
  await resetStoreTestState({ showToast: vi.fn() })
  await putImage({ id: 'task-out', dataUrl: 'data:image/png;base64,AA==' })
  await putImage({ id: 'task-in', dataUrl: 'data:image/png;base64,AA==' })
  await putImage({ id: 'conv-in', dataUrl: 'data:image/png;base64,AA==' })
  await putImage({ id: 'orphan', dataUrl: 'data:image/png;base64,AA==' })
  await putImage({ id: 'draft-only', dataUrl: 'data:image/png;base64,AA==' })
  await putDbTask(task({
    id: 'exported-task',
    outputImages: ['task-out', 'missing-in-db'],
    inputImageIds: ['task-in'],
  }))
  useStore.setState({
    inputImages: [{ id: 'draft-only', dataUrl: 'data:image/png;base64,AA==' }],
    agentConversations: [agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        userMessageId: 'msg-a',
        prompt: 'p',
        inputImageIds: ['conv-in'],
        outputTaskIds: [],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
    })],
  })

  const sizes = vi.spyOn(exportImages, 'getExportImageSizes').mockImplementation(async (ids) => ids.map((id) => ({ id, bytes: 100 })))
  const read = vi.spyOn(exportImages, 'readExportImages').mockResolvedValue({ images: [], thumbnailsByImageId: new Map() })
  const saveFile = vi.spyOn(save, 'saveFile').mockResolvedValue('backup.zip')
  try {
    await exportData({ exportConfig: false, exportTasks: true })
    expect(sizes).toHaveBeenCalledTimes(1)
    expect([...sizes.mock.calls[0][0]].sort()).toEqual(['conv-in', 'task-in', 'task-out'])
    expect(read).toHaveBeenCalledTimes(1)
    expect([...read.mock.calls[0][0]].sort()).toEqual(['conv-in', 'task-in', 'task-out'])
  } finally {
    sizes.mockRestore()
    read.mockRestore()
    saveFile.mockRestore()
  }
})

describe('data operation locking', () => {
  it('detects running and recoverable work before import or export', () => {
    expect(hasActiveDataOperations([task({ status: 'running' })], [])).toBe(true)
    const reconnecting = task({ status: 'error', apiProvider: 'fal', falRequestId: 'example-id', falEndpoint: 'example/queue', falRecoverable: true })
    expect(hasActiveDataOperations([reconnecting], [])).toBe(true)
    expect(hasActiveDataOperations([{ ...reconnecting, status: 'done' }], [])).toBe(false)
    expect(hasActiveDataOperations([{ ...reconnecting, falEndpoint: undefined }], [])).toBe(false)
    expect(hasActiveDataOperations([], [agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        userMessageId: 'message-a',
        prompt: 'prompt',
        inputImageIds: [],
        outputTaskIds: [],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
    })])).toBe(true)
    expect(hasActiveDataOperations([task()], [])).toBe(false)
    expect(hasActiveDataOperations([task()], [], { total: 2, started: 1, finished: 0 })).toBe(true)
  })

  it('guards exclusive data operations and always resets transfer mode', async () => {
    const gate = deferred<void>()
    let busyCount = 0
    const first = runExclusiveDataOperation('export', async () => {
      expect(useSettingsDataTransfer.getState().mode).toBe('export')
      expect(hasInterruptibleOperations([], [], null)).toBe(true)
      await gate.promise
      return 'done'
    }, () => 'busy')

    const second = await runExclusiveDataOperation('import', async () => 'unexpected', () => {
      busyCount++
      return 'busy'
    })
    expect(second).toBe('busy')
    expect(busyCount).toBe(1)

    gate.resolve()
    expect(await first).toBe('done')
    expect(useSettingsDataTransfer.getState().mode).toBeNull()
    expect(hasInterruptibleOperations([], [], null)).toBe(false)
  })

  it('closing the client only warns about work that cannot resume after restart', async () => {
    expect(hasInterruptibleOperations([task({ status: 'running' })], [], null)).toBe(true)
    expect(hasInterruptibleOperations([task({ status: 'running', apiProvider: 'fal', falRequestId: 'req', falEndpoint: 'fal-ai/x' })], [], null)).toBe(false)
    expect(hasInterruptibleOperations([task({ status: 'running', apiProvider: 'fal', falRequestId: 'req' })], [], null)).toBe(true)
    expect(hasInterruptibleOperations([task({ status: 'running', customTaskId: 'job' })], [], null)).toBe(true)
    expect(hasInterruptibleOperations([task({ status: 'running', apiProvider: 'custom-example', customTaskId: 'job' })], [], null)).toBe(false)
    expect(hasInterruptibleOperations([task({ falRecoverable: true, apiProvider: 'fal', falRequestId: 'req', falEndpoint: 'fal-ai/x' })], [], null)).toBe(false)
    expect(hasInterruptibleOperations([task()], [agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        userMessageId: 'message-a',
        prompt: 'prompt',
        inputImageIds: [],
        outputTaskIds: [],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
    })], null)).toBe(true)

    let release = () => {}
    const transfer = trackDataTransfer(() => new Promise<void>((resolve) => { release = resolve }))
    expect(hasInterruptibleOperations([], [], null)).toBe(true)
    release()
    await transfer
    expect(hasInterruptibleOperations([], [], null)).toBe(false)

    // 批量中尚未开始的提示词只在内存中，即使已开始的任务都可恢复也要提示
    const recoverable = [task({ status: 'running', apiProvider: 'custom-example', customTaskId: 'job' })]
    expect(hasInterruptibleOperations(recoverable, [], { total: 3, started: 1, finished: 0 })).toBe(true)
    expect(hasInterruptibleOperations(recoverable, [], { total: 3, started: 3, finished: 2 })).toBe(false)
    expect(hasInterruptibleOperations(recoverable, [], null)).toBe(false)
  })
})

describe('agent conversation persistence', () => {
  beforeEach(async () => {
    await resetStoreTestState()
  })

  it('omits agent conversations from localStorage state', () => {
    const conversation = agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一张图',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        responseOutput: [
          { type: 'message', content: [{ type: 'output_text', text: '已生成图片。' }] },
          { type: 'image_generation_call', id: 'image-call-a', result: 'large-base64-a' },
          { type: 'image_generation_call', id: 'image-call-b', result: { b64_json: 'large-base64-b', base64: 'large-base64-c', image: 'large-base64-d', data: 'large-base64-e' } },
        ],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一张图', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '已生成图片。', roundId: 'round-a', outputTaskIds: ['task-a'], createdAt: 2 },
      ],
    })
    useStore.setState({ agentConversations: [conversation] })

    const persisted = getPersistedState(useStore.getState())
    const serializedPersisted = JSON.stringify(persisted)

    expect('agentConversations' in persisted).toBe(false)
    expect(serializedPersisted).not.toContain('image_generation_call')
    expect(serializedPersisted).not.toContain('large-base64')
    expect(JSON.stringify(useStore.getState().agentConversations)).toContain('large-base64-a')
  })

  it('loads agent conversations from IndexedDB and migrates legacy localStorage conversations', async () => {
    const storedConversation = agentConversation({ id: 'stored-conversation', createdAt: 1, updatedAt: 1 })
    const legacyConversation = agentConversation({ id: 'legacy-conversation', createdAt: 2, updatedAt: 2 })
    useStore.setState({ agentConversations: [legacyConversation], activeAgentConversationId: legacyConversation.id })
    await new Promise((resolve) => setTimeout(resolve, 0))
    await putAgentConversation(storedConversation)

    await initStore()

    const state = useStore.getState()
    const stored = await getAllAgentConversations()
    expect(state.agentConversations.map((conversation) => conversation.id)).toEqual(['stored-conversation', 'legacy-conversation'])
    expect(state.activeAgentConversationId).toBe('legacy-conversation')
    expect(stored.map((conversation) => conversation.id)).toEqual(['stored-conversation', 'legacy-conversation'])
  })

  it('启动时写回旧自定义服务商的异步任务并继续轮询', async () => {
    const provider = { id: 'new-api', name: '旧服务商', submit: { taskIdPath: 'id' },
      poll: { path: 'jobs/{task_id}', statusPath: 'status', successValues: ['done'], failureValues: ['failed'] } }
    const profile = { id: 'legacy', provider: 'new-api', model: 'example', apiKey: 'example', baseUrl: 'https://example.test/v1' }
    const restored = normalizePersistedState({ settings: { customProviders: [provider], profiles: [profile] } }, useStore.getState(), 100)!.state
    useStore.setState(restored)
    await putDbTask(task({ id: 'legacy-job', apiProvider: 'new-api', apiProfileId: profile.id, apiModel: profile.model, status: 'running', customTaskId: '123' }))
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'failed' }))
    try {
      await initStore()
      expect(await getAllTasks()).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'legacy-job', apiProvider: 'custom-new-api', asyncJob: expect.objectContaining({ jobId: '123' }) }),
      ]))
      expect(useStore.getState().pendingTaskProviderMigration).toBeUndefined()
      await vi.waitFor(() => expect(fetch.mock.calls.some(([url]) => String(url).endsWith('/jobs/123'))).toBe(true))
    } finally {
      fetch.mockRestore()
    }
  })

  it.each([false, true])('首次部署迁移任务和 Agent 回合的配置引用，历史写回中断 %s', async (interrupted) => {
    await clearTasks()
    const local = createDefaultOpenAIProfile({ apiKey: 'saved', baseUrl: 'https://local.example.test/v1', apiMode: 'responses', model: 'text-example' })
    const deployment = { profiles: [{ ...local, baseUrl: 'https://preset.example.test/v1', apiKey: '', isDefault: true }], customProviders: [] }
    const original = task({ id: 'old-task', apiProfileId: local.id, apiProvider: local.provider })
    const conversation = agentConversation({ rounds: [{
      id: 'round', index: 1, userMessageId: 'message', prompt: '示例', inputImageIds: [], outputTaskIds: [original.id],
      textProfile: { id: local.id, model: local.model }, status: 'done', error: null, createdAt: 1, finishedAt: 2,
    }] })
    await putDbTask(original)
    if (interrupted) await putDbTask({ ...original, id: 'retried-task' })
    await putAgentConversation(conversation)
    useStore.setState({ settings: normalizeSettings({ profiles: [local, { ...local, id: 'other-profile' }] }), previousPresetConfig: null, agentConversations: [] })
    const write = vi.mocked(commitTaskDeletion)
    write.mockClear()
    if (interrupted) write.mockRejectedValueOnce(new Error('写入中断'))
    try {
      await initStore(async () => {
        setPresetConfig(deployment)
        await setPresetImportedSettings(deployment)
      })
      const state = useStore.getState()
      const moved = state.tasks[0].apiProfileId!
      expect(moved).not.toBe(local.id)
      expect(getTaskApiProfile(state.settings, state.tasks[0])).toMatchObject({ id: moved, apiKey: 'saved', baseUrl: local.baseUrl })
      expect(state.agentConversations[0].rounds[0].textProfile).toEqual({ id: moved, model: local.model })
      expect(write).toHaveBeenCalledTimes(1)
      if (interrupted) {
        expect((await getAllTasks())[0].apiProfileId).toBe(local.id)
        const persisted = getPersistedState(state)
        const retried = JSON.stringify(['retried-task'])
        expect(persisted.pendingProfileReferences?.[retried]).toEqual({ from: local.id, to: moved })
        useStore.setState(normalizePersistedState(persisted, state)!.state)
        await putDbTask({ ...original, id: 'retried-task', apiProfileId: 'other-profile' })
        await putDbTask(task({ id: 'new-task', apiProfileId: local.id }))
        const save = vi.spyOn(await import('../lib/db'), 'putTask').mockRejectedValueOnce(new Error('写入中断'))
        try {
          await initStore()
          expect(useStore.getState().pendingProfileReferences?.[JSON.stringify([original.id])]).toEqual({ from: local.id, to: moved })
          expect(useStore.getState().pendingProfileReferences?.[retried]).toBeUndefined()
        } finally {
          save.mockRestore()
        }
        await initStore()
        expect(useStore.getState().tasks.find((item) => item.id === 'new-task')?.apiProfileId).toBe(local.id)
        expect(useStore.getState().tasks.find((item) => item.id === 'retried-task')?.apiProfileId).toBe('other-profile')
        expect((await getAllTasks()).find((item) => item.id === 'retried-task')?.apiProfileId).toBe('other-profile')
      }
      expect((await getAllTasks()).find((item) => item.id === original.id)?.apiProfileId).toBe(moved)
      expect((await getAllAgentConversations())[0].rounds[0].textProfile?.id).toBe(moved)
      expect(useStore.getState().pendingProfileReferences).toBeUndefined()
      await setPresetImportedSettings(deployment)
      expect(write).toHaveBeenCalledTimes(1)
    } finally {
      setPresetConfig(null)
    }
  })

  it('异步任务等部署预置就绪后才用迁移后的配置恢复', async () => {
    await clearTasks()
    const local = createDefaultFalProfile({ id: 'default-openai', apiKey: 'saved', baseUrl: 'https://local.example.test' })
    const preset = { profiles: [createDefaultOpenAIProfile({ isDefault: true })], customProviders: [] }
    useStore.setState({ settings: normalizeSettings({ profiles: [local] }), previousPresetConfig: null })
    await putDbTask(task({ apiProvider: 'fal', apiProfileId: local.id, status: 'running',
      asyncJob: { kind: 'fal', jobId: 'job', endpoint: 'example/image', recoverable: true } }))
    const poll = vi.mocked(getFalQueuedImageResult)
    poll.mockClear()
    try {
      await initStore(async () => {
        await new Promise((resolve) => setTimeout(resolve, 10))
        expect(poll).not.toHaveBeenCalled()
        setPresetConfig(preset)
        await setPresetImportedSettings(preset)
      })
      await vi.waitFor(() => expect(poll).toHaveBeenCalledTimes(1))
      const [profile] = poll.mock.calls[0]
      expect(profile.id).toBe(useStore.getState().tasks[0].apiProfileId)
      expect(profile).toMatchObject({ provider: 'fal', apiKey: 'saved', baseUrl: local.baseUrl })
      expect(profile.id).not.toBe(local.id)
    } finally {
      setPresetConfig(null)
    }
  })

  it('重试迁移时只写回待处理的旧任务', async () => {
    await clearTasks()
    useStore.setState({ pendingTaskProviderMigration: { providers: { 'new-api': 'custom-new-api' }, taskIds: ['legacy'] } })
    for (const id of ['legacy', 'builtin']) await putDbTask(task({ id, apiProvider: 'new-api' }))
    await initStore()
    expect((await getAllTasks()).map((item) => item.apiProvider)).toEqual(['custom-new-api', 'new-api'])
    expect(useStore.getState().pendingTaskProviderMigration).toBeUndefined()
  })

  it('strips generated image payloads from legacy task raw payloads during startup migration', async () => {
    await putDbTask(task({
      id: 'legacy-task',
      outputImages: ['image-live'],
      rawResponsePayload: JSON.stringify({
        output: [{ type: 'image_generation_call', id: 'image-call-a', result: 'legacy-task-base64' }],
      }),
    }))

    await initStore()

    const storedTasks = await getAllTasks()
    const serializedStoredTasks = JSON.stringify(storedTasks)
    expect(serializedStoredTasks).toContain('image_generation_call')
    expect(serializedStoredTasks).not.toContain('legacy-task-base64')
  })

  it('启动时清理历史任务中的尺寸类响应字段并写回', async () => {
    const source = task({
      id: 'legacy-size',
      outputImages: ['a'],
      params: { ...DEFAULT_PARAMS, size: '1024x1024', resolution: '1K' },
      actualParams: { size: '2K', resolution: '2K', quality: 'high' },
      actualParamsByImage: { a: { size: '2K', aspect_ratio: '1:1', output_format: 'png' } },
    })
    await putDbTask(source)
    await initStore()
    const loaded = useStore.getState().tasks.find((item) => item.id === source.id)
    expect(loaded?.actualParams).toEqual({ quality: 'high' })
    expect(loaded?.actualParamsByImage).toEqual({ a: { output_format: 'png' } })
    expect(loaded?.params).toEqual(source.params)
    expect((await getAllTasks()).find((item) => item.id === source.id)).toEqual(loaded)
  })

  it('keeps agent conversations created while initStore is loading', async () => {
    const legacyConversation = agentConversation({ id: 'legacy-conversation', createdAt: 1, updatedAt: 1 })
    const earlyConversation = agentConversation({ id: 'early-conversation', createdAt: 2, updatedAt: 2 })
    useStore.setState({ agentConversations: [legacyConversation], activeAgentConversationId: legacyConversation.id })

    const initPromise = initStore()
    useStore.setState({ agentConversations: [legacyConversation, earlyConversation], activeAgentConversationId: earlyConversation.id })
    await initPromise

    const state = useStore.getState()
    const stored = await getAllAgentConversations()
    expect(state.agentConversations.map((conversation) => conversation.id)).toEqual(['legacy-conversation', 'early-conversation'])
    expect(state.activeAgentConversationId).toBe('early-conversation')
    expect(stored.map((conversation) => conversation.id)).toEqual(['legacy-conversation', 'early-conversation'])
  })

  it('preserves a new conversation while interrupted tasks are being written back', async () => {
    const existing = agentConversation({
      id: 'existing', activeRoundId: 'round',
      rounds: [{
        id: 'round', index: 1, userMessageId: 'message', prompt: '原消息',
        inputImageIds: [], outputTaskIds: [], status: 'done', createdAt: 1, finishedAt: 2, error: null,
      }],
      messages: [{ id: 'message', role: 'user', content: '原消息', roundId: 'round', createdAt: 1 }],
    })
    useStore.setState({ agentConversations: [], activeAgentConversationId: null })
    await clearTasks()
    await putAgentConversation(existing)
    await putDbTask(task({ status: 'running' }))
    const started = deferred<void>()
    const release = deferred<void>()
    const put = putDbTask
    const saving = vi.spyOn(await import('../lib/db'), 'putTask').mockImplementationOnce(async (item) => {
      started.resolve()
      await release.promise
      return put(item)
    })

    try {
      const loading = initStore()
      await started.promise
      const added = useStore.getState().createAgentConversation()
      release.resolve()
      await loading
      expect(added).not.toBe(existing.id)
      expect(useStore.getState().activeAgentConversationId).toBe(added)
      expect((await getAllAgentConversations()).map((item) => item.id)).toContain(added)
    } finally {
      release.resolve()
      saving.mockRestore()
    }
  })

  it.each([false, true])('合并写入期间的流式消息和会话删除（首次写入失败 %s）', async (fail) => {
    const active = agentConversation({ id: 'active' })
    const history = agentConversation({ id: 'history' })
    const removed = agentConversation({ id: 'removed', rounds: [{
      id: 'round', index: 1, prompt: '待删除', userMessageId: 'message', inputImageIds: [], outputTaskIds: [],
      status: 'done', error: null, createdAt: 1, finishedAt: 2,
    }] })
    useStore.setState({ agentConversations: [active, history] })
    await initStore()
    const external = agentConversation({ id: 'another-tab' })
    await putAgentConversation(external)

    const write = vi.mocked(updateAgentConversations)
    const apply = write.getMockImplementation()!
    const started = deferred<void>()
    const release = deferred<void>()
    write.mockClear().mockImplementationOnce(async (...args) => {
      started.resolve()
      await release.promise
      if (fail) throw new Error('暂时无法写入')
      return apply(...args)
    })
    const stream = (content: string) => useStore.setState((state) => ({
      agentConversations: state.agentConversations.map((conversation) => conversation.id === active.id
        ? { ...conversation, messages: [{ id: 'reply', roundId: 'round', role: 'assistant', content, createdAt: 1 }] }
        : conversation),
    }))
    stream('第')
    await started.promise
    try {
      stream('第一')
      useStore.setState((state) => ({ agentConversations: [...state.agentConversations, removed] }))
      await deleteAgentRound(removed.id, 'round')
      expect((await getAllAgentConversations()).some((item) => item.id === removed.id)).toBe(true)
      await deleteAgentConversation(removed.id)
      stream('第一段')
    } finally {
      release.resolve()
    }

    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2))
    expect(write.mock.calls.map(([changed, ids]) => [changed.map((item) => item.id), ids])).toEqual([
      [[active.id], []],
      [[active.id], [removed.id]],
    ])
    const stored = await getAllAgentConversations()
    expect(stored.map((item) => item.id).sort()).toEqual([active.id, external.id, history.id].sort())
    expect(stored.find((item) => item.id === active.id)?.messages[0].content).toBe('第一段')
  })

  it('清空会话时等待在途写入，并移除其他标签页写入的数据', async () => {
    const active = agentConversation()
    useStore.setState({ agentConversations: [active] })
    await initStore()
    await putAgentConversation(agentConversation({ id: 'another-tab' }))

    const started = deferred<void>()
    const release = deferred<void>()
    const write = vi.mocked(updateAgentConversations)
    const apply = write.getMockImplementation()!
    write.mockImplementationOnce(async (...args) => {
      started.resolve()
      await release.promise
      return apply(...args)
    })
    useStore.getState().renameAgentConversation(active.id, '最新标题')
    await started.promise
    const clearing = clearData({ clearTasks: true, clearConfig: false })
    try {
      await vi.waitFor(() => expect(useStore.getState().agentConversations).toEqual([]))
    } finally {
      release.resolve()
    }
    await clearing
    expect(await getAllAgentConversations()).toEqual([])
  })

  it('restores active conversation and draft when localStorage no longer stores conversations', async () => {
    const storedConversation = agentConversation({ id: 'stored-conversation', createdAt: 1, updatedAt: 1 })
    useStore.setState({
      appMode: 'agent',
      agentConversations: [],
      activeAgentConversationId: storedConversation.id,
      agentInputDrafts: {
        [storedConversation.id]: {
          prompt: '未发送草稿',
          inputImages: [],
          maskDraft: null,
          maskEditorImageId: null,
          updatedAt: Date.now(),
        },
      },
      prompt: '',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
    })
    await putAgentConversation(storedConversation)

    await initStore()

    const state = useStore.getState()
    expect(state.agentConversations.map((conversation) => conversation.id)).toEqual(['stored-conversation'])
    expect(state.activeAgentConversationId).toBe('stored-conversation')
    expect(state.agentInputDrafts['stored-conversation']?.prompt).toBe('未发送草稿')
    expect(state.prompt).toBe('未发送草稿')
  })

  it.each([false, true])('hydrates the owning draft when typing during startup (privacy %s)', async (privacy) => {
    await clearImages()
    await clearAgentConversations()
    await clearTasks()
    const conversation = agentConversation({ id: 'loading-draft' })
    await putAgentConversation(conversation)
    const draft = {
      prompt: '公开草稿', inputImages: [{ id: imageB.id, dataUrl: '' }],
      maskDraft: null, maskEditorImageId: null, updatedAt: Date.now(),
    }
    useStore.setState({
      appMode: 'agent', privacyMode: null, agentConversations: [conversation], activeAgentConversationId: conversation.id,
      agentInputDrafts: privacy ? {} : { [conversation.id]: draft }, galleryInputDraft: privacy ? draft : null,
      agentEditingRoundId: null, prompt: '', inputImages: [], maskDraft: null, maskEditorImageId: null,
    })
    const started = deferred<void>()
    const release = deferred<void>()
    vi.mocked(getImage).mockImplementationOnce(async () => {
      started.resolve()
      await release.promise
      return imageB
    })
    const loading = initStore()
    await started.promise
    if (privacy) useStore.getState().togglePrivacyMode()
    useStore.getState().setPrompt('刚输入的文字')
    release.resolve()
    await loading

    const state = useStore.getState()
    expect(state.prompt).toBe('刚输入的文字')
    expect(state.inputImages).toEqual(privacy ? [] : [imageB])
    if (privacy) {
      expect(state.privacyMode?.inputSnapshot.galleryInputDraft).toMatchObject({ prompt: draft.prompt, inputImages: [imageB] })
      state.togglePrivacyMode()
      expect(useStore.getState()).toMatchObject({ prompt: draft.prompt, inputImages: [imageB] })
    } else {
      expect(state.agentInputDrafts[conversation.id]).toMatchObject({ prompt: state.prompt, inputImages: [imageB] })
    }
  })

  it('clears masks and renumbers mentions when startup cannot restore a draft image', async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    const conversation = agentConversation({ id: 'restore-conversation' })
    await putAgentConversation(conversation)
    await putImage(imageB)
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      appMode: 'agent',
      tasks: [],
      agentConversations: [conversation],
      activeAgentConversationId: conversation.id,
      agentInputDrafts: {
        [conversation.id]: {
          prompt: `保留 ${getSelectedImageMentionLabel(1)}，缺失 ${getSelectedImageMentionLabel(0)}`,
          inputImages: [
            { id: imageA.id, dataUrl: '' },
            { id: imageB.id, dataUrl: '' },
          ],
          maskDraft: {
            targetImageId: imageA.id,
            maskDataUrl: 'data:image/png;base64,mask',
            updatedAt: 1,
          },
          maskEditorImageId: imageA.id,
          updatedAt: 2,
        },
      },
      galleryInputDraft: null,
      prompt: '',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
    })

    await initStore()

    const state = useStore.getState()
    const expectedPrompt = `保留 ${getSelectedImageMentionLabel(0)}，缺失 @已移除图片`
    expect(state.agentInputDrafts[conversation.id]).toMatchObject({
      prompt: expectedPrompt,
      inputImages: [imageB],
      maskDraft: null,
      maskEditorImageId: null,
      updatedAt: 2,
    })
    expect(state.prompt).toBe(expectedPrompt)
    expect(state.inputImages).toEqual([imageB])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
  })

  it('clears gallery masks and renumbers mentions when startup cannot restore a draft image', async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    await putImage(imageB)
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      appMode: 'gallery',
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: null,
      agentInputDrafts: {},
      galleryInputDraft: {
        prompt: `保留 ${getSelectedImageMentionLabel(1)}，缺失 ${getSelectedImageMentionLabel(0)}`,
        inputImages: [
          { id: imageA.id, dataUrl: '' },
          { id: imageB.id, dataUrl: '' },
        ],
        maskDraft: {
          targetImageId: imageA.id,
          maskDataUrl: 'data:image/png;base64,mask',
          updatedAt: 1,
        },
        maskEditorImageId: imageA.id,
        updatedAt: 2,
      },
      prompt: '',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
    })

    await initStore()

    const state = useStore.getState()
    const expectedPrompt = `保留 ${getSelectedImageMentionLabel(0)}，缺失 @已移除图片`
    expect(state.galleryInputDraft).toMatchObject({
      prompt: expectedPrompt,
      inputImages: [imageB],
      maskDraft: null,
      maskEditorImageId: null,
      updatedAt: 2,
    })
    expect(state.prompt).toBe(expectedPrompt)
    expect(state.inputImages).toEqual([imageB])
    expect(state.maskDraft).toBeNull()
    expect(state.maskEditorImageId).toBeNull()
  })

})

describe('data import', () => {
  beforeEach(async () => {
    await resetStoreTestState({
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('restores favorite collections and default collection when importing task data', async () => {
    await clearTasks()
    const importedCollections = [
      { id: 'imported-collection-a', name: '导入收藏夹 A', createdAt: 1, updatedAt: 1 },
      { id: 'imported-collection-b', name: '导入收藏夹 B', createdAt: 2, updatedAt: 2 },
    ]
    const importedTask = task({
      id: 'imported-favorite-task',
      isFavorite: true,
      favoriteCollectionIds: [importedCollections[1].id],
    })

    const imported = await importData(importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      tasks: [importedTask],
      favoriteCollections: importedCollections,
      defaultFavoriteCollectionId: importedCollections[1].id,
      imageFiles: {},
    }), { importConfig: false, importTasks: true })

    const state = useStore.getState()
    expect(imported).toBe(true)
    expect(state.favoriteCollections).toEqual(expect.arrayContaining(importedCollections))
    expect(state.defaultFavoriteCollectionId).toBe(importedCollections[1].id)
    expect(state.tasks.find((item) => item.id === importedTask.id)).toMatchObject({
      favoriteCollectionIds: [importedCollections[1].id],
      isFavorite: true,
    })
    expect((await getAllTasks()).find((item) => item.id === importedTask.id)).toMatchObject({
      favoriteCollectionIds: [importedCollections[1].id],
      isFavorite: true,
    })
  })

  it('cancels import during parsing without writing any data', async () => {
    await clearTasks()
    const importing = importData(importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      tasks: [task({ id: 'imported-canceled-task' })],
      imageFiles: {},
    }), { importConfig: false, importTasks: true })
    cancelDataProgress()

    expect(await importing).toBe(false)
    expect(await getAllTasks()).toEqual([])
    expect(useStore.getState().showToast).toHaveBeenCalledWith('已取消导入', 'info')
    expect(useDataProgress.getState().progress).toBeNull()
  })

  it('drops invalid retry start times when importing tasks', async () => {
    const valid = task({ id: 'imported-valid-start', createdAt: 1, startedAt: 5 })
    const invalid = { ...task({ id: 'imported-invalid-start' }), startedAt: 'bad' } as unknown as TaskRecord

    const imported = await importData(importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      tasks: [valid, invalid],
      imageFiles: {},
    }), { importConfig: false, importTasks: true })

    expect(imported).toBe(true)
    const stored = await getAllTasks()
    expect(stored.find((item) => item.id === valid.id)?.startedAt).toBe(5)
    expect(stored.find((item) => item.id === invalid.id)?.startedAt).toBeUndefined()
  })

  it('导入旧版 ZIP 时迁移 fal 和自定义异步回执', async () => {
    const records = [
      task({ id: 'fal', apiProvider: 'fal', falRequestId: 'first', falEndpoint: 'example/queue', falRecoverable: true }),
      task({ id: 'custom', apiProvider: 'custom-example', customTaskId: 'second', customRecoverable: true }),
    ]
    expect(await importData(importFile({
      version: 3, exportedAt: new Date(0).toISOString(), tasks: records, imageFiles: {},
    }), { importConfig: false, importTasks: true })).toBe(true)
    const saved = await getAllTasks()
    for (const tasks of [saved, useStore.getState().tasks]) {
      const fal = tasks.find((item) => item.id === 'fal')!
      const custom = tasks.find((item) => item.id === 'custom')!
      expect(fal.asyncJob).toEqual({ kind: 'fal', jobId: 'first', endpoint: 'example/queue', recoverable: false })
      expect(custom.asyncJob).toEqual({ kind: 'custom', jobId: 'second', recoverable: false })
      expect(fal).not.toHaveProperty('falRequestId')
      expect(custom).not.toHaveProperty('customTaskId')
    }
  })

  it('导入旧备份时清理尺寸类响应字段并持久化，保留请求参数', async () => {
    const source = task({
      id: 'imported-size', params: { ...DEFAULT_PARAMS, size: '1024x1024', resolution: '1K' },
      actualParams: { size: '2K', aspect_ratio: '1:1', resolution: '2K', quality: 'high' },
      actualParamsByImage: { a: { size: '1024x1024' } },
    })
    const imported = await importData(importFile({
      version: 3, exportedAt: new Date(0).toISOString(), tasks: [source], imageFiles: {},
    }), { importConfig: false, importTasks: true })
    expect(imported).toBe(true)
    const stored = (await getAllTasks()).find((item) => item.id === source.id)
    expect(stored?.actualParams).toEqual({ quality: 'high' })
    expect(stored?.actualParamsByImage).toBeUndefined()
    expect(stored?.params).toEqual(source.params)
    expect(useStore.getState().tasks.find((item) => item.id === source.id)).toEqual(stored)
  })

  it('skips empty agent conversations when importing task data', async () => {
    const usedConversation = agentConversation({
      id: 'used-conversation',
      activeRoundId: 'round-a',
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
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'message-a', role: 'user', content: 'prompt', roundId: 'round-a', createdAt: 1 }],
    })

    const imported = await importData(importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      tasks: [],
      agentConversations: [
        agentConversation({ id: 'empty-conversation' }),
        usedConversation,
      ],
      imageFiles: {},
    }), { importConfig: false, importTasks: true })

    const state = useStore.getState()
    expect(imported).toBe(true)
    expect(state.agentConversations.map((conversation) => conversation.id)).toEqual(['used-conversation'])
    expect(state.activeAgentConversationId).toBe('used-conversation')
  })

  it.each([false, true])('keeps branch drafts and restores the selected composer after importing an older backup (privacy %s)', async (privacy) => {
    const rounds: AgentConversation['rounds'] = ['a', 'b'].map((id) => ({
      id, parentRoundId: null, index: 1, prompt: id, userMessageId: `user-${id}`,
      inputImageIds: [], outputTaskIds: [], status: 'done', error: null, createdAt: 1, finishedAt: 2,
    }))
    const before = agentConversation({ rounds, activeRoundId: 'a' })
    const profile = createDefaultOpenAIProfile({ id: 'text', apiKey: 'key', apiMode: 'responses' })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      appMode: 'agent', agentConversations: [before], activeAgentConversationId: before.id,
      prompt: '', inputImages: [], maskDraft: null, agentInputDrafts: {}, agentEditingRoundId: null, privacyMode: null,
    })
    const load = (rounds: AgentConversation['rounds']) => importData(importFile({
      version: 3, exportedAt: new Date(0).toISOString(), tasks: [], imageFiles: {},
      agentConversations: [{ ...before, rounds }],
    }), { importConfig: false, importTasks: true })
    useStore.getState().setPrompt('A 的追问')
    useStore.getState().setActiveAgentRoundId(before.id, 'b')
    useStore.getState().setPrompt('B 的追问')
    if (privacy) useStore.getState().togglePrivacyMode()
    expect(await load(rounds)).toBe(true)
    if (privacy) {
      expect(useStore.getState().activeAgentConversationId).toBeNull()
      expect(getPersistedState(useStore.getState()).agentInputDrafts[before.id].prompt).toBe('A 的追问')
      useStore.getState().togglePrivacyMode()
      useStore.getState().setAppMode('agent')
      useStore.getState().setActiveAgentConversationId(before.id)
    }
    expect(useStore.getState().prompt).toBe('A 的追问')
    useStore.getState().setActiveAgentRoundId(before.id, 'b')
    expect(useStore.getState().prompt).toBe('B 的追问')
    await editAgentRoundMessage(before.id, rounds[1], 'b')
    useStore.getState().setPrompt('编辑 B')
    expect(await load([rounds[0]])).toBe(true)
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: null, prompt: 'A 的追问' })
    expect(useStore.getState().agentInputDrafts[agentDraftKey(before.id, 'edit', 'b')]).toBeUndefined()
  })

  it('merges imported agent conversations without replacing local conversations', async () => {
    const localConversation = agentConversation({
      id: 'local-conversation',
      title: '本地对话',
      createdAt: 1,
      updatedAt: 1,
    })
    const importedConversation = agentConversation({
      id: 'imported-conversation',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'message-a',
        prompt: 'imported prompt',
        inputImageIds: [],
        outputTaskIds: [],
        status: 'done',
        error: null,
        createdAt: 2,
        finishedAt: 3,
      }],
      messages: [{ id: 'message-a', role: 'user', content: 'imported prompt', roundId: 'round-a', createdAt: 2 }],
    })
    useStore.setState({
      agentConversations: [localConversation],
      activeAgentConversationId: localConversation.id,
    })
    await initStore()
    const newer = { ...localConversation, title: '已保存的新标题' }
    const another = agentConversation({ id: 'another' })
    await putAgentConversation(newer)
    await putAgentConversation(another)

    const imported = await importData(importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      tasks: [],
      agentConversations: [importedConversation],
      imageFiles: {},
    }), { importConfig: false, importTasks: true })

    const state = useStore.getState()
    expect(imported).toBe(true)
    expect(state.agentConversations.map((conversation) => conversation.id)).toEqual(['local-conversation', 'imported-conversation'])
    expect(state.activeAgentConversationId).toBe('local-conversation')
    expect(await getAllAgentConversations()).toEqual(expect.arrayContaining([newer, another, expect.objectContaining({ id: importedConversation.id })]))
  })

  it('stores imported legacy agent conversations in IndexedDB without localStorage or image payloads', async () => {
    const importedConversation = agentConversation({
      id: 'legacy-imported-conversation',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'message-a',
        prompt: 'imported prompt',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        responseOutput: [
          { type: 'message', content: [{ type: 'output_text', text: '已生成图片。' }] },
          { type: 'image_generation_call', id: 'image-call-a', result: { base64: 'imported-legacy-base64' } },
        ],
        status: 'done',
        error: null,
        createdAt: 2,
        finishedAt: 3,
      }],
      messages: [{ id: 'message-a', role: 'user', content: 'imported prompt', roundId: 'round-a', createdAt: 2 }],
    })

    const imported = await importData(importFile({
      version: 2,
      exportedAt: new Date(0).toISOString(),
      tasks: [],
      agentConversations: [importedConversation],
      imageFiles: {},
    }), { importConfig: false, importTasks: true })

    const indexedConversations = await getAllAgentConversations()
    const persisted = getPersistedState(useStore.getState())
    const serializedIndexedConversations = JSON.stringify(indexedConversations)
    const serializedPersisted = JSON.stringify(persisted)

    expect(imported).toBe(true)
    expect(indexedConversations.map((conversation) => conversation.id)).toEqual(['legacy-imported-conversation'])
    expect(serializedIndexedConversations).toContain('image_generation_call')
    expect(serializedIndexedConversations).not.toContain('imported-legacy-base64')
    expect('agentConversations' in persisted).toBe(false)
    expect(serializedPersisted).not.toContain('image_generation_call')
    expect(serializedPersisted).not.toContain('imported-legacy-base64')
  })

  it('imports a complete multipart backup selected in any order', async () => {
    await clearTasks()
    await clearImages()
    const importedTask = task({ id: 'multipart-task', outputImages: ['multipart-image-a', 'multipart-image-b'] })
    const part1 = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      backupPart: { id: 'backup-a', index: 1, total: 2 },
      tasks: [importedTask],
      favoriteCollections: [],
      agentConversations: [],
      imageFiles: { 'multipart-image-a': { path: 'images/image-a.png' } },
    }, { 'images/image-a.png': new Uint8Array([1, 2]) })
    const part2 = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      backupPart: { id: 'backup-a', index: 2, total: 2 },
      tasks: [task({ id: 'multipart-task-2' })],
      imageFiles: { 'multipart-image-b': { path: 'images/image-b.png' } },
    }, { 'images/image-b.png': new Uint8Array([3, 4]) })

    const imported = await importData([part2, part1], { importConfig: false, importTasks: true })

    expect(imported).toBe(true)
    expect((await getAllTasks()).some((item) => item.id === importedTask.id)).toBe(true)
    expect((await getAllTasks()).some((item) => item.id === 'multipart-task-2')).toBe(true)
    expect(await getImage('multipart-image-a')).toMatchObject({ dataUrl: 'data:image/png;base64,AQI=' })
    expect(await getImage('multipart-image-b')).toMatchObject({ dataUrl: 'data:image/png;base64,AwQ=' })
  })

  it('imports multiple regular backups together', async () => {
    await clearTasks()
    await clearImages()
    const sharedCollection = { id: 'regular-collection-shared', name: '共享收藏夹', createdAt: 1, updatedAt: 1 }
    const collectionA = { id: 'regular-collection-a', name: '普通备份 A', createdAt: 1, updatedAt: 1 }
    const collectionB = { id: 'regular-collection-b', name: '普通备份 B', createdAt: 2, updatedAt: 2 }
    const sharedTask = task({ id: 'regular-task-shared', outputImages: ['regular-image-shared'] })
    const backupA = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      tasks: [sharedTask, task({ id: 'regular-task-a', outputImages: ['regular-image-a'], favoriteCollectionIds: [collectionA.id], isFavorite: true })],
      favoriteCollections: [sharedCollection, collectionA],
      defaultFavoriteCollectionId: collectionA.id,
      imageFiles: {
        'regular-image-shared': { path: 'images/shared.png' },
        'regular-image-a': { path: 'images/image-a.png' },
      },
    }, {
      'images/shared.png': new Uint8Array([5, 6]),
      'images/image-a.png': new Uint8Array([1, 2]),
    })
    const backupB = importFile({
      version: 3,
      exportedAt: new Date(1).toISOString(),
      tasks: [sharedTask, task({ id: 'regular-task-b', outputImages: ['regular-image-b'], favoriteCollectionIds: [collectionB.id], isFavorite: true })],
      favoriteCollections: [sharedCollection, collectionB],
      defaultFavoriteCollectionId: collectionB.id,
      imageFiles: {
        'regular-image-shared': { path: 'images/shared.png' },
        'regular-image-b': { path: 'images/image-b.png' },
      },
    }, {
      'images/shared.png': new Uint8Array([5, 6]),
      'images/image-b.png': new Uint8Array([3, 4]),
    })

    const readStages: string[] = []
    const unsubscribe = useDataProgress.subscribe(({ progress }, previous) => {
      if (typeof progress?.stage === 'function' && progress.stage !== previous.progress?.stage) readStages.push(progress.stage())
    })
    try {
      setLanguage('en')
      expect(await importData([backupA, backupB], { importConfig: false, importTasks: true })).toBe(true)
      expect(readStages).toEqual(['Reading backup (file 1 / 2)', 'Reading backup (file 2 / 2)'])
    } finally {
      unsubscribe()
      setLanguage('zh-CN')
    }

    const state = useStore.getState()
    const taskIds = (await getAllTasks()).map((item) => item.id)
    const collectionIds = state.favoriteCollections.map((collection) => collection.id)
    expect(taskIds).toEqual(expect.arrayContaining(['regular-task-shared', 'regular-task-a', 'regular-task-b']))
    expect(taskIds.filter((id) => id === sharedTask.id)).toHaveLength(1)
    expect(await getImage('regular-image-shared')).toMatchObject({ dataUrl: 'data:image/png;base64,BQY=' })
    expect(await getImage('regular-image-a')).toMatchObject({ dataUrl: 'data:image/png;base64,AQI=' })
    expect(await getImage('regular-image-b')).toMatchObject({ dataUrl: 'data:image/png;base64,AwQ=' })
    expect(collectionIds).toEqual(expect.arrayContaining([sharedCollection.id, collectionA.id, collectionB.id]))
    expect(collectionIds.filter((id) => id === sharedCollection.id)).toHaveLength(1)
  })

  it('deduplicates shared config when merging multiple regular backups', async () => {
    const sharedProfile = createDefaultOpenAIProfile({ id: 'regular-profile-shared', name: '共享配置', apiKey: 'shared-key' })
    const profileA = createDefaultOpenAIProfile({ id: 'regular-profile-a', name: '普通配置 A', apiKey: 'key-a' })
    const profileB = createDefaultOpenAIProfile({ id: 'regular-profile-b', name: '普通配置 B', apiKey: 'key-b' })
    const backupA = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [sharedProfile, profileA], activeProfileId: profileA.id }),
    })
    const backupB = importFile({
      version: 3,
      exportedAt: new Date(1).toISOString(),
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [sharedProfile, profileB], activeProfileId: profileB.id }),
    })

    const imported = await importData([backupA, backupB], { importConfig: true, importTasks: false })

    const apiKeys = useStore.getState().settings.profiles.map((profile) => profile.apiKey)
    expect(imported).toBe(true)
    expect(apiKeys).toEqual(expect.arrayContaining(['shared-key', 'key-a', 'key-b']))
    expect(apiKeys.filter((apiKey) => apiKey === 'shared-key')).toHaveLength(1)
  })

  it('preserves internal IDs when restoring config', async () => {
    const provider = {
      id: 'backup-provider-id',
      name: 'Backup Provider',
      submit: { path: 'v1/generate' },
    }
    const profile = createDefaultOpenAIProfile({
      id: 'backup-profile-id',
      isDefault: true,
      provider: provider.id,
      model: 'model-v1',
    })
    useStore.setState({ settings: DEFAULT_SETTINGS })

    const imported = await importData(importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, customProviders: [provider], profiles: [profile], activeProfileId: profile.id }),
    }), { importConfig: true, importTasks: false })
    await setPresetImportedSettings({
      customProviders: [{ id: provider.id, name: 'Backup Provider', submit: { path: 'v2/generate' } }],
      profiles: [{ ...profile, provider: provider.id, model: 'model-v2' }],
    })

    const settings = useStore.getState().settings
    expect(imported).toBe(true)
    expect(settings.customProviders[0]).toMatchObject({ id: provider.id })
    expect(settings.profiles[0]).toMatchObject({ id: profile.id })
  })

  it('restores dismissed preset provider and profile IDs explicitly included in a backup', async () => {
    const provider = { id: 'preset-provider', name: 'Preset Provider', submit: { path: 'generate' } }
    const profile = createDefaultOpenAIProfile({ id: 'preset-profile', provider: provider.id })
    const otherProfile = createDefaultOpenAIProfile({ id: 'other-preset-profile' })
    setPresetConfig({ customProviders: [provider], profiles: [profile, otherProfile] })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        customProviders: [],
        profiles: [{ ...profile, provider: 'openai' }],
      }),
      dismissedPresetProviderIds: [provider.id],
      dismissedPresetProfileIds: [profile.id, 'other-preset-profile'],
    })

    try {
      const imported = await importData(importFile({
        version: 3,
        exportedAt: new Date(0).toISOString(),
        settings: normalizeSettings({
          ...DEFAULT_SETTINGS,
          customProviders: [provider],
          profiles: [profile],
          activeProfileId: profile.id,
        }),
      }), { importConfig: true, importTasks: false })

      expect(imported).toBe(true)
      expect(useStore.getState().dismissedPresetProviderIds).toEqual([])
      expect(useStore.getState().dismissedPresetProfileIds).toEqual(['other-preset-profile'])
      expect(useStore.getState().settings.customProviders).toEqual([expect.objectContaining({ id: provider.id })])
      expect(useStore.getState().settings.profiles[0].provider).toBe(provider.id)
    } finally {
      setPresetConfig(null)
    }
  })

  it('preserves imported task references when restoring config into a non-empty workspace', async () => {
    await clearTasks()
    const localProfile = createDefaultFalProfile({ id: 'local-profile', apiKey: 'local-key' })
    const provider = { id: 'backup-provider', name: 'Backup Provider', submit: { path: 'generate' } }
    const profile = createDefaultOpenAIProfile({ id: 'backup-profile', provider: provider.id, apiKey: 'backup-key' })
    const importedTask = task({ id: 'backup-task', apiProfileId: profile.id, apiProvider: provider.id })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [localProfile], activeProfileId: localProfile.id }),
      tasks: [],
    })

    const imported = await importData(importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, customProviders: [provider], profiles: [profile], activeProfileId: profile.id }),
      tasks: [importedTask],
      imageFiles: {},
    }), { importConfig: true, importTasks: true })

    const state = useStore.getState()
    expect(imported).toBe(true)
    expect(state.settings.profiles.map((item) => item.id)).toEqual(expect.arrayContaining([localProfile.id, profile.id]))
    expect(getTaskApiProfile(state.settings, state.tasks.find((item) => item.id === importedTask.id)!)).toMatchObject({ id: profile.id, provider: provider.id })
  })

  it.each([true, false])('旧备份仅在导入配置时校验服务商冲突，导入配置 %s', async (importConfig) => {
    await clearTasks()
    await clearImages()
    const local = normalizeSettings({ profiles: [createDefaultOpenAIProfile({ apiKey: '本机' })] })
    useStore.setState({ settings: local, tasks: [] })
    const history = task({ id: 'backup-conflict', apiProvider: 'google', outputImages: ['backup-image'] })
    const file = importFile({ version: 3, exportedAt: new Date(0).toISOString(),
      settings: { ...local, customProviders: [{ id: 'google', name: '旧服务商', submit: { path: 'example' } }] },
      tasks: [history], imageFiles: { 'backup-image': { path: 'images/backup.png' } },
    }, { 'images/backup.png': new Uint8Array([65]) })
    expect(await importData(file, { importTasks: true, importConfig })).toBe(!importConfig)
    if (importConfig) {
      expect(useStore.getState().setConfirmDialog).toHaveBeenCalledExactlyOnceWith({
        title: '备份导入失败', icon: 'error', confirmText: '我知道了', showCancel: false,
        message: '自定义服务商的 id「google」与内置服务商冲突，请修改自定义服务商 ID 及其引用，或直接使用对应的内置服务商。\n\n取消勾选「导入配置」后，仍可单独导入任务和图片。',
      })
      expect(useStore.getState().showToast).not.toHaveBeenCalled()
    } else {
      expect(useStore.getState().setConfirmDialog).not.toHaveBeenCalled()
    }
    expect(useStore.getState().settings).toEqual(local)
    expect(await getAllTasks()).toEqual(importConfig ? [] : [history])
    expect((await getImage('backup-image'))?.dataUrl).toBe(importConfig ? undefined : 'data:image/png;base64,QQ==')
  })

  it.each(['VITE_LOCK_PRESET_CONFIG_PARAMS', 'VITE_SHOW_PRESET_CONFIG_ONLY'])('%s 下在写入前拒绝目标冲突的备份，取消导入配置可恢复任务和图片', async (flag) => {
    vi.stubEnv(flag, 'true')
    vi.resetModules()
    try {
      const { importData, useStore } = await import('../store')
      const { setPresetConfig } = await import('../lib/presetConfig')
      const preset = createDefaultOpenAIProfile({ id: 'preset', provider: 'new-api', baseUrl: 'https://example.test', apiKey: 'local-key' })
      setPresetConfig({ profiles: [preset], customProviders: [] })
      const local = normalizeSettings({ profiles: [preset] })
      useStore.setState({ settings: local, tasks: [], agentConversations: [] })
      await clearTasks()
      await clearImages()
      const history = task({ outputImages: ['backup-image'] })
      const file = importFile({
        version: 3, exportedAt: new Date(0).toISOString(),
        settings: normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: preset.id, name: '备份配置', apiKey: 'backup-key' })] }),
        tasks: [history], imageFiles: { 'backup-image': { path: 'images/backup.png' } },
      }, { 'images/backup.png': new Uint8Array([65]) })

      expect(await importData(file)).toBe(false)
      expect(useStore.getState().confirmDialog).toMatchObject({
        title: '备份导入失败',
        message: '备份中的配置「备份配置」与当前预置配置目标不一致。\n\n取消勾选「导入配置」后，仍可单独导入任务和图片。',
      })
      expect(await getAllTasks()).toEqual([])
      expect(await getImage('backup-image')).toBeUndefined()
      expect(useStore.getState().settings).toEqual(local)

      expect(await importData(file, { importConfig: false, importTasks: true })).toBe(true)
      expect(await getAllTasks()).toEqual([history])
      expect((await getImage('backup-image'))?.dataUrl).toBe('data:image/png;base64,QQ==')
      expect(useStore.getState().settings).toEqual(local)
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it('强制代理且锁定预置时拒绝直连备份并允许导回同目标备份', async () => {
    vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', 'true')
    vi.stubEnv('VITE_API_PROXY_LOCKED', 'true')
    vi.resetModules()
    try {
      const { importData, useStore } = await import('../store')
      const { setPresetConfig } = await import('../lib/presetConfig')
      const preset = createDefaultOpenAIProfile({ id: 'preset', baseUrl: 'https://proxy.example.test/v1', apiProxy: false, apiKey: 'local-key' })
      setPresetConfig({ profiles: [preset], customProviders: [] })
      const local = normalizeSettings({ profiles: [preset] })
      useStore.setState({ settings: local, tasks: [], agentConversations: [] })
      const direct = importFile({
        version: 3, exportedAt: new Date(0).toISOString(),
        settings: normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: preset.id, baseUrl: 'https://direct.example.test/v1', apiProxy: false, apiKey: 'direct-key' })] }),
        tasks: [], imageFiles: {},
      })
      expect(await importData(direct, { importConfig: true, importTasks: false })).toBe(false)
      expect(useStore.getState().settings.profiles[0].apiKey).toBe('local-key')

      const own = importFile({
        version: 3, exportedAt: new Date(0).toISOString(),
        settings: normalizeSettings({ profiles: [createDefaultOpenAIProfile({ id: preset.id, baseUrl: preset.baseUrl, apiProxy: false, apiKey: 'restored-key' })] }),
        tasks: [], imageFiles: {},
      })
      expect(await importData(own, { importConfig: true, importTasks: false })).toBe(true)
      expect(useStore.getState().settings.profiles[0].apiKey).toBe('restored-key')
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it('rejects an incomplete multipart backup before importing data', async () => {
    await clearTasks()
    const part1 = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      backupPart: { id: 'backup-a', index: 1, total: 2 },
      tasks: [task({ id: 'incomplete-task' })],
      imageFiles: {},
    })

    const imported = await importData([part1], { importConfig: false, importTasks: true })

    expect(imported).toBe(false)
    expect(useStore.getState().showToast).toHaveBeenCalledExactlyOnceWith('分卷不全，请一次选择全部 2 个 ZIP', 'error')
    expect(useStore.getState().setConfirmDialog).not.toHaveBeenCalled()
    expect((await getAllTasks()).some((item) => item.id === 'incomplete-task')).toBe(false)
  })

  it('validates image entries in every part before writing earlier parts', async () => {
    await clearImages()
    const part1 = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      backupPart: { id: 'backup-a', index: 1, total: 2 },
      tasks: [],
      imageFiles: { 'preflight-image-a': { path: 'images/image-a.png' } },
    }, { 'images/image-a.png': new Uint8Array([1, 2]) })
    const part2 = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      backupPart: { id: 'backup-a', index: 2, total: 2 },
      imageFiles: { 'preflight-image-b': { path: 'images/missing.png' } },
    })

    const imported = await importData([part1, part2], { importConfig: false, importTasks: true })

    expect(imported).toBe(false)
    expect(useStore.getState().setConfirmDialog).toHaveBeenCalledWith(expect.objectContaining({ message: 'ZIP 中缺少 images/missing.png。' }))
    expect(await getImage('preflight-image-a')).toBeUndefined()
  })

  it('imports config with running tasks without requiring image parts', async () => {
    useStore.setState({ tasks: [task({ status: 'running' })] })
    const part1 = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      backupPart: { id: 'config-backup', index: 1, total: 3 },
      settings: DEFAULT_SETTINGS,
      tasks: [],
      imageFiles: { 'unused-image': { path: 'images/missing.png' } },
    })

    const imported = await importData([part1], { importConfig: true, importTasks: false })

    expect(imported).toBe(true)
  })

  it('imports language setting from backup, preserves local language for legacy backups or task-only imports', async () => {
    setLanguage('zh-CN')
    useStore.setState({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, language: 'zh-CN' }) })

    // 取消勾选导入配置时，不覆盖本机语言
    const backupWithEn = importFile({
      version: 3,
      exportedAt: new Date(0).toISOString(),
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, language: 'en' }),
      tasks: [],
      imageFiles: {},
    })
    expect(await importData(backupWithEn, { importConfig: false, importTasks: true })).toBe(true)
    expect(useStore.getState().settings.language).toBe('zh-CN')
    expect(getLanguage()).toBe('zh-CN')

    // 勾选导入配置时，导入语言并立即更新运行期语言状态
    expect(await importData(backupWithEn, { importConfig: true, importTasks: false })).toBe(true)
    expect(useStore.getState().settings.language).toBe('en')
    expect(getLanguageMode()).toBe('en')
    expect(getLanguage()).toBe('en')

    // 导入不含 language 字段的旧版备份时，保留本机当前语言
    const { language: _omitted, ...legacySettings } = normalizeSettings({ ...DEFAULT_SETTINGS, colorMode: 'dark' })
    const legacyBackup = importFile({
      version: 3,
      exportedAt: new Date(1).toISOString(),
      settings: legacySettings as typeof DEFAULT_SETTINGS,
    })
    expect(await importData(legacyBackup, { importConfig: true, importTasks: false })).toBe(true)
    expect(useStore.getState().settings.colorMode).toBe('dark')
    expect(useStore.getState().settings.language).toBe('en')
    expect(getLanguage()).toBe('en')
  })

})

describe('启动图片维护', () => {
  beforeEach(async () => {
    await resetStoreTestState()
  })

  it('清理独立缩略图及悬空逐图信息，保留任务和对话的所有有效引用', async () => {
    const ids = ['live', 'task-target', 'round-input', 'round-mask', 'round-target', 'message-input', 'message-mask', 'message-target']
    for (const id of [...ids, 'orphan']) await putImage({ id, dataUrl: id })
    await putImageThumbnail({ id: 'thumb-only', thumbnailDataUrl: 'thumbnail', thumbnailVersion: 2 })
    await putDbTask(task({
      outputImages: ['live'], maskTargetImageId: 'task-target',
      actualParamsByImage: { live: { quality: 'high' }, deleted: { quality: 'low' } },
      revisedPromptByImage: { live: 'Live', deleted: 'Deleted' },
    }))
    await putAgentConversation(agentConversation({
      rounds: [{
        id: 'round', index: 1, userMessageId: 'message', prompt: 'p',
        inputImageIds: ['round-input'], maskImageId: 'round-mask', maskTargetImageId: 'round-target',
        outputTaskIds: [], status: 'done', error: null, createdAt: 1, finishedAt: 2,
      }],
      messages: [{
        id: 'message', role: 'user', content: 'p', roundId: 'round', createdAt: 1,
        inputImageIds: ['message-input'], maskImageId: 'message-mask', maskTargetImageId: 'message-target',
      }],
    }))
    useStore.setState({ imageSourceUrls: { live: 'live-url', orphan: 'old-url', 'thumb-only': 'thumb-url' } })
    await initStore()
    expect((await getAllImageIds({ includeThumbnails: true })).sort()).toEqual(ids.sort())
    expect(await getStoredImageThumbnail('thumb-only')).toBeUndefined()
    expect(useStore.getState().imageSourceUrls).toEqual({ live: 'live-url' })
    expect((await getAllTasks())[0]).toMatchObject({
      actualParamsByImage: { live: { quality: 'high' } }, revisedPromptByImage: { live: 'Live' },
    })
    expect(vi.mocked(getImage).mock.calls.some(([id]) => ids.includes(id))).toBe(false)
  })

  it('单张清理失败不影响输入恢复和其他清理，下次启动重试', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await putImage({ id: 'failed', dataUrl: 'failed' })
    await putImage({ id: 'removed', dataUrl: 'removed' })
    await putImage({ id: 'draft', dataUrl: 'draft-data' })
    useStore.setState({ inputImages: [{ id: 'draft', dataUrl: '' }] })
    vi.mocked(deleteDbImage).mockRejectedValueOnce(new Error('disk busy'))
    await initStore()
    expect(useStore.getState().inputImages).toEqual([{ id: 'draft', dataUrl: 'draft-data' }])
    expect((await getAllImageIds()).sort()).toEqual(['draft', 'failed'])
    await initStore()
    expect(await getAllImageIds()).toEqual(['draft'])
    warn.mockRestore()
  })

  it('清理过程中新增引用的图片仍然保留', async () => {
    await putImage({ id: 'first', dataUrl: 'first' })
    await putImage({ id: 'reused', dataUrl: 'reused' })
    const remove = vi.mocked(deleteDbImage).getMockImplementation()!
    vi.mocked(deleteDbImage).mockImplementationOnce(async (id) => {
      useStore.setState({ inputImages: [{ id: 'reused', dataUrl: 'reused' }] })
      await remove(id)
    })
    await initStore()
    expect(await getAllImageIds()).toEqual(['reused'])
  })

  it('输入框和草稿共享一次图片读取', async () => {
    await putImage({ id: 'shared-draft', dataUrl: 'shared-data' })
    const inputImages = [{ id: 'shared-draft', dataUrl: '' }]
    useStore.setState({
      inputImages,
      galleryInputDraft: { prompt: '', inputImages, maskDraft: null, maskEditorImageId: null, updatedAt: 1 },
    })
    await initStore()
    expect(vi.mocked(getImage).mock.calls.filter(([id]) => id === 'shared-draft')).toHaveLength(1)
    expect(useStore.getState().galleryInputDraft?.inputImages[0].dataUrl).toBe('shared-data')
  })
})
