import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, OUTPUT_FORMATS } from '../types'
import type { TaskRecord } from '../types'
import { createDefaultFalProfile, createDefaultOpenAIProfile, DEFAULT_IMAGES_MODEL, DEFAULT_RESPONSES_MODEL } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { prepareImageRequest } from '../domain/image'
import { getSelectedImageMentionLabel } from '../lib/promptImageMentions'
import { hasInterruptibleOperations } from '../lib/dataOperations'
import { ALL_FAVORITES_COLLECTION_ID } from '../lib/favoriteState'
import { getTaskOutputSlots } from '../lib/taskState'
import { FetchConnectError } from '../lib/platform'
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
import { clearImages, clearTasks, getAllImageIds, getAllTasks, getImage, putAgentConversation, putImage, putTask as putDbTask } from '../lib/db'
import { callImageApi } from '../providers/registry'
import { callAgentResponsesApi } from '../lib/agentApi'
import { getFalQueuedImageResult } from '../providers/fal'
import { removeKeyedBackgroundFromDataUrl } from '../lib/transparentImage'
import { clearFailedTasks, deleteFavoriteCollection, editOutputs, getTaskApiProfile, initStore, removeTask, retryAgentMessage, retryTask, reuseConfig, setPresetImportedSettings, stopAgentResponse, submitAgentMessage, submitTask, taskMatchesFilterStatus, useStore, waitForTaskSettled } from '../store'
import { agentConversation, deferred, imageA, imageB, resetStoreTestState, task } from '../test/storeTestHarness'

describe('task retry', () => {
  beforeEach(async () => {
    await resetStoreTestState({
      settings: { ...DEFAULT_SETTINGS, baseUrl: 'https://api.example.com/v1', apiKey: 'test-key', retryMode: 'overwriteFailed' },
      showToast: vi.fn(),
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
  beforeEach(async () => {
    await resetStoreTestState({
      settings: {
        ...DEFAULT_SETTINGS,
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'test-key',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, transparentBackgroundMethod: 'local' })),
      },
      prompt: 'prompt',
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
    const { callImageApi } = await import('../providers/registry')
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
    const { callImageApi } = await import('../providers/registry')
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
    const { callImageApi } = await import('../providers/registry')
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
    const { callImageApi } = await import('../providers/registry')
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
    const { callImageApi } = await import('../providers/registry')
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
    const { callImageApi } = await import('../providers/registry')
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
    const { callImageApi } = await import('../providers/registry')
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

describe('Seedream concurrent tasks', () => {
  const profile = createDefaultOpenAIProfile({
    id: 'seedream-profile', provider: 'bytedance', model: 'doubao-seedream-5-5-261028',
    baseUrl: 'https://example.com/v1', apiKey: 'test-key', timeout: 1,
  })

  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({ profiles: [profile], activeProfileId: profile.id }),
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, n: 3 },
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
      const api = await vi.importActual<typeof import('../providers/registry')>('../providers/registry')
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

describe('reused task API profile', () => {
  const openaiProfile = createDefaultOpenAIProfile({ id: 'openai-profile', apiKey: 'openai-key' })
  const falProfile = createDefaultFalProfile({ id: 'fal-profile', name: 'fal 配置', apiKey: 'fal-key' })

  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [openaiProfile, falProfile],
        activeProfileId: openaiProfile.id,
        reuseTaskApiProfileTemporarily: true,
      }),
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

    await setPresetImportedSettings({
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

    await setPresetImportedSettings({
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

  it('uses localized display names for the default API profile when reusing tasks in English', async () => {
    const { setLanguage } = await import('../lib/i18n')
    const stockProfile = createDefaultOpenAIProfile({ apiKey: 'openai-key' })
    try {
      setLanguage('en')
      useStore.setState({
        settings: normalizeSettings({
          ...useStore.getState().settings,
          profiles: [stockProfile, falProfile],
          activeProfileId: stockProfile.id,
        }),
      })
      await reuseConfig(task({ apiProvider: 'fal', apiProfileId: 'missing-profile' }))
      expect(useStore.getState().setConfirmDialog).toHaveBeenLastCalledWith(expect.objectContaining({
        title: 'API configuration unavailable',
        message: 'The reused task’s API configuration **Unknown configuration** is missing. Submit using the current configuration **Default**?',
      }))

      // 切换当前配置为非默认配置后，复用默认配置的任务时 Toast 显示 Default
      useStore.setState({
        settings: normalizeSettings({
          ...useStore.getState().settings,
          activeProfileId: falProfile.id,
        }),
      })
      await reuseConfig(task({ apiProvider: 'openai', apiProfileId: stockProfile.id, apiProfileName: stockProfile.name }))
      expect(useStore.getState().showToast).toHaveBeenLastCalledWith(
        'Temporarily using the task’s API configuration “Default”',
        'success',
      )
    } finally {
      setLanguage('zh-CN')
    }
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
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        taskCompletionNotification: true,
      }),
      prompt: 'prompt',
      agentConversations: [agentConversation({ id: 'conversation-a' })],
      activeAgentConversationId: 'conversation-a',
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
      expect(useStore.getState().showToast).toHaveBeenCalledWith('任务请求超时', 'error')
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
    const profile = createDefaultOpenAIProfile({ id: 'client-profile', apiKey: 'test-key', apiMode: 'images' })
    await resetStoreTestState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      prompt: 'prompt',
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

describe('参考图数量限制入口', () => {
  const images = Array.from({ length: 6 }, (_, idx) => ({ id: `limit-${idx}`, dataUrl: `data:image/png;base64,${idx}` }))
  const profile = createDefaultFalProfile({ id: 'limit-fal', apiKey: 'test-key', model: 'xai/grok-imagine-image/v2.0' })

  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }),
      prompt: '测试',
      showToast: vi.fn(),
    })
  })

  it.each([
    ['zh-CN', '保存参考图失败'],
    ['en', 'Could not save reference image'],
  ] as const)('summarizes reference-image save errors in %s and logs the original error', async (language, heading) => {
    vi.stubGlobal('localStorage', { setItem: vi.fn() })
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = new Error('Could not read stored image data')

    try {
      setLanguage(language)
      useStore.setState({
        inputImages: [imageA, { ...imageB, markupImageId: 'unreadable-markup' }],
        showToast: useStore.getInitialState().showToast,
      })
      vi.mocked(getImage).mockRejectedValueOnce(error)

      expect(await submitTask()).toEqual([])
      expect(useStore.getState().toast).toEqual({ message: heading, type: 'error' })
      expect(log).toHaveBeenCalledWith('保存参考图失败', error)
      expect(useStore.getState().tasks).toEqual([])
      expect(callImageApi).not.toHaveBeenCalled()
    } finally {
      setLanguage('zh-CN')
      log.mockRestore()
      vi.unstubAllGlobals()
    }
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

  it('提交、重试、临时复用配置、批量模式与 SVG 模式遇到不支持的模型时通过 toast 拦截且不发起请求', async () => {
    const unsupported = createDefaultOpenAIProfile({ id: 'bad', provider: 'openai', apiMode: 'images', apiKey: 'test-key', model: 'dall-e-3' })
    const good = createDefaultOpenAIProfile({ id: 'good', provider: 'openai', apiMode: 'images', apiKey: 'test-key', model: 'gpt-image-2.6-sunburst', svgModel: 'gpt-image-2' })
    const failedTask = task({ id: 'failed-1', status: 'error', error: '上次失败' })
    useStore.setState({
      settings: normalizeSettings({ profiles: [unsupported, good], activeProfileId: unsupported.id, showBatchPrompt: true, batchPromptEnabled: true }),
      appMode: 'gallery',
      prompt: '画一只猫\n\n\n画一只狗',
      inputImages: [],
      tasks: [failedTask],
      batchProgress: null,
      showToast: vi.fn(),
    })
    vi.mocked(callImageApi).mockClear()

    // 批量模式拦截，不启动批量进度
    expect(await submitTask()).toEqual([])
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith(expect.stringContaining('DALL·E'), 'error')
    expect(useStore.getState().batchProgress).toBeNull()
    expect(callImageApi).not.toHaveBeenCalled()

    await retryTask(failedTask)
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith(expect.stringContaining('DALL·E'), 'error')
    expect(callImageApi).not.toHaveBeenCalled()

    // 临时复用配置指向不支持的模型时拦截
    useStore.setState({
      settings: normalizeSettings({ profiles: [unsupported, good], activeProfileId: good.id, reuseTaskApiProfileTemporarily: true }),
      reusedTaskApiProfileId: unsupported.id,
      reusedTaskApiModel: 'dall-e-3',
      prompt: '画一只猫',
      params: { ...DEFAULT_PARAMS, output_format: 'png' },
    })
    expect(await submitTask()).toEqual([])
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith(expect.stringContaining('DALL·E'), 'error')
    expect(callImageApi).not.toHaveBeenCalled()

    // 输出 SVG 且 svgModel 不受支持时在提交和重试时拦截
    useStore.setState({
      reusedTaskApiProfileId: null,
      reusedTaskApiModel: null,
      params: { ...DEFAULT_PARAMS, output_format: 'svg' },
      tasks: [task({ id: 'svg-failed', status: 'error', error: '上次失败', params: { ...DEFAULT_PARAMS, output_format: 'svg' } })],
    })
    expect(await submitTask()).toEqual([])
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith(expect.stringContaining('不支持作为文本模型使用'), 'error')
    await retryTask(useStore.getState().tasks[0])
    expect(useStore.getState().showToast).toHaveBeenLastCalledWith(expect.stringContaining('不支持作为文本模型使用'), 'error')
    expect(callImageApi).not.toHaveBeenCalled()
  })
})
