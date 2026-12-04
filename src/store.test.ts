import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { DEFAULT_PARAMS, OUTPUT_FORMATS } from './types'
import { createDefaultFalProfile, createDefaultOpenAIProfile, DEFAULT_IMAGES_MODEL, DEFAULT_RESPONSES_MODEL } from './providers/profileConfig'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from './store/settingsSchema'
import type { AgentConversation, ExportData, StoredImage, StoredImageThumbnail, TaskRecord } from './types'
import { prepareImageRequest } from './domain/image'
import { getSelectedImageMentionLabel } from './lib/promptImageMentions'
import { hasActiveDataOperations, hasInterruptibleOperations, trackDataTransfer } from './lib/dataOperations'
import { cancelDataProgress, useDataProgress } from './lib/dataProgress'
import { deleteAgentRoundFromConversation, getActiveAgentRounds, getAgentConversationTaskIds, getAgentRoundTaskIds, normalizeAgentConversations, remapAgentRoundMentionsForPathChange } from './lib/agentConversationState'
import { buildAgentApiInput } from './lib/agentInputBuilder'
import { collectAgentRoundOutputImageSlots } from './lib/agentImageReferences'
import { agentDraftKey, cleanStaleAgentInputDrafts } from './lib/inputDraftState'
import { ALL_FAVORITES_COLLECTION_ID } from './lib/favoriteState'
import { normalizePersistedState } from './lib/persistedState'
import { getTaskOutputSlots } from './lib/taskState'
import { setPresetConfig } from './lib/presetConfig'
import { FetchConnectError } from './lib/platform'
vi.mock('./lib/db', () => {
  const tasks = new Map<string, TaskRecord>()
  const images = new Map<string, StoredImage>()
  const thumbnails = new Map<string, StoredImageThumbnail>()
  const agentConversations = new Map<string, AgentConversation>()
  let syncState: string | null = null
  let imageSeq = 0

  return {
    CURRENT_THUMBNAIL_VERSION: 2,
    getSyncStateRecord: async () => syncState,
    putSyncStateRecord: async (value: string) => {
      syncState = value
    },
    getAllTasks: async () => [...tasks.values()],
    putTask: async (task: TaskRecord) => {
      tasks.set(task.id, task)
      return task.id
    },
    deleteTask: vi.fn(async (id: string) => {
      tasks.delete(id)
    }),
    commitTaskDeletion: vi.fn(async (deletedTaskIds: string[], updatedTasks: TaskRecord[], updatedConversations: AgentConversation[]) => {
      for (const id of deletedTaskIds) tasks.delete(id)
      for (const task of updatedTasks) tasks.set(task.id, task)
      for (const conversation of updatedConversations) agentConversations.set(conversation.id, conversation)
    }),
    clearTasks: async () => {
      tasks.clear()
    },
    getAllAgentConversations: async () => [...agentConversations.values()],
    putAgentConversation: async (conversation: AgentConversation) => {
      agentConversations.set(conversation.id, conversation)
      return conversation.id
    },
    updateAgentConversations: vi.fn(async (conversations: AgentConversation[], deletedIds: string[]) => {
      for (const id of deletedIds) agentConversations.delete(id)
      for (const conversation of conversations) agentConversations.set(conversation.id, conversation)
    }),
    clearAgentConversations: async () => {
      agentConversations.clear()
    },
    replaceAgentConversations: async (conversations: AgentConversation[]) => {
      agentConversations.clear()
      for (const conversation of conversations) agentConversations.set(conversation.id, conversation)
    },
    getImage: vi.fn(async (id: string) => images.get(id)),
    getStoredImageThumbnail: async (id: string) => thumbnails.get(id),
    getImageThumbnail: async (id: string) => thumbnails.get(id),
    getImageMeta: async (id: string) => images.get(id),
    getAllImageIds: vi.fn(async (opts?: { includeThumbnails?: boolean }) => [...new Set([...images.keys(), ...opts?.includeThumbnails ? thumbnails.keys() : []])]),
    getAllImages: async () => [...images.values()],
    putImage: async (image: StoredImage) => {
      images.set(image.id, image)
      return image.id
    },
    putImageThumbnail: async (thumbnail: StoredImageThumbnail) => {
      thumbnails.set(thumbnail.id, thumbnail)
      return thumbnail.id
    },
    deleteImage: vi.fn(async (id: string) => {
      images.delete(id)
      thumbnails.delete(id)
    }),
    clearImages: async () => {
      images.clear()
      thumbnails.clear()
    },
    storeImage: async (dataUrl: string, source: StoredImage['source'] = 'upload') => {
      const id = `stored-image-${++imageSeq}`
      images.set(id, { id, dataUrl, source, createdAt: Date.now() })
      return id
    },
    storeImageWithSize: vi.fn(async (dataUrl: string, source: StoredImage['source'] = 'upload') => {
      const id = `stored-image-${++imageSeq}`
      const size = dataUrl.match(/(\d+)x(\d+)/)
      const width = size ? Number(size[1]) : undefined
      const height = size ? Number(size[2]) : undefined
      images.set(id, { id, dataUrl, source, createdAt: Date.now(), width, height })
      return { id, width, height }
    }),
  }
})
vi.mock('./providers/registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('./providers/registry')>(),
  callImageApi: vi.fn(async () => ({
    images: [],
    actualParams: {},
    actualParamsList: [],
    revisedPrompts: [],
  })),
}))
vi.mock('./providers/fal', async (importOriginal) => ({
  ...await importOriginal<typeof import('./providers/fal')>(),
  getFalErrorMessage: vi.fn((err: unknown) => err instanceof Error ? err.message : String(err)),
  getFalQueuedImageResult: vi.fn(async () => ({
    images: [],
    actualParams: {},
    actualParamsList: [],
    revisedPrompts: [],
  })),
}))
vi.mock('./lib/transparentImage', () => ({
  GREEN_KEY_COLOR: '#00FF00',
  MAGENTA_KEY_COLOR: '#FF00FF',
  createTransparentOutputMeta: vi.fn((prompt: string) => ({
    transparentOutput: true,
    effectivePrompt: `transparent:${prompt}`,
  })),
  removeKeyedBackgroundFromDataUrl: vi.fn(async (dataUrl: string) => `transparent:${dataUrl}`),
}))
vi.mock('./lib/agentApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./lib/agentApi')>()
  return {
    ...actual,
    callAgentConversationTitleApi: vi.fn(async () => '标题'),
    callAgentResponsesApi: vi.fn(() => new Promise(() => {})),
    callBatchImageSingle: vi.fn(async (opts: { batchItemId: string; prompt: string }) => ({
      batchItemId: opts.batchItemId,
      image: { dataUrl: 'data:image/png;base64,batch-output', revisedPrompt: opts.prompt },
      error: null,
    })),
  }
})
vi.mock('./lib/browserNotification', async (importOriginal) => ({
  ...await importOriginal<typeof import('./lib/browserNotification')>(),
  showBrowserNotification: vi.fn(() => true),
}))
import { showBrowserNotification } from './lib/browserNotification'
import { clearAgentConversations, clearImages, clearTasks, commitTaskDeletion, deleteImage as deleteDbImage, deleteTask as deleteDbTask, getAllAgentConversations, getAllImageIds, getAllTasks, getImage, getStoredImageThumbnail, putAgentConversation, updateAgentConversations, putImage, putImageThumbnail, putTask as putDbTask, storeImageWithSize } from './lib/db'
import { callImageApi } from './providers/registry'
import { callAgentResponsesApi, callBatchImageSingle } from './lib/agentApi'
import { getFalQueuedImageResult } from './providers/fal'
import { removeKeyedBackgroundFromDataUrl } from './lib/transparentImage'
import { clearData, clearFailedTasks, deleteFavoriteCollection, editAgentRoundMessage, editOutputs, getErrorToastMessage, getPersistedState, getTaskApiProfile, importData, initStore, retryAgentMessage, removeMultipleTasks, removeTask, removeTaskOutput, restoreExplicitPresetConfig, retryTask, reuseConfig, stopAgentResponse, submitAgentMessage, submitTask, taskMatchesFilterStatus, taskMatchesSearchQuery, useStore, waitForTaskSettled } from './store'

const commitTaskDeletionImplementation = vi.mocked(commitTaskDeletion).getMockImplementation()!
const deleteDbImageImplementation = vi.mocked(deleteDbImage).getMockImplementation()!
const deleteDbTaskImplementation = vi.mocked(deleteDbTask).getMockImplementation()!
const callBatchImageSingleImplementation = vi.mocked(callBatchImageSingle).getMockImplementation()!

const imageA = { id: 'image-a', dataUrl: 'data:image/png;base64,a' }
const imageB = { id: 'image-b', dataUrl: 'data:image/png;base64,b' }

describe('error toast messages', () => {
  it('drops long error detail after the failure title', () => {
    expect(getErrorToastMessage('Agent 请求失败：接口拒绝了很长的提示词内容')).toBe('Agent 请求失败')
  })

  it('uses a generic message for long raw errors without a title', () => {
    expect(getErrorToastMessage(`invalid request ${'x'.repeat(90)}`)).toBe('操作失败，请查看详情')
  })
})

function agentConversation(overrides: Partial<AgentConversation> = {}): AgentConversation {
  return {
    id: 'conversation-a',
    title: '新对话',
    activeRoundId: null,
    createdAt: 1,
    updatedAt: 1,
    rounds: [],
    messages: [],
    ...overrides,
  }
}

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-a',
    prompt: 'prompt',
    params: { ...DEFAULT_PARAMS },
    inputImageIds: [],
    maskTargetImageId: null,
    maskImageId: null,
    outputImages: [],
    status: 'done',
    error: null,
    createdAt: 1,
    finishedAt: 2,
    elapsed: 1,
    ...overrides,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function importFile(data: ExportData, files: Record<string, Uint8Array> = {}): File {
  const zipped = zipSync({ ...files, 'manifest.json': strToU8(JSON.stringify(data)) })
  const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength)
  return { name: 'backup.zip', size: zipped.byteLength, arrayBuffer: async () => buffer.slice(0) } as File
}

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

describe('favorite collection deletion', () => {
  const collectionA = { id: 'collection-a', name: '收藏夹 A', createdAt: 1, updatedAt: 1 }
  const collectionB = { id: 'collection-b', name: '收藏夹 B', createdAt: 1, updatedAt: 1 }

  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    useStore.setState({
      tasks: [],
      favoriteCollections: [collectionA, collectionB],
      defaultFavoriteCollectionId: collectionA.id,
      activeFavoriteCollectionId: collectionA.id,
      selectedFavoriteCollectionIds: [collectionA.id],
      selectedTaskIds: [],
      inputImages: [],
      galleryInputDraft: null,
      agentConversations: [],
      showToast: vi.fn(),
    })
  })

  it('keeps tasks that are still referenced by another collection when deleting collection tasks', async () => {
    const sharedTask = task({
      id: 'shared-task',
      isFavorite: true,
      favoriteCollectionIds: [collectionA.id, collectionB.id],
    })
    const collectionOnlyTask = task({
      id: 'collection-only-task',
      isFavorite: true,
      favoriteCollectionIds: [collectionA.id],
    })
    useStore.setState({ tasks: [sharedTask, collectionOnlyTask] })
    await putDbTask(sharedTask)
    await putDbTask(collectionOnlyTask)

    await deleteFavoriteCollection(collectionA.id, true)

    const state = useStore.getState()
    expect(state.favoriteCollections.map((collection) => collection.id)).toEqual([collectionB.id])
    expect(state.activeFavoriteCollectionId).toBeNull()
    expect(state.selectedFavoriteCollectionIds).toEqual([])
    expect(state.tasks).toHaveLength(1)
    expect(state.tasks[0]).toMatchObject({
      id: sharedTask.id,
      isFavorite: true,
      favoriteCollectionIds: [collectionB.id],
    })
    expect((await getAllTasks()).map((item) => item.id)).toEqual([sharedTask.id])
  })
})

describe('task retry', () => {
  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    vi.mocked(callImageApi).mockReset()
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', retryMode: 'overwriteFailed' },
      tasks: [],
      showToast: vi.fn(),
      detailTaskId: null,
      filterFavorite: false,
      activeFavoriteCollectionId: null,
    })
  })

  it('persists prompt hints and clears them when retrying without hints', async () => {
    const hints = { prefix: '生成图像：', suffix: '请使用 google:search 搜索相关信息。' }
    useStore.setState({ appMode: 'gallery', prompt: 'example', inputImages: [], params: { ...DEFAULT_PARAMS } })
    vi.mocked(callImageApi).mockImplementationOnce(async (opts) => {
      opts.onPromptHintsPrepared?.(hints)
      throw new Error('example failure')
    })
    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))
    expect((await getAllTasks())[0].promptHints).toEqual(hints)
    useStore.setState({ settings: { ...useStore.getState().settings, imagePromptHints: false } })
    expect(useStore.getState().tasks[0].promptHints).toEqual(hints)
    vi.mocked(callImageApi).mockImplementationOnce(async (opts) => {
      opts.onPromptHintsPrepared?.(undefined)
      return { images: [] }
    })
    await retryTask(useStore.getState().tasks[0])
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).not.toBe('running'))
    expect((await getAllTasks())[0].promptHints).toBeUndefined()
  })

  it('adds a new task created on a favorites page to the active collection', async () => {
    const collection = { id: 'collection-a', name: '收藏夹 A', createdAt: 1, updatedAt: 1 }
    const failed = task({ status: 'error', error: '上次失败' })
    useStore.setState({
      appMode: 'gallery',
      filterFavorite: true,
      activeFavoriteCollectionId: collection.id,
      favoriteCollections: [collection],
      defaultFavoriteCollectionId: collection.id,
      settings: { ...useStore.getState().settings, retryMode: 'new' },
      tasks: [failed],
      prompt: 'prompt',
      inputImages: [],
      params: { ...DEFAULT_PARAMS },
    })
    vi.mocked(callImageApi).mockResolvedValue({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })

    await retryTask(failed)
    expect(useStore.getState().tasks[0]).toMatchObject({ favoriteCollectionIds: [collection.id], isFavorite: true })
    await submitTask()
    expect(useStore.getState().tasks[0]).toMatchObject({ favoriteCollectionIds: [collection.id], isFavorite: true })

    useStore.setState({ settings: { ...useStore.getState().settings, saveTasksToActiveFavoriteCollection: false } })
    await submitTask()
    expect(useStore.getState().tasks[0].isFavorite).toBeUndefined()
    await vi.waitFor(() => expect(useStore.getState().tasks.every((item) => item.status !== 'running')).toBe(true))
  })

  it('keeps the source collections when retrying on the all favorites page', async () => {
    const collectionA = { id: 'collection-a', name: '收藏夹 A', createdAt: 1, updatedAt: 1 }
    const collectionB = { id: 'collection-b', name: '收藏夹 B', createdAt: 1, updatedAt: 1 }
    const failed = task({ status: 'error', error: '上次失败', favoriteCollectionIds: [collectionB.id], isFavorite: true })
    useStore.setState({
      appMode: 'gallery',
      filterFavorite: true,
      activeFavoriteCollectionId: ALL_FAVORITES_COLLECTION_ID,
      favoriteCollections: [collectionA, collectionB],
      defaultFavoriteCollectionId: collectionA.id,
      settings: { ...useStore.getState().settings, retryMode: 'new' },
      tasks: [failed],
    })
    vi.mocked(callImageApi).mockResolvedValue({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })

    await retryTask(failed)
    expect(useStore.getState().tasks[0]).toMatchObject({ favoriteCollectionIds: [collectionB.id], isFavorite: true })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).not.toBe('running'))
  })

  it('uses the default collection when the active one is deleted before a queued task starts', async () => {
    const collectionA = { id: 'collection-a', name: '收藏夹 A', createdAt: 1, updatedAt: 1 }
    const collectionB = { id: 'collection-b', name: '收藏夹 B', createdAt: 1, updatedAt: 1 }
    const firstRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi)
      .mockImplementationOnce(() => firstRequest.promise)
      .mockResolvedValue({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    useStore.setState({
      appMode: 'gallery',
      filterFavorite: true,
      activeFavoriteCollectionId: collectionB.id,
      favoriteCollections: [collectionA, collectionB],
      defaultFavoriteCollectionId: collectionA.id,
      settings: { ...useStore.getState().settings, showBatchPrompt: true, batchPromptEnabled: true, batchPromptMode: 'queue' },
      prompt: 'first\n\n\nsecond',
      inputImages: [],
      params: { ...DEFAULT_PARAMS },
    })

    void submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledOnce())
    expect(useStore.getState().tasks[0]).toMatchObject({ prompt: 'first', favoriteCollectionIds: [collectionB.id] })
    await deleteFavoriteCollection(collectionB.id)
    firstRequest.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })

    await vi.waitFor(() => expect(useStore.getState().batchProgress).toBeNull())
    expect(useStore.getState().tasks.find((item) => item.prompt === 'second')).toMatchObject({ favoriteCollectionIds: [collectionA.id], isFavorite: true })
  })

  it('creates a separate task for a failed one by default', async () => {
    const failed = task({ status: 'error', error: '上次失败' })
    useStore.setState({ settings: { ...useStore.getState().settings, retryMode: DEFAULT_SETTINGS.retryMode }, tasks: [failed] })
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await retryTask(failed)
    expect(useStore.getState().tasks).toHaveLength(2)
    expect(useStore.getState().tasks[0].id).not.toBe(failed.id)
    expect(useStore.getState().tasks[1]).toEqual(failed)
    request.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
  })

  it.each([
    ['sourceMode', { sourceMode: 'agent' as const, agentConversationId: 'conversation-1', agentRoundId: 'round-1' }],
    ['legacy conversation id', { agentConversationId: 'conversation-1' }],
  ])('always creates a gallery task when retrying an Agent task (%s)', async (_label, agentFields) => {
    const failed = task({ status: 'error', error: '上次失败', ...agentFields })
    useStore.setState({ settings: { ...useStore.getState().settings, retryMode: 'overwriteAll' }, tasks: [failed] })
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await retryTask(failed)
    expect(useStore.getState().tasks).toHaveLength(2)
    expect(useStore.getState().tasks[0].sourceMode).toBeUndefined()
    expect(useStore.getState().tasks[0].agentConversationId).toBeUndefined()
    expect(useStore.getState().tasks[1]).toEqual(failed)
    request.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
  })

  it('overwrites a successful task when retry mode allows any task', async () => {
    const original = task({ outputImages: ['old-output'], isFavorite: true })
    await putImage({ id: 'old-output', dataUrl: 'data:image/png;base64,old', source: 'generated', createdAt: 1 })
    useStore.setState({ settings: { ...useStore.getState().settings, alwaysShowRetryButton: true, retryMode: 'overwriteAll' }, tasks: [original] })
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await retryTask(original)
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0]).toMatchObject({ id: original.id, status: 'running', createdAt: original.createdAt, outputImages: [], isFavorite: true, elapsed: null })
    await vi.waitFor(async () => expect(await getImage('old-output')).toBeUndefined())
    request.resolve({ images: ['data:image/png;base64,new'], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
    expect(useStore.getState().tasks[0].outputImages).toHaveLength(1)
    expect(useStore.getState().tasks[0].outputImages[0]).not.toBe('old-output')
  })

  it('retries a failed task in place without losing its metadata', async () => {
    const failed = task({
      status: 'error',
      error: '上次失败',
      outputErrors: [{ requestIndex: 0, error: '上次失败' }],
      rawResponsePayload: '旧响应',
      asyncJob: { kind: 'custom', jobId: '旧任务', recoverable: false },
      falRequestId: '旧请求',
      falEndpoint: '旧 endpoint',
      favoriteCollectionIds: ['collection-1'],
      isFavorite: true,
    })
    await putDbTask(failed)
    useStore.setState({ tasks: [failed] })
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await retryTask(failed)
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledOnce())
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0]).toMatchObject({ id: failed.id, status: 'running', error: null, createdAt: failed.createdAt, favoriteCollectionIds: ['collection-1'], isFavorite: true })
    expect(useStore.getState().tasks[0].startedAt).toBeGreaterThan(failed.createdAt)
    expect(useStore.getState().tasks[0].rawResponsePayload).toBeUndefined()
    expect(useStore.getState().tasks[0].asyncJob).toBeUndefined()
    expect(useStore.getState().tasks[0].falRequestId).toBeUndefined()
    await retryTask(failed)
    expect(callImageApi).toHaveBeenCalledOnce()

    request.resolve({ images: ['data:image/png;base64,retried'], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0].outputImages).toHaveLength(1)
    await vi.waitFor(async () => expect((await getAllTasks()).map((item) => item.id)).toEqual([failed.id]))
  })

  it('ignores a late response from the failed attempt after an in-place retry', async () => {
    const oldRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const newRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => oldRequest.promise).mockImplementationOnce(() => newRequest.promise)
    // 第一轮仍在网络层执行，但界面已经判定超时。
    useStore.setState({ prompt: 'prompt', inputImages: [], params: { ...DEFAULT_PARAMS } })
    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledOnce())
    const original = useStore.getState().tasks[0]
    useStore.setState({ tasks: useStore.getState().tasks.map((item) => item.id === original.id ? { ...item, status: 'error', error: '超时' } : item) })
    await retryTask(original)
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(2))
    oldRequest.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks.find((item) => item.id === original.id)?.status).toBe('running'))
    newRequest.resolve({ images: ['data:image/png;base64,new'], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks.find((item) => item.id === original.id)?.status).toBe('done'))
    expect(useStore.getState().tasks.find((item) => item.id === original.id)?.outputImages).toHaveLength(1)
  })

  it('ignores a late failure and late stream previews from the replaced attempt', async () => {
    let emitOldPartial: () => void = () => {}
    const oldRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const newRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi)
      .mockImplementationOnce((opts) => {
        emitOldPartial = () => opts.onPartialImage?.({ image: 'data:image/png;base64,old-partial', requestIndex: 0 })
        return oldRequest.promise
      })
      .mockImplementationOnce(() => newRequest.promise)
    useStore.setState({ appMode: 'gallery', prompt: 'prompt', inputImages: [], params: { ...DEFAULT_PARAMS } })
    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledOnce())
    const original = useStore.getState().tasks[0]
    useStore.setState({ tasks: useStore.getState().tasks.map((item) => item.id === original.id ? { ...item, status: 'error', error: '超时' } : item) })
    await retryTask(original)
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(2))

    emitOldPartial()
    expect(useStore.getState().streamPreviews[original.id]).toBeUndefined()
    oldRequest.reject(new Error('旧请求失败'))
    await oldRequest.promise.catch(() => {})
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(useStore.getState().tasks[0]).toMatchObject({ id: original.id, status: 'running', error: null })
    expect(useStore.getState().tasks[0].streamPartialImageIds).toBeUndefined()
    expect(await getAllImageIds()).toEqual([])

    newRequest.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
  })

  it('does not show the Codex CLI prompt for a replaced attempt', async () => {
    const postProcess = deferred<string>()
    const newRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const setConfirmDialog = vi.fn()
    vi.mocked(callImageApi)
      .mockResolvedValueOnce({ images: ['data:image/png;base64,old'], actualParams: {}, actualParamsList: [], revisedPrompts: ['完全不同的提示词'] })
      .mockImplementationOnce(() => newRequest.promise)
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockImplementationOnce(() => postProcess.promise)
    useStore.setState({
      settings: {
        ...useStore.getState().settings,
        profiles: useStore.getState().settings.profiles.map((profile) => ({ ...profile, apiMode: 'responses', codexCli: false, transparentBackgroundMethod: 'local' })),
      },
      appMode: 'gallery',
      prompt: 'prompt',
      inputImages: [],
      params: { ...DEFAULT_PARAMS, output_format: 'png', background: 'transparent', transparent_output: true },
      dismissedCodexCliPrompts: [],
      setConfirmDialog,
    })
    await submitTask()
    // 旧请求已通过成功前检查，正在做透明背景后处理时被判定失败并重试
    await vi.waitFor(() => expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledOnce())
    const original = useStore.getState().tasks[0]
    useStore.setState({ tasks: useStore.getState().tasks.map((item) => item.id === original.id ? { ...item, status: 'error', error: '超时' } : item) })
    await retryTask(original)
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(2))

    postProcess.resolve('data:image/png;base64,old-transparent')
    await vi.waitFor(async () => expect(await getAllImageIds()).toEqual([]))
    expect(setConfirmDialog).not.toHaveBeenCalled()
    expect(useStore.getState().tasks[0]).toMatchObject({ id: original.id, status: 'running' })

    newRequest.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
  })

  it('shows a normal completion toast after retrying a batch task in place', async () => {
    const showToast = vi.fn()
    const secondRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi)
      .mockRejectedValueOnce(new Error('第一条失败'))
      .mockImplementationOnce(() => secondRequest.promise)
      .mockResolvedValueOnce({ images: ['data:image/png;base64,retried'], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    useStore.setState({
      settings: { ...useStore.getState().settings, showBatchPrompt: true, batchPromptEnabled: true, batchPromptMode: 'queue' },
      appMode: 'gallery',
      prompt: 'first\n\n\nsecond',
      inputImages: [],
      params: { ...DEFAULT_PARAMS },
      showToast,
    })
    void submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(2))
    const failed = useStore.getState().tasks.find((item) => item.status === 'error')!
    expect(useStore.getState().batchProgress).not.toBeNull()

    await retryTask(failed)
    await vi.waitFor(() => expect(useStore.getState().tasks.find((item) => item.id === failed.id)?.status).toBe('done'))
    expect(showToast).toHaveBeenCalledWith('生成完成，共 1 张图片', 'success')

    secondRequest.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().batchProgress).toBeNull())
  })

  it('still creates a separate task when retrying a successful one in failed-only mode', async () => {
    const original = task()
    useStore.setState({ tasks: [original] })
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await retryTask(original)
    expect(useStore.getState().tasks).toHaveLength(2)
    expect(useStore.getState().tasks[0].id).not.toBe(original.id)
    expect(useStore.getState().tasks[1]).toEqual(original)
    request.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
  })
})

describe('mask draft lifecycle in store actions', () => {
  beforeEach(() => {
    vi.mocked(callImageApi).mockReset().mockResolvedValue({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockReset().mockImplementation(async (dataUrl) => `transparent:${dataUrl}`)
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'test-key',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, transparentBackgroundMethod: 'local' })),
      },
      prompt: 'prompt',
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
      params: { ...DEFAULT_PARAMS },
      tasks: [],
      detailTaskId: null,
      lightboxImageId: null,
      lightboxImageList: [],
      showSettings: false,
      toast: null,
      confirmDialog: null,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('preserves an existing mask when quick edit-output adds outputs as references', async () => {
    const maskDraft = {
      targetImageId: imageA.id,
      maskDataUrl: 'data:image/png;base64,mask',
      updatedAt: 1,
    }
    useStore.setState({
      inputImages: [imageA],
      maskDraft,
    })

    await editOutputs(task({ outputImages: [imageA.id] }))

    expect(useStore.getState().maskDraft).toEqual(maskDraft)
  })

  it('clears an invalid mask draft when submit cannot find the mask target image', async () => {
    useStore.setState({
      inputImages: [imageA],
      maskDraft: {
        targetImageId: 'missing-image',
        maskDataUrl: 'data:image/png;base64,mask',
        updatedAt: 1,
      },
    })

    await submitTask()

    expect(useStore.getState().maskDraft).toBeNull()
  })

  it('shows a submitted toast after creating a gallery task', async () => {
    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    const state = useStore.getState()
    expect(state.tasks).toHaveLength(1)
    expect(state.showToast).toHaveBeenCalledWith('任务已提交', 'success')
  })

  it('does not apply the outer watchdog to concurrent Codex CLI custom requests', async () => {
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)
    const profile = {
      ...createDefaultOpenAIProfile({ id: 'custom-sync-profile', apiKey: 'custom-key', timeout: 1, codexCli: true }),
      provider: 'custom-sync',
    }
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        customProviders: [{
          id: 'custom-sync',
          name: 'Custom Sync',
          submit: { path: 'images/generations' },
        }],
        profiles: [profile],
        activeProfileId: profile.id,
      }),
      params: { ...DEFAULT_PARAMS, n: 2 },
    })
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledOnce())

    expect(setTimeoutSpy.mock.calls.some(([, delay]) => delay === 1000)).toBe(false)
    request.resolve({
      images: ['data:image/png;base64,success'],
      actualParams: { n: 1 },
      actualParamsList: [{ n: 1 }],
      revisedPrompts: [],
      failedRequests: [{ requestIndex: 1, error: 'The operation was aborted' }],
    })
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    expect(useStore.getState().tasks[0]).toMatchObject({
      outputErrors: [{ requestIndex: 1, error: 'The operation was aborted' }],
    })
    expect(useStore.getState().tasks[0].outputImages).toHaveLength(1)
    setTimeoutSpy.mockRestore()
  })

  it('stores decoded dimensions on the image without duplicating them in actual params', async () => {
    const { callImageApi } = await import('./providers/registry')
    vi.mocked(callImageApi).mockClear()
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,actual-1254x1254'],
      actualParams: { output_format: 'png' },
      actualParamsList: [{ output_format: 'png' }],
      revisedPrompts: [],
    })
    useStore.setState({
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '2048x2048' },
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    const [task] = useStore.getState().tasks
    expect(task.actualParams).toMatchObject({ output_format: 'png', n: 1 })
    expect(task.actualParamsByImage?.[task.outputImages[0]]).toMatchObject({ output_format: 'png' })
    await clearTasks()
    await clearImages()
  })

  it('discards API dimensions and persists decoded image dimensions separately', async () => {
    const { callImageApi } = await import('./providers/registry')
    vi.mocked(callImageApi).mockClear()
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,actual-1254x1254'],
      actualParams: { output_format: 'png', size: '1024x1024' },
      actualParamsList: [{ output_format: 'png', size: '1024x1024' }],
      revisedPrompts: [],
    })
    useStore.setState({
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, size: '2048x2048' },
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    const [task] = useStore.getState().tasks
    expect(task.actualParams?.size).toBeUndefined()
    expect(await getImage(task.outputImages[0])).toMatchObject({ width: 1254, height: 1254 })
    expect(task.actualParamsByImage?.[task.outputImages[0]].size).toBeUndefined()
    await clearTasks()
    await clearImages()
  })

  it('stores transparent background output after local post-processing', async () => {
    const { callImageApi } = await import('./providers/registry')
    vi.mocked(callImageApi).mockClear()
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockClear()
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,generated'],
      actualParams: { output_format: 'png' },
      actualParamsList: [{ output_format: 'png' }],
      revisedPrompts: [],
    })
    useStore.setState({
      prompt: '单主体贴纸素材',
      params: {
        ...DEFAULT_PARAMS,
        output_format: 'png',
        output_compression: null,
        background: 'transparent',
        transparent_output: true,
      },
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    expect(callImageApi).toHaveBeenCalledWith(expect.objectContaining({
      prompt: 'transparent:单主体贴纸素材',
      params: expect.objectContaining({
        output_format: 'png',
        output_compression: null,
        transparent_output: true,
      }),
    }))
    expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledWith('data:image/png;base64,generated')
    const [task] = useStore.getState().tasks
    expect(task).toMatchObject({
      prompt: '单主体贴纸素材',
      transparentOutput: true,
      transparentPrompt: 'transparent:单主体贴纸素材',
      status: 'done',
    })
    expect(task.transparentOriginalImages).toHaveLength(1)
    const outputImage = await getImage(task.outputImages[0])
    const originalImage = await getImage(task.transparentOriginalImages![0])
    expect(outputImage?.dataUrl).toBe('transparent:data:image/png;base64,generated')
    expect(originalImage?.dataUrl).toBe('data:image/png;base64,generated')
    await clearTasks()
    await clearImages()
  })

  it('stores locally post-processed transparent output as WebP', async () => {
    const { callImageApi } = await import('./providers/registry')
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/webp;base64,generated'],
      actualParams: { output_format: 'webp' },
      actualParamsList: [{ output_format: 'webp' }],
      revisedPrompts: [],
    })
    useStore.setState({
      prompt: '单主体贴纸素材',
      params: {
        ...DEFAULT_PARAMS,
        output_format: 'webp',
        output_compression: 25,
        background: 'transparent',
        transparent_output: true,
      },
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    expect(callImageApi).toHaveBeenCalledWith(expect.objectContaining({
      params: expect.objectContaining({
        output_format: 'webp',
        output_compression: 25,
        transparent_output: true,
      }),
    }))
    expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledWith(
      'data:image/webp;base64,generated',
      undefined,
      'webp',
      25,
    )
    await clearTasks()
    await clearImages()
  })

  it('keeps native transparent output unchanged and requests API transparency', async () => {
    const { callImageApi } = await import('./providers/registry')
    vi.mocked(callImageApi).mockClear()
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockClear()
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,native-transparent'],
      actualParams: { output_format: 'png' },
      actualParamsList: [{ output_format: 'png' }],
      revisedPrompts: [],
    })
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://api.example.com/v1', apiKey: 'test-key' },
      prompt: '透明玻璃瓶',
      params: {
        ...DEFAULT_PARAMS,
        output_format: 'png',
        background: 'transparent',
        transparent_output: true,
      },
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    expect(callImageApi).toHaveBeenCalledWith(expect.objectContaining({
      prompt: '透明玻璃瓶',
      nativeTransparentBackground: true,
    }))
    expect(removeKeyedBackgroundFromDataUrl).not.toHaveBeenCalled()
    const [task] = useStore.getState().tasks
    expect(task.transparentOutput).toBeUndefined()
    expect(task.transparentPrompt).toBeUndefined()
    expect(task.transparentOriginalImages).toBeUndefined()
    expect((await getImage(task.outputImages[0]))?.dataUrl).toBe('data:image/png;base64,native-transparent')
    await clearTasks()
    await clearImages()
  })

  it('falls back to the original output when transparent post-processing fails', async () => {
    const { callImageApi } = await import('./providers/registry')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(callImageApi).mockClear()
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockClear()
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockRejectedValueOnce(new Error('post-process failed'))
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,generated'],
      actualParams: { output_format: 'png' },
      actualParamsList: [{ output_format: 'png' }],
      revisedPrompts: [],
    })
    useStore.setState({
      prompt: '单主体贴纸素材',
      params: {
        ...DEFAULT_PARAMS,
        output_format: 'png',
        output_compression: null,
        background: 'transparent',
        transparent_output: true,
      },
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    const [task] = useStore.getState().tasks
    expect(task).toMatchObject({
      transparentOutput: true,
      status: 'done',
    })
    expect(task.transparentOriginalImages).toEqual([''])
    const outputImage = await getImage(task.outputImages[0])
    expect(outputImage?.dataUrl).toBe('data:image/png;base64,generated')
    warnSpy.mockRestore()
    await clearTasks()
    await clearImages()
  })

  it('supports transparent background post-processing for fal gallery tasks', async () => {
    const { callImageApi } = await import('./providers/registry')
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    vi.mocked(callImageApi).mockClear()
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockClear()
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,fal-generated'],
      actualParams: { output_format: 'png' },
      actualParamsList: [{ output_format: 'png' }],
      revisedPrompts: [],
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [{ ...falProfile, transparentBackgroundMethod: 'local' }],
        activeProfileId: falProfile.id,
      }),
      prompt: '单主体图标素材',
      params: {
        ...DEFAULT_PARAMS,
        output_format: 'png',
        background: 'transparent',
        transparent_output: true,
      },
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))

    expect(callImageApi).toHaveBeenCalledWith(expect.objectContaining({
      params: expect.objectContaining({
        output_format: 'png',
        transparent_output: true,
      }),
    }))
    expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledWith('data:image/png;base64,fal-generated')
    const [task] = useStore.getState().tasks
    expect(task.apiProvider).toBe('fal')
    expect(task.transparentOutput).toBe(true)
    expect(task.transparentOriginalImages).toHaveLength(1)
    await clearTasks()
    await clearImages()
  })

  it('preserves selected image mentions when replacing a mask target with an equivalent image id', () => {
    const replacement = { id: 'image-a-replacement', dataUrl: imageA.dataUrl }
    const prompt = `参考 ${getSelectedImageMentionLabel(0)} 生成`
    useStore.setState({
      prompt,
      inputImages: [imageA, imageB],
    })

    useStore.getState().setInputImages([replacement, imageB], {
      equivalentImageIds: { [imageA.id]: replacement.id },
    })

    const state = useStore.getState()
    expect(state.inputImages.map((img) => img.id)).toEqual([replacement.id, imageB.id])
    expect(state.prompt).toBe(prompt)
  })
})

describe('input persistence setting', () => {
  beforeEach(() => {
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      appMode: 'gallery',
      prompt: 'prompt',
      inputImages: [imageA],
      galleryInputDraft: null,
      agentConversations: [],
      activeAgentConversationId: null,
      agentInputDrafts: {},
      dismissedCodexCliPrompts: [],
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
    await useStore.getState().setPresetImportedSettings(previous)

    setPresetConfig(next)
    await useStore.getState().setPresetImportedSettings(next)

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
    await useStore.getState().setPresetImportedSettings(preset)

    setPresetConfig(null)
    await useStore.getState().setPresetImportedSettings({ customProviders: [], profiles: [] })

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

describe('agent conversation persistence', () => {
  beforeEach(async () => {
    await clearAgentConversations()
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
        await useStore.getState().setPresetImportedSettings(deployment)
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
        const save = vi.spyOn(await import('./lib/db'), 'putTask').mockRejectedValueOnce(new Error('写入中断'))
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
      await useStore.getState().setPresetImportedSettings(deployment)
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
        await useStore.getState().setPresetImportedSettings(preset)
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
    const saving = vi.spyOn(await import('./lib/db'), 'putTask').mockImplementationOnce(async (item) => {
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
      await useStore.getState().deleteAgentRound(removed.id, 'round')
      expect((await getAllAgentConversations()).some((item) => item.id === removed.id)).toBe(true)
      await useStore.getState().deleteAgentConversation(removed.id)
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

describe('Seedream concurrent tasks', () => {
  const profile = createDefaultOpenAIProfile({
    id: 'seedream-profile', provider: 'bytedance', model: 'doubao-seedream-5-5-261028',
    baseUrl: 'https://example.com/v1', apiKey: 'test-key', timeout: 1,
  })

  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    vi.mocked(callImageApi).mockReset()
    useStore.setState({
      settings: normalizeSettings({ profiles: [profile], activeProfileId: profile.id }),
      tasks: [], agentConversations: [], appMode: 'gallery', inputImages: [], maskDraft: null,
      prompt: 'prompt', params: { ...DEFAULT_PARAMS, n: 3 },
    })
  })

  it('lets direct child requests finish after the task timeout', async () => {
    vi.useFakeTimers()
    try {
      const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
      vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

      await submitTask()
      await vi.advanceTimersByTimeAsync(2000)
      const current = useStore.getState().tasks[0]
      expect(current.status).toBe('running')
      expect(hasInterruptibleOperations([current], [], null)).toBe(true)

      request.resolve({ images: ['data:image/png;base64,c3VjY2Vzcw=='], failedRequests: [{ requestIndex: 1, error: '请求超时' }] })
      await vi.advanceTimersByTimeAsync(1)
      expect(useStore.getState().tasks[0]).toMatchObject({
        status: 'done',
        outputImages: [expect.any(String)],
        outputErrors: [{ requestIndex: 1, error: '请求超时' }],
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it.each(['openai', 'bytedance'])('%s 兼容异步任务正常完成和重启恢复保存相同的输出', async (provider) => {
    const compatible = { ...profile, provider }
    useStore.setState({ params: { ...DEFAULT_PARAMS, n: 1 }, settings: normalizeSettings({ profiles: [compatible], activeProfileId: compatible.id }) })
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => init?.method === 'POST'
      ? Response.json({ data: [{ task_id: 'job-1' }] })
      : Response.json({ data: { status: 'completed', result: { images: [
        { url: 'data:image/png;base64,YQ==' }, { url: 'data:image/png;base64,Yg==' },
      ] } } }))
    try {
      const api = await vi.importActual<typeof import('./providers/registry')>('./providers/registry')
      vi.mocked(callImageApi).mockImplementationOnce(api.callImageApi)
      await submitTask()
      await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
      const online = useStore.getState().tasks[0]
      expect(online.actualParams).toEqual({ n: 2 })
      await putDbTask(task({
        id: 'restarted', status: 'running', apiProvider: compatible.provider, apiProfileId: compatible.id,
        apiModel: compatible.model, customTaskId: 'job-1', params: online.params,
      }))
      await initStore()
      await vi.waitFor(() => expect(useStore.getState().tasks.find((task) => task.id === 'restarted')?.status).toBe('done'))
      const recovered = (await getAllTasks()).find((task) => task.id === 'restarted')!
      expect(recovered.actualParams).toEqual(online.actualParams)
      const readOutputs = (task: TaskRecord) => Promise.all(task.outputImages.map(async (id) => (await getImage(id))?.dataUrl))
      const expected = ['data:image/png;base64,YQ==', 'data:image/png;base64,Yg==']
      expect(await readOutputs(online)).toEqual(expected)
      expect(await readOutputs(recovered)).toEqual(expected)
      expect(recovered.downloadedImageUrls).toEqual(online.downloadedImageUrls)
      expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1)
    } finally {
      fetch.mockRestore()
    }
  })

  it('recovers all images from one saved custom batch ID without submitting again', async () => {
    const customProfile = { ...profile, provider: 'custom-async' }
    useStore.setState({ settings: normalizeSettings({
      profiles: [customProfile], activeProfileId: customProfile.id,
      customProviders: [{
        id: 'custom-async', name: '测试',
        submit: { path: 'submit', body: { n: '$params.n' }, taskIdPath: 'id' },
        poll: { path: 'jobs/{task_id}', statusPath: 'status', successValues: ['done'],
          failureValues: ['failed'], result: { b64JsonPaths: ['data.*.b64_json'] } },
      }],
    }) })
    await putDbTask(task({
      id: 'seedream-recover', apiProvider: customProfile.provider, apiProfileId: profile.id, apiModel: profile.model,
      status: 'running', params: { ...DEFAULT_PARAMS, n: 3 }, customTaskId: 'job-1',
    }))
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      expect(String(input)).toBe('https://example.com/v1/jobs/job-1')
      expect(init?.method).toBe('GET')
      return Response.json({ status: 'done', data: Array.from({ length: 3 }, () => ({ b64_json: 'c3VjY2Vzcw==' })) })
    })
    try {
      await initStore()
      await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
      expect(fetchMock).toHaveBeenCalledOnce()
      const recovered = (await getAllTasks())[0]
      expect(recovered.outputImages).toHaveLength(3)
      expect(recovered.asyncJob).toEqual({ kind: 'custom', jobId: 'job-1', recoverable: false })
    } finally {
      fetchMock.mockRestore()
    }
  })
})

describe('custom task deletion cancels polling', () => {
  const profile = createDefaultOpenAIProfile({
    id: 'cancel-profile', provider: 'custom-async', model: 'seedream-5.5',
    baseUrl: 'https://example.com/v1', apiKey: 'test-key',
  })
  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    useStore.setState({
      settings: normalizeSettings({
        profiles: [profile], activeProfileId: profile.id,
        customProviders: [{
          id: 'custom-async', name: '测试',
          submit: { path: 'submit', taskIdPath: 'id' },
          poll: { path: 'jobs/{task_id}', intervalSeconds: 1, statusPath: 'status',
            successValues: ['done'], failureValues: ['failed'], result: { b64JsonPaths: ['data.*.b64_json'] } },
        }],
      }),
      tasks: [], agentConversations: [], appMode: 'gallery', prompt: 'test',
      params: DEFAULT_PARAMS, inputImages: [], maskDraft: null, galleryInputDraft: null,
    })
  })

  it.each(['submitted', 'recovered', 'inflight', 'clear'])('stops %s polling and keeps deleted tasks absent', async (mode) => {
    vi.useFakeTimers()
    let pollingSignal: AbortSignal | undefined
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method === 'POST') return Response.json({ id: 'job-1' })
      pollingSignal = init?.signal ?? undefined
      if (mode === 'inflight') return new Promise<Response>((_, reject) => {
        pollingSignal?.addEventListener('abort', () => reject(pollingSignal?.reason), { once: true })
      })
      return Response.json({ status: 'pending' })
    })
    try {
      if (mode === 'submitted') {
        const api = await vi.importActual<typeof import('./providers/registry')>('./providers/registry')
        vi.mocked(callImageApi).mockImplementationOnce(api.callImageApi)
        await submitTask()
      } else {
        await putDbTask(task({
          id: 'cancel-task', apiProvider: profile.provider, apiProfileId: profile.id, apiModel: profile.model,
          status: 'running', customTaskId: 'job-1',
        }))
        await initStore()
      }
      await vi.advanceTimersByTimeAsync(1)
      expect(pollingSignal).toBeDefined()
      expect(pollingSignal?.aborted).toBe(false)
      const callsBeforeDeletion = fetchMock.mock.calls.length
      const removal = mode === 'clear'
        ? clearData({ clearConfig: false, clearTasks: true })
        : removeTask(useStore.getState().tasks[0])
      expect(useStore.getState().tasks).toEqual([])
      expect(pollingSignal?.aborted).toBe(true)
      await removal
      await vi.advanceTimersByTimeAsync(10000)
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeDeletion)
      expect(await getAllTasks()).toEqual([])
      expect(useStore.getState().tasks).toEqual([])
    } finally {
      fetchMock.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('fal task recovery', () => {
  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    vi.mocked(getFalQueuedImageResult).mockReset().mockResolvedValue({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    vi.mocked(callAgentResponsesApi).mockReset().mockResolvedValue({ text: '', images: [], outputItems: [], responseId: 'response-default' })
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockReset().mockImplementation(async (dataUrl) => `transparent:${dataUrl}`)
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [falProfile],
        activeProfileId: falProfile.id,
      }),
      tasks: [],
      inputImages: [],
      galleryInputDraft: null,
      agentConversations: [],
      showToast: vi.fn(),
    })
  })

  it('persists interrupted fal submissions and polls only the complete receipt after restart', async () => {
    const base = task({ status: 'running', apiProvider: 'fal', apiProfileId: 'fal-profile', finishedAt: null, elapsed: null })
    await putDbTask({ ...base, id: 'example-no-receipt' })
    await putDbTask({ ...base, id: 'example-no-endpoint', falRequestId: 'example-request' })
    await putDbTask({ ...base, id: 'example-complete', falRequestId: 'example-request', falEndpoint: 'example/queue' })
    await initStore()
    await vi.waitFor(() => expect(useStore.getState().tasks.find((t) => t.id === 'example-complete')?.status).toBe('done'))
    expect(getFalQueuedImageResult).toHaveBeenCalledTimes(1)
    const saved = await getAllTasks()
    for (const id of ['example-no-receipt', 'example-no-endpoint']) {
      expect(saved.find((t) => t.id === id)).toMatchObject({ status: 'error', error: '请求中断', finishedAt: expect.any(Number) })
    }
  })

  it.each(['成功', '失败'])('旧回执迟到%s时保留同一任务的新回执', async (outcome) => {
    const pending = task({ id: 'example-pending', status: 'running', apiProvider: 'fal', apiProfileId: 'fal-profile', falRequestId: 'old', falEndpoint: 'example/queue' })
    const response = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => response.promise)
    await putDbTask(pending)
    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalledOnce())
    const replacement = { ...pending, falRequestId: 'new' }
    useStore.setState({ tasks: [replacement] })
    await putDbTask(replacement)
    if (outcome === '成功') response.resolve({ images: ['data:image/png;base64,example'] })
    else response.reject(new Error('旧请求失败'))
    await response.promise.catch(() => {})
    expect(useStore.getState().tasks).toEqual([replacement])
    expect(await getAllTasks()).toEqual([replacement])
    expect(await getAllImageIds()).toEqual([])
  })

  it('恢复期间删除任务后清理正在写入的结果图片', async () => {
    const pending = task({ id: 'example-pending', status: 'running', apiProvider: 'fal', apiProfileId: 'fal-profile', falRequestId: 'req', falEndpoint: 'example/queue' })
    const write = vi.mocked(storeImageWithSize).getMockImplementation()!
    const entered = deferred<void>()
    const release = deferred<void>()
    const stored = deferred<string>()
    vi.mocked(storeImageWithSize).mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      const result = await write(...args)
      stored.resolve(result.id)
      return result
    })
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({ images: ['data:image/png;base64,example'] })
    await putDbTask(pending)
    await initStore()
    await entered.promise
    try {
      await removeTask(pending)
    } finally {
      release.resolve()
    }
    const id = await stored.promise
    await vi.waitFor(() => expect(deleteDbImage).toHaveBeenCalledWith(id))
    expect(await getImage(id)).toBeUndefined()
    expect(await getAllTasks()).toEqual([])
    expect(useStore.getState().tasks).toEqual([])
  })

  it('applies transparent post-processing when a fal task recovers', async () => {
    const falTask = task({
      id: 'fal-transparent-task',
      apiProvider: 'fal',
      apiProfileId: 'fal-profile',
      apiProfileName: 'fal',
      apiModel: 'fal-model',
      params: {
        ...DEFAULT_PARAMS,
        output_format: 'png',
        background: 'transparent',
        transparent_output: true,
      },
      transparentOutput: true,
      transparentPrompt: 'transparent:prompt',
      status: 'error',
      error: '连接已断开，等待自动恢复',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      finishedAt: null,
      elapsed: null,
    })
    await putDbTask(falTask)
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({
      images: ['data:image/png;base64,fal-recovered'],
      searchGrounding: [{ sources: [{ uri: 'https://example.com/source', title: 'Source' }] }],
      actualParams: { output_format: 'png' },
      actualParamsList: [{ output_format: 'png' }],
      revisedPrompts: [],
    })

    await initStore()
    await vi.waitFor(() => {
      expect(useStore.getState().tasks.find((item) => item.id === falTask.id)).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false } })
    })

    expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledWith('data:image/png;base64,fal-recovered')
    const recovered = useStore.getState().tasks.find((item) => item.id === falTask.id)
    expect(recovered).toMatchObject({
      status: 'done',
      asyncJob: { kind: 'fal', recoverable: false },
      transparentOutput: true,
    })
    expect(recovered?.transparentOriginalImages).toHaveLength(1)
    expect(recovered?.searchGrounding).toEqual([{ sources: [{ uri: 'https://example.com/source', title: 'Source' }] }])
    const outputImage = await getImage(recovered!.outputImages[0])
    const originalImage = await getImage(recovered!.transparentOriginalImages![0])
    expect(outputImage?.dataUrl).toBe('transparent:data:image/png;base64,fal-recovered')
    expect(originalImage?.dataUrl).toBe('data:image/png;base64,fal-recovered')
  })

  it('deletes a normalized error round with an in-flight recoverable task without reviving it', async () => {
    const agentTask = task({
      id: 'agent-restart-task',
      apiProvider: 'fal',
      apiProfileId: 'fal-profile',
      apiProfileName: 'fal',
      apiModel: 'fal-model',
      status: 'error',
      error: '等待自动恢复',
      falRequestId: 'restart-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '重启恢复',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '重启恢复', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    const recovery = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => recovery.promise)
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalledTimes(1))
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({
      status: 'error',
      error: '上次请求已中断',
    })

    const result = await useStore.getState().deleteAgentRound('conversation-a', 'round-a')

    expect(result).toBe('deleted')
    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])

    recovery.resolve({
      images: ['data:image/png;base64,late-recovery'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    await recovery.promise
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])
    expect(await getAllImageIds()).toEqual([])
  })

  it('continues an Agent round after all fal image tasks recover', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    const polling = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => polling.promise)
    const recoveredImages = {
      images: ['data:image/png;base64,agent-recovered', 'data:image/png;base64,extra'],
      remoteOutputs: [{ requestIndex: 2, url: 'https://example.com/extra.png' }],
      actualParamsList: [{ quality: 'high' as const }, {}],
      revisedPrompts: [],
    }
    const continuation = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => continuation.promise)
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: conversation.id,
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalled())
    await retryAgentMessage(conversation.id, 'round-a', 'assistant')
    expect(useStore.getState().agentConversations[0].rounds).toHaveLength(1)
    expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('running')
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    polling.resolve(recoveredImages)
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'running', error: null })
    expect(await useStore.getState().deleteAgentRound(conversation.id, 'round-a')).toBe('running')
    continuation.resolve({
      text: '已完成。',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '已完成。' }] }],
      responseId: 'response-done',
    })
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0]?.rounds[0]?.status).toBe('done'))

    const recoveredTask = useStore.getState().tasks.find((item) => item.id === agentTask.id)
    expect(recoveredTask).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false }, actualParams: { n: 1, quality: 'high' } })
    expect(recoveredTask?.outputImages).toHaveLength(1)
    expect(recoveredTask?.remoteOutputs).toBeUndefined()
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    const agentInputJson = JSON.stringify(vi.mocked(callAgentResponsesApi).mock.calls[0][0].input)
    expect(agentInputJson).toContain('function_call_output')
    expect(agentInputJson).toContain('\\"status\\":\\"done\\"')
    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'done', error: null, responseId: 'response-done' })
    expect(round.responseOutput).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'function_call_output', call_id: 'tool-a' }),
    ]))
  })

  it('serializes restored reply branches and releases rounds with incomplete recovery data', async () => {
    const text = createDefaultOpenAIProfile({ apiKey: 'text-key', apiMode: 'responses' })
    const fal = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const ids = ['first', 'second', 'broken']
    const conversation = agentConversation({
      activeRoundId: 'first',
      rounds: ids.map((id) => ({
        id, index: 1, userBranchId: 'group', userMessageId: `user-${id}`, parentRoundId: null,
        prompt: '画图', inputImageIds: [], outputTaskIds: [`task-${id}`],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: id === 'broken' ? 'missing' : id, arguments: '{}' }],
        status: 'running', error: null, createdAt: 1, finishedAt: null,
      })),
      messages: ids.map((id) => ({ id: `user-${id}`, role: 'user', content: '画图', roundId: id, createdAt: 1 })),
    })
    useStore.setState({ settings: normalizeSettings({
      ...DEFAULT_SETTINGS, profiles: [text, fal], activeProfileId: text.id,
      agentApiConfigMode: 'hybrid', agentTextProfileId: text.id, agentImageProfileId: fal.id,
    }) })
    await putAgentConversation(conversation)
    for (const id of ids) {
      await putDbTask(task({ id: `task-${id}`, apiProvider: 'fal', apiProfileId: fal.id, status: 'error',
        falRequestId: id, falEndpoint: 'fal', falRecoverable: true, sourceMode: 'agent',
        agentConversationId: conversation.id, agentRoundId: id, agentToolCallId: id }))
    }
    vi.mocked(getFalQueuedImageResult).mockResolvedValue({ images: [imageA.dataUrl], actualParams: {}, actualParamsList: [{}], revisedPrompts: [] })
    const firstReply = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => firstReply.promise)
    await initStore()
    await vi.waitFor(() => expect(useStore.getState().tasks.every((task) => task.status === 'done')).toBe(true))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    firstReply.resolve({ text: '完成', images: [], outputItems: [], responseId: 'first' })
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds.map((round) => round.status)).toEqual(['done', 'done', 'error']))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(2)
  })

  it('records recovered Agent tool failures without continuing the Agent round', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    vi.mocked(getFalQueuedImageResult).mockRejectedValueOnce(new Error('quota exceeded'))
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations[0]?.rounds[0]).toMatchObject({ status: 'error', error: 'quota exceeded' })
    })

    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    const failedTask = useStore.getState().tasks.find((item) => item.id === agentTask.id)
    expect(failedTask).toMatchObject({ status: 'error', error: 'quota exceeded', asyncJob: { kind: 'fal', recoverable: false } })
    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'error', error: 'quota exceeded' })
    const toolOutput = round.responseOutput?.find((item) => item.type === 'function_call_output')
    expect(toolOutput).toMatchObject({ call_id: 'tool-a' })
    expect(toolOutput?.output).toContain('"status":"error"')
    expect(toolOutput?.output).toContain('quota exceeded')
  })

  it('does not call Agent again when recovered tasks already reached the tool limit', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'limit-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({
      images: ['data:image/png;base64,agent-recovered-limit'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 1,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: conversation.id,
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0]?.rounds[0]?.status).toBe('done'))

    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'done', error: null })
    expect(useStore.getState().agentConversations[0].messages.find((message) => message.id === 'assistant-a')?.content).toContain('已达到最大工具调用次数（1）')
  })

  it('does not continue a stopped Agent round when a recoverable fal task later completes', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'error',
        error: '已停止生成。',
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '已停止生成。', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({
      images: ['data:image/png;base64,agent-recovered-after-stop'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => {
      expect(useStore.getState().tasks.find((item) => item.id === agentTask.id)).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false } })
    })

    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    expect(useStore.getState().tasks.find((item) => item.id === agentTask.id)).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false } })
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'error', error: '已停止生成。' })
  })

  it.each(['success', 'error', 'deleted'])('does not overwrite a stopped Agent task after a late fal %s', async (result) => {
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: 'fal-profile',
      apiProfileName: 'fal',
      apiModel: 'fal-model',
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const recovery = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => recovery.promise)
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: '{}' }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    useStore.setState({
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalledTimes(1))
    expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('running')
    if (result === 'deleted') await useStore.getState().deleteAgentConversation('conversation-a')
    else stopAgentResponse('conversation-a')
    if (result === 'error') recovery.reject(new Error('fal returned an error'))
    else recovery.resolve({
      images: ['data:image/png;base64,should-not-write'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    await recovery.promise.catch(() => {})
    await vi.waitFor(() => {
      expect(useStore.getState().tasks[0]).toMatchObject({ status: 'error', error: '已停止生成。', asyncJob: { kind: 'fal', recoverable: false } })
    })

    expect(useStore.getState().tasks[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
      asyncJob: { kind: 'fal', recoverable: false },
      outputImages: [],
    })
  })

  it('clears recoverable Agent image tasks when stopping the Agent round', () => {
    const agentTask = task({
      id: 'agent-fal-task',
      apiProvider: 'fal',
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
    })
    useStore.setState({
      tasks: [agentTask],
      activeAgentConversationId: 'conversation-a',
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: 'round-a',
        rounds: [{
          id: 'round-a',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-a',
          assistantMessageId: 'assistant-a',
          prompt: '画一只猫',
          inputImageIds: [],
          outputTaskIds: [agentTask.id],
          status: 'running',
          error: null,
          createdAt: 1,
          finishedAt: null,
        }],
        messages: [
          { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
          { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
        ],
      })],
      showToast: vi.fn(),
    })

    stopAgentResponse('conversation-a')

    expect(useStore.getState().tasks[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
      asyncJob: { kind: 'fal', recoverable: false },
    })
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
    })
  })
})

describe('agent conversation creation', () => {
  beforeEach(() => {
    useStore.setState({
      agentConversations: [],
      activeAgentConversationId: null,
      agentSidebarCollapsed: false,
      agentEditingRoundId: null,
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

describe('agent round deletion', () => {
  function setupReplies() {
    const rounds: AgentConversation['rounds'] = ['first', 'variant', 'followup', 'other'].map((id) => ({
      id, index: id === 'followup' ? 2 : 1, parentRoundId: id === 'followup' ? 'first' : null,
      userMessageId: `user-${id}`, assistantMessageId: `reply-${id}`,
      ...(id === 'variant' ? { userBranchId: 'user-first' } : {}),
      prompt: id, inputImageIds: [], outputTaskIds: [`task-${id}`],
      responseId: `response-${id}`, responseOutput: [{ type: 'message', content: [{ type: 'output_text', text: id }] }],
      status: 'done', error: null, createdAt: 1, finishedAt: 2,
    }))
    const conversation = agentConversation({
      activeRoundId: 'variant',
      visitedRoundIds: ['followup', 'first', 'variant'],
      rounds,
      messages: rounds.flatMap((round) => [
        { id: round.userMessageId, roundId: round.id, role: 'user' as const, content: round.prompt, createdAt: 1 },
        { id: round.assistantMessageId!, roundId: round.id, role: 'assistant' as const, content: round.id, createdAt: 2 },
      ]),
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: rounds.map((round) => task({ id: round.outputTaskIds[0], agentRoundId: round.id })),
    })
    return conversation
  }

  it('deletes every reply to the selected input and preserves followups and other inputs', async () => {
    const conversation = setupReplies()
    expect(await useStore.getState().deleteAgentRound(conversation.id, 'variant')).toBe('deleted')
    const updated = useStore.getState().agentConversations[0]
    expect(updated.rounds.map((round) => round.id)).toEqual(['followup', 'other'])
    expect(updated.rounds[0]).toMatchObject({ parentRoundId: null, index: 1 })
    expect(updated.messages.map((message) => message.roundId)).toEqual(['followup', 'followup', 'other', 'other'])
    expect(updated.visitedRoundIds).toEqual(['followup'])
    expect(useStore.getState().tasks.map((task) => task.id)).toEqual(['task-followup', 'task-other'])
  })

  it('removes only the selected reply leaf and switches to the surviving reply path', async () => {
    const conversation = setupReplies()
    useStore.setState({ appMode: 'agent', activeAgentConversationId: conversation.id, agentEditingRoundId: null, agentInputDrafts: {} })
    useStore.getState().setPrompt('只发给当前分支')
    useStore.getState().setInputImages([imageA])
    expect(await useStore.getState().deleteAgentAssistantMessage(conversation.id, 'reply-variant')).toBe('deleted')
    const updated = useStore.getState().agentConversations[0]
    expect(updated.rounds.map((round) => round.id)).toEqual(['first', 'followup', 'other'])
    expect(useStore.getState()).toMatchObject({ prompt: '', inputImages: [] })
    expect(updated.activeRoundId).toBe('followup')
    expect(updated.visitedRoundIds).not.toContain('variant')
    expect(useStore.getState().tasks.map((task) => task.id)).toEqual(['task-first', 'task-followup', 'task-other'])
  })

  it.each(['user', 'assistant'] as const)('isolates %s deletion when imported conversations reuse round and message IDs', async (role) => {
    const a = setupReplies()
    const variant = a.rounds[1]
    variant.outputTaskIds.push('shared-legacy')
    const b = agentConversation({
      id: 'conversation-b', activeRoundId: variant.id,
      rounds: [{ ...variant, outputTaskIds: ['task-b', 'legacy-b', 'shared-legacy'] }],
      messages: a.messages.filter((message) => message.roundId === variant.id)
        .map((message) => ({ ...message, outputTaskIds: ['task-b', 'legacy-b', 'shared-legacy'] })),
    })
    const tasks = [
      ...useStore.getState().tasks,
      task({ id: 'task-b', agentConversationId: b.id, agentRoundId: variant.id, agentMessageId: variant.assistantMessageId }),
      task({ id: 'shared-legacy' }),
      task({ id: 'legacy-b', agentRoundId: variant.id, agentMessageId: variant.assistantMessageId }),
    ]
    await clearTasks()
    await clearAgentConversations()
    useStore.setState({ tasks: [], agentConversations: [], activeAgentConversationId: null })
    expect(await importData(importFile({
      version: 3, exportedAt: new Date(0).toISOString(), tasks, agentConversations: [a, b], imageFiles: {},
    }), { importConfig: false, importTasks: true })).toBe(true)
    const key = agentDraftKey(b.id, 'edit', variant.id)
    const draft = { prompt: 'B 编辑中的内容', inputImages: [], maskDraft: null, maskEditorImageId: null }
    useStore.setState({
      appMode: 'agent', activeAgentConversationId: b.id, agentEditingRoundId: variant.id,
      agentInputDrafts: { [key]: draft }, prompt: draft.prompt,
    })
    const savedB = useStore.getState().agentConversations.find((item) => item.id === b.id)!
    expect(getAgentConversationTaskIds(a, tasks)).not.toContain('task-b')
    expect(getAgentConversationTaskIds(a, tasks)).not.toContain('legacy-b')
    expect(getAgentConversationTaskIds(a, tasks, [a, b])).not.toContain('shared-legacy')
    const result = role === 'user'
      ? await useStore.getState().deleteAgentRound(a.id, variant.id)
      : await useStore.getState().deleteAgentAssistantMessage(a.id, variant.assistantMessageId!)
    expect(result).toBe('deleted')
    const remaining = (await getAllTasks()).map((item) => item.id)
    expect(remaining).toEqual(expect.arrayContaining(['task-b', 'legacy-b', 'shared-legacy']))
    expect(remaining).not.toContain('task-variant')
    expect((await getAllAgentConversations()).find((item) => item.id === b.id)).toEqual(savedB)
    expect(useStore.getState()).toMatchObject({
      agentEditingRoundId: variant.id, agentInputDrafts: { [key]: draft }, prompt: draft.prompt,
    })
  })

  it('keeps separate replay prompts for imported conversations that share a legacy task', async () => {
    const conversation = setupReplies()
    const other = agentConversation({ id: 'other', rounds: [conversation.rounds[0], conversation.rounds[2]], activeRoundId: 'followup' })
    const prompt = '参考 @第2轮图1'
    useStore.setState({
      agentConversations: [conversation, other],
      tasks: useStore.getState().tasks.map((item) => ({ ...item, prompt })),
    })
    const original = useStore.getState().tasks.find((item) => item.id === 'task-followup')!
    await putDbTask(original)
    expect(await useStore.getState().deleteAgentRound(conversation.id, 'first')).toBe('deleted')
    const stored = await getAllAgentConversations()
    const affected = stored.find((item) => item.id === conversation.id)!.rounds.find((item) => item.id === 'followup')!
    expect(affected.outputTaskPrompts).toEqual({ 'task-followup': '参考 @第1轮图1' })
    expect((await getAllTasks()).find((item) => item.id === 'task-followup')?.prompt).toBe(prompt)
    expect(useStore.getState().agentConversations.find((item) => item.id === other.id)).toEqual(other)
  })

  it('persists renumbered descendant prompts with the conversation when deleting its parent', async () => {
    const conversation = setupReplies()
    const prompt = '参考 @第2轮图1'
    const tasks = useStore.getState().tasks.map((item) => ({ ...item, prompt }))
    await Promise.all(tasks.map((item) => putDbTask(item)))
    useStore.setState({ tasks })
    expect(await useStore.getState().deleteAgentRound(conversation.id, 'first')).toBe('deleted')
    const stored = await getAllTasks()
    expect(stored.find((item) => item.id === 'task-followup')?.prompt).toBe('参考 @第1轮图1')
    expect(stored.find((item) => item.id === 'task-other')?.prompt).toBe(prompt)
    expect((await getAllAgentConversations()).find((item) => item.id === conversation.id)?.rounds[0].index).toBe(1)
  })

  it('keeps the original input and its followup when deleting their intermediate reply', async () => {
    const conversation = setupReplies()
    expect(await useStore.getState().deleteAgentAssistantMessage(conversation.id, 'reply-first')).toBe('deleted')
    const updated = useStore.getState().agentConversations[0]
    expect(updated.rounds[0]).toMatchObject({ id: 'first', assistantMessageId: undefined, responseId: undefined, responseOutput: undefined, outputTaskIds: [] })
    expect(updated.rounds[1]).toEqual(conversation.rounds[1])
    expect(updated.rounds[2].parentRoundId).toBe('first')
    expect(updated.messages.map((message) => message.id)).toContain('user-first')
    expect(updated.messages.map((message) => message.id)).not.toContain('reply-first')
    expect(useStore.getState().tasks.map((task) => task.id)).toEqual(['task-variant', 'task-followup', 'task-other'])
  })

  it('renumbers later rounds and remaps image mentions after deleting a middle round', () => {
    const conversation = agentConversation({
      activeRoundId: 'round-3',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          assistantMessageId: 'assistant-1',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: ['task-1'],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          assistantMessageId: 'assistant-2',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-2'],
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
        {
          id: 'round-3',
          index: 3,
          parentRoundId: 'round-2',
          userMessageId: 'user-3',
          assistantMessageId: 'assistant-3',
          prompt: '第三轮',
          inputImageIds: [],
          outputTaskIds: ['task-3'],
          status: 'done',
          error: null,
          createdAt: 5,
          finishedAt: 6,
        },
      ],
      messages: [
        { id: 'user-1', role: 'user', content: '第一轮', roundId: 'round-1', createdAt: 1 },
        { id: 'assistant-1', role: 'assistant', content: '完成', roundId: 'round-1', createdAt: 2 },
        { id: 'user-2', role: 'user', content: '第二轮', roundId: 'round-2', createdAt: 3 },
        { id: 'assistant-2', role: 'assistant', content: '完成', roundId: 'round-2', createdAt: 4 },
        { id: 'user-3', role: 'user', content: '参考 @第1轮图1、@第2轮图1、@第3轮图1', roundId: 'round-3', createdAt: 5 },
        { id: 'assistant-3', role: 'assistant', content: '完成', roundId: 'round-3', createdAt: 6 },
      ],
    })

    const deleted = deleteAgentRoundFromConversation(conversation, 'round-2', 10)

    expect(deleted.rounds.map((round) => ({ id: round.id, index: round.index, parentRoundId: round.parentRoundId }))).toEqual([
      { id: 'round-1', index: 1, parentRoundId: null },
      { id: 'round-3', index: 2, parentRoundId: 'round-1' },
    ])
    expect(deleted.messages.map((message) => message.id)).toEqual(['user-1', 'assistant-1', 'user-3', 'assistant-3'])
    expect(deleted.messages.find((message) => message.id === 'user-3')?.content).toBe('参考 @第1轮图1、@已删除轮次图1、@第2轮图1')
    expect(deleted.activeRoundId).toBe('round-3')
    expect(deleted.updatedAt).toBe(10)
  })

  it('can remap draft mentions using the old and new active paths after deletion', () => {
    const conversation = agentConversation({
      activeRoundId: 'round-3',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: ['task-1'],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-2'],
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
        {
          id: 'round-3',
          index: 3,
          parentRoundId: 'round-2',
          userMessageId: 'user-3',
          prompt: '第三轮',
          inputImageIds: [],
          outputTaskIds: ['task-3'],
          status: 'done',
          error: null,
          createdAt: 5,
          finishedAt: 6,
        },
      ],
      messages: [],
    })
    const oldPath = getActiveAgentRounds(conversation)
    const deleted = deleteAgentRoundFromConversation(conversation, 'round-2', 10)
    const newPath = getActiveAgentRounds(deleted)

    expect(remapAgentRoundMentionsForPathChange('继续参考 @第1轮图1、@第2轮图1、@第3轮图1', oldPath, newPath))
      .toBe('继续参考 @第1轮图1、@已删除轮次图1、@第2轮图1')
  })

  it('deletes a round and tasks added after the confirmation snapshot from the latest state', async () => {
    const deleteRound = useStore.getState().deleteAgentRound
    const latestConversation = agentConversation({
      activeRoundId: 'round-3',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-before-confirm'],
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
        {
          id: 'round-3',
          index: 3,
          parentRoundId: 'round-2',
          userMessageId: 'user-3',
          prompt: '第三轮',
          inputImageIds: [],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 5,
          finishedAt: 6,
        },
      ],
      messages: [
        { id: 'user-1', role: 'user', content: '第一轮', roundId: 'round-1', createdAt: 1 },
        { id: 'user-2', role: 'user', content: '第二轮', roundId: 'round-2', createdAt: 3 },
        { id: 'user-3', role: 'user', content: '保留 @第3轮图1', roundId: 'round-3', createdAt: 5 },
      ],
    })
    const unrelatedConversation = agentConversation({ id: 'conversation-b', title: '并发新增对话' })
    useStore.setState({
      appMode: 'agent',
      agentConversations: [latestConversation, unrelatedConversation],
      activeAgentConversationId: latestConversation.id,
      prompt: '继续参考 @第1轮图1、@第2轮图1、@第3轮图1',
      agentInputDrafts: {
        [latestConversation.id]: {
          prompt: '草稿参考 @第2轮图1 和 @第3轮图1',
          inputImages: [imageA],
          maskDraft: null,
          maskEditorImageId: null,
          updatedAt: 99,
        },
      },
      agentEditingRoundId: 'round-2',
      tasks: [
        task({ id: 'task-before-confirm', sourceMode: 'agent', agentConversationId: latestConversation.id, agentRoundId: 'round-2' }),
        task({ id: 'task-unrelated' }),
      ],
    })
    useStore.setState((state) => ({
      tasks: [
        task({ id: 'task-after-confirm', sourceMode: 'agent', agentConversationId: latestConversation.id, agentRoundId: 'round-2' }),
        ...state.tasks,
      ],
    }))

    const result = await deleteRound(latestConversation.id, 'round-2')

    const state = useStore.getState()
    const updated = state.agentConversations.find((item) => item.id === latestConversation.id)!
    expect(updated.rounds.map((round) => ({ id: round.id, index: round.index, parentRoundId: round.parentRoundId }))).toEqual([
      { id: 'round-1', index: 1, parentRoundId: null },
      { id: 'round-3', index: 2, parentRoundId: 'round-1' },
    ])
    expect(updated.activeRoundId).toBe('round-3')
    expect(updated.messages.map((message) => message.id)).toEqual(['user-1', 'user-3'])
    expect(updated.messages.find((message) => message.id === 'user-3')?.content).toBe('保留 @第2轮图1')
    expect(state.prompt).toBe('继续参考 @第1轮图1、@已删除轮次图1、@第2轮图1')
    expect(state.agentInputDrafts[latestConversation.id]).toMatchObject({
      prompt: '草稿参考 @已删除轮次图1 和 @第2轮图1',
      inputImages: [imageA],
      updatedAt: 99,
    })
    expect(state.agentConversations.find((item) => item.id === unrelatedConversation.id)).toBe(unrelatedConversation)
    expect(state.activeAgentConversationId).toBe(latestConversation.id)
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.tasks.map((item) => item.id)).toEqual(['task-unrelated'])
    expect(result).toBe('deleted')
  })

  it('deletes an assistant message using latest associations and cleans mismatched references', async () => {
    const deleteAssistantMessage = useStore.getState().deleteAgentAssistantMessage
    const now = vi.spyOn(Date, 'now').mockReturnValue(20)
    const latestConversation = agentConversation({
      activeRoundId: 'round-2',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          assistantMessageId: 'assistant-a',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: ['task-message', 'task-keep'],
          outputTaskPrompts: { 'task-message': '删除', 'task-keep': '保留' },
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          assistantMessageId: 'assistant-a',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-round', 'task-missing'],
          outputTaskPrompts: { 'task-missing': '删除' },
          deletedOutputTaskWidths: { 'task-missing': 2 },
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
      ],
      messages: [
        { id: 'user-1', role: 'user', content: '第一轮', roundId: 'round-1', createdAt: 1 },
        { id: 'user-2', role: 'user', content: '第二轮', roundId: 'round-2', createdAt: 3 },
        { id: 'assistant-a', role: 'assistant', content: '待删除', roundId: 'round-2', outputTaskIds: ['task-message', 'task-missing'], createdAt: 4 },
        { id: 'assistant-keep', role: 'assistant', content: '保留', roundId: 'round-1', outputTaskIds: ['task-round', 'task-keep'], createdAt: 5 },
      ],
    })
    useStore.setState({
      agentConversations: [latestConversation],
      agentEditingRoundId: 'round-2',
      tasks: [
        task({ id: 'task-round', sourceMode: 'agent', agentConversationId: latestConversation.id, agentRoundId: 'round-2' }),
        task({ id: 'task-message', sourceMode: 'agent', agentConversationId: latestConversation.id, agentMessageId: 'assistant-a' }),
        task({ id: 'task-keep' }),
      ],
    })
    vi.mocked(commitTaskDeletion).mockClear()

    const result = await deleteAssistantMessage(latestConversation.id, 'assistant-a')

    const state = useStore.getState()
    const updated = state.agentConversations[0]
    expect(updated.updatedAt).toBe(20)
    expect(updated.rounds.every((item) => item.assistantMessageId === undefined)).toBe(true)
    expect(updated.rounds[0].outputTaskIds).toEqual(['task-keep'])
    expect(updated.rounds[1].outputTaskIds).toEqual([])
    expect(updated.rounds[0].outputTaskPrompts).toEqual({ 'task-keep': '保留' })
    expect(updated.rounds[1].outputTaskPrompts).toBeUndefined()
    expect(updated.rounds[1].deletedOutputTaskWidths).toBeUndefined()
    expect(updated.messages.map((message) => message.id)).toEqual(['user-1', 'user-2', 'assistant-keep'])
    expect(updated.messages.find((message) => message.id === 'assistant-keep')?.outputTaskIds).toEqual(['task-keep'])
    expect(state.tasks.map((item) => item.id)).toEqual(['task-keep'])
    expect(state.agentEditingRoundId).toBe('round-2')
    expect(result).toBe('deleted')
    const commitCalls = vi.mocked(commitTaskDeletion).mock.calls
    const storedConversation = commitCalls[commitCalls.length - 1]?.[2][0]
    expect(storedConversation).toEqual(updated)
    now.mockRestore()
  })

  it('rejects deletion while the round is running without changing tasks or persistence', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-running',
      rounds: [{
        id: 'round-running',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-running',
        prompt: '生成中',
        inputImageIds: [],
        outputTaskIds: ['task-running'],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [{ id: 'user-running', role: 'user', content: '生成中', roundId: 'round-running', createdAt: 1 }],
    })
    const runningTask = task({
      id: 'task-running',
      sourceMode: 'agent',
      agentConversationId: conversation.id,
      agentRoundId: 'round-running',
      status: 'running',
      finishedAt: null,
    })
    useStore.setState({ agentConversations: [conversation], tasks: [runningTask] })
    vi.mocked(commitTaskDeletion).mockClear()

    const result = await useStore.getState().deleteAgentRound(conversation.id, 'round-running')

    expect(result).toBe('running')
    expect(useStore.getState().agentConversations[0]).toBe(conversation)
    expect(useStore.getState().tasks).toEqual([runningTask])
    expect(commitTaskDeletion).not.toHaveBeenCalled()
  })

  it('does nothing when the assistant message disappeared after confirmation', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '保留',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '保留', roundId: 'round-a', createdAt: 1 }],
    })
    const remainingTask = task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })
    useStore.setState({ agentConversations: [conversation], tasks: [remainingTask] })
    vi.mocked(commitTaskDeletion).mockClear()

    const result = await useStore.getState().deleteAgentAssistantMessage(conversation.id, 'assistant-gone')

    expect(result).toBe('not-found')
    expect(useStore.getState().tasks).toEqual([remainingTask])
    expect(commitTaskDeletion).not.toHaveBeenCalled()
  })

  it('does not overwrite state added while the deletion transaction is pending', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '删除',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })],
    })
    let releaseCommit: (() => void) | undefined
    vi.mocked(commitTaskDeletion).mockImplementationOnce((...args) => new Promise((resolve) => {
      releaseCommit = () => {
        void commitTaskDeletionImplementation(...args).then(resolve)
      }
    }))

    const deletion = useStore.getState().deleteAgentRound(conversation.id, 'round-a')
    useStore.setState((state) => ({
      agentConversations: state.agentConversations.map((item) => item.id === conversation.id
        ? {
            ...item,
            activeRoundId: 'round-concurrent',
            rounds: [...item.rounds, {
              id: 'round-concurrent',
              index: 1,
              parentRoundId: null,
              userMessageId: 'message-concurrent',
              prompt: '并发写入',
              inputImageIds: [],
              outputTaskIds: [],
              status: 'done' as const,
              error: null,
              createdAt: 10,
              finishedAt: 11,
            }],
            messages: [...item.messages, { id: 'message-concurrent', role: 'user' as const, content: '并发写入', roundId: 'round-concurrent', createdAt: 10 }],
          }
        : item),
      tasks: [task({ id: 'task-concurrent' }), ...state.tasks],
    }))
    releaseCommit?.()

    expect(await deletion).toBe('deleted')
    expect(useStore.getState().tasks.map((item) => item.id)).toEqual(['task-concurrent'])
    expect(useStore.getState().agentConversations[0].rounds.map((round) => round.id)).toEqual(['round-concurrent'])
    expect(useStore.getState().agentConversations[0].messages.map((message) => message.id)).toEqual(['message-concurrent'])
  })

  it.each(['updated', 'removed'])('uses current conversation state when deletion fallback runs after it was %s', async (change) => {
    await initStore()
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a', index: 1, parentRoundId: null, userMessageId: 'user-a',
        prompt: '删除', inputImageIds: [], outputTaskIds: ['task-a'],
        status: 'done', error: null, createdAt: 1, finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })],
    })
    const pending = deferred<undefined>()
    vi.mocked(commitTaskDeletion).mockImplementationOnce(() => pending.promise)
    const deletion = useStore.getState().deleteAgentRound(conversation.id, 'round-a')
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds).toEqual([]))
    const latest = { ...useStore.getState().agentConversations[0], title: '新回复后的会话' }
    useStore.setState({ agentConversations: change === 'updated' ? [latest] : [] })
    await vi.waitFor(async () => expect((await getAllAgentConversations()).map((item) => item.title)).toEqual(change === 'updated' ? [latest.title] : []))
    pending.reject(new Error('atomic failed'))
    await deletion
    expect((await getAllAgentConversations()).map((item) => item.title)).toEqual(change === 'updated' ? [latest.title] : [])
  })

  it('reports a warning when both atomic persistence and its fallback fail after deletion', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '删除',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })],
    })
    vi.mocked(commitTaskDeletion).mockRejectedValueOnce(new Error('atomic failed'))
    vi.mocked(deleteDbTask).mockRejectedValueOnce(new Error('fallback failed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await useStore.getState().deleteAgentRound(conversation.id, 'round-a')

    expect(result).toBe('deleted-with-warning')
    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(warn).toHaveBeenCalledWith('Agent 轮次已删除，但持久化或图片清理失败', expect.any(Error))
    warn.mockRestore()
    vi.mocked(commitTaskDeletion).mockImplementation(commitTaskDeletionImplementation)
    vi.mocked(deleteDbTask).mockImplementation(deleteDbTaskImplementation)
  })

  it('reports a warning when image cleanup fails after persistence succeeds', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '删除',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    const imageId = 'image-cleanup-failure'
    await putImage({ id: imageId, dataUrl: 'data:image/png;base64,cleanup', source: 'generated' })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({
        id: 'task-a',
        sourceMode: 'agent',
        agentConversationId: conversation.id,
        agentRoundId: 'round-a',
        outputImages: [imageId],
      })],
    })
    vi.mocked(commitTaskDeletion).mockImplementation(commitTaskDeletionImplementation)
    vi.mocked(deleteDbImage).mockRejectedValueOnce(new Error('image cleanup failed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await useStore.getState().deleteAgentRound(conversation.id, 'round-a')

    expect(result).toBe('deleted-with-warning')
    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(await getImage(imageId)).toBeDefined()
    expect(warn).toHaveBeenCalledWith('Agent 轮次已删除，但持久化或图片清理失败', expect.any(Error))
    warn.mockRestore()
    vi.mocked(deleteDbImage).mockImplementation(deleteDbImageImplementation)
    await clearImages()
  })

  it('collects agent round and conversation tasks even when some failed tasks are not in outputTaskIds', () => {
    const conversation = agentConversation({
      id: 'conversation-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '第一轮',
        inputImageIds: [],
        outputTaskIds: ['task-success', 'task-missing'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [],
    })
    const tasks = [
      task({ id: 'task-success', agentConversationId: 'conversation-a', agentRoundId: 'round-a', status: 'done', outputImages: ['image-a'] }),
      task({ id: 'task-failed', agentConversationId: 'conversation-a', agentRoundId: 'round-a', status: 'error', error: '失败' }),
      task({ id: 'task-unrelated', agentConversationId: 'other', agentRoundId: 'other-round', status: 'error', error: '失败' }),
    ]

    expect(getAgentRoundTaskIds(conversation.rounds[0], tasks)).toEqual(['task-success', 'task-failed'])
    expect(getAgentConversationTaskIds(conversation, tasks)).toEqual(['task-success', 'task-failed'])
  })
})

describe('data import', () => {
  beforeEach(async () => {
    useStore.setState({
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: null,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
    await clearAgentConversations()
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

    const imported = await importData([backupA, backupB], { importConfig: false, importTasks: true })

    const state = useStore.getState()
    const taskIds = (await getAllTasks()).map((item) => item.id)
    const collectionIds = state.favoriteCollections.map((collection) => collection.id)
    expect(imported).toBe(true)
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
    await useStore.getState().setPresetImportedSettings({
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
      const { importData, useStore } = await import('./store')
      const { setPresetConfig } = await import('./lib/presetConfig')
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
      const { importData, useStore } = await import('./store')
      const { setPresetConfig } = await import('./lib/presetConfig')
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

  beforeEach(() => {
    useStore.setState({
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
      galleryInputDraft: null,
      agentInputDrafts: {},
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

describe('agent context for removed outputs', () => {
  beforeEach(() => {
    const profile = createDefaultOpenAIProfile({
      id: 'responses-profile',
      apiKey: 'test-key',
      apiMode: 'responses',
      model: DEFAULT_RESPONSES_MODEL,
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        profiles: [profile],
        activeProfileId: profile.id,
      }),
      prompt: '继续',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      appMode: 'agent',
      tasks: [task({
        id: 'task-live',
        outputImages: ['image-live'],
        sourceMode: 'agent',
        agentRoundId: 'round-a',
        agentToolCallId: 'live-call',
      })],
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: 'round-a',
        rounds: [{
          id: 'round-a',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-a',
          assistantMessageId: 'assistant-a',
          prompt: '画两张图',
          inputImageIds: [],
          outputTaskIds: ['task-deleted', 'task-live'],
          responseOutput: [
            { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
            { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
            { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
          ],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
        messages: [
          { id: 'user-a', role: 'user', content: '画两张图', roundId: 'round-a', createdAt: 1 },
          { id: 'assistant-a', role: 'assistant', content: '已生成两张图。', roundId: 'round-a', outputTaskIds: ['task-deleted', 'task-live'], createdAt: 2 },
        ],
      })],
      activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null,
      showToast: vi.fn(),
    })
    vi.mocked(callAgentResponsesApi).mockReset().mockResolvedValue({
      text: 'ok',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
      responseId: 'response-b',
    })
  })

  it('does not send removed image_generation results back to the model', async () => {
    await putImage({ id: 'image-live', dataUrl: 'data:image/png;base64,live-base64' })
    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).not.toContain('deleted-base64')
    expect(serializedInput).toContain('live-base64')
    expect(serializedInput).not.toContain('deleted-call')
    expect(serializedInput).not.toContain('live-call')
    expect(serializedInput).not.toContain('image_generation_call')
    expect(serializedInput).toContain('removed_ref')
    expect(serializedInput).toContain('round-1-image-1')
    expect(serializedInput).toContain('round-1-image-2')
    expect(serializedInput).toContain('input_image')
  })

  it('restores stripped image_generation results from task payloads when building context', async () => {
    await putImage({ id: 'image-live', dataUrl: 'data:image/png;base64,live-base64' })
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
        { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
      ],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [task({
        id: 'task-live',
        outputImages: ['image-live'],
        rawResponsePayload,
        sourceMode: 'agent',
        agentRoundId: 'round-a',
        agentToolCallId: 'live-call',
      })],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              responseOutput: [
                { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
                { type: 'image_generation_call', id: 'deleted-call' },
                { type: 'image_generation_call', id: 'live-call' },
              ],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('live-base64')
    expect(serializedInput).toContain('input_image')
    expect(serializedInput).not.toContain('deleted-base64')
    expect(serializedInput).not.toContain('live-call')
    expect(serializedInput).not.toContain('image_generation_call')
  })

  it('hydrates stripped task payload image results from stored images when building context', async () => {
    await putImage({ id: 'image-hydrate', dataUrl: 'data:image/png;base64,hydrated-live-base64' })
    const rawResponsePayload = JSON.stringify({
      output: [{ type: 'image_generation_call' }],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [task({
        id: 'task-live',
        outputImages: ['image-hydrate'],
        rawResponsePayload,
        sourceMode: 'agent',
        agentRoundId: 'round-a',
      })],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['task-live'],
              responseOutput: [{ type: 'image_generation_call' }],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('hydrated-live-base64')
  })

  it('restores stripped image results even when legacy tasks lack tool call ids', async () => {
    await putImage({ id: 'image-legacy', dataUrl: 'data:image/png;base64,legacy-live-base64' })
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '已生成图片。' }] },
        { type: 'image_generation_call', result: { base64: 'legacy-live-base64' } },
      ],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [task({
        id: 'legacy-task-live',
        outputImages: ['image-legacy'],
        rawResponsePayload,
        sourceMode: 'agent',
        agentRoundId: 'round-a',
        agentToolCallId: undefined,
      })],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['legacy-task-live'],
              responseOutput: [
                { type: 'message', content: [{ type: 'output_text', text: '已生成图片。' }] },
                { type: 'image_generation_call' },
              ],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('legacy-live-base64')
    expect(serializedInput).toContain('input_image')
    expect(serializedInput).not.toContain('image_generation_call')
    expect(serializedInput.match(/已生成图片。/g)).toHaveLength(1)
  })

  it('restores all stripped batch image results after restart', async () => {
    await putImage({ id: 'image-batch-1', dataUrl: 'data:image/png;base64,batch-base64-1' })
    await putImage({ id: 'image-batch-2', dataUrl: 'data:image/png;base64,batch-base64-2' })
    const batchOnePayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-call-1', result: 'batch-base64-1' }],
    }, null, 2)
    const batchTwoPayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-call-2', result: 'batch-base64-2' }],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [
        task({
          id: 'task-batch-1',
          outputImages: ['image-batch-1'],
          rawResponsePayload: batchOnePayload,
          sourceMode: 'agent',
          agentRoundId: 'round-a',
          agentToolCallId: 'batch-call-1',
          agentBatchCallId: 'batch-fc-1',
        }),
        task({
          id: 'task-batch-2',
          outputImages: ['image-batch-2'],
          rawResponsePayload: batchTwoPayload,
          sourceMode: 'agent',
          agentRoundId: 'round-a',
          agentToolCallId: 'batch-call-2',
          agentBatchCallId: 'batch-fc-1',
        }),
      ],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['task-batch-1', 'task-batch-2'],
              responseOutput: [
                { type: 'function_call', name: 'generate_image_batch', call_id: 'batch-fc-1', arguments: '{}' },
                { type: 'function_call_output', call_id: 'batch-fc-1', output: '{"images":[{"id":"1","status":"done"},{"id":"2","status":"done"}]}' },
                { type: 'image_generation_call' },
                { type: 'image_generation_call' },
              ],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('batch-base64-1')
    expect(serializedInput).toContain('batch-base64-2')
    expect(serializedInput).toContain('input_image')
    expect(serializedInput).not.toContain('batch-call-1')
    expect(serializedInput).not.toContain('batch-call-2')
    expect(serializedInput).not.toContain('image_generation_call')
  })

  it('scrubs stored agent response payloads when deleting an output task', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
        { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
      ],
    }, null, 2)
    const deletedTask = task({
      id: 'task-deleted',
      outputImages: ['image-deleted'],
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'deleted-call',
    })
    const liveTask = task({
      id: 'task-live',
      outputImages: ['image-live'],
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    useStore.setState((state) => ({
      tasks: [deletedTask, liveTask],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? { ...round, outputTaskIds: ['task-deleted', 'task-live'], responseOutput: JSON.parse(rawResponsePayload).output }
          : round,
        ),
      })),
    }))

    await removeTask(deletedTask)

    const state = useStore.getState()
    const serializedConversations = JSON.stringify(state.agentConversations)
    const remainingTaskPayload = state.tasks.find((item) => item.id === 'task-live')?.rawResponsePayload ?? ''
    expect(serializedConversations).not.toContain('deleted-base64')
    expect(remainingTaskPayload).not.toContain('deleted-base64')
    expect(serializedConversations).toContain('live-base64')
    expect(remainingTaskPayload).toContain('live-base64')
  })

  it('does not corrupt batch task payloads when deleting one of the batch tasks', async () => {
    const batchDeletedPayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-deleted-call', result: 'batch-deleted-base64' }],
    }, null, 2)
    const batchLivePayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-live-call', result: 'batch-live-base64' }],
    }, null, 2)
    const batchDeletedTask = task({
      id: 'batch-task-deleted',
      outputImages: ['batch-img-deleted'],
      rawResponsePayload: batchDeletedPayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'batch-deleted-call',
      agentBatchCallId: 'batch-fc-1',
    })
    const batchLiveTask = task({
      id: 'batch-task-live',
      outputImages: ['batch-img-live'],
      rawResponsePayload: batchLivePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'batch-live-call',
      agentBatchCallId: 'batch-fc-1',
    })
    useStore.setState((state) => ({
      tasks: [batchDeletedTask, batchLiveTask],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['batch-task-deleted', 'batch-task-live'],
              responseOutput: [
                { type: 'function_call', name: 'generate_image_batch', call_id: 'batch-fc-1', arguments: '{}' },
                { type: 'function_call_output', call_id: 'batch-fc-1', output: '{"images":[{"id":"1","status":"done"},{"id":"2","status":"done"}]}' },
              ],
            }
          : round,
        ),
      })),
    }))

    await removeTask(batchDeletedTask)

    const state = useStore.getState()
    const liveTaskPayload = state.tasks.find((item) => item.id === 'batch-task-live')?.rawResponsePayload ?? ''
    expect(liveTaskPayload).toContain('batch-live-base64')
    expect(liveTaskPayload).not.toContain('batch-deleted-base64')
    const serializedConversations = JSON.stringify(state.agentConversations)
    expect(serializedConversations).toContain('function_call_output')
    expect(serializedConversations).not.toContain('batch-deleted-base64')
  })

  it('clears only failed gallery tasks', async () => {
    const failedA = task({ id: 'failed-a', status: 'error', error: '生成失败', outputImages: ['failed-image-a'] })
    const failedB = task({ id: 'failed-b', status: 'error', error: '生成失败', outputImages: ['failed-image-b'] })
    const done = task({ id: 'done-task', status: 'done', outputImages: ['done-image'] })
    const running = task({ id: 'running-task', status: 'running', finishedAt: null, elapsed: null })
    useStore.setState({
      tasks: [failedA, done, failedB, running],
      selectedTaskIds: ['failed-a', 'done-task', 'failed-b'],
      showToast: vi.fn(),
    })

    await clearFailedTasks()

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual(['done-task', 'running-task'])
    expect(state.selectedTaskIds).toEqual(['done-task'])
    expect(state.showToast).toHaveBeenCalledWith('已删除 2 个任务', 'success')
  })

  it('matches partial failures in failed filters and searches error text', () => {
    const partial = task({
      id: 'partial-task',
      status: 'done',
      outputImages: ['done-image-a', 'done-image-b'],
      outputErrors: [{ requestIndex: 2, error: 'Failed to fetch' }],
    })

    expect(taskMatchesFilterStatus(partial, 'error')).toBe(true)
    expect(taskMatchesFilterStatus(partial, 'done')).toBe(true)
    expect(taskMatchesSearchQuery(partial, 'failed to fetch')).toBe(true)
  })

  it('clears partial failure markers without deleting successful outputs', async () => {
    const partial = task({
      id: 'partial-task',
      status: 'done',
      outputImages: ['done-image-a'],
      outputErrors: [{ requestIndex: 1, error: 'Failed to fetch' }],
    })
    useStore.setState({ tasks: [partial], selectedTaskIds: ['partial-task'], showToast: vi.fn() })

    await clearFailedTasks(['partial-task'])

    const state = useStore.getState()
    expect(state.tasks).toHaveLength(1)
    expect(state.tasks[0]).toMatchObject({ id: 'partial-task', outputImages: ['done-image-a'], outputErrors: undefined })
    expect(state.selectedTaskIds).toEqual([])
    expect(state.showToast).toHaveBeenCalledWith('已清除 1 条部分失败记录', 'success')
  })

  it('删除未下载结果后，链接列表和剩余图片的下载提示一起更新', async () => {
    const urls = ['https://images.example.com/a', 'https://images.example.com/b']
    const outputs = urls.map((url, requestIndex) => ({ url, requestIndex, downloadError: `提示 ${requestIndex}`, revisedPrompt: `提示词 ${requestIndex}` }))
    const source = task({ id: 'remote', outputImages: [], remoteOutputs: outputs, rawImageUrls: urls })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    expect(useStore.getState().tasks[0]).toMatchObject({
      rawImageUrls: [urls[1]], remoteOutputs: [{ ...outputs[1], requestIndex: 0 }],
    })
  })

  it('删除已下载图片只保留其它结果的原始链接', async () => {
    const url = 'https://images.example.com/local.png'
    const remote = { requestIndex: 2, url: 'https://images.example.com/expired.png', downloadError: 'HTTP 404' }
    const source = task({ id: 'mixed', status: 'done', outputImages: ['a', 'inline'], downloadedImageUrls: [url, null], remoteOutputs: [remote] })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    const remaining = useStore.getState().tasks[0]
    expect(remaining.downloadedImageUrls).toEqual([null])
    expect(getTaskOutputSlots(remaining).map((slot) => slot.sourceUrl).filter(Boolean)).toEqual([remote.url])
  })

  it('删除重复链接的末张图片后，原始链接仍与剩余图片一一对应', async () => {
    const urls = ['https://images.example.com/a', 'https://images.example.com/b']
    const source = task({
      outputImages: ['a', 'b'],
      rawImageUrls: [...urls, urls[0]],
      remoteOutputs: [{ requestIndex: 2, url: urls[0] }],
    })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[2])
    expect(getTaskOutputSlots(useStore.getState().tasks[0]).map((slot) => slot.sourceUrl)).toEqual(urls)
  })

  it('keeps failed tasks created after the cleanup snapshot', async () => {
    const failedAtConfirmOpen = task({ id: 'failed-at-confirm-open', status: 'error', error: '生成失败' })
    const failedAfterConfirmOpen = task({ id: 'failed-after-confirm-open', status: 'error', error: '生成失败' })
    useStore.setState({ tasks: [failedAtConfirmOpen] })
    const failedTaskIds = useStore.getState().tasks
      .filter((item) => item.status === 'error')
      .map((item) => item.id)
    useStore.setState({ tasks: [failedAtConfirmOpen, failedAfterConfirmOpen] })

    await clearFailedTasks(failedTaskIds)

    expect(useStore.getState().tasks.map((item) => item.id)).toEqual(['failed-after-confirm-open'])
  })

  afterEach(async () => {
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })
})

describe('task deletion', () => {
  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    vi.mocked(callImageApi).mockReset().mockResolvedValue({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    vi.mocked(commitTaskDeletion).mockReset().mockImplementation(commitTaskDeletionImplementation)
    vi.mocked(deleteDbImage).mockReset().mockImplementation(deleteDbImageImplementation)
    vi.mocked(getFalQueuedImageResult).mockReset().mockResolvedValue({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockReset().mockImplementation(async (dataUrl) => `transparent:${dataUrl}`)
    useStore.setState({
      tasks: [],
      selectedTaskIds: [],
      inputImages: [],
      maskDraft: null,
      maskEditorImageId: null,
      galleryInputDraft: null,
      agentInputDrafts: {},
      agentConversations: [],
      streamPreviews: {},
      streamPreviewSlots: {},
      detailTaskId: null,
      reusedTaskApiProfileId: null,
      reusedTaskApiProfileName: null,
      reusedTaskApiProfileMissing: false,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('removes a deleted task from the current selection', async () => {
    const deleted = task({ id: 'task-deleted' })
    const remaining = task({ id: 'task-remaining' })
    await putDbTask(deleted)
    await putDbTask(remaining)
    useStore.setState({ tasks: [deleted, remaining], selectedTaskIds: [deleted.id, remaining.id] })

    await removeTask(deleted)

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual([remaining.id])
    expect(state.selectedTaskIds).toEqual([remaining.id])
    expect((await getAllTasks()).map((item) => item.id)).toEqual([remaining.id])
    expect(state.showToast).toHaveBeenCalledWith('任务已删除', 'success')
  })

  it('preserves historical image numbers after deleting failed, individual and whole task outputs', async () => {
    const failed = task({ id: 'failed', status: 'error' })
    const animals = task({ id: 'animals', outputImages: ['cat', 'dog', 'fox'], removedOutputImageIndices: {} as number[] })
    const last = task({ id: 'last', outputImages: ['fish'] })
    const tasks = [failed, animals, last]
    const first = {
      id: 'first', index: 1, parentRoundId: null, userMessageId: 'u1', prompt: '生成', inputImageIds: [],
      outputTaskIds: tasks.map((item) => item.id), status: 'done' as const, error: null, createdAt: 1, finishedAt: 2,
    }
    const second = { ...first, id: 'second', index: 2, parentRoundId: first.id, userMessageId: 'u2', outputTaskIds: [] }
    const conversation = agentConversation({
      activeRoundId: second.id, rounds: [first, second],
      messages: [
        { id: 'u1', roundId: first.id, role: 'user', content: '生成', createdAt: 1 },
        { id: 'u2', roundId: second.id, role: 'user', content: '@第1轮图1 @第1轮图2 @第1轮图3 @第1轮图4', createdAt: 3 },
      ],
    })
    await putAgentConversation(conversation)
    await Promise.all(tasks.map(putDbTask))
    useStore.setState({ tasks, agentConversations: [conversation] })
    await removeTask(failed)
    expect(collectAgentRoundOutputImageSlots(useStore.getState().agentConversations[0].rounds[0], useStore.getState().tasks))
      .toEqual(['cat', 'dog', 'fox', 'fish'])
    await removeTaskOutput(animals.id, getTaskOutputSlots(animals)[0])
    const assertReplay = async (slots: Array<string | null>) => {
      const [stored] = normalizeAgentConversations(JSON.parse(JSON.stringify(await getAllAgentConversations())))
      const storedTasks = await getAllTasks()
      expect(collectAgentRoundOutputImageSlots(stored.rounds[0], storedTasks)).toEqual(slots)
      const input = await buildAgentApiInput({
        conversation: stored, currentRound: stored.rounds[1], tasks: storedTasks, loadImage: async (id) => id,
      })
      const refs = slots.map((id, i) => `<${id ? 'ref' : 'removed_ref'} id="round-1-image-${i + 1}"`)
      expect(input[2]).toEqual({ role: 'user', content: slots.flatMap((id, i) => [
        ...(id ? [{ type: 'input_image', image_url: id }] : []),
        { type: 'input_text', text: expect.stringContaining(refs[i]) },
      ]) })
      expect(input[3]).toMatchObject({ content: [{ text: refs.map((ref) => ref + ' />').join(' ') }] })
    }
    await assertReplay([null, 'dog', 'fox', 'fish'])
    const updated = useStore.getState().tasks.find((item) => item.id === animals.id)!
    await removeTaskOutput(updated.id, getTaskOutputSlots(updated)[1])
    await assertReplay([null, 'dog', null, 'fish'])
    await removeTask(updated)
    await assertReplay([null, null, null, 'fish'])
  })

  it('删除中间图片并保存剩余结果、原图和图片参数', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 3 },
      outputImages: ['a', 'b', 'c'],
      transparentOriginalImages: ['original-a', 'original-b', ''],
      actualParamsByImage: { a: { quality: 'high' }, b: { quality: 'low' } },
      revisedPromptByImage: { a: 'A', b: 'B', c: 'C' },
    })
    for (const id of ['a', 'b', 'c', 'original-a', 'original-b']) {
      await putImage({ id, dataUrl: `data:image/png;base64,${id}`, createdAt: 1 })
    }
    await putDbTask(source)
    useStore.setState({ tasks: [source], detailTaskId: source.id })

    await removeTaskOutput(source.id, getTaskOutputSlots(source)[1])

    const updated = useStore.getState().tasks[0]
    expect(updated.outputImages).toEqual(['a', 'c'])
    expect(updated.transparentOriginalImages).toEqual(['original-a', ''])
    expect(updated.actualParamsByImage).toEqual({ a: { quality: 'high' } })
    expect(updated.revisedPromptByImage).toEqual({ a: 'A', c: 'C' })
    expect(updated.params.n).toBe(3)
    expect(useStore.getState().detailTaskId).toBe(source.id)
    expect(await getAllTasks()).toEqual([updated])
    expect((await getAllImageIds()).sort()).toEqual(['a', 'c', 'original-a'])
  })

  it('删除结果时保留其他任务及输入草稿引用的图片', async () => {
    const source = task({ outputImages: ['a', 'b'], transparentOriginalImages: ['original-a', ''] })
    const other = task({ id: 'other', inputImageIds: ['a'] })
    await putImage({ id: 'a', dataUrl: 'data:image/png;base64,a', createdAt: 1 })
    await putImage({ id: 'original-a', dataUrl: 'data:image/png;base64,original', createdAt: 1 })
    useStore.setState({ tasks: [source, other], inputImages: [{ id: 'original-a', dataUrl: 'data:image/png;base64,original' }] })

    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])

    expect(useStore.getState().tasks[0].outputImages).toEqual(['b'])
    expect((await getAllImageIds()).sort()).toEqual(['a', 'original-a'])
  })

  it('按槽位删除重复图片并保留剩余同图的元数据', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 4 },
      outputImages: ['a', 'a', 'b'],
      outputErrors: [{ requestIndex: 1, error: '没有返回图片' }],
      transparentOriginalImages: ['original-first', 'original-second', ''],
      actualParamsByImage: { a: { quality: 'high' } },
      revisedPromptByImage: { a: 'A' },
    })
    await putImage({ id: 'a', dataUrl: 'data:image/png;base64,a', createdAt: 1 })
    useStore.setState({ tasks: [source] })

    await removeTaskOutput(source.id, getTaskOutputSlots(source)[2])

    const updated = useStore.getState().tasks[0]
    expect(getTaskOutputSlots(updated).map((slot) => slot.imageId || slot.error)).toEqual(['a', '没有返回图片', 'b'])
    expect(updated.transparentOriginalImages).toEqual(['original-first', ''])
    expect(updated.actualParamsByImage).toEqual(source.actualParamsByImage)
    expect(updated.revisedPromptByImage).toEqual(source.revisedPromptByImage)
    expect(await getImage('a')).toBeDefined()
    expect(await getAllTasks()).toEqual([updated])
  })

  it('删除成功图片后清除失败记录会删除仅剩失败结果的任务', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 3 },
      outputImages: ['a'],
      outputErrors: [{ requestIndex: 1, error: '失败' }, { requestIndex: 2, error: '失败' }],
    })
    await putDbTask(source)
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    expect(getTaskOutputSlots(useStore.getState().tasks[0])).toHaveLength(2)
    expect(useStore.getState().tasks[0].status).toBe('error')

    await clearFailedTasks()

    expect(useStore.getState().tasks).toEqual([])
    expect(await getAllTasks()).toEqual([])
  })

  it('连续删除图片和失败结果后保持翻页顺序，不按请求数量补空页', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 4 },
      outputImages: ['a', 'b'],
      outputErrors: [{ requestIndex: 1, error: '生成失败' }, { requestIndex: 3, error: '没有返回图片' }],
    })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    let updated = useStore.getState().tasks[0]
    expect(getTaskOutputSlots(updated).map((slot) => slot.imageId || slot.error)).toEqual(['生成失败', 'b', '没有返回图片'])
    await removeTaskOutput(source.id, getTaskOutputSlots(updated)[0])
    updated = useStore.getState().tasks[0]
    expect(getTaskOutputSlots(updated).map((slot) => slot.imageId || slot.error)).toEqual(['b', '没有返回图片'])
    await removeTaskOutput(source.id, getTaskOutputSlots(updated)[1])
    updated = useStore.getState().tasks[0]
    expect(updated.outputImages).toEqual(['b'])
    expect(updated.outputErrors).toEqual([])
    expect(getTaskOutputSlots(updated)).toHaveLength(1)
    expect(await getAllTasks()).toEqual([updated])
  })

  it('保留最后一个结果，不修改运行中的任务或已删除的结果', async () => {
    const source = task({ outputImages: ['a', 'b'] })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, { imageId: 'missing', requestIndex: 0, error: '' })
    expect(useStore.getState().tasks[0]).toBe(source)
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[1])
    const updated = useStore.getState().tasks[0]
    await removeTaskOutput(source.id, getTaskOutputSlots(updated)[0])
    expect(useStore.getState().tasks[0]).toBe(updated)
    const running = { ...source, status: 'running' as const }
    useStore.setState({ tasks: [running] })
    await removeTaskOutput(source.id, getTaskOutputSlots(running)[0])
    expect(useStore.getState().tasks[0]).toBe(running)
  })

  it('保存失败时恢复结果并保留图片资源', async () => {
    const source = task({ outputImages: ['a', 'b'] })
    await putDbTask(source)
    await putImage({ id: 'a', dataUrl: 'data:image/png;base64,a', createdAt: 1 })
    useStore.setState({ tasks: [source] })
    const saving = vi.spyOn(await import('./lib/db'), 'putTask').mockRejectedValueOnce(new Error('写入失败'))
    try {
      expect(await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])).toBe(false)
      expect(useStore.getState().tasks[0]).toBe(source)
      expect(await getAllTasks()).toEqual([source])
      expect(await getImage('a')).toBeDefined()
      expect(useStore.getState().showToast).toHaveBeenCalledWith('删除失败，请重试', 'error')
    } finally {
      saving.mockRestore()
    }
  })

  it('still deletes the target DB record when sibling payload persistence fails', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted' },
        { type: 'image_generation_call', id: 'live-call', result: 'live' },
      ],
    })
    const deleted = task({
      id: 'task-deleted',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'deleted-call',
    })
    const remaining = task({
      id: 'task-live',
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    const conversation = agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        userMessageId: 'message-a',
        prompt: 'prompt',
        inputImageIds: [],
        outputTaskIds: [deleted.id, remaining.id],
        responseOutput: JSON.parse(rawResponsePayload).output,
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
    })
    await putDbTask(deleted)
    await putDbTask(remaining)
    await putAgentConversation(conversation)
    useStore.setState({ tasks: [deleted, remaining], agentConversations: [conversation] })
    vi.mocked(commitTaskDeletion).mockRejectedValueOnce(new Error('payload write failed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await removeTask(deleted)

    expect((await getAllTasks()).map((item) => item.id)).toEqual([remaining.id])
    expect(useStore.getState().tasks[0].rawResponsePayload).not.toContain('deleted-call')
    expect((await getAllTasks())[0].rawResponsePayload).not.toContain('deleted-call')
    expect(JSON.stringify(await getAllAgentConversations())).not.toContain('deleted-call')
    expect(warn).toHaveBeenCalledWith('原子清理任务关联数据失败，改用逐项持久化', expect.any(Error))
    warn.mockRestore()
  })

  it('keeps Agent conversation references unchanged for unrelated gallery deletion', async () => {
    const conversations = [agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        userMessageId: 'message-a',
        prompt: 'prompt',
        inputImageIds: [],
        outputTaskIds: ['agent-task'],
        responseOutput: [{ type: 'image_generation_call', id: 'agent-call', result: 'agent-result' }],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
    })]
    const galleryTask = task({ id: 'gallery-task' })
    useStore.setState({ tasks: [galleryTask], agentConversations: conversations })

    await removeTask(galleryTask)

    expect(useStore.getState().agentConversations).toBe(conversations)
  })

  it('matches anonymous image items after identified items when scrubbing', async () => {
    const live = task({
      id: 'task-live',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    const deleted = task({
      id: 'task-deleted',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
    })
    useStore.setState({
      tasks: [live, deleted],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [live.id, deleted.id],
          responseOutput: [
            { type: 'image_generation_call', id: 'live-call', result: 'live-result' },
            { type: 'image_generation_call', result: 'anonymous-deleted-result' },
          ],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })

    await removeTask(deleted)

    const output = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(output).toContain('live-result')
    expect(output).not.toContain('anonymous-deleted-result')
  })

  it.each([
    { label: 'first', deletedIndex: 0, liveId: 'duplicate_2', livePrompt: 'second prompt' },
    { label: 'second', deletedIndex: 1, liveId: 'duplicate', livePrompt: 'first prompt' },
  ])('migrates legacy duplicate batch ids when deleting the $label occurrence', async ({ deletedIndex, liveId, livePrompt }) => {
    const functionCall = {
      type: 'function_call',
      name: 'generate_image_batch',
      call_id: 'legacy-batch-call',
      arguments: JSON.stringify({ images: [
        { id: ' duplicate ', prompt: ' first prompt ' },
        { id: 'duplicate', prompt: 'second prompt' },
        { prompt: 'missing prompt' },
        { id: 'skipped', prompt: '   ' },
      ] }),
    }
    const functionOutput = {
      type: 'function_call_output',
      call_id: 'legacy-batch-call',
      output: JSON.stringify({ images: [
        { id: 'duplicate', status: 'done' },
        { id: 'duplicate', status: 'done' },
        { id: 'image_3', status: 'done' },
      ] }),
    }
    const rawResponsePayload = JSON.stringify({ output: [functionCall, functionOutput] })
    const batchTasks = [
      task({
        id: 'legacy-task-first',
        prompt: 'first prompt',
        rawResponsePayload,
        sourceMode: 'agent',
        agentConversationId: 'conversation-a',
        agentRoundId: 'round-a',
        agentToolCallId: 'legacy-tool-first',
        agentBatchCallId: 'legacy-batch-call',
      }),
      task({
        id: 'legacy-task-second',
        prompt: 'second prompt',
        rawResponsePayload,
        sourceMode: 'agent',
        agentConversationId: 'conversation-a',
        agentRoundId: 'round-a',
        agentToolCallId: 'legacy-tool-second',
        agentBatchCallId: 'legacy-batch-call',
      }),
      task({
        id: 'legacy-task-missing',
        prompt: 'missing prompt',
        rawResponsePayload,
        sourceMode: 'agent',
        agentConversationId: 'conversation-a',
        agentRoundId: 'round-a',
        agentToolCallId: 'legacy-tool-missing',
        agentBatchCallId: 'legacy-batch-call',
      }),
    ]
    const trigger = task({
      id: 'legacy-cleanup-trigger',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentBatchCallId: 'legacy-batch-call',
    })
    useStore.setState({
      tasks: [...batchTasks, trigger],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: batchTasks.map((item) => item.id),
          responseOutput: [functionCall, functionOutput],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })
    for (const item of batchTasks) await putDbTask(item)

    await removeTask(batchTasks[deletedIndex])

    const roundOutput = useStore.getState().agentConversations[0].rounds[0].responseOutput ?? []
    const cleanedCall = roundOutput.find((item) => item.type === 'function_call')
    const cleanedOutput = roundOutput.find((item) => item.type === 'function_call_output')
    expect(JSON.parse(cleanedCall?.arguments ?? '{}').images).toEqual([
      { id: liveId, prompt: livePrompt },
      { id: 'image_3', prompt: 'missing prompt' },
    ])
    expect(JSON.parse(typeof cleanedOutput?.output === 'string' ? cleanedOutput.output : '{}').images).toEqual([
      { id: liveId, status: 'done' },
      { id: 'image_3', status: 'done' },
    ])
    expect(useStore.getState().tasks.find((item) => item.id.startsWith('legacy-task'))?.agentBatchItemId).toBeUndefined()
    const firstCleanup = JSON.stringify(roundOutput)

    await removeTask(trigger)

    expect(JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)).toBe(firstCleanup)
    const persistedPayload = (await getAllTasks()).find((item) => item.id.startsWith('legacy-task'))?.rawResponsePayload ?? ''
    expect(JSON.parse(persistedPayload).output.find((item: { type: string }) => item.type === 'function_call_output')).toMatchObject({
      output: JSON.stringify({ images: [
        { id: liveId, status: 'done' },
        { id: 'image_3', status: 'done' },
      ] }),
    })
  })

  it('restores an orphan image and thumbnail referenced during the check-delete window', async () => {
    const deleteImage = vi.mocked(deleteDbImage).getMockImplementation()!
    vi.mocked(deleteDbImage).mockImplementationOnce(async (id) => {
      await deleteImage(id)
      useStore.setState({ tasks: [task({ id: 'new-task', inputImageIds: [id] })] })
    })
    await putImage({ id: 'referenced-late', dataUrl: 'data:image/png;base64,second', createdAt: 1 })
    await putImageThumbnail({
      id: 'referenced-late',
      thumbnailDataUrl: 'data:image/webp;base64,thumb',
      width: 10,
      height: 10,
      thumbnailVersion: 2,
    })
    const deleted = task({ id: 'task-deleted', outputImages: ['referenced-late'] })
    useStore.setState({ tasks: [deleted] })

    await removeTask(deleted)

    await expect(getImage('referenced-late')).resolves.toMatchObject({ dataUrl: 'data:image/png;base64,second' })
    await expect(getStoredImageThumbnail('referenced-late')).resolves.toMatchObject({ thumbnailDataUrl: 'data:image/webp;base64,thumb', thumbnailVersion: 2 })
    expect(deleteDbImage).toHaveBeenCalledTimes(1)
  })

  it('does not open deleted gallery task details after a late rejection', async () => {
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    await removeTask(useStore.getState().tasks[0])
    request.reject(new Error('late gallery rejection'))
    await request.promise.catch(() => {})

    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().detailTaskId).toBeNull()
  })

  it('does not schedule fal recovery after a deleted task rejects late', async () => {
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    vi.mocked(callImageApi).mockImplementationOnce((opts) => {
      opts.onFalRequestEnqueued?.({ requestId: 'fal-request', endpoint: 'fal-endpoint' })
      return request.promise
    })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [falProfile], activeProfileId: falProfile.id }),
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    await removeTask(useStore.getState().tasks[0])
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    request.reject(new Error('Failed to fetch'))
    await request.promise.catch(() => {})

    expect(useStore.getState().tasks).toEqual([])
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    setTimeoutSpy.mockRestore()
  })

  it('does not schedule custom recovery after a deleted task rejects late', async () => {
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const customProfile = {
      ...createDefaultOpenAIProfile({ id: 'custom-profile', apiKey: 'custom-key', apiMode: 'images' }),
      provider: 'custom-async',
    }
    vi.mocked(callImageApi).mockImplementationOnce((opts) => {
      opts.onCustomTaskEnqueued?.({ taskId: 'custom-task' })
      return request.promise
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [customProfile],
        activeProfileId: customProfile.id,
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          submit: { path: 'submit', taskIdPath: 'data.id' },
          poll: {
            path: 'tasks/{task_id}',
            statusPath: 'data.status',
            successValues: ['done'],
            failureValues: ['failed'],
            result: { imageUrlPaths: ['data.images.*.url'] },
          },
        }],
      }),
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    await removeTask(useStore.getState().tasks[0])
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    request.reject(new Error('Failed to fetch'))
    await request.promise.catch(() => {})

    expect(useStore.getState().tasks).toEqual([])
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(useStore.getState().detailTaskId).toBeNull()
    setTimeoutSpy.mockRestore()
  })

  it('preserves concurrent task deletion, creation, and updates', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'image_generation_call', id: 'call-a', result: 'base64-a' },
        { type: 'image_generation_call', id: 'call-b', result: 'base64-b' },
      ],
    })
    const deletedA = task({ id: 'task-a', sourceMode: 'agent', agentConversationId: 'conversation-a', agentRoundId: 'round-a', agentToolCallId: 'call-a' })
    const deletedB = task({ id: 'task-b', sourceMode: 'agent', agentConversationId: 'conversation-a', agentRoundId: 'round-a', agentToolCallId: 'call-b' })
    const existing = task({ id: 'task-existing', rawResponsePayload, sourceMode: 'agent', agentConversationId: 'conversation-a', agentRoundId: 'round-a' })
    const created = task({ id: 'task-created' })
    await putDbTask(deletedA)
    await putDbTask(deletedB)
    await putDbTask(existing)
    useStore.setState({
      tasks: [deletedA, deletedB, existing],
      selectedTaskIds: [deletedA.id, deletedB.id],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [deletedA.id, deletedB.id],
          responseOutput: JSON.parse(rawResponsePayload).output,
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })
    const firstCommitStarted = deferred<void>()
    const releaseFirstCommit = deferred<void>()
    let transactionQueue = Promise.resolve()
    let commitCount = 0
    vi.mocked(commitTaskDeletion).mockImplementation((...args) => {
      const commitIndex = ++commitCount
      const transaction = transactionQueue.then(async () => {
        if (commitIndex === 1) {
          firstCommitStarted.resolve()
          await releaseFirstCommit.promise
        }
        await commitTaskDeletionImplementation(...args)
        return undefined
      })
      transactionQueue = transaction.catch(() => {})
      return transaction
    })

    const deletionA = removeTask(deletedA)
    await firstCommitStarted.promise
    useStore.setState((state) => ({
      tasks: [created, ...state.tasks.map((item) => item.id === existing.id ? { ...item, prompt: 'updated' } : item)],
    }))
    const createTask = putDbTask(created)
    const updateTask = putDbTask({ ...existing, prompt: 'updated' })
    const deletionB = removeTask(deletedB)
    releaseFirstCommit.resolve()
    await Promise.all([deletionA, deletionB, createTask, updateTask])
    await transactionQueue

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual([created.id, existing.id])
    expect(state.tasks.find((item) => item.id === existing.id)?.prompt).toBe('updated')
    expect(state.tasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-a')
    expect(state.tasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-b')
    expect(JSON.stringify(state.agentConversations)).not.toContain('call-a')
    expect(JSON.stringify(state.agentConversations)).not.toContain('call-b')
    expect(state.selectedTaskIds).toEqual([])
    expect(commitTaskDeletion).toHaveBeenCalledTimes(2)
    const firstStoredUpdate = vi.mocked(commitTaskDeletion).mock.calls[0][1].find((item) => item.id === existing.id)
    const secondStoredUpdate = vi.mocked(commitTaskDeletion).mock.calls[1][1].find((item) => item.id === existing.id)
    expect(firstStoredUpdate?.rawResponsePayload).not.toContain('call-a')
    expect(firstStoredUpdate?.rawResponsePayload).toContain('call-b')
    expect(secondStoredUpdate?.prompt).toBe('updated')
    expect(secondStoredUpdate?.rawResponsePayload).not.toContain('call-a')
    expect(secondStoredUpdate?.rawResponsePayload).not.toContain('call-b')
    const storedTasks = await getAllTasks()
    expect(storedTasks.map((item) => item.id).sort()).toEqual([created.id, existing.id].sort())
    expect(storedTasks.find((item) => item.id === existing.id)?.prompt).toBe('updated')
    expect(storedTasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-a')
    expect(storedTasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-b')
    const storedConversations = await getAllAgentConversations()
    expect(JSON.stringify(storedConversations)).not.toContain('call-a')
    expect(JSON.stringify(storedConversations)).not.toContain('call-b')
  })

  it('counts duplicate and missing ids only when they match an existing task', async () => {
    const deleted = task({ id: 'task-deleted' })
    const remaining = task({ id: 'task-remaining' })
    await putDbTask(deleted)
    await putDbTask(remaining)
    useStore.setState({ tasks: [deleted, remaining], selectedTaskIds: [deleted.id, 'task-missing'] })

    await removeMultipleTasks([deleted.id, deleted.id, 'task-missing'])

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual([remaining.id])
    expect(state.selectedTaskIds).toEqual([])
    expect((await getAllTasks()).map((item) => item.id)).toEqual([remaining.id])
    expect(state.showToast).toHaveBeenCalledWith('已删除 1 个任务', 'success')
  })

  it('does not show a success toast when no task id exists', async () => {
    const showToast = vi.fn()
    useStore.setState({ selectedTaskIds: ['task-missing'], showToast })

    await removeMultipleTasks(['task-missing', 'task-missing'])
    await removeTask(task({ id: 'another-missing-task' }))

    expect(useStore.getState().selectedTaskIds).toEqual([])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('removes gallery output images stored while the task is being deleted', async () => {
    const { callImageApi } = await import('./providers/registry')
    const postProcess = deferred<string>()
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,late-gallery-output'],
      actualParams: {},
      actualParamsList: [],
      revisedPrompts: [],
    })
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockImplementationOnce(() => postProcess.promise)
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, transparentBackgroundMethod: 'local' })),
      },
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, output_format: 'png', background: 'transparent', transparent_output: true },
    })

    await submitTask()
    await vi.waitFor(() => expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledTimes(1))
    const runningTask = useStore.getState().tasks[0]
    expect(runningTask?.status).toBe('running')
    expect(await getAllImageIds()).toHaveLength(1)

    await removeTask(runningTask)
    postProcess.resolve('data:image/png;base64,late-transparent-output')
    await postProcess.promise
    await vi.waitFor(async () => expect(await getAllImageIds()).toEqual([]))

    expect(useStore.getState().tasks).toEqual([])
    expect(await getAllImageIds()).toEqual([])
  })

  it('clears stream previews and ignores partial images arriving after deletion', async () => {
    const { callImageApi } = await import('./providers/registry')
    let emitPartialImage: () => void = () => {}
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce((opts) => {
      emitPartialImage = () => opts.onPartialImage?.({ image: 'data:image/png;base64,partial', requestIndex: 1 })
      return request.promise
    })
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    const runningTask = useStore.getState().tasks[0]
    emitPartialImage()
    expect(useStore.getState().streamPreviews[runningTask.id]).toContain('partial')
    expect(useStore.getState().streamPreviewSlots[runningTask.id]?.['1']).toContain('partial')

    await removeTask(runningTask)
    expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
    expect(useStore.getState().streamPreviewSlots[runningTask.id]).toBeUndefined()
    emitPartialImage()
    expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
    expect(useStore.getState().streamPreviewSlots[runningTask.id]).toBeUndefined()

    request.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await request.promise
    await vi.waitFor(() => {
      expect(useStore.getState().tasks).toEqual([])
      expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
      expect(useStore.getState().streamPreviewSlots[runningTask.id]).toBeUndefined()
    })
  })

  afterEach(async () => {
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })

  it('keeps deleted-task images that remain referenced by tasks, Agent state, or drafts', async () => {
    const imageIds = ['shared-task', 'shared-agent', 'shared-agent-draft', 'shared-gallery-draft', 'orphan']
    for (const id of imageIds) await putImage({ id, dataUrl: `data:image/png;base64,${id}` })

    const deleted = task({ id: 'task-deleted', outputImages: imageIds })
    const remaining = task({ id: 'task-remaining', inputImageIds: ['shared-task'] })
    useStore.setState({
      tasks: [deleted, remaining],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: ['shared-agent'],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
      agentInputDrafts: {
        'conversation-draft': {
          prompt: '',
          inputImages: [{ id: 'shared-agent-draft', dataUrl: '' }],
          maskDraft: null,
          maskEditorImageId: null,
          updatedAt: 1,
        },
      },
      galleryInputDraft: {
        prompt: '',
        inputImages: [{ id: 'shared-gallery-draft', dataUrl: '' }],
        maskDraft: null,
        maskEditorImageId: null,
        updatedAt: 1,
      },
    })

    await removeTask(deleted)

    await expect(getImage('shared-task')).resolves.toBeDefined()
    await expect(getImage('shared-agent')).resolves.toBeDefined()
    await expect(getImage('shared-agent-draft')).resolves.toBeDefined()
    await expect(getImage('shared-gallery-draft')).resolves.toBeDefined()
    await expect(getImage('orphan')).resolves.toBeUndefined()
  })

  it('scrubs Agent raw payloads through the batch deletion path', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
        { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
      ],
    }, null, 2)
    const deleted = task({
      id: 'task-deleted',
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'deleted-call',
    })
    const remaining = task({
      id: 'task-remaining',
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    await putDbTask(deleted)
    await putDbTask(remaining)
    useStore.setState({
      tasks: [deleted, remaining],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [deleted.id, remaining.id],
          responseOutput: JSON.parse(rawResponsePayload).output,
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })

    await removeMultipleTasks([deleted.id])

    const state = useStore.getState()
    const remainingPayload = state.tasks[0].rawResponsePayload ?? ''
    expect(remainingPayload).not.toContain('deleted-base64')
    expect(remainingPayload).toContain('live-base64')
    expect(JSON.stringify(state.agentConversations)).not.toContain('deleted-base64')
    const persistedPayload = (await getAllTasks())[0].rawResponsePayload ?? ''
    expect(persistedPayload).not.toContain('deleted-call')
    expect(persistedPayload).toContain('live-call')
  })
})

describe('agent built-in image tool failure', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
    streamImages: true,
  })

  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    vi.mocked(callAgentResponsesApi).mockReset()
    vi.mocked(callImageApi).mockReset()
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        streamImages: true,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      prompt: '画一张图',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      appMode: 'agent',
      tasks: [],
      streamPreviews: {},
      streamPreviewSlots: {},
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: null,
        rounds: [],
        messages: [],
      })],
      activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null,
      showToast: vi.fn(),
    })
  })

  it('画廊切换到图像模型后，混合 Agent 仍使用指定配置的文本模型发送请求', async () => {
    const mixed = { ...responsesProfile, id: 'mixed', provider: 'new-api', baseUrl: 'https://example.test',
      model: 'gpt-image-2, gemini-example-image, text-example', selectedModel: 'gemini-example-image' }
    useStore.setState({ settings: normalizeSettings({ profiles: [responsesProfile, mixed], activeProfileId: mixed.id,
      agentApiConfigMode: 'hybrid', agentTextProfileId: mixed.id, agentImageProfileId: mixed.id }) })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledWith(expect.objectContaining({
      profile: expect.objectContaining({ id: 'mixed', model: 'text-example', apiMode: 'responses' }),
    })))
  })

  it('混合 Agent 将仅有链接的结果计入生成张数并提示未下载', async () => {
    const image = createDefaultOpenAIProfile({ id: 'example-image', apiKey: 'example', apiMode: 'images' })
    useStore.setState({ settings: normalizeSettings({
      ...useStore.getState().settings, profiles: [responsesProfile, image],
      agentApiConfigMode: 'hybrid', agentTextProfileId: responsesProfile.id, agentImageProfileId: image.id,
    }) })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: [{
        type: 'function_call', name: 'generate_image', call_id: 'example-call', arguments: JSON.stringify({ id: 'example', prompt: 'example' }),
      }] })
      .mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    const remote = { requestIndex: 0, url: 'https://images.example.com/a.png', downloadError: '图片 URL 下载失败：HTTP 404', revisedPrompt: '改写', actualParams: { quality: 'high' as const } }
    vi.mocked(callImageApi).mockResolvedValueOnce({ images: [], remoteOutputs: [remote] })
    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(useStore.getState().tasks[0]).toMatchObject({ prompt: 'example', status: 'done', remoteOutputs: [remote] })
    expect(useStore.getState().showToast).toHaveBeenCalledWith('Agent 已生成图片，图片未全部下载', 'warning')
  })

  it.each(['generate_image', 'generate_image_batch'])('混合 Agent 的 %s 按每个工具请求实际引用的图片决定搜索选项', async (name) => {
    const image = createDefaultOpenAIProfile({ id: 'example-image', provider: 'custom-example', model: 'gemini-example-image', apiKey: 'example' })
    const submit = { path: 'example', body: { web: '$params.google_search', images: '$params.image_search', references: '$inputImages.dataUrls' } }
    await putImage(imageA)
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings, profiles: [responsesProfile, image],
        agentApiConfigMode: 'hybrid', agentTextProfileId: responsesProfile.id, agentImageProfileId: image.id,
        customProviders: [{ id: 'custom-example', name: 'Example', submit, editSubmit: submit, capabilityRules: [
          { when: { input_image_count: 1 }, params: { google_search: { allowed: [true] }, image_search: { allowed: [false] } } },
        ] }],
      }),
      inputImages: [imageA], params: { ...DEFAULT_PARAMS, google_search: false, image_search: true },
    })
    const first = { id: 'example-generate', prompt: '画猫' }
    const second = { id: 'example-edit', prompt: '修改 <ref id="round-1-reference-1" />' }
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: name === 'generate_image'
        ? [first, second].map((item) => ({ type: 'function_call', name, call_id: item.id, arguments: JSON.stringify(item) }))
        : [{ type: 'function_call', name, call_id: 'example-batch', arguments: JSON.stringify({ images: [first, second] }) }],
      })
      .mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    vi.mocked(callImageApi).mockResolvedValue({ images: [imageA.dataUrl] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'done', error: null }))
    expect(callImageApi).toHaveBeenCalledTimes(2)
    for (const [request] of vi.mocked(callImageApi).mock.calls) {
      const edit = request.inputImageDataUrls.length === 1
      expect(request.params).toMatchObject({ google_search: edit, image_search: !edit })
      expect(useStore.getState().tasks.find((task) => task.prompt === (edit ? second.prompt : first.prompt))?.params).toEqual(request.params)
    }
    expect(useStore.getState().params).toMatchObject({ google_search: false, image_search: true })
  })

  it.each(['切换配置和模型', '删除原文本配置', '移除原图像模型'])('混合 Agent 断线期间%s，恢复沿用此轮的路由和原始参数', async (change) => {
    const text = { ...responsesProfile, model: 'example-text, example-next-text', selectedModel: 'example-text' }
    const otherText = { ...text, id: 'example-other-text' }
    const image = createDefaultOpenAIProfile({ id: 'example-image', provider: 'custom-example', model: 'example-image, example-next-image', selectedModel: 'example-image', apiKey: 'example', baseUrl: 'https://example.com/v1' })
    await putImage(imageA)
    useStore.setState({
      settings: normalizeSettings({
        profiles: [text, image, otherText], activeProfileId: text.id,
        agentApiConfigMode: 'hybrid', agentTextProfileId: text.id, agentImageProfileId: image.id,
        customProviders: [{ id: image.provider, name: 'Example',
          submit: { path: 'example', taskIdPath: 'id', body: { quality: '$params.quality', refs: '$inputImages.dataUrls' } },
          poll: { path: 'jobs/{task_id}', statusPath: 'status', successValues: ['done'], result: { b64JsonPaths: ['image'] } },
          capabilityRules: [{ when: { mode: 'generate' }, params: { quality: { allowed: ['low'] } } }],
        }],
      }),
      params: { ...DEFAULT_PARAMS, quality: 'high' }, inputImages: [imageA],
    })
    for (const [id, prompt] of [['generate', 'example'], ['edit', 'edit <ref id="round-1-reference-1" />']]) {
      vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '', images: [], outputItems: [{
        type: 'function_call', name: 'generate_image', call_id: id, arguments: JSON.stringify({ id, prompt }),
      }] })
    }
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    vi.mocked(callImageApi).mockImplementationOnce(async (request) => {
      request.onCustomTaskEnqueued?.({ taskId: 'example-job' })
      throw new TypeError('Failed to fetch')
    }).mockResolvedValueOnce({ images: [imageA.dataUrl] })

    const poll = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'done', image: 'YQ==' }))
    vi.useFakeTimers()
    try {
      await submitAgentMessage()
      await vi.waitFor(() => expect(useStore.getState().tasks[0]?.asyncJob).toEqual({ kind: 'custom', jobId: 'example-job', recoverable: true }))
      expect(useStore.getState().tasks[0].params.quality).toBe('low')
      useStore.getState().setParams({ quality: 'medium' })
      const before = useStore.getState().settings
      useStore.setState({ settings: normalizeSettings({
        ...before, agentApiConfigMode: 'off', activeProfileId: otherText.id,
        profiles: [
          ...(change === '删除原文本配置' ? [] : [{ ...text, selectedModel: 'example-next-text', apiKey: 'example-new-text-key' }]),
          { ...image, model: change === '移除原图像模型' ? 'example-next-image' : image.model, selectedModel: 'example-next-image', apiKey: 'example-new-image-key' },
          otherText,
        ],
      }) })
      expect(useStore.getState().agentConversations[0].rounds[0].textProfile).toEqual({ id: text.id, model: 'example-text' })
      await initStore()
      await vi.advanceTimersByTimeAsync(10_000)
      const latestRound = () => useStore.getState().agentConversations[0].rounds[0]
      if (change !== '切换配置和模型') {
        await vi.waitFor(() => expect(latestRound().error).toContain(change === '删除原文本配置' ? '文本配置或模型已不存在' : '图像配置或模型已不存在'))
        expect(callImageApi).toHaveBeenCalledOnce()
        expect(callAgentResponsesApi).toHaveBeenCalledOnce()
        return
      }
      await vi.waitFor(() => expect(latestRound().status).toBe('done'))
      expect(vi.mocked(callAgentResponsesApi).mock.calls[1][0]).toMatchObject({
        settings: { agentApiConfigMode: 'hybrid' },
        profile: { id: text.id, model: 'example-text', apiKey: 'example-new-text-key' },
      })
      expect(getActiveApiProfile(vi.mocked(callImageApi).mock.calls[1][0].settings)).toMatchObject({
        id: image.id, model: 'example-image', apiKey: 'example-new-image-key',
      })
      expect(poll).toHaveBeenCalledWith('https://example.com/v1/jobs/example-job', expect.objectContaining({ method: 'GET' }))
      expect(vi.mocked(callImageApi).mock.calls.map(([request]) => [request.inputImageDataUrls.length, request.params.quality]))
        .toEqual([[0, 'low'], [1, 'high']])
      expect(useStore.getState().tasks[0].params.quality).toBe('high')
    } finally {
      vi.useRealTimers()
      poll.mockRestore()
    }
  })

  it('normalizes Agent image params with the Hybrid image profile', async () => {
    const imageProfile = createDefaultOpenAIProfile({
      id: 'codex-image-profile',
      apiKey: 'image-key',
      apiMode: 'images',
      codexCli: true,
    })
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      params: { ...DEFAULT_PARAMS, size: '2048x2048' },
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [],
      responseId: 'response-normalized-params',
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].params.size).toBe('1024x1024')
  })

  it('does not apply Codex text-profile limits to a non-Codex image profile', async () => {
    const textProfile = createDefaultOpenAIProfile({
      ...responsesProfile,
      id: 'codex-text-profile',
      codexCli: true,
    })
    const imageProfile = createDefaultOpenAIProfile({
      id: 'standard-image-profile',
      apiKey: 'image-key',
      apiMode: 'images',
    })
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      params: { ...DEFAULT_PARAMS, size: '2048x2048', quality: 'high' },
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [],
      responseId: 'response-standard-image-params',
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].params).toMatchObject({
      size: '2048x2048',
      quality: 'high',
    })
  })

  it.each(['single', 'batch'])('skips Hybrid %s requests deleted while their task is being saved', async (mode) => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 3,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '', images: [], responseId: 'prepare-delete',
        outputItems: [{
          type: 'function_call',
          name: mode === 'single' ? 'generate_image' : 'generate_image_batch',
          call_id: 'prepare-call',
          arguments: JSON.stringify(mode === 'single'
            ? { id: 'deleted', prompt: 'deleted prompt' }
            : { images: [{ id: 'deleted', prompt: 'deleted prompt' }, { id: 'live', prompt: 'live prompt' }] }),
        }],
      })
      .mockResolvedValueOnce({ text: '完成', images: [], outputItems: [], responseId: 'prepare-done' })
    vi.mocked(callImageApi).mockResolvedValue({ images: ['data:image/png;base64,live'], actualParams: {} })
    const db = await import('./lib/db')
    const original = db.putTask
    const pending = deferred<void>()
    const saving = vi.spyOn(db, 'putTask').mockImplementationOnce(async (task) => {
      const id = await original(task)
      await pending.promise
      return id
    })
    try {
      await submitAgentMessage()
      await vi.waitFor(() => expect(saving).toHaveBeenCalled())
      const deleted = useStore.getState().tasks.find((task) => task.prompt === 'deleted prompt')!
      expect(deleted).toBeDefined()
      expect(callImageApi).not.toHaveBeenCalled()
      await removeTask(deleted)
      pending.resolve()
      await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
      expect(callImageApi).toHaveBeenCalledTimes(mode === 'single' ? 0 : 1)
      expect(useStore.getState().tasks.some((task) => task.id === deleted.id)).toBe(false)
      if (mode === 'batch') {
        expect(vi.mocked(callImageApi).mock.calls[0][0].prompt).toBe('live prompt')
        expect(useStore.getState().tasks).toEqual([expect.objectContaining({ prompt: 'live prompt', status: 'done' })])
      }
      expect(JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)).not.toContain('deleted prompt')
    } finally {
      pending.resolve()
      saving.mockRestore()
    }
  })

  it('does not commit or report a deleted Hybrid single-image result', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 1,
      }),
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [{
        type: 'function_call',
        name: 'generate_image',
        call_id: 'hybrid-single-call',
        arguments: JSON.stringify({ id: 'single', prompt: 'single prompt' }),
      }],
      responseId: 'response-function',
    })
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'hybrid-single-call')
    expect(runningTask).toBeDefined()
    await removeTask(runningTask!)
    request.resolve({
      images: ['data:image/png;base64,deleted-hybrid-single'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: ['single prompt'],
    })

    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    const conversation = useStore.getState().agentConversations[0]
    expect(useStore.getState().tasks).toEqual([])
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(conversation.rounds[0].responseOutput)).not.toContain('hybrid-single-call')
    expect(conversation.messages.find((message) => message.role === 'assistant')?.content).not.toContain('已达到最大工具调用次数')
  })

  it('reports only committed Hybrid batch results and counts only those tools', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const deletedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const liveRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 3,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'hybrid-batch-call',
          arguments: JSON.stringify({ images: [
            { id: 'deleted-item', prompt: 'deleted prompt' },
            { id: 'live-item', prompt: 'live prompt' },
          ] }),
        }],
        responseId: 'response-batch-function',
      })
      .mockResolvedValueOnce({
        text: 'batch complete',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'batch complete' }] }],
        responseId: 'response-batch-done',
      })
    vi.mocked(callImageApi)
      .mockImplementationOnce(() => deletedRequest.promise)
      .mockImplementationOnce(() => liveRequest.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'hybrid-batch-call')).toHaveLength(2))
    const deletedTask = useStore.getState().tasks.find((item) => item.prompt === 'deleted prompt')
    expect(deletedTask).toBeDefined()
    expect(deletedTask).toMatchObject({ agentBatchCallId: 'hybrid-batch-call' })
    await removeTask(deletedTask!)
    expect(JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)).not.toContain('deleted-item')
    deletedRequest.resolve({ images: ['data:image/png;base64,deleted-batch'], actualParams: {}, actualParamsList: [{}], revisedPrompts: ['deleted prompt'] })
    liveRequest.resolve({ images: ['data:image/png;base64,live-batch'], actualParams: {}, actualParamsList: [{}], revisedPrompts: ['live prompt'] })

    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(2))
    const continuationInput = JSON.stringify(vi.mocked(callAgentResponsesApi).mock.calls[1][0].input)
    expect(continuationInput).not.toContain('deleted-item')
    expect(continuationInput).not.toContain('deleted prompt')
    expect(continuationInput).toContain('live-item')
    expect(continuationInput).toContain('\\"status\\":\\"done\\"')
    expect(continuationInput).toContain('Tool-call budget: 1/3 used.')
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0]).toMatchObject({ prompt: 'live prompt', status: 'done' })
    const finalOutput = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(finalOutput).not.toContain('deleted-item')
    expect(finalOutput).toContain('live-item')
    expect(finalOutput).toContain('function_call_output')
  })

  it('canonicalizes batch identities across tasks, round output, and continuation without deletion', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const requests = Array.from({ length: 4 }, () => deferred<Awaited<ReturnType<typeof callImageApi>>>())
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'normalized-batch-call',
          arguments: JSON.stringify({ images: [
            { id: ' duplicate ', prompt: ' deleted duplicate ' },
            { id: 'duplicate', prompt: 'live duplicate' },
            { id: '   ', prompt: 'blank id' },
            { prompt: 'missing id' },
            { id: 'ignored', prompt: '   ' },
          ] }),
        }],
        responseId: 'response-normalized-batch',
      })
      .mockResolvedValueOnce({
        text: 'complete',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'complete' }] }],
        responseId: 'response-normalized-complete',
      })
    for (const request of requests) vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'normalized-batch-call')).toHaveLength(4))
    for (let index = 0; index < requests.length; index++) {
      requests[index].resolve({
        images: [`data:image/png;base64,normalized-${index}`],
        actualParams: {},
        actualParamsList: [{}],
        revisedPrompts: [],
      })
    }

    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(useStore.getState().tasks.map((item) => item.agentBatchItemId).sort()).toEqual(['duplicate', 'duplicate_2', 'image_3', 'image_4'])
    expect(callImageApi).toHaveBeenCalledTimes(4)
    const output = useStore.getState().agentConversations[0].rounds[0].responseOutput ?? []
    const functionCall = output.find((item) => item.type === 'function_call' && item.call_id === 'normalized-batch-call')
    const functionOutput = output.find((item) => item.type === 'function_call_output' && item.call_id === 'normalized-batch-call')
    expect(JSON.parse(functionCall?.arguments ?? '{}').images).toEqual([
      { id: 'duplicate', prompt: 'deleted duplicate' },
      { id: 'duplicate_2', prompt: 'live duplicate' },
      { id: 'image_3', prompt: 'blank id' },
      { id: 'image_4', prompt: 'missing id' },
    ])
    expect(JSON.parse(typeof functionOutput?.output === 'string' ? functionOutput.output : '{}').images.map((item: { id: string }) => item.id)).toEqual(['duplicate', 'duplicate_2', 'image_3', 'image_4'])
    const continuationInput = JSON.stringify(vi.mocked(callAgentResponsesApi).mock.calls[1][0].input)
    expect(continuationInput).toContain('duplicate_2')
    expect(continuationInput).not.toContain(' duplicate ')
    expect(continuationInput).not.toContain('ignored')
  })

  it('keeps live batch output through repeated cleanup when deleted items fail or reject', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const failedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const rejectedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const liveRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'batch-failure-call',
          arguments: JSON.stringify({ images: [
            { id: 'failed-deleted', prompt: 'failed deleted prompt' },
            { id: 'rejected-deleted', prompt: 'rejected deleted prompt' },
            { id: 'live-item', prompt: 'live prompt' },
          ] }),
        }],
        responseId: 'response-batch-failures',
      })
      .mockImplementationOnce(async () => {
        useStore.setState((state) => ({
          agentConversations: state.agentConversations.map((conversation) => ({
            ...conversation,
            rounds: conversation.rounds.map((round) => round.id === conversation.activeRoundId
              ? {
                  ...round,
                  responseOutput: [
                    {
                      type: 'function_call',
                      name: 'generate_image_batch',
                      call_id: 'batch-failure-call',
                      arguments: JSON.stringify({ images: [
                        { id: 'failed-deleted', prompt: 'failed deleted prompt' },
                        { id: 'rejected-deleted', prompt: 'rejected deleted prompt' },
                        { id: 'live-item', prompt: 'live prompt' },
                      ] }),
                    },
                    {
                      type: 'function_call_output',
                      call_id: 'batch-failure-call',
                      output: JSON.stringify({ images: [
                        { id: 'failed-deleted', status: 'error' },
                        { id: 'rejected-deleted', status: 'error' },
                        { id: 'live-item', status: 'done' },
                      ] }),
                    },
                  ],
                }
              : round),
          })),
        }))
        throw new Error('continuation failed')
      })
    vi.mocked(callImageApi)
      .mockImplementationOnce(() => failedRequest.promise)
      .mockImplementationOnce(() => rejectedRequest.promise)
      .mockImplementationOnce(() => liveRequest.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'batch-failure-call')).toHaveLength(3))
    await removeTask(useStore.getState().tasks.find((item) => item.agentBatchItemId === 'failed-deleted')!)
    await removeTask(useStore.getState().tasks.find((item) => item.agentBatchItemId === 'rejected-deleted')!)
    const afterRepeatedCleanup = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(afterRepeatedCleanup).not.toContain('failed-deleted')
    expect(afterRepeatedCleanup).not.toContain('rejected-deleted')
    expect(afterRepeatedCleanup).toContain('live-item')

    failedRequest.resolve({
      images: [],
      actualParams: {},
      actualParamsList: [],
      revisedPrompts: [],
      failedRequests: [{ requestIndex: 0, error: 'deleted null result' }],
    })
    rejectedRequest.reject(new Error('deleted rejection'))
    liveRequest.resolve({ images: ['data:image/png;base64,live'], actualParams: {}, actualParamsList: [{}], revisedPrompts: ['live prompt'] })

    await vi.waitFor(() => {
      const round = useStore.getState().agentConversations[0].rounds[0]
      expect(round?.status).toBe('error')
      expect(JSON.stringify(round.responseOutput)).not.toContain('failed-deleted')
      expect(JSON.stringify(round.responseOutput)).not.toContain('rejected-deleted')
    })
    const finalOutput = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(finalOutput).not.toContain('failed-deleted')
    expect(finalOutput).not.toContain('rejected-deleted')
    expect(finalOutput).not.toContain('deleted null result')
    expect(finalOutput).not.toContain('deleted rejection')
    expect(finalOutput).toContain('live-item')
    expect(finalOutput).toContain('function_call_output')
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0]).toMatchObject({ agentBatchItemId: 'live-item', status: 'done' })
    await vi.waitFor(async () => {
      const persistedOutput = JSON.stringify((await getAllAgentConversations())[0]?.rounds[0]?.responseOutput)
      expect(persistedOutput).not.toContain('failed-deleted')
      expect(persistedOutput).not.toContain('rejected-deleted')
      expect(persistedOutput).toContain('live-item')
    })
  })

  it('removes the function pair without reporting success when an entire batch is deleted', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const failedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const rejectedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [{
        type: 'function_call',
        name: 'generate_image_batch',
        call_id: 'all-deleted-batch',
        arguments: JSON.stringify({ images: [
          { id: 'deleted-a', prompt: 'deleted a' },
          { id: 'deleted-b', prompt: 'deleted b' },
        ] }),
      }],
      responseId: 'response-all-deleted',
    })
    vi.mocked(callImageApi)
      .mockImplementationOnce(() => failedRequest.promise)
      .mockImplementationOnce(() => rejectedRequest.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'all-deleted-batch')).toHaveLength(2))
    await removeMultipleTasks(useStore.getState().tasks.map((item) => item.id))
    failedRequest.resolve({
      images: [],
      actualParams: {},
      actualParamsList: [],
      revisedPrompts: [],
      failedRequests: [{ requestIndex: 0, error: 'deleted failure' }],
    })
    rejectedRequest.reject(new Error('deleted rejection'))

    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    expect(useStore.getState().tasks).toEqual([])
    const conversation = useStore.getState().agentConversations[0]
    expect(JSON.stringify(conversation.rounds[0].responseOutput)).not.toContain('all-deleted-batch')
    expect(conversation.messages.find((message) => message.role === 'assistant')?.content).not.toContain('图像已生成')
  })

  it('marks a started built-in image task as error when the stream fails', async () => {
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-fail' })
      await opts.onImagePartialImage?.({
        toolCallId: 'ig-fail',
        image: 'data:image/png;base64,cGFydGlhbA==',
        partialImageIndex: 0,
      })
      throw new Error('image_generation failed')
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))

    const state = useStore.getState()
    const failedTask = state.tasks[0]
    expect(failedTask).toMatchObject({
      status: 'error',
      error: 'image_generation failed',
      agentToolCallId: 'ig-fail',
      sourceMode: 'agent',
    })
    expect(state.streamPreviews[failedTask.id]).toBeUndefined()
    expect(state.streamPreviewSlots[failedTask.id]).toBeUndefined()

    const round = state.agentConversations[0].rounds[0]
    expect(round).toMatchObject({
      status: 'error',
      error: 'image_generation failed',
      outputTaskIds: [failedTask.id],
    })
  })

  it('marks a failed built-in image task as error while the Agent stream continues', async () => {
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-fail' })
      await opts.onImagePartialImage?.({
        toolCallId: 'ig-fail',
        image: 'data:image/png;base64,cGFydGlhbA==',
        partialImageIndex: 0,
      })
      await opts.onImageToolFailed?.({ toolCallId: 'ig-fail', error: 'safety rejected' })
      opts.onTextDelta?.('图片失败，但回复继续。')
      return {
        text: '图片失败，但回复继续。',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '图片失败，但回复继续。' }] }],
        responseId: 'response-continued',
      }
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))

    const state = useStore.getState()
    const failedTask = state.tasks[0]
    expect(failedTask).toMatchObject({
      status: 'error',
      error: 'safety rejected',
      agentToolCallId: 'ig-fail',
      sourceMode: 'agent',
    })
    expect(state.streamPreviews[failedTask.id]).toBeUndefined()
    expect(state.streamPreviewSlots[failedTask.id]).toBeUndefined()

    const round = state.agentConversations[0].rounds[0]
    expect(round).toMatchObject({
      status: 'done',
      error: null,
      outputTaskIds: [failedTask.id],
    })
    expect(state.agentConversations[0].messages.find((message) => message.role === 'assistant')).toMatchObject({
      content: '图片失败，但回复继续。',
      outputTaskIds: [failedTask.id],
    })
  })

  it.each([false, true])('does not restore a deleted Agent task when its final response arrives late (already generated %s)', async (alreadyGenerated) => {
    let deletedTaskId = ''
    let liveTaskId = ''
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted' })
      await opts.onImageToolStarted?.({ toolCallId: 'ig-live' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted')
      const liveTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-live')
      if (!runningTask) throw new Error('Agent task was not created')
      if (!liveTask) throw new Error('Live Agent task was not created')
      deletedTaskId = runningTask.id
      liveTaskId = liveTask.id
      if (alreadyGenerated) {
        await opts.onImageToolCompleted?.({ toolCallId: 'ig-deleted', dataUrl: 'data:image/png;base64,generated' })
      }
      await removeTask(runningTask)
      await opts.onImageToolCompleted?.({
        toolCallId: 'ig-deleted',
        dataUrl: 'data:image/png;base64,late-agent-output',
      })
      const outputItems = [
        { type: 'image_generation_call' as const, id: 'ig-deleted', result: 'late-agent-base64' },
        { type: 'image_generation_call' as const, id: 'ig-live', result: 'live-agent-base64' },
      ]
      return {
        text: '',
        images: [],
        outputItems,
        rawResponsePayload: JSON.stringify({ output: outputItems }),
        responseId: 'response-late',
      }
    })

    await submitAgentMessage()
    await vi.waitFor(() => {
      const state = useStore.getState()
      expect(state.agentConversations[0].rounds[0]?.status).toBe('done')
      expect(state.tasks[0]?.rawResponsePayload).not.toContain('ig-deleted')
    })

    const state = useStore.getState()
    const round = state.agentConversations[0].rounds[0]
    const assistantMessage = state.agentConversations[0].messages.find((message) => message.role === 'assistant')
    expect(deletedTaskId).not.toBe('')
    expect(liveTaskId).not.toBe('')
    expect(state.tasks.map((item) => item.id)).toEqual([liveTaskId])
    expect((await getAllTasks()).map((item) => item.id)).toEqual([liveTaskId])
    expect(await getAllImageIds()).toEqual([])
    expect(round.outputTaskIds).toEqual(alreadyGenerated ? [deletedTaskId, liveTaskId] : [liveTaskId])
    expect(collectAgentRoundOutputImageSlots(round, state.tasks)).toEqual(alreadyGenerated ? [null] : [])
    expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted')
    expect(JSON.stringify(round.responseOutput)).not.toContain('late-agent-base64')
    expect(JSON.stringify(round.responseOutput)).toContain('ig-live')
    expect(state.tasks[0].rawResponsePayload).not.toContain('ig-deleted')
    expect(state.tasks[0].rawResponsePayload).toContain('ig-live')
    expect(assistantMessage?.outputTaskIds).toEqual([liveTaskId])
  })

  it('cleans late response output after an Agent failure', async () => {
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted-failure' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted-failure')
      if (!runningTask) throw new Error('Agent task was not created')
      await removeTask(runningTask)
      opts.onOutputItems?.([{ type: 'image_generation_call', id: 'ig-deleted-failure', result: 'late-failure-base64' }])
      throw new Error('stream failed')
    })

    await submitAgentMessage()
    await vi.waitFor(() => {
      const round = useStore.getState().agentConversations[0].rounds[0]
      expect(round).toMatchObject({ status: 'error', error: 'stream failed' })
      expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-failure')
    })

    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'error', error: 'stream failed' })
    expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-failure')
    expect(JSON.stringify(round.responseOutput)).not.toContain('late-failure-base64')
  })

  it('cleans late response output after an Agent abort', async () => {
    let ready: () => void = () => {}
    const outputWritten = new Promise<void>((resolve) => { ready = resolve })
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted-abort' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted-abort')
      if (!runningTask) throw new Error('Agent task was not created')
      await removeTask(runningTask)
      opts.onOutputItems?.([{ type: 'image_generation_call', id: 'ig-deleted-abort', result: 'late-abort-base64' }])
      ready()
      const signal = opts.signal
      if (!signal) throw new Error('Abort signal was not provided')
      return new Promise((_, reject) => {
        const abort = () => reject(new DOMException('Agent 请求已停止', 'AbortError'))
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
    })

    await submitAgentMessage()
    await outputWritten
    stopAgentResponse('conversation-a')
    await vi.waitFor(() => {
      const round = useStore.getState().agentConversations[0].rounds[0]
      expect(round).toMatchObject({ status: 'error', error: '已停止生成。' })
      expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-abort')
    })

    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'error', error: '已停止生成。' })
    expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-abort')
    expect(JSON.stringify(round.responseOutput)).not.toContain('late-abort-base64')
  })

  it('deletes a stopped round while its aborted controller is still awaiting cleanup', async () => {
    const response = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => response.promise)
    vi.mocked(commitTaskDeletion).mockImplementation(commitTaskDeletionImplementation)

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))
    const roundId = useStore.getState().agentConversations[0].rounds[0].id
    stopAgentResponse('conversation-a')
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
    })

    const result = await useStore.getState().deleteAgentRound('conversation-a', roundId)

    expect(result).toBe('deleted')
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])
    expect(useStore.getState().tasks).toEqual([])

    response.resolve({
      text: '不应复活',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '不应复活' }] }],
      responseId: 'late-response',
    })
    await response.promise
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])
    expect(useStore.getState().tasks).toEqual([])
  })

  it('cleans late response output when Agent execution pauses for recovery', async () => {
    const { callImageApi } = await import('./providers/registry')
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile, falProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: falProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted-recovery' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted-recovery')
      if (!runningTask) throw new Error('Agent task was not created')
      await removeTask(runningTask)
      const outputItems = [
        { type: 'image_generation_call' as const, id: 'ig-deleted-recovery', result: 'late-recovery-base64' },
        { type: 'function_call' as const, name: 'generate_image', call_id: 'recovery-call', arguments: JSON.stringify({ id: 'image', prompt: '画一张图' }) },
      ]
      opts.onOutputItems?.(outputItems)
      return { text: '', images: [], outputItems, responseId: 'response-recovery' }
    })
    vi.mocked(callImageApi).mockImplementationOnce(async (opts) => {
      opts.onFalRequestEnqueued?.({ requestId: 'fal-request', endpoint: 'fal-endpoint' })
      throw new Error('Failed to fetch')
    })

    await submitAgentMessage()
    await vi.waitFor(() => {
      const state = useStore.getState()
      const recoveryTask = state.tasks.find((item) => item.agentToolCallId === 'recovery-call')
      const responseOutput = JSON.stringify(state.agentConversations[0].rounds[0]?.responseOutput)
      expect(recoveryTask?.asyncJob?.recoverable).toBe(true)
      expect(responseOutput).not.toContain('ig-deleted-recovery')
    })

    const state = useStore.getState()
    const recoveryTask = state.tasks.find((item) => item.agentToolCallId === 'recovery-call')
    expect(recoveryTask).toMatchObject({ status: 'error', asyncJob: { kind: 'fal', recoverable: true } })
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    expect(state.agentConversations[0].rounds[0].status).toBe('running')
    expect(JSON.stringify(state.agentConversations[0].rounds[0].responseOutput)).not.toContain('ig-deleted-recovery')
    expect(JSON.stringify(state.agentConversations[0].rounds[0].responseOutput)).not.toContain('late-recovery-base64')
    await removeTask(recoveryTask!)
  })
})

describe('agent batch reference resolution', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
  })

  beforeEach(async () => {
    await clearImages()
    await putImage(imageA)
    await putImage(imageB)
    vi.mocked(callAgentResponsesApi).mockReset()
    vi.mocked(callBatchImageSingle).mockReset().mockImplementation(callBatchImageSingleImplementation)
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      prompt: '继续生成',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      appMode: 'agent',
      tasks: [
        task({ id: 'task-branch-a', outputImages: [imageA.id], sourceMode: 'agent', agentRoundId: 'round-2-a' }),
        task({ id: 'task-branch-b', outputImages: [imageB.id], sourceMode: 'agent', agentRoundId: 'round-2-b' }),
      ],
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: 'round-2-b',
        rounds: [
          {
            id: 'round-1',
            index: 1,
            parentRoundId: null,
            userMessageId: 'user-1',
            assistantMessageId: 'assistant-1',
            prompt: '画基础图',
            inputImageIds: [],
            outputTaskIds: [],
            status: 'done',
            error: null,
            createdAt: 1,
            finishedAt: 2,
          },
          {
            id: 'round-2-a',
            index: 2,
            parentRoundId: 'round-1',
            userMessageId: 'user-2-a',
            assistantMessageId: 'assistant-2-a',
            prompt: '分支 A',
            inputImageIds: [],
            outputTaskIds: ['task-branch-a'],
            status: 'done',
            error: null,
            createdAt: 3,
            finishedAt: 4,
          },
          {
            id: 'round-2-b',
            index: 2,
            parentRoundId: 'round-1',
            userMessageId: 'user-2-b',
            assistantMessageId: 'assistant-2-b',
            prompt: '分支 B',
            inputImageIds: [],
            outputTaskIds: ['task-branch-b'],
            status: 'done',
            error: null,
            createdAt: 5,
            finishedAt: 6,
          },
        ],
        messages: [
          { id: 'user-1', role: 'user', content: '画基础图', roundId: 'round-1', createdAt: 1 },
          { id: 'assistant-1', role: 'assistant', content: '完成', roundId: 'round-1', createdAt: 2 },
          { id: 'user-2-a', role: 'user', content: '分支 A', roundId: 'round-2-a', createdAt: 3 },
          { id: 'assistant-2-a', role: 'assistant', content: '完成', roundId: 'round-2-a', outputTaskIds: ['task-branch-a'], createdAt: 4 },
          { id: 'user-2-b', role: 'user', content: '分支 B', roundId: 'round-2-b', createdAt: 5 },
          { id: 'assistant-2-b', role: 'assistant', content: '完成', roundId: 'round-2-b', outputTaskIds: ['task-branch-b'], createdAt: 6 },
        ],
      })],
      activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null,
      showToast: vi.fn(),
    })
  })

  it.each(['native-single', 'native-batch', 'hybrid-single', 'hybrid-batch'])('keeps the mask and its target together on %s retry', async (mode) => {
    const state = useStore.getState()
    const mask = { id: 'edit-mask', dataUrl: 'data:image/png;base64,bWFzaw==' }
    await putImage(mask)
    const imageProfile = createDefaultOpenAIProfile({ id: 'mask-images', apiKey: 'test', apiMode: 'images' })
    if (mode.startsWith('hybrid')) {
      state.setSettings(normalizeSettings({ ...state.settings, profiles: [responsesProfile, imageProfile], agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id, agentImageProfileId: imageProfile.id }))
    }
    const conversation = state.agentConversations[0]
    useStore.setState({ agentConversations: [{ ...conversation, rounds: conversation.rounds.map((round) =>
      round.id === 'round-2-b' ? { ...round, inputImageIds: [imageA.id], maskImageId: mask.id, maskTargetImageId: imageA.id }
      : round.id === 'round-1' ? { ...round, inputImageIds: [imageB.id] } : round) }] })
    const pending = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => pending.promise)
      .mockResolvedValue({ text: '完成', outputItems: [], images: [], responseId: 'done' })
    vi.mocked(callImageApi).mockResolvedValue({ images: [imageB.dataUrl] })
    vi.mocked(callBatchImageSingle).mockResolvedValue({ batchItemId: 'item', image: { dataUrl: imageB.dataUrl }, error: null })

    await retryAgentMessage(conversation.id, 'round-2-b', 'assistant')
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalled())
    const firstCall = vi.mocked(callAgentResponsesApi).mock.calls[0][0]
    expect(firstCall.maskDataUrl).toBe(mask.dataUrl)
    if (mode.startsWith('native')) {
      const messages = firstCall.input as { content: { type: string; image_url?: string }[] }[]
      expect(messages.flatMap((message) => message.content).filter((part) => part.type === 'input_image').map((part) => part.image_url))
        .toEqual([imageA.dataUrl, imageB.dataUrl])
    }
    expect(await state.deleteAgentRound(conversation.id, 'round-1')).toBe('running')
    expect(await state.deleteAgentAssistantMessage(conversation.id, 'assistant-1')).toBe('running')

    const item = { id: 'item', prompt: '配合 <ref id="round-1-reference-1" /> 编辑底图' }
    const single = mode.endsWith('single')
    pending.resolve({ text: '', responseId: 'tool',
      images: mode === 'native-single' ? [{ dataUrl: imageB.dataUrl, toolCallId: 'builtin' }] : [],
      outputItems: mode === 'native-single' ? [] : [{ type: 'function_call', call_id: 'fn',
        name: single ? 'generate_image' : 'generate_image_batch', arguments: JSON.stringify(single ? item : { images: [item] }) }] })
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds.find((round) => round.id === useStore.getState().agentConversations[0].activeRoundId)?.status).toBe('done'))
    if (mode.startsWith('hybrid')) {
      expect(vi.mocked(callImageApi).mock.lastCall?.[0]).toMatchObject({
        maskDataUrl: mask.dataUrl, inputImageDataUrls: [imageA.dataUrl, imageB.dataUrl],
      })
    } else if (!single) {
      expect(vi.mocked(callBatchImageSingle).mock.lastCall?.[0]).toMatchObject({
        maskDataUrl: mask.dataUrl, referenceImageDataUrls: [imageA.dataUrl, imageB.dataUrl],
        referenceIds: ['round-2-reference-1', 'round-1-reference-1'],
      })
    }
    const activeRoundId = useStore.getState().agentConversations[0].activeRoundId
    expect(useStore.getState().tasks.find((task) => task.agentRoundId === activeRoundId)).toMatchObject({
      maskTargetImageId: imageA.id, maskImageId: mask.id, inputImageIds: mode === 'native-single' ? [imageA.id] : [imageA.id, imageB.id],
    })
  })

  it('keeps ancestor references stable while preparing a new round', async () => {
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    const submission = submitAgentMessage()
    const state = useStore.getState()
    expect(state.agentConversations[0].rounds.some((round) => round.status === 'running')).toBe(false)
    expect(await state.deleteAgentRound('conversation-a', 'round-1')).toBe('running')
    await submission
  })

  it('does not submit a partially resolved batch item when a referenced slot is missing', async () => {
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '', images: [], responseId: 'missing-ref',
      outputItems: [{ type: 'function_call', name: 'generate_image_batch', call_id: 'missing',
        arguments: JSON.stringify({ images: [{ id: 'item', prompt: '<ref id="round-2-image-1" /> <ref id="round-2-image-2" />' }] }) }],
    })
    await submitAgentMessage()
    await vi.waitFor(() => {
      const conversation = useStore.getState().agentConversations[0]
      expect(conversation.rounds.find((round) => round.id === conversation.activeRoundId)).toMatchObject({
        status: 'error', error: '参考图片 round-2-image-2 已不存在',
      })
    })
    expect(callBatchImageSingle).not.toHaveBeenCalled()
  })

  it('resolves batch references from the active branch path only', async () => {
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'batch-call',
          arguments: JSON.stringify({
            images: [{
              id: 'next-image',
              prompt: '参考 <ref id="round-2-image-1" /> 生成',
            }],
          }),
        }],
        responseId: 'response-1',
      })
      .mockResolvedValueOnce({
        text: '完成',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }],
        responseId: 'response-2',
      })

    await submitAgentMessage()

    await vi.waitFor(() => expect(callBatchImageSingle).toHaveBeenCalled())
    expect(callBatchImageSingle).toHaveBeenCalled()
    const batchArgs = vi.mocked(callBatchImageSingle).mock.calls[0][0]
    expect(batchArgs.referenceImageDataUrls).toEqual([imageB.dataUrl])
    expect(batchArgs.referenceImageDataUrls).not.toContain(imageA.dataUrl)
    expect(batchArgs.referenceIds).toEqual(['round-2-image-1'])
  })

  it('resolves batch references to current round input images', async () => {
    useStore.setState({ inputImages: [imageA] })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'batch-call',
          arguments: JSON.stringify({
            images: [{
              id: 'variant-image',
              prompt: '参考 <ref id="round-3-reference-1" /> 生成变体',
            }],
          }),
        }],
        responseId: 'response-1',
      })
      .mockResolvedValueOnce({
        text: '完成',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }],
        responseId: 'response-2',
      })

    await submitAgentMessage()

    await vi.waitFor(() => expect(callBatchImageSingle).toHaveBeenCalled())
    expect(callBatchImageSingle).toHaveBeenCalled()
    const batchArgs = vi.mocked(callBatchImageSingle).mock.calls[0][0]
    expect(batchArgs.referenceImageDataUrls).toEqual([imageA.dataUrl])
    expect(batchArgs.referenceIds).toEqual(['round-3-reference-1'])
  })

  afterEach(async () => {
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })
})

describe('agent assistant regeneration', () => {
  const responsesProfile = createDefaultOpenAIProfile({ id: 'openai-responses', apiKey: 'openai-key', apiMode: 'responses' })
  let response: ReturnType<typeof deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>>

  beforeEach(async () => {
    await putImage(imageA)
    response = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockReset().mockImplementation(() => response.promise)
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        alwaysShowRetryButton: false,
      }),
      appMode: 'agent',
      activeAgentConversationId: 'conversation-a',
      params: { ...DEFAULT_PARAMS, n: 4 },
      agentEditingRoundId: 'round-a',
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [{
            id: 'round-a',
            index: 1,
            parentRoundId: null,
            userMessageId: 'user-a',
            assistantMessageId: 'assistant-a',
            prompt: '画一只猫',
            inputImageIds: [imageA.id],
            outputTaskIds: [],
            status: 'done',
            error: null,
            createdAt: 1,
            finishedAt: 2,
          }],
          messages: [
            { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', inputImageIds: [imageA.id], createdAt: 1 },
            { id: 'assistant-a', role: 'assistant', content: '已完成。', roundId: 'round-a', createdAt: 2 },
          ],
        }),
      ],
      toast: null,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  afterEach(async () => {
    response.resolve({
      text: '已完成。',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '已完成。' }] }],
      responseId: 'response-regenerated',
    })
    await response.promise
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })

  it.each([
    { streamImages: false, scope: 'reply' }, { streamImages: true, scope: 'reply' },
    { streamImages: true, scope: 'conversation' }, { streamImages: true, scope: 'conversation-and-tasks' },
  ])('discards late image writes after deleting $scope (streaming $streamImages)', async ({ streamImages, scope }) => {
    const profile = { ...responsesProfile, streamImages }
    useStore.setState({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }) })
    await putImage({ ...imageA, source: 'upload', createdAt: 1 })
    const originalWrite = vi.mocked(storeImageWithSize).getMockImplementation()!
    const release = deferred<void>()
    const entered = deferred<void>()
    vi.mocked(storeImageWithSize).mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      return originalWrite(...args)
    })
    const image = { dataUrl: 'data:image/png;base64,late-branch-result', toolCallId: 'late-branch-image' }
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: image.toolCallId })
      await opts.onImageToolCompleted?.(image)
      return { images: [image], text: '迟到回复', outputItems: [], responseId: 'late-response' }
    })
    const keep = task({ id: 'previous-output', sourceMode: 'agent', agentConversationId: 'conversation-a', outputImages: [imageB.id] })
    useStore.setState({ tasks: [keep] })
    await putDbTask(keep)
    await putImage({ ...imageB, source: 'generated', createdAt: 1 })
    await retryAgentMessage('conversation-a', 'round-a', 'assistant')
    await entered.promise
    const [conversation] = useStore.getState().agentConversations
    const id = conversation.activeRoundId!
    if (scope === 'reply') {
      stopAgentResponse(conversation.id)
      const stopped = useStore.getState().agentConversations[0].messages.find((message) => message.roundId === id && message.role === 'assistant')!
      expect(await useStore.getState().deleteAgentAssistantMessage(conversation.id, stopped.id)).toBe('deleted')
    } else {
      await useStore.getState().deleteAgentConversation(conversation.id, scope === 'conversation-and-tasks')
    }
    const deletes = vi.mocked(deleteDbImage).mock.calls.length
    release.resolve()
    await vi.waitFor(() => expect(vi.mocked(deleteDbImage).mock.calls.length).toBeGreaterThan(deletes))
    const state = useStore.getState()
    if (scope === 'reply') {
      expect(state.tasks.some((task) => task.agentRoundId === id)).toBe(false)
      expect(state.agentConversations[0].messages.some((message) => message.roundId === id)).toBe(false)
      expect(state.agentConversations[0].rounds.map((round) => round.id)).toEqual(['round-a'])
    } else {
      expect(state.agentConversations).toHaveLength(0)
      expect(state.tasks.some((task) => task.status === 'running')).toBe(false)
      if (scope === 'conversation-and-tasks') {
        expect(state.tasks).toEqual([])
        expect(await getAllImageIds()).not.toContain(imageB.id)
      } else {
        expect(state.tasks.find((item) => item.id === keep.id)).toEqual(keep)
        expect(await getAllImageIds()).toContain(imageB.id)
      }
    }
  })

  it('gives repeated image tool IDs independent tasks in each reply', async () => {
    const profile = { ...responsesProfile, streamImages: true }
    useStore.setState({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }), tasks: [] })
    await putImage({ ...imageA, source: 'upload', createdAt: 1 })
    vi.mocked(callAgentResponsesApi).mockImplementation(async (opts) => {
      const image = { toolCallId: 'same-call', dataUrl: `data:image/png;base64,${useStore.getState().tasks.length}` }
      await opts.onImageToolStarted?.({ toolCallId: image.toolCallId })
      await opts.onImageToolCompleted?.(image)
      return { images: [image], text: '完成', outputItems: [], responseId: 'response' }
    })
    for (let i = 0; i < 2; i++) {
      await retryAgentMessage('conversation-a', 'round-a', 'assistant')
      await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds.every((round) => round.status !== 'running')).toBe(true))
    }
    const [first, second] = useStore.getState().agentConversations[0].rounds.slice(1)
    expect(first.outputTaskIds).toHaveLength(1)
    expect(second.outputTaskIds).toHaveLength(1)
    expect(first.outputTaskIds[0]).not.toBe(second.outputTaskIds[0])
    expect(useStore.getState().tasks.filter((task) => task.agentToolCallId === 'same-call').map((task) => task.agentRoundId).sort()).toEqual([first.id, second.id].sort())
  })

  it('keeps the edited message and its attachments when reselecting Agent mode', () => {
    const state = useStore.getState()
    state.setPrompt('编辑中的消息')
    state.setInputImages([imageA])
    state.setAppMode('agent')
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: 'round-a', prompt: '编辑中的消息', inputImages: [imageA] })
  })

  it('shows a submitted followup while keeping the newly opened ancestor edit', async () => {
    const state = useStore.getState()
    useStore.setState({ agentEditingRoundId: null, prompt: '带图追问', inputImages: [imageA], maskDraft: null })
    const pending = submitAgentMessage()
    state.setAgentEditingRoundId('round-a')
    state.setPrompt('正在修改原消息')
    await pending
    const latest = useStore.getState()
    const [conversation] = latest.agentConversations
    expect(getActiveAgentRounds(conversation).map((round) => round.prompt)).toEqual(['画一只猫', '带图追问'])
    expect(latest).toMatchObject({ agentEditingRoundId: 'round-a', prompt: '正在修改原消息' })
    state.setAgentEditingRoundId(null)
    expect(useStore.getState().agentConversations[0].activeRoundId).toBe(conversation.rounds[1].id)
  })

  it('continues the current conversation after leaving privacy mode while editing its first message', async () => {
    const state = useStore.getState()
    state.togglePrivacyMode()
    state.setAppMode('agent')
    const id = state.createAgentConversation()
    const conversation = () => useStore.getState().agentConversations.find((item) => item.id === id)!
    const api = vi.mocked(callAgentResponsesApi)
    api.mockResolvedValue({ text: '收到', images: [], outputItems: [], responseId: 'reply' })
    for (const prompt of ['第一轮', '第二轮']) {
      state.setPrompt(prompt)
      await submitAgentMessage()
      await vi.waitFor(() => expect(conversation().rounds.every((round) => round.status === 'done')).toBe(true))
    }
    const [first, second] = conversation().rounds
    await editAgentRoundMessage(id, first, first.prompt)
    expect(useStore.getState().agentEditingRoundId).toBe(first.id)
    state.togglePrivacyMode()
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: null, prompt: '' })

    state.setPrompt('继续追问')
    await submitAgentMessage()
    expect(conversation().rounds[2].parentRoundId).toBe(second.id)
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3))
    expect(api.mock.calls[2][0].input).toMatchObject([
      { role: 'user', content: [{ text: '第一轮' }] },
      { role: 'assistant', content: [{ text: '收到' }] },
      { role: 'user', content: [{ text: '第二轮' }] },
      { role: 'assistant', content: [{ text: '收到' }] },
      { role: 'user', content: [{ text: '继续追问' }] },
    ])
  })

  it('ignores images loaded after switching to another edit', async () => {
    const [conversation] = useStore.getState().agentConversations
    const original = { ...conversation.rounds[0], id: 'edit-a', inputImageIds: ['slow-edit-image'] }
    const other = { ...original, id: 'edit-b', inputImageIds: [] }
    useStore.setState({ agentConversations: [{ ...conversation, rounds: [original, other] }] })
    const loading = deferred<Awaited<ReturnType<typeof getImage>>>()
    vi.mocked(getImage).mockImplementationOnce(() => loading.promise)
    const pending = editAgentRoundMessage(conversation.id, original, '编辑 A')
    await editAgentRoundMessage(conversation.id, other, '编辑 B')
    loading.resolve(undefined)
    await pending
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: other.id, prompt: '编辑 B', inputImages: [] })
  })

  it('keeps the visible draft when the historical mask is unavailable and blocks a submit while it loads', async () => {
    const state = useStore.getState()
    const conversation = state.agentConversations[0]
    const original = { ...conversation.rounds[0], inputImageIds: ['delayed-base'], maskTargetImageId: 'delayed-base', maskImageId: 'lost-edit-mask' }
    useStore.setState({
      agentConversations: [{ ...conversation, rounds: [original] }], agentEditingRoundId: null, agentInputDrafts: {},
      prompt: '尚未发出的追问', inputImages: [], maskDraft: null,
    })
    const loading = deferred<Awaited<ReturnType<typeof getImage>>>()
    vi.mocked(getImage).mockImplementationOnce(() => loading.promise)
    const pending = editAgentRoundMessage(conversation.id, original, original.prompt)
    await submitAgentMessage()
    expect(state.showToast).toHaveBeenCalledWith('正在读取待编辑消息的图片，请稍候', 'info')
    loading.resolve({ ...imageA, id: 'delayed-base' })
    await pending
    expect(state.showToast).toHaveBeenCalledWith('遮罩或底图已不存在，无法编辑此消息', 'error')
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: null, prompt: '尚未发出的追问' })
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
  })

  it.each([false, true])('consumes a pending public submission while preserving the private draft (first message %s)', async (first) => {
    const state = useStore.getState()
    if (first) useStore.setState({ agentConversations: [], activeAgentConversationId: null })
    useStore.setState({ agentEditingRoundId: null, maskDraft: null, agentInputDrafts: {} })
    state.setPrompt('公开会话的带图消息')
    state.setInputImages([imageA])
    const pending = submitAgentMessage()
    const id = useStore.getState().activeAgentConversationId!
    state.togglePrivacyMode()
    expect(useStore.getState().privacyMode?.hiddenConversationIds.has(id)).toBe(true)
    state.setAppMode('agent')
    const privateId = state.createAgentConversation()
    expect(privateId).not.toBe(id)
    state.setPrompt('隐私模式的草稿')
    await pending
    const current = useStore.getState()
    expect(current.prompt).toBe('隐私模式的草稿')
    expect(current.privacyMode?.inputSnapshot).toMatchObject({ prompt: '', inputImages: [] })
    expect(current.privacyMode?.inputSnapshot.agentInputDrafts[id]).toBeUndefined()
    const rounds = current.agentConversations.find((item) => item.id === id)!.rounds
    expect(rounds[rounds.length - 1].prompt).toBe('公开会话的带图消息')
    state.togglePrivacyMode()
    state.setActiveAgentConversationId(id)
    expect(useStore.getState()).toMatchObject({ prompt: '', inputImages: [] })
  })

  it('cancels a preparing submission when deleting a conversation and clears its privacy snapshot', async () => {
    const state = useStore.getState()
    state.setAgentEditingRoundId(null)
    state.setPrompt('删除前的追问')
    state.setInputImages([imageA])
    const pending = submitAgentMessage()
    state.togglePrivacyMode()
    expect(useStore.getState().privacyMode?.inputSnapshot.activeAgentConversationId).toBe('conversation-a')
    await state.deleteAgentConversation('conversation-a')
    await pending
    const snapshot = useStore.getState().privacyMode!.inputSnapshot
    expect(snapshot).toMatchObject({ activeAgentConversationId: null, prompt: '', inputImages: [] })
    expect(snapshot.agentInputDrafts).not.toHaveProperty('conversation-a')
    state.togglePrivacyMode()
    expect(useStore.getState().agentConversations).toEqual([])
    expect(useStore.getState().agentInputDrafts).not.toHaveProperty('conversation-a')
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
  })

  it('keeps a pending send on its captured branch and consumes the submitted draft only once', async () => {
    const state = useStore.getState()
    const original = state.agentConversations[0]
    const other = { ...original.rounds[0], id: 'round-b', userMessageId: 'user-b' }
    useStore.setState({
      appMode: 'agent', activeAgentConversationId: original.id, agentEditingRoundId: null,
      agentConversations: [{ ...original, rounds: [...original.rounds, other] }],
      prompt: '追问 A', inputImages: [imageA], maskDraft: null, agentInputDrafts: {},
    })
    const pending = submitAgentMessage()
    const duplicate = submitAgentMessage()
    state.setActiveAgentRoundId(original.id, other.id)
    state.setPrompt('追问 B')
    await Promise.all([pending, duplicate])
    const latest = useStore.getState()
    const [conversation] = latest.agentConversations
    expect(conversation.rounds).toHaveLength(3)
    expect(conversation.rounds[2]).toMatchObject({ parentRoundId: 'round-a', prompt: '追问 A' })
    expect(conversation.activeRoundId).toBe(other.id)
    expect(latest.prompt).toBe('追问 B')
    expect(Object.values(latest.agentInputDrafts).some((draft) => draft.prompt === '追问 A')).toBe(false)
  })

  it.each(['assistant', 'user'] as const)('blocks a %s retry while a gallery batch is active', async (role) => {
    useStore.getState().setBatchProgress({ started: 1, finished: 0, total: 2 })
    try {
      await retryAgentMessage('conversation-a', 'round-a', role)
      expect(useStore.getState().showToast).toHaveBeenCalledWith('画廊批量任务进行中，请等待完成或回到画廊停止后再提交', 'error')
      expect(useStore.getState().agentConversations[0].rounds).toHaveLength(1)
      expect(callAgentResponsesApi).not.toHaveBeenCalled()
    } finally {
      useStore.getState().setBatchProgress(null)
    }
  })

  it.each(['assistant', 'user'] as const)('fails a %s retry before sending when its stored attachment is missing', async (role) => {
    const original = useStore.getState().agentConversations[0]
    useStore.setState({ agentConversations: [{ ...original, rounds: [{ ...original.rounds[0], inputImageIds: ['missing-source'] }] }] })
    await retryAgentMessage(original.id, original.rounds[0].id, role)
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[1]).toMatchObject({
      status: 'error', error: '第 1 张输入图片已不存在',
    }))
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('done')
  })

  it('creates a sibling round from the assistant message regardless of retry setting', async () => {
    await retryAgentMessage('conversation-a', 'round-a', 'assistant')

    const conversation = useStore.getState().agentConversations[0]
    const newRound = conversation.rounds.find((round) => round.id !== 'round-a')
    expect(newRound).toMatchObject({
      index: 1,
      parentRoundId: null,
      prompt: '画一只猫',
      inputImageIds: [imageA.id],
      status: 'running',
      outputTaskIds: [],
    })
    expect(conversation.activeRoundId).toBe(newRound?.id)
    expect(conversation.messages).toContainEqual(expect.objectContaining({
      role: 'user',
      content: '画一只猫',
      roundId: newRound?.id,
      inputImageIds: [imageA.id],
    }))
    expect(useStore.getState().agentEditingRoundId).toBeNull()
  })

  it.each(['user', 'assistant'] as const)('preserves the failed round when retrying the %s card', async (role) => {
    useStore.setState({
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [{
            id: 'round-a',
            index: 1,
            parentRoundId: null,
            userMessageId: 'user-a',
            assistantMessageId: 'assistant-a',
            prompt: '画一只猫',
            inputImageIds: [imageA.id],
            outputTaskIds: ['task-a'],
            status: 'error',
            error: '失败',
            createdAt: 1,
            finishedAt: 2,
          }],
          messages: [
            { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', inputImageIds: [imageA.id], createdAt: 1 },
            { id: 'assistant-a', role: 'assistant', content: '请求失败：失败', roundId: 'round-a', outputTaskIds: ['task-a'], createdAt: 2 },
          ],
        }),
      ],
    })

    await retryAgentMessage('conversation-a', 'round-a', role)

    const conversation = useStore.getState().agentConversations[0]
    expect(conversation.rounds).toHaveLength(2)
    const [original, retry] = conversation.rounds
    expect(original).toMatchObject({ status: 'error', error: '失败', outputTaskIds: ['task-a'] })
    expect(conversation.messages.find((message) => message.id === 'assistant-a')?.content).toBe('请求失败：失败')
    expect(conversation.activeRoundId).toBe(retry.id)
    expect(retry.userBranchId).toBe(role === 'assistant' ? original.userMessageId : retry.userMessageId)
    expect(retry.userMessageId).not.toBe(original.userMessageId)
    expect(retry.outputTaskIds).toEqual([])
  })
})

describe('reused task API profile', () => {
  const openaiProfile = createDefaultOpenAIProfile({ id: 'openai-profile', apiKey: 'openai-key' })
  const falProfile = createDefaultFalProfile({ id: 'fal-profile', name: 'fal 配置', apiKey: 'fal-key' })

  beforeEach(async () => {
    await clearTasks()
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [openaiProfile, falProfile],
        activeProfileId: openaiProfile.id,
        reuseTaskApiProfileTemporarily: true,
      }),
      prompt: '',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      tasks: [],
      showSettings: false,
      toast: null,
      reusedTaskApiProfileId: null,
      reusedTaskApiProfileName: null,
      reusedTaskApiProfileMissing: false,
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('复用任务时恢复原始搜索偏好，缺失的开关沿用当前选择', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', model: 'gemini-example-image' })
    const config = normalizeSettings({ profiles: [profile], activeProfileId: profile.id, customProviders: [
      { id: profile.provider, name: 'Example', submit: { path: 'example', body: { web: '$params.google_search', images: '$params.image_search' } } },
    ], reuseTaskApiProfileTemporarily: false })
    useStore.setState({ settings: config, params: { ...DEFAULT_PARAMS, google_search: true, image_search: true } })
    const previous = task({ apiProvider: 'openai', apiProfileId: 'old', params: { ...DEFAULT_PARAMS, google_search: undefined, image_search: undefined }, inputImageIds: [] })
    await reuseConfig(previous)
    expect(useStore.getState().params).toMatchObject({ google_search: true, image_search: true })
    await reuseConfig({ ...previous, params: { ...previous.params, google_search: true }, searchPreferences: { google_search: false } })
    expect(useStore.getState().params).toMatchObject({ google_search: false, image_search: true })
  })

  it('恢复参考图后切换模型时保留新添加的配置', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', model: 'example-a,example-b', selectedModel: 'example-a' })
    useStore.setState({ settings: normalizeSettings({ profiles: [profile], activeProfileId: profile.id, reuseTaskApiProfileTemporarily: false }) })
    const pending = deferred<Awaited<ReturnType<typeof getImage>>>()
    vi.mocked(getImage).mockImplementationOnce(() => pending.promise)
    const restoring = reuseConfig(task({ apiModel: 'example-b', inputImageIds: ['example-slow-ref'] }))
    const added = createDefaultOpenAIProfile({ id: 'example-new' })
    useStore.getState().setSettings({ profiles: [...useStore.getState().settings.profiles, added] })
    expect(useStore.getState().settings.profiles.some((item) => item.id === added.id)).toBe(true)
    pending.resolve(undefined)
    await restoring
    expect(useStore.getState().settings.profiles.some((item) => item.id === added.id)).toBe(true)
  })

  it('resolves a task API profile by stored profile id', () => {
    const resolved = getTaskApiProfile(useStore.getState().settings, task({ apiProvider: 'fal', apiProfileId: falProfile.id }))

    expect(resolved?.id).toBe(falProfile.id)
  })

  it('does not resolve a task API profile by stored name or model', () => {
    const resolved = getTaskApiProfile(useStore.getState().settings, task({
      apiProvider: 'fal',
      apiProfileName: falProfile.name,
      apiModel: falProfile.model,
    }))

    expect(resolved).toBeNull()
  })

  it('keeps unlocked preset settings and task profile references on refresh', async () => {
    const provider = { id: 'provider-internal', name: 'Custom Provider', submit: { path: 'v1/generate' } }
    const profile = createDefaultOpenAIProfile({ id: 'profile-internal', isDefault: true, provider: provider.id, model: 'model-v1' })
    const sourceTask = task({ apiProvider: provider.id, apiProfileId: profile.id })
    await putDbTask(sourceTask)
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [profile, openaiProfile],
        customProviders: [provider],
        activeProfileId: openaiProfile.id,
      }),
      tasks: [sourceTask],
      reusedTaskApiProfileId: profile.id,
    })

    await useStore.getState().setPresetImportedSettings({
      customProviders: [{ id: provider.id, name: provider.name, submit: { path: 'v2/generate' } }],
      profiles: [{ ...profile, provider: provider.id, model: 'model-v2' }],
    })

    const state = useStore.getState()
    expect(state.tasks[0]).toMatchObject({
      apiProfileId: profile.id,
      apiProvider: provider.id,
    })
    expect(state.settings.profiles[0]).toMatchObject({ id: profile.id, model: 'model-v1' })
    expect(state.settings.customProviders[0]).toMatchObject({ id: provider.id, submit: { path: 'generate' } })
    expect(state.reusedTaskApiProfileId).toBe(profile.id)
    expect((await getAllTasks())[0]).toMatchObject({
      apiProfileId: profile.id,
      apiProvider: provider.id,
    })
  })

  it('preserves the history of a local profile when a deployment claims its ID', async () => {
    const oldProvider = { id: 'provider-old', name: 'Old Provider', submit: { path: 'old' } }
    const profile = createDefaultOpenAIProfile({ id: 'stable-profile', isDefault: true, provider: oldProvider.id })
    const sourceTask = task({ apiProvider: oldProvider.id, apiProfileId: profile.id })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, customProviders: [oldProvider], profiles: [profile] }),
      tasks: [sourceTask],
    })

    await useStore.getState().setPresetImportedSettings({
      customProviders: [{ id: 'provider-new', name: 'New Provider', submit: { path: 'new' } }],
      profiles: [{ ...profile, provider: 'provider-new', model: 'model-new' }],
    })

    const state = useStore.getState()
    expect(state.tasks[0].apiProfileId).not.toBe(profile.id)
    expect(getTaskApiProfile(state.settings, state.tasks[0])).toMatchObject({
      id: state.tasks[0].apiProfileId,
      provider: 'provider-old',
      model: DEFAULT_IMAGES_MODEL,
    })
  })

  it('reuses the task API profile temporarily without switching the active profile', async () => {
    await reuseConfig(task({
      apiProvider: 'fal',
      apiProfileId: falProfile.id,
      params: { ...DEFAULT_PARAMS, n: 8, size: 'auto', quality: 'auto' },
    }))

    const state = useStore.getState()
    expect(state.settings.activeProfileId).toBe(openaiProfile.id)
    expect(state.reusedTaskApiProfileId).toBe(falProfile.id)
    expect(state.params).toMatchObject({ n: 4, size: '1360x1024', quality: 'high' })
    expect(state.showToast).toHaveBeenCalledWith('已临时复用该任务的 API 配置「fal 配置」', 'success')
  })

  it('复用编辑任务时同时恢复模型、参考图和自动尺寸', async () => {
    await putImage(imageA)
    const snapshots: Array<[number, string]> = []
    const unsubscribe = useStore.subscribe((state) => {
      if (state.reusedTaskApiProfileId === falProfile.id) snapshots.push([state.inputImages.length, state.params.size])
    })
    try {
      await reuseConfig(task({ apiProvider: 'fal', apiProfileId: falProfile.id, inputImageIds: [imageA.id], params: { ...DEFAULT_PARAMS, size: 'auto' } }))
      expect(snapshots.length).toBeGreaterThan(0)
      for (const snapshot of snapshots) expect(snapshot).toEqual([1, 'auto'])
    } finally {
      unsubscribe()
    }
  })

  it('keeps selected image mentions when reusing a task with different current input images', async () => {
    await clearImages()
    await putImage(imageA)
    await putImage(imageB)
    const taskPrompt = `参考 ${getSelectedImageMentionLabel(1)} 生成`

    useStore.setState({
      prompt: `当前 ${getSelectedImageMentionLabel(1)}`,
      inputImages: [
        { id: 'current-x', dataUrl: 'data:image/png;base64,x' },
        { id: 'current-y', dataUrl: 'data:image/png;base64,y' },
      ],
    })

    await reuseConfig(task({
      apiProvider: 'openai',
      apiProfileId: openaiProfile.id,
      prompt: taskPrompt,
      inputImageIds: [imageA.id, imageB.id],
    }))

    const state = useStore.getState()
    expect(state.inputImages.map((img) => img.id)).toEqual([imageA.id, imageB.id])
    expect(state.prompt).toBe(taskPrompt)
  })

  it('clears temporary reuse when switching current settings to the reused API profile', async () => {
    await reuseConfig(task({ apiProvider: 'fal', apiProfileId: falProfile.id }))

    useStore.getState().setSettings({ activeProfileId: falProfile.id })

    const state = useStore.getState()
    expect(state.settings.activeProfileId).toBe(falProfile.id)
    expect(state.reusedTaskApiProfileId).toBeNull()
    expect(state.reusedTaskApiProfileMissing).toBe(false)
  })

  it('normalizes reused params to the current API profile when temporary reuse is disabled', async () => {
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        reuseTaskApiProfileTemporarily: false,
      }),
    })

    await reuseConfig(task({
      apiProvider: 'fal',
      apiProfileId: falProfile.id,
      params: { ...DEFAULT_PARAMS, n: 8, size: 'auto', quality: 'auto' },
    }))

    const state = useStore.getState()
    expect(state.settings.activeProfileId).toBe(openaiProfile.id)
    expect(state.reusedTaskApiProfileId).toBeNull()
    expect(state.params).toMatchObject({ n: 8, size: 'auto', quality: 'auto' })
  })

  it('asks whether to submit with current API profile when the reused API profile is missing', async () => {
    await reuseConfig(task({ apiProvider: 'fal', apiProfileId: 'missing-profile' }))

    const state = useStore.getState()
    expect(state.tasks).toEqual([])
    expect(state.setConfirmDialog).toHaveBeenCalledWith(expect.objectContaining({
      title: '找不到 API 配置',
      message: '找不到复用任务所使用的 API 配置「未知配置」，要使用当前的 API 配置「默认」提交任务吗？',
      confirmText: '使用当前配置提交',
      cancelText: '放弃提交',
    }))
    expect(state.showSettings).toBe(false)
  })
})

describe('task failure notification', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
  })

  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    vi.mocked(callImageApi).mockReset()
    vi.mocked(callAgentResponsesApi).mockReset()
    vi.mocked(showBrowserNotification).mockClear()
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        taskCompletionNotification: true,
      }),
      appMode: 'gallery',
      prompt: 'prompt',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      tasks: [],
      agentConversations: [agentConversation({ id: 'conversation-a' })],
      activeAgentConversationId: 'conversation-a',
      agentEditingRoundId: null,
      detailTaskId: null,
      showToast: vi.fn(),
    })
  })

  it('counts a cross-origin result as completed and keeps it when clearing failures', async () => {
    const url = 'https://images.example.com/generated.png'
    const remoteOutputs = [{ requestIndex: 0, url }]
    vi.mocked(callImageApi).mockResolvedValueOnce({ images: [], remoteOutputs, rawImageUrls: [url] })
    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]).toMatchObject({ status: 'done', error: null, remoteOutputs }))
    expect(useStore.getState().showToast).toHaveBeenCalledWith(expect.stringContaining('1 张未下载'), 'warning')
    expect(useStore.getState().detailTaskId).toBeNull()
    await clearFailedTasks()
    expect(getTaskOutputSlots(useStore.getState().tasks[0])).toMatchObject([{ remoteOutput: { url } }])
  })

  it('notifies a gallery failure once without the error detail', async () => {
    vi.mocked(callImageApi).mockRejectedValueOnce(new Error('接口报错'))

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))

    expect(showBrowserNotification).toHaveBeenCalledOnce()
    expect(showBrowserNotification).toHaveBeenCalledWith('图像生成失败', { body: '请回到应用查看详情。', tag: 'task-failure' })
  })

  it('does not notify a failure when the setting is off', async () => {
    useStore.setState({ settings: { ...useStore.getState().settings, taskCompletionNotification: false } })
    vi.mocked(callImageApi).mockRejectedValueOnce(new Error('接口报错'))

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))

    expect(showBrowserNotification).not.toHaveBeenCalled()
  })

  it('reports batch failures once in the batch summary', async () => {
    vi.mocked(callImageApi)
      .mockRejectedValueOnce(new Error('第一条失败'))
      .mockResolvedValueOnce({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    useStore.setState({
      settings: { ...useStore.getState().settings, showBatchPrompt: true, batchPromptEnabled: true, batchPromptMode: 'queue' },
      prompt: 'first\n\n\nsecond',
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().batchProgress).toBeNull())

    expect(showBrowserNotification).toHaveBeenCalledOnce()
    expect(showBrowserNotification).toHaveBeenCalledWith('批量生成完成', { body: '批量生成完成：成功 1 条，失败 1 条。', tag: 'task-completion' })
  })

  it('releases a batch slot while a disconnected task waits for its result', async () => {
    const profile = createDefaultFalProfile({ id: 'example-fal', apiKey: 'example-key' })
    useStore.setState({
      settings: normalizeSettings({ ...useStore.getState().settings, profiles: [profile], activeProfileId: profile.id, showBatchPrompt: true, batchPromptEnabled: true, batchPromptMode: 'queue' }),
      prompt: 'example first\n\n\nexample second',
    })
    vi.mocked(callImageApi).mockImplementationOnce(async (opts) => {
      opts.onFalRequestEnqueued?.({ requestId: 'example-request', endpoint: 'example/queue' })
      throw new Error('network error')
    }).mockResolvedValueOnce({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })

    await submitTask()
    expect(useStore.getState().batchProgress).toBeNull()
    expect(showBrowserNotification).toHaveBeenCalledWith('批量提交结束', { body: '批量提交结束：成功 1 条，待恢复 1 条。', tag: 'task-completion' })
    const pending = useStore.getState().tasks.find((t) => t.asyncJob?.recoverable)!
    expect(pending).toMatchObject({ finishedAt: null, elapsed: null })
    expect(taskMatchesFilterStatus(pending, 'running')).toBe(true)
    expect(taskMatchesFilterStatus(pending, 'error')).toBe(false)
    await clearFailedTasks()
    await retryTask(pending)
    expect(vi.mocked(callImageApi)).toHaveBeenCalledTimes(2)
    const settled = vi.fn()
    const waiting = waitForTaskSettled(pending.id).then(settled)
    await Promise.resolve()
    expect(settled).not.toHaveBeenCalled()
    await removeTask(pending)
    await waiting
    expect(settled).toHaveBeenCalledOnce()
  })

  it('notifies an Agent reply failure', async () => {
    useStore.setState({ appMode: 'agent' })
    vi.mocked(callAgentResponsesApi).mockRejectedValueOnce(new Error('模型不可用'))

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'error' }))

    expect(showBrowserNotification).toHaveBeenCalledOnce()
    expect(showBrowserNotification).toHaveBeenCalledWith('Agent 回复失败', { body: '请回到应用查看详情。', tag: 'task-failure' })
  })

  it('notifies when a recovered fal task finally fails', async () => {
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    useStore.setState({ settings: normalizeSettings({ ...useStore.getState().settings, profiles: [falProfile], activeProfileId: falProfile.id }) })
    await putDbTask(task({
      id: 'fal-task',
      apiProvider: 'fal',
      apiProfileId: 'fal-profile',
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      finishedAt: null,
      elapsed: null,
    }))
    vi.mocked(getFalQueuedImageResult).mockRejectedValueOnce(new Error('quota exceeded'))

    await initStore()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]).toMatchObject({ status: 'error', error: 'quota exceeded', asyncJob: { kind: 'fal', recoverable: false } }))

    expect(showBrowserNotification).toHaveBeenCalledOnce()
    expect(showBrowserNotification).toHaveBeenCalledWith('图像生成失败', { body: '请回到应用查看详情。', tag: 'task-failure' })
  })

  it('notifies a watchdog timeout once and ignores the late request failure', async () => {
    vi.useFakeTimers()
    try {
      const timeoutProfile = createDefaultOpenAIProfile({ id: 'timeout-profile', apiKey: 'test-key', timeout: 1 })
      useStore.setState({ settings: normalizeSettings({ ...useStore.getState().settings, profiles: [timeoutProfile], activeProfileId: timeoutProfile.id }) })
      const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
      vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

      await submitTask()
      await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledOnce())
      await vi.advanceTimersByTimeAsync(1000)
      expect(useStore.getState().tasks[0]).toMatchObject({ status: 'error' })
      request.reject(new Error('late failure'))
      await vi.advanceTimersByTimeAsync(0)

      expect(showBrowserNotification).toHaveBeenCalledOnce()
      expect(showBrowserNotification).toHaveBeenCalledWith('图像生成失败', expect.objectContaining({ tag: 'task-failure' }))
    } finally {
      vi.useRealTimers()
    }
  })

  it('only reports the Agent round when its image task fails', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      agentConversations: [],
    })
    await putDbTask(task({
      id: 'agent-fal-task',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
    }))
    await putAgentConversation(agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: ['agent-fal-task'],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: ['agent-fal-task'], createdAt: 2 },
      ],
    }))
    vi.mocked(getFalQueuedImageResult).mockRejectedValueOnce(new Error('quota exceeded'))

    await initStore()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0]?.rounds[0]).toMatchObject({ status: 'error', error: 'quota exceeded' }))

    expect(showBrowserNotification).toHaveBeenCalledOnce()
    expect(showBrowserNotification).toHaveBeenCalledWith('Agent 回复失败', expect.objectContaining({ tag: 'task-failure' }))
    expect(showBrowserNotification).not.toHaveBeenCalledWith('图像生成失败', expect.anything())
  })

  it('does not notify when the user stops an Agent reply', async () => {
    useStore.setState({ appMode: 'agent' })
    vi.mocked(callAgentResponsesApi).mockImplementationOnce((opts) => new Promise((_, reject) => {
      opts.signal?.addEventListener('abort', () => reject(new DOMException('Agent 请求已停止', 'AbortError')), { once: true })
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledOnce())
    stopAgentResponse('conversation-a')
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'error', error: '已停止生成。' }))
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(showBrowserNotification).not.toHaveBeenCalled()
  })
})

describe('client connection errors', () => {
  beforeEach(async () => {
    await clearTasks()
    vi.mocked(callImageApi).mockReset()
    const profile = createDefaultOpenAIProfile({ id: 'client-profile', apiKey: 'test-key', apiMode: 'images' })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      appMode: 'gallery',
      prompt: 'prompt',
      inputImages: [],
      maskDraft: null,
      params: { ...DEFAULT_PARAMS },
      tasks: [],
      showToast: vi.fn(),
    })
  })

  it('shows an identified reason without the immediate failure hint', async () => {
    vi.mocked(callImageApi).mockRejectedValueOnce(new FetchConnectError('无法解析域名，请检查 API 地址是否正确。（错误码 11001）'))

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))

    expect(useStore.getState().tasks[0].error).toBe('无法解析域名，请检查 API 地址是否正确。（错误码 11001）')
  })

  it('keeps the immediate failure hint for the fallback reason', async () => {
    vi.mocked(callImageApi).mockRejectedValueOnce(new FetchConnectError('无法连接到服务器。（unexpected eof）'))

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))

    const error = useStore.getState().tasks[0].error!
    expect(error.startsWith('无法连接到服务器。（unexpected eof）\n提示：请求立即失败，可能原因：')).toBe(true)
    expect(error).not.toContain('Failed to fetch')
  })

  it('treats a connection error as recoverable for queued fal requests', async () => {
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    useStore.setState({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [falProfile], activeProfileId: falProfile.id }) })
    vi.mocked(callImageApi).mockImplementationOnce(async (opts) => {
      opts.onFalRequestEnqueued?.({ requestId: 'fal-request', endpoint: 'fal-endpoint' })
      // 消息不含“连接”“断开”等字样，只能靠错误类型判断为可恢复
      throw new FetchConnectError('无法解析域名，请检查 API 地址是否正确。（错误码 11001）')
    })

    await submitTask()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))

    expect(useStore.getState().tasks[0]).toMatchObject({ asyncJob: { kind: 'fal', recoverable: true }, error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。' })
    await removeTask(useStore.getState().tasks[0])
  })

  it.each([
    ['连接被服务器重置。（错误码 10054）', true],
    ['无法解析域名，请检查 API 地址是否正确。（错误码 11001）', false],
  ])('adds the gateway timeout hint after about 60 seconds only when the connection was dropped: %s', async (reason, hinted) => {
    const now = Date.now()
    const dateNow = vi.spyOn(Date, 'now')
    vi.mocked(callImageApi).mockImplementationOnce(async () => {
      dateNow.mockReturnValue(now + 60_000)
      throw new FetchConnectError(reason)
    })

    try {
      await submitTask()
      await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))
    } finally {
      dateNow.mockRestore()
    }

    const error = useStore.getState().tasks[0].error!
    if (hinted) expect(error.startsWith(`${reason}\n提示：请求等待约 60 秒后被断开`)).toBe(true)
    else expect(error).toBe(reason)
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
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    vi.mocked(callImageApi).mockReset()
    vi.mocked(showBrowserNotification).mockClear()
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        taskCompletionNotification: true,
      }),
      privacyMode: null,
      appMode: 'gallery',
      prompt: 'secret prompt',
      inputImages: [imageA],
      maskDraft: null,
      maskEditorImageId: null,
      galleryInputDraft: null,
      agentInputDrafts: { 'conversation-a': { prompt: 'agent draft', inputImages: [], maskDraft: null, maskEditorImageId: null, updatedAt: 1 } },
      params: { ...DEFAULT_PARAMS },
      tasks: [task({ id: 'old-task', createdAt: 1 })],
      agentConversations: [agentConversation({ id: 'conversation-a', messages: [{ id: 'm', role: 'user', content: 'hi', roundId: 'r', createdAt: 1 }] })],
      activeAgentConversationId: 'conversation-a',
      searchQuery: 'secret',
      filterFavorite: true,
      showSettings: true,
      detailTaskId: 'old-task',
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


describe('参考图数量限制入口', () => {
  const images = Array.from({ length: 6 }, (_, idx) => ({ id: `limit-${idx}`, dataUrl: `data:image/png;base64,${idx}` }))
  const profile = createDefaultFalProfile({ id: 'limit-fal', apiKey: 'test-key', model: 'xai/grok-imagine-image/v2.0' })

  beforeEach(() => {
    vi.mocked(callImageApi).mockClear()
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      appMode: 'gallery', prompt: '测试', inputImages: [], params: { ...DEFAULT_PARAMS }, tasks: [],
      reusedTaskApiProfileId: null, reusedTaskApiModel: null, reusedTaskApiProfileMissing: false,
      maskDraft: null, batchProgress: null, showToast: vi.fn(),
    })
  })

  it('共用添加入口保留超限图片，重复图片不占名额', () => {
    for (const img of images.slice(0, 5)) useStore.getState().addInputImage(img)
    expect(() => useStore.getState().addInputImage(images[0])).not.toThrow()
    expect(() => useStore.getState().addInputImage(images[5])).not.toThrow()
    expect(useStore.getState().inputImages).toEqual(images)
  })

  it('切换到更低上限保留全部图片，提交前阻止请求且不创建任务', async () => {
    useStore.getState().setInputImages(images)
    useStore.getState().setSettings({ profiles: [{ ...profile, model: 'xai/grok-imagine-image' }] })
    expect(useStore.getState().inputImages).toEqual(images)
    expect(await submitTask()).toEqual([])
    expect(useStore.getState().showToast).toHaveBeenCalledWith(expect.stringContaining('最多支持 3 张'), 'error')
    expect(callImageApi).not.toHaveBeenCalled()
    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().inputImages).toEqual(images)
  })

  it('命令行创建记录和发送请求使用同一份配置、模型和参数', async () => {
    const profile = { id: 'example', name: 'Example A', provider: 'custom-example', model: 'example-a, example-b', selectedModel: 'example-b', baseUrl: 'https://a.example.com', apiKey: 'example-a' }
    const provider = { id: 'custom-example', name: 'Example', submit: { path: 'example-a', body: { n: '$params.n' } } }
    const settings = normalizeSettings({ profiles: [profile], customProviders: [provider] })
    const params = { ...DEFAULT_PARAMS, n: 2 }
    const edited = normalizeSettings({
      profiles: [{ ...profile, name: 'Example B', model: 'example-c', baseUrl: 'https://b.example.com', apiKey: 'example-b' }],
      customProviders: [{ ...provider, submit: { ...provider.submit, path: 'example-b' } }],
    })
    useStore.setState({ settings: edited, params: { ...DEFAULT_PARAMS, n: 3 } })
    vi.mocked(callImageApi).mockResolvedValueOnce({ images: [] })

    const prepared = prepareImageRequest(settings, getActiveApiProfile(settings), params, 0)
    const ids = await submitTask({ input: { settings, prepared, prompts: ['测试'], inputImages: [], inputImageUrls: [] } })
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('done'))
    expect(ids).toEqual([useStore.getState().tasks[0].id])
    expect(useStore.getState().tasks[0]).toMatchObject({ apiProfileName: 'Example A', apiModel: 'example-b', params: { n: 2 } })
    expect(callImageApi).toHaveBeenCalledWith(expect.objectContaining({
      settings: expect.objectContaining({
        baseUrl: profile.baseUrl, apiKey: profile.apiKey, model: 'example-b',
        customProviders: [expect.objectContaining({ submit: expect.objectContaining({ path: 'example-a' }) })],
      }),
      params: expect.objectContaining({ n: 2 }),
    }))
    expect(vi.mocked(callImageApi).mock.calls[0][0].prepared).toBe(prepared)
    expect(useStore.getState().params.n).toBe(3)
  })

  it('链接参考图在队列等待期间被移除时，两条请求仍使用提交时的链接', async () => {
    const profile = createDefaultOpenAIProfile({ id: 'example', provider: 'custom-example', apiKey: 'example' })
    const url = 'https://example.com/reference.png'
    await putImage(imageA)
    useStore.setState({
      settings: normalizeSettings({
        profiles: [profile], activeProfileId: profile.id, showBatchPrompt: true, batchPromptEnabled: true, batchPromptMode: 'queue',
        customProviders: [{ id: profile.provider, name: 'Example', submit: { path: 'example', body: { references: '$inputImages.urls' } } }],
      }),
      prompt: 'first\n\n\nsecond', inputImages: [imageA], imageSourceUrls: { [imageA.id]: url },
    })
    const pending = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockReturnValueOnce(pending.promise).mockResolvedValueOnce({ images: [] })
    const batch = submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledOnce())
    useStore.setState({ imageSourceUrls: {} })
    pending.resolve({ images: [] })
    expect(await batch).toHaveLength(2)
    expect(vi.mocked(callImageApi).mock.calls.map(([request]) => request.inputImageUrls)).toEqual([[url], [url]])
  })

  it('命令行直接提交同样校验，不修改输入草稿', async () => {
    useStore.getState().addInputImage(images[0])
    const { settings, params } = useStore.getState()
    expect(await submitTask({ input: { settings, prepared: prepareImageRequest(settings, getActiveApiProfile(settings), params, images.length), prompts: ['测试'], inputImages: images, inputImageUrls: images.map(() => null) } })).toEqual([])
    expect(callImageApi).not.toHaveBeenCalled()
    expect(useStore.getState().inputImages).toEqual([images[0]])
  })

  it.each([['gif', 'png'], ['svg', 'png'], ['jpeg', 'gif']] as const)('涉及动画或矢量图时，提交和重试都拒绝把 %s 改为 %s', async (original, target) => {
    const submit = { path: 'example', body: { format: '$params.output_format' } }
    const params = { ...DEFAULT_PARAMS, output_format: original }
    const source = task({ params, inputImageIds: ['one', 'two'], outputImages: ['existing'] })
    const settings = normalizeSettings({
      activeProfileId: 'example', retryMode: 'overwriteAll', alwaysShowRetryButton: true,
      profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example', baseUrl: 'https://example.com' }],
      customProviders: [{ id: 'custom-example', name: 'Example', submit, editSubmit: { ...submit, disabledParameterValues: { output_format: OUTPUT_FORMATS.filter((value) => value !== target) } }, capabilityRules: [
        { params: { input_image_count: { max: 4 } } },
        { when: { output_format: 'gif' }, params: { input_image_count: { max: 0 } } },
      ] }],
    })
    useStore.setState({ settings, tasks: [source], inputImages: images.slice(0, 2), params })
    expect(await submitTask()).toEqual([])
    await retryTask(source)
    const state = useStore.getState()
    expect(vi.mocked(state.showToast).mock.calls).toEqual(Array(2).fill([`当前接口不支持 ${original.toUpperCase()} 输出`, 'error']))
    expect(state.tasks).toEqual([source])
    expect(callImageApi).not.toHaveBeenCalled()
  })

  it('重试 GIF 时保留动画格式，质量使用当前模型的可用值', async () => {
    const source = task({ params: { ...DEFAULT_PARAMS, output_format: 'gif', quality: 'medium' } })
    const settings = normalizeSettings({
      activeProfileId: 'example', retryMode: 'overwriteAll', alwaysShowRetryButton: true,
      profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example', baseUrl: 'https://example.com' }],
      customProviders: [{ id: 'custom-example', name: 'Example', disabledParameterValues: { quality: ['medium'] },
        submit: { path: 'example', body: { format: '$params.output_format', quality: '$params.quality' } },
      }],
    })
    useStore.setState({ settings, tasks: [source] })
    vi.mocked(callImageApi).mockResolvedValueOnce({ images: [images[0].dataUrl] })
    await retryTask(source)
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
    expect(callImageApi).toHaveBeenCalledWith(expect.objectContaining({ params: expect.objectContaining({ output_format: 'gif', quality: 'auto' }) }))
  })

  it('重试 JPEG 时可按当前编辑接口改用 PNG，按实际格式检查参考图和压缩率', async () => {
    const params = { ...DEFAULT_PARAMS, output_format: 'jpeg' as const, output_compression: 80, quality: 'max' as const }
    const image = images[0]
    await putImage({ ...image, source: 'upload', createdAt: 1 })
    const source = task({ params, inputImageIds: [image.id] })
    const submit = { path: 'example', body: { format: '$params.output_format', quality: '$params.quality' } }
    const settings = normalizeSettings({
      activeProfileId: 'example', retryMode: 'overwriteAll', alwaysShowRetryButton: true,
      profiles: [{ id: 'example', provider: 'custom-example', model: 'gpt-image-2', apiKey: 'example', baseUrl: 'https://example.com' }],
      customProviders: [{ id: 'custom-example', name: 'Example', submit, editSubmit: { ...submit, disabledParameterValues: { output_format: ['jpeg', 'webp', 'gif', 'svg'] } }, capabilityRules: [
        { when: { output_format: ['jpeg', 'webp', 'gif', 'svg'] }, params: { input_image_count: { max: 0 } } },
        { when: { output_format: 'png' }, params: { input_image_count: { max: 1 } } },
      ] }],
    })
    useStore.setState({ settings, tasks: [source] })
    vi.mocked(callImageApi).mockResolvedValueOnce({ images: [image.dataUrl] })
    await retryTask(source)
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
    expect(useStore.getState().tasks.map((item) => item.id)).toEqual([source.id])
    expect(callImageApi).toHaveBeenCalledWith(expect.objectContaining({
      inputImageDataUrls: [image.dataUrl], params: expect.objectContaining({ output_format: 'png', output_compression: null, quality: 'high' }),
    }))
  })

  it('重试超限任务不会覆盖已有结果', async () => {
    const source = task({ inputImageIds: images.map((img) => img.id), outputImages: ['existing-output'] })
    useStore.setState({ tasks: [source] })
    await retryTask(source)
    expect(useStore.getState().tasks).toEqual([source])
    expect(callImageApi).not.toHaveBeenCalled()
    expect(useStore.getState().showToast).toHaveBeenCalledWith(expect.stringContaining('最多支持 5 张'), 'error')
  })

  it('混合 Agent 发送和重新生成均按 PNG 的参考图上限校验', async () => {
    const text = createDefaultOpenAIProfile({ id: 'example-text', apiKey: 'example', apiMode: 'responses' })
    const image = createDefaultOpenAIProfile({ id: 'example-image', provider: 'custom-example', model: 'gpt-image-2.6-example', apiKey: 'example', baseUrl: 'https://example.com' })
    const inputImages = images.slice(0, 2)
    const inputImageIds = inputImages.map((item) => item.id)
    const conversation = agentConversation({
      rounds: [{ id: 'round', index: 1, parentRoundId: null, userMessageId: 'message', prompt: '测试', inputImageIds, outputTaskIds: [], status: 'done', error: null, createdAt: 1, finishedAt: 2 }],
      messages: [{ id: 'message', role: 'user', content: '测试', roundId: 'round', createdAt: 1, inputImageIds }],
    })
    useStore.setState({
      appMode: 'agent', inputImages, agentConversations: [conversation], activeAgentConversationId: conversation.id,
      settings: normalizeSettings({ profiles: [text, image], activeProfileId: text.id, agentApiConfigMode: 'hybrid', agentTextProfileId: text.id, agentImageProfileId: image.id,
        customProviders: [{ id: image.provider, name: 'Example', submit: { path: 'example', body: { images: '$inputImages.dataUrls' } }, capabilityRules: [
          { params: { input_image_count: { max: 4 } } },
          { when: { output_format: 'png' }, params: { input_image_count: { max: 1 } } },
        ] }],
      }),
    })
    await submitAgentMessage()
    await retryAgentMessage(conversation.id, 'round', 'assistant')
    expect(vi.mocked(useStore.getState().showToast).mock.calls).toEqual(Array(2).fill([expect.stringContaining('最多支持 1 张'), 'error']))
    expect(useStore.getState().agentConversations).toEqual([conversation])
  })

  it('Agent 混合模式按图像配置校验，保留超限草稿', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'text', apiKey: 'test-key', apiMode: 'responses' })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [textProfile, profile], activeProfileId: textProfile.id, agentApiConfigMode: 'hybrid', agentTextProfileId: textProfile.id, agentImageProfileId: profile.id }),
      appMode: 'agent', inputImages: images,
    })
    await submitAgentMessage()
    expect(useStore.getState().showToast).toHaveBeenCalledWith(expect.stringContaining('最多支持 5 张'), 'error')
    expect(useStore.getState().inputImages).toEqual(images)
    expect(callImageApi).not.toHaveBeenCalled()
  })
})


describe('启动图片维护', () => {
  beforeEach(async () => {
    await clearTasks()
    await clearImages()
    await clearAgentConversations()
    vi.clearAllMocks()
    useStore.setState({
      appMode: 'gallery', tasks: [], inputImages: [], galleryInputDraft: null,
      agentInputDrafts: {}, agentConversations: [], activeAgentConversationId: null,
      privacyMode: null, imageSourceUrls: {},
    })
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
