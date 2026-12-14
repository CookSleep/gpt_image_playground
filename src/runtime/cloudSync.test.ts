// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StoredImage, SyncConfig, TaskRecord } from '../types'
import { DEFAULT_PARAMS } from '../types'
import { normalizeAgentConversations } from '../lib/agentConversationState'
import { cancelDataProgress, useDataProgress } from '../lib/dataProgress'
import { setPresetConfig } from '../lib/presetConfig'
import { ALL_FAVORITES_COLLECTION_ID } from '../lib/favoriteState'
import { DEFAULT_SYNC_CONFIG, getSyncScopeKey } from '../lib/syncConfig'
import { getLanguage, getLanguageMode, setLanguageMode } from '../lib/i18n'
import { gunzipJson, gzipJson, hashEntity, type SyncDeltaFile } from '../lib/syncModel'
import { loadLocalSyncState, recordSyncDeletion, refreshSyncStatusFromStorage, resetLocalSyncBaseline, saveLocalSyncState } from '../lib/syncStateStorage'
import type { SyncStorage } from '../lib/syncStorage'
import { DEFAULT_SETTINGS, SYNC_PREFERENCE_SETTING_KEYS } from '../store/settingsSchema'
import { useStore } from '../store/state'

const mockDb = vi.hoisted(() => ({
  tasks: new Map<string, TaskRecord>(),
  images: new Map<string, StoredImage>(),
  conversations: new Map<string, unknown>(),
  syncState: null as string | null,
}))

vi.mock('../lib/db', () => ({
  getAllTasks: vi.fn(async () => Array.from(mockDb.tasks.values())),
  getAllAgentConversations: vi.fn(async () => Array.from(mockDb.conversations.values())),
  getAllImageIds: vi.fn(async () => Array.from(mockDb.images.keys())),
  getImage: vi.fn(async (id: string) => mockDb.images.get(id)),
  getStoredImageThumbnail: vi.fn(async () => undefined),
  putImage: vi.fn(async (img: StoredImage) => {
    mockDb.images.set(img.id, img)
    return img.id
  }),
  deleteImage: vi.fn(async (id: string) => {
    mockDb.images.delete(id)
  }),
  commitTaskDeletion: vi.fn(async (deletedIds: string[], updatedTasks: TaskRecord[]) => {
    for (const id of deletedIds) mockDb.tasks.delete(id)
    for (const task of updatedTasks) mockDb.tasks.set(task.id, task)
  }),
  replaceAgentConversations: vi.fn(async (convs: Array<{ id: string }>) => {
    mockDb.conversations.clear()
    for (const c of convs) mockDb.conversations.set(c.id, c)
  }),
  updateAgentConversations: vi.fn(async (convs: Array<{ id: string }>, deletedIds: string[]) => {
    for (const id of deletedIds) mockDb.conversations.delete(id)
    for (const c of convs) mockDb.conversations.set(c.id, c)
  }),
  getSyncStateRecord: vi.fn(async () => mockDb.syncState),
  putSyncStateRecord: vi.fn(async (value: string) => {
    mockDb.syncState = value
  }),
}))

vi.mock('../lib/imageBlob', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/imageBlob')>()
  return {
    ...actual,
    getStoredImageRecord: vi.fn(async (id: string) => {
      const img = mockDb.images.get(id)
      return img ? actual.toImageRecord(img) : undefined
    }),
  }
})

vi.mock('../lib/imageCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/imageCache')>()
  return {
    ...actual,
    cacheImage: vi.fn(),
    deleteCachedImage: vi.fn(),
    deleteImageCacheEntry: vi.fn(),
    scheduleMissingThumbnailBackfill: vi.fn(),
  }
})

import { cleanupUnusedCloudImages, clearCloudSyncData, syncCloudData } from './cloudSync'
import { COMPACTION_DELTA_THRESHOLD } from './cloudSyncRemote'

function createMemoryStorage(): SyncStorage & { files: Map<string, Uint8Array>; putCount: number } {
  const files = new Map<string, Uint8Array>()
  const storage = {
    protocol: 's3' as const,
    files,
    putCount: 0,
    async testConnection() {},
    async get(key: string) {
      return files.get(key) ? new Uint8Array(files.get(key)!) : null
    },
    async put(key: string, data: Uint8Array) {
      storage.putCount++
      files.set(key, new Uint8Array(data))
    },
    async head(key: string) {
      return files.has(key)
    },
    async delete(key: string) {
      files.delete(key)
    },
    async list(prefix: string) {
      const p = prefix.endsWith('/') ? prefix : `${prefix}/`
      return Array.from(files.keys()).filter((k) => k.startsWith(p))
    },
    async listRecursive(prefix: string) {
      const p = prefix.endsWith('/') ? prefix : `${prefix}/`
      return Array.from(files.keys()).filter((k) => k.startsWith(p))
    },
  }
  return storage
}

async function uploadedProfiles(remote: ReturnType<typeof createMemoryStorage>) {
  const paths = await remote.list('settings/deltas')
  return paths.flatMap((path) => {
    const delta = gunzipJson<SyncDeltaFile>(remote.files.get(path)!)
    return Object.values(delta.changes.profiles ?? {}).map((record) => record.value)
  })
}

function makeTask(id: string, prompt: string, outputImages: string[], createdAt = 1_700_000_000_000): TaskRecord {
  return {
    id,
    prompt,
    params: { ...DEFAULT_PARAMS },
    inputImageIds: [],
    outputImages,
    status: 'done',
    error: null,
    createdAt,
    finishedAt: createdAt + 1000,
    elapsed: 1000,
  }
}

const TEST_SYNC_CONFIG: SyncConfig = {
  ...DEFAULT_SYNC_CONFIG,
  enabled: true,
  protocol: 's3',
  syncTasks: true,
  syncSettings: false,
  s3: {
    endpoint: 'https://s3.example.com',
    region: 'auto',
    bucket: 'test-bucket',
    accessKeyId: 'AKIA',
    secretAccessKey: 'SECRET',
    prefix: 'app',
    forcePathStyle: true,
  },
}

const IMG_PNG_1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const IMG_PNG_2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('cloudSync end-to-end incremental sync', () => {
  beforeEach(() => {
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.conversations.clear()
    mockDb.syncState = null
    window.localStorage.clear()
    useStore.setState({
      tasks: [],
      agentConversations: [],
      favoriteCollections: [{ id: 'default', name: '默认收藏夹', createdAt: 1, updatedAt: 1 }],
      defaultFavoriteCollectionId: 'default',
      settings: { ...DEFAULT_SETTINGS },
      dismissedPresetProfileIds: [],
      syncConfig: TEST_SYNC_CONFIG,
      confirmDialog: null,
      toast: null,
      imageSourceUrls: {},
    })
  })

  afterEach(() => {
    setPresetConfig(null)
    vi.clearAllMocks()
  })

  it('merges concurrent tasks across two devices incrementally without overwriting and deduplicates blobs', async () => {
    const remote = createMemoryStorage()

    // 设备 A 初始有任务 t1 + 图片 img1
    const taskA = makeTask('t1', 'cat', ['img1'], 1_700_000_001_000)
    mockDb.tasks.set('t1', taskA)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1, createdAt: 1_700_000_001_000, source: 'generated' })
    useStore.setState({ tasks: [taskA] })

    const resA1 = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resA1.synced).toBe(true)
    expect(resA1.uploadedTasks).toBe(1)
    expect(resA1.uploadedImages).toBe(1)
    // 网页版上传图片直接从 Blob 读取二进制，无需经 getImage 转成 dataUrl 再解码
    const dbMod = await import('../lib/db')
    expect(dbMod.getImage).not.toHaveBeenCalled()

    const savedStateA = mockDb.syncState!

    // 切换到设备 B（清空本地，仅有任务 t2 + 图片 img2）
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.syncState = null
    const taskB = makeTask('t2', 'dog', ['img2'], 1_700_000_002_000)
    mockDb.tasks.set('t2', taskB)
    mockDb.images.set('img2', { id: 'img2', dataUrl: IMG_PNG_2, createdAt: 1_700_000_002_000, source: 'generated' })
    useStore.setState({ tasks: [taskB] })

    const resB1 = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resB1.synced).toBe(true)
    expect(resB1.downloadedTasks).toBe(1)
    expect(resB1.downloadedImages).toBe(1)
    expect(resB1.uploadedTasks).toBe(1)
    expect(resB1.uploadedImages).toBe(1)
    expect(useStore.getState().tasks.map((t) => t.id).sort()).toEqual(['t1', 't2'])
    expect(mockDb.images.has('img1')).toBe(true)
    expect(mockDb.images.has('img2')).toBe(true)

    const savedStateB = mockDb.syncState!

    // 切回设备 A，显式删除 t1 后同步
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.syncState = savedStateA
    useStore.setState({ tasks: [] })
    await recordSyncDeletion('tasks', ['t1'])

    const resA2 = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resA2.synced).toBe(true)
    expect(useStore.getState().tasks.map((t) => t.id)).toEqual(['t2'])
    expect(mockDb.images.has('img2')).toBe(true)

    // 切回设备 B，拉取设备 A 的删除墓碑，t1 应被自动删除
    mockDb.tasks.clear()
    mockDb.tasks.set('t1', taskA)
    mockDb.tasks.set('t2', taskB)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    mockDb.images.set('img2', { id: 'img2', dataUrl: IMG_PNG_2 })
    mockDb.syncState = savedStateB
    useStore.setState({ tasks: [taskB, taskA] })

    const resB2 = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resB2.synced).toBe(true)
    expect(useStore.getState().tasks.map((t) => t.id)).toEqual(['t2'])

    // 再次同步没有任何变更，不应上传新的 delta
    const deltasBefore = (await remote.list('tasks/deltas')).length
    const resB3 = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resB3.synced).toBe(true)
    expect((await remote.list('tasks/deltas')).length).toBe(deltasBefore)
  })

  it('restores remote data after local clear without deleting cloud records', async () => {
    const remote = createMemoryStorage()
    const taskA = makeTask('t1', 'sunset', ['img1'], 1_700_000_001_000)
    mockDb.tasks.set('t1', taskA)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [taskA] })

    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })

    // 模拟用户清空本地任务和图片
    mockDb.tasks.clear()
    mockDb.images.clear()
    useStore.setState({ tasks: [] })
    await resetLocalSyncBaseline({ clearTasks: true })

    const res = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(res.synced).toBe(true)
    expect(res.downloadedTasks).toBe(1)
    expect(useStore.getState().tasks.map((t) => t.id)).toEqual(['t1'])
    expect(mockDb.images.has('img1')).toBe(true)
  })

  it('does not delete cloud records when local tasks vanish unexpectedly without explicit delete markers', async () => {
    const remote = createMemoryStorage()
    const taskA = makeTask('t1', 'sunset', ['img1'], 1_700_000_001_000)
    mockDb.tasks.set('t1', taskA)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [taskA] })

    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    const deltasBefore = (await remote.list('tasks/deltas')).length

    // 模拟意外丢失本地任务但同步状态尚存（未产生任何显式删除标记）
    mockDb.tasks.clear()
    mockDb.images.clear()
    useStore.setState({ tasks: [] })

    const res = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(res.synced).toBe(true)
    // 不得生成删除墓碑推给云端
    expect((await remote.list('tasks/deltas')).length).toBe(deltasBefore)

    // 新设备仍能完整拉取云端数据
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.syncState = null
    useStore.setState({ tasks: [] })
    const resOther = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resOther.synced).toBe(true)
    expect(useStore.getState().tasks.map((t) => t.id)).toEqual(['t1'])
  })

  it('cleans up unused cloud images and clears all cloud data on demand without wiping local data', async () => {
    const remote = createMemoryStorage()
    const task1 = makeTask('t1', 'keep', ['img1'], 1_700_000_001_000)
    const task2 = makeTask('t2', 'drop', ['img2'], 1_700_000_002_000)
    mockDb.tasks.set('t1', task1)
    mockDb.tasks.set('t2', task2)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    mockDb.images.set('img2', { id: 'img2', dataUrl: IMG_PNG_2 })
    useStore.setState({ tasks: [task2, task1] })

    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect((await remote.listRecursive('blobs'))).toHaveLength(2)

    // 删除 t2 并同步后，同步自动清理无引用的 img2 云端原图；再塞入孤立图片、.tmp 残留、错桶文件与无关文件测试手动兜底清理
    mockDb.tasks.delete('t2')
    mockDb.images.delete('img2')
    useStore.setState({ tasks: [task1] })
    await recordSyncDeletion('tasks', ['t2'])
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect((await remote.listRecursive('blobs'))).toHaveLength(1)

    await remote.put(`blobs/cc/${'c'.repeat(64)}`, new Uint8Array([8]))
    await remote.put(`blobs/aa/${'a'.repeat(64)}.abc123.tmp`, new Uint8Array([1]))
    await remote.put(`blobs/aa/${'b'.repeat(64)}`, new Uint8Array([9]))
    await remote.put('blobs/.DS_Store', new Uint8Array([2]))

    const cleanupRes = await cleanupUnusedCloudImages({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(cleanupRes.cleaned).toBe(true)
    expect(cleanupRes.deletedCount).toBe(2)
    expect((await remote.listRecursive('blobs'))).toHaveLength(3)
    expect(remote.files.has('blobs/.DS_Store')).toBe(true)
    expect(remote.files.has(`blobs/aa/${'b'.repeat(64)}`)).toBe(true)

    // 清空云端数据：仅删除同步协议管理的文件，保留无关文件、错桶文件与本地数据
    await remote.put('tasks/budget.csv', new Uint8Array([3]))
    const clearRes = await clearCloudSyncData({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(clearRes.cleared).toBe(true)
    expect(clearRes.deletedFiles).toBeGreaterThan(0)
    expect(Array.from(remote.files.keys()).sort()).toEqual([
      'blobs/.DS_Store',
      `blobs/aa/${'b'.repeat(64)}`,
      'tasks/budget.csv',
    ])
    expect(useStore.getState().tasks.map((t) => t.id)).toEqual(['t1'])
    expect(mockDb.images.has('img1')).toBe(true)
  })

  it('invalidates peer knownRemoteBlobs after cloud image cleanup and resets peer baseline after cloud clear', async () => {
    const remote = createMemoryStorage()
    const task1 = makeTask('t1', 'keep', ['img1'], 1_700_000_001_000)
    const task2 = makeTask('t2', 'drop', ['img2'], 1_700_000_002_000)

    // 设备 A 上传 t1、t2
    mockDb.tasks.set('t1', task1)
    mockDb.tasks.set('t2', task2)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    mockDb.images.set('img2', { id: 'img2', dataUrl: IMG_PNG_2 })
    useStore.setState({ tasks: [task2, task1] })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    const stateA = mockDb.syncState!

    // 设备 B 同步拉取 t1、t2（B 的 knownRemoteBlobs 缓存了 img1、img2 的 hash）
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.syncState = null
    useStore.setState({ tasks: [] })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(useStore.getState().tasks).toHaveLength(2)
    let stateB = mockDb.syncState!
    const tasksB = new Map(mockDb.tasks)
    const imagesB = new Map(mockDb.images)

    // 设备 A 删除 t2 并同步（同步自动清理 img2 云端原图并推进 meta.json 的 blobsGcAt）
    mockDb.syncState = stateA
    mockDb.tasks.clear()
    mockDb.tasks.set('t1', task1)
    mockDb.images.clear()
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [task1] })
    await recordSyncDeletion('tasks', ['t2'])
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect((await remote.listRecursive('blobs'))).toHaveLength(1)
    const stateAAfterGc = mockDb.syncState!

    // 设备 B 复用与 img2 相同内容的图片新建 t3 并同步：必须感知 blobsGcAt 变化并重新上传 blob
    mockDb.syncState = stateB
    mockDb.tasks.clear()
    for (const [k, v] of tasksB) mockDb.tasks.set(k, v)
    mockDb.images.clear()
    for (const [k, v] of imagesB) mockDb.images.set(k, v)
    const task3 = makeTask('t3', 'reuse img2', ['img3'], 1_700_000_003_000)
    mockDb.tasks.set('t3', task3)
    mockDb.images.set('img3', { id: 'img3', dataUrl: IMG_PNG_2 })
    useStore.setState({ tasks: Array.from(mockDb.tasks.values()) })
    const syncBRes = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(syncBRes.synced).toBe(true)
    expect(syncBRes.uploadedImages).toBe(1)
    stateB = mockDb.syncState!

    // 设备 A 拉取 t3 应正常下载图片，不会报 404
    mockDb.syncState = stateAAfterGc
    mockDb.tasks.clear()
    mockDb.tasks.set('t1', task1)
    mockDb.images.clear()
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [task1] })
    const syncARes = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(syncARes.synced).toBe(true)
    expect(useStore.getState().tasks.map((t) => t.id).sort()).toEqual(['t1', 't3'])
    expect(mockDb.images.has('img3')).toBe(true)

    // 设备 A 清空云端数据；随后设备 B（持旧 baseline 与 knownRemoteBlobs）再次同步，应自动重置并重传全部本地任务和图片
    await clearCloudSyncData({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(remote.files.size).toBe(0)

    mockDb.syncState = stateB
    mockDb.tasks.clear()
    mockDb.tasks.set('t1', task1)
    mockDb.tasks.set('t3', task3)
    mockDb.images.clear()
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    mockDb.images.set('img3', { id: 'img3', dataUrl: IMG_PNG_2 })
    useStore.setState({ tasks: [task3, task1] })
    const resRebuild = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resRebuild.synced).toBe(true)
    expect(resRebuild.uploadedTasks).toBe(2)
    expect(resRebuild.uploadedImages).toBe(2)
    expect((await remote.listRecursive('blobs'))).toHaveLength(2)
  })

  it('supports canceling sync mid-flight without corrupting local or remote state', async () => {
    const remote = createMemoryStorage()
    const slowStorage: SyncStorage = {
      ...remote,
      async get(key, signal) {
        if (key === 'meta.json') {
          cancelDataProgress()
          if (signal?.aborted) throw signal.reason ?? new DOMException('aborted', 'AbortError')
        }
        return remote.get(key, signal)
      },
    }

    const res = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: slowStorage })
    expect(res.synced).toBe(false)
    expect(res.canceled).toBe(true)
    expect(useDataProgress.getState().progress).toBeNull()
  })

  it('旧设备升级后补齐默认偏好，不覆盖另一端已同步的语言和主题', async () => {
    const remote = createMemoryStorage()
    const config = { ...TEST_SYNC_CONFIG, syncTasks: false, syncSettings: true }
    const sync = () => syncCloudData({ reason: 'manual', configOverride: config, storageOverride: remote })
    await sync()

    // 两台设备的旧基线均未记录字段清单，云端偏好也缺少两个字段。
    const path = (await remote.list('settings/deltas'))[0]
    const delta = gunzipJson<SyncDeltaFile>(remote.files.get(path)!)
    const prefs = delta.changes.settingsPrefs!
    const { language, showTaskNavigationBar, ...legacy } = prefs.value!
    remote.files.set(path, gzipJson({ ...delta, changes: { ...delta.changes, settingsPrefs: { ...prefs, value: legacy } } }))
    const state = await loadLocalSyncState()
    state.baseline.settingsPrefs = { hlc: prefs.hlc, hash: hashEntity(legacy) }
    await saveLocalSyncState(state)

    const changed = { language: 'en', colorMode: 'dark', showTaskNavigationBar: false } as const
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, ...changed } })
    await sync()
    const deviceA = mockDb.syncState
    expect(await remote.list('settings/deltas')).toHaveLength(2)

    await saveLocalSyncState({ ...state, deviceId: 'deviceB' })
    useStore.setState({ settings: DEFAULT_SETTINGS })
    await sync()
    expect(useStore.getState().settings).toMatchObject(changed)
    expect((await loadLocalSyncState()).baseline.settingsPrefs?.keys).toEqual(SYNC_PREFERENCE_SETTING_KEYS)
    await sync()
    expect(await remote.list('settings/deltas')).toHaveLength(2)

    mockDb.syncState = deviceA
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, ...changed } })
    await sync()
    expect(useStore.getState().settings).toMatchObject(changed)
  })

  it.each([false, true])('仅浏览历史分支不覆盖另一端追加的轮次和消息，整条会话旧基线=%s', async (legacy) => {
    const remote = createMemoryStorage()
    const sync = () => syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    const [original] = normalizeAgentConversations([{
      id: 'chat', title: '示例', createdAt: 1, updatedAt: 2, activeRoundId: 'a',
      rounds: ['a', 'b'].map((id) => ({ id, userMessageId: id, createdAt: 1 })),
      messages: ['a', 'b'].map((id) => ({ id, role: 'user', roundId: id, content: id, createdAt: 1 })),
    }])
    mockDb.conversations.set(original.id, original)
    useStore.setState({ agentConversations: [original] })
    await sync()
    const initialA = mockDb.syncState

    mockDb.syncState = null
    await sync()
    if (legacy) {
      const state = await loadLocalSyncState()
      state.baseline.agentConversations.chat.hash = hashEntity(original)
      await saveLocalSyncState(state)
      await refreshSyncStatusFromStorage([original])
    }
    const deviceB = mockDb.syncState
    useStore.getState().setActiveAgentRoundId('chat', 'b')
    const viewed = useStore.getState().agentConversations[0]
    expect(viewed).toMatchObject({ activeRoundId: 'b', visitedRoundIds: ['a'], updatedAt: original.updatedAt })

    mockDb.syncState = initialA
    const [extended] = normalizeAgentConversations([{
      ...original, activeRoundId: 'c', updatedAt: 3,
      rounds: [...original.rounds, { id: 'c', parentRoundId: 'a', userMessageId: 'c', createdAt: 3 }],
      messages: [...original.messages, { id: 'c', role: 'user', roundId: 'c', content: '继续', createdAt: 3 }],
    }])
    mockDb.conversations.set('chat', extended)
    useStore.setState({ agentConversations: [extended] })
    await sync()
    const deviceA = mockDb.syncState
    const deltas = await remote.list('tasks/deltas')

    mockDb.syncState = deviceB
    mockDb.conversations.set('chat', viewed)
    useStore.setState({ agentConversations: [viewed] })
    await sync()
    expect(useStore.getState().agentConversations[0].rounds).toEqual(extended.rounds)
    expect(useStore.getState().agentConversations[0].messages).toEqual(extended.messages)
    expect(await remote.list('tasks/deltas')).toEqual(deltas)

    mockDb.syncState = deviceA
    mockDb.conversations.set('chat', extended)
    useStore.setState({ agentConversations: [extended] })
    await sync()
    expect(useStore.getState().agentConversations[0]).toEqual(extended)
  })

  it('isolates settings domain from tasks domain when one device disables syncSettings', async () => {
    const remote = createMemoryStorage()
    const withSettingsConfig: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: true }

    // 设备 A 同步包含偏好设置（colorMode: 'dark'、language: 'en'）
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, colorMode: 'dark', language: 'en' },
      syncConfig: withSettingsConfig,
    })
    await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })

    // 设备 B 关闭 syncSettings，只同步任务，本机语言与主题不受影响
    mockDb.syncState = null
    setLanguageMode('zh-CN')
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, colorMode: 'light', language: 'zh-CN' },
      syncConfig: TEST_SYNC_CONFIG,
    })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(useStore.getState().settings.colorMode).toBe('light')
    expect(useStore.getState().settings.language).toBe('zh-CN')
    expect(getLanguage()).toBe('zh-CN')
    expect(document.documentElement.lang).toBe('zh-CN')
    expect(window.localStorage.getItem('playground-language')).toBe('zh-CN')

    // 设备 B 之后开启 syncSettings，应能同步拉取配置并实时切换语言、文档 lang 与本地缓存
    useStore.setState({ syncConfig: withSettingsConfig })
    const res = await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })
    expect(res.synced).toBe(true)
    expect(res.settingsUpdated).toBe(true)
    expect(useStore.getState().settings.colorMode).toBe('dark')
    expect(useStore.getState().settings.language).toBe('en')
    expect(getLanguageMode()).toBe('en')
    expect(getLanguage()).toBe('en')
    expect(document.documentElement.lang).toBe('en')
    expect(window.localStorage.getItem('playground-language')).toBe('en')

    // 云端收到旧版设备上传的不含 language 字段的 settingsPrefs 时，保留本机当前语言
    const settingsDeltaPath = (await remote.list('settings/deltas'))[0]
    const rawDelta = gunzipJson<SyncDeltaFile>(remote.files.get(settingsDeltaPath)!)
    const legacyPrefs = { ...rawDelta.changes.settingsPrefs!.value! } as Record<string, unknown>
    delete legacyPrefs.language
    remote.files.set(settingsDeltaPath, gzipJson({
      ...rawDelta,
      changes: {
        ...rawDelta.changes,
        settingsPrefs: {
          ...rawDelta.changes.settingsPrefs!,
          value: legacyPrefs,
        },
      },
    }))
    mockDb.syncState = null
    setLanguageMode('zh-CN')
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, colorMode: 'light', language: 'zh-CN' },
      syncConfig: withSettingsConfig,
    })
    const legacyRes = await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })
    expect(legacyRes.synced).toBe(true)
    expect(useStore.getState().settings.colorMode).toBe('dark')
    expect(useStore.getState().settings.language).toBe('zh-CN')
    expect(getLanguage()).toBe('zh-CN')
  })

  it('compacts old deltas into a snapshot once delta count reaches threshold', async () => {
    const remote = createMemoryStorage()
    for (let i = 1; i <= 25; i++) {
      const id = `t${i}`
      const task = makeTask(id, `prompt ${i}`, ['img1'], 1_700_000_000_000 + i * 1000)
      mockDb.tasks.set(id, task)
      mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
      useStore.setState({ tasks: Array.from(mockDb.tasks.values()) })
      const res = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
      expect(res.synced).toBe(true)
    }

    const snapshots = await remote.list('tasks/snapshots')
    const deltas = await remote.list('tasks/deltas')
    expect(snapshots).toHaveLength(1)
    expect(deltas).toHaveLength(0)

    // 新设备直接从快照拉取全部 25 个任务
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.syncState = null
    useStore.setState({ tasks: [] })

    const resNew = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resNew.synced).toBe(true)
    expect(useStore.getState().tasks).toHaveLength(25)
    expect(mockDb.images.has('img1')).toBe(true)
  })

  it('avoids compaction loop when remote delete fails and reports exact delta count on peer snapshot pull', async () => {
    const remote = createMemoryStorage()
    const noDeleteRemote: SyncStorage = {
      ...remote,
      async delete() {
        throw new Error('HTTP 403 Forbidden')
      },
    }

    // 设备 B 先同步前 24 条
    for (let i = 1; i <= 24; i++) {
      const id = `t${i}`
      const task = makeTask(id, `prompt ${i}`, ['img1'], 1_700_000_000_000 + i * 1000)
      mockDb.tasks.set(id, task)
      mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
      useStore.setState({ tasks: Array.from(mockDb.tasks.values()) })
      await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: noDeleteRemote })
    }
    const savedStateB = mockDb.syncState!
    const tasksB = Array.from(mockDb.tasks.values())

    // 第 25 条触发压实，但 delete 全部失败，旧 delta 残留在远端
    const task25 = makeTask('t25', 'prompt 25', ['img1'], 1_700_000_025_000)
    mockDb.tasks.set('t25', task25)
    useStore.setState({ tasks: Array.from(mockDb.tasks.values()) })
    const resCompact = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: noDeleteRemote })
    expect(resCompact.synced).toBe(true)
    expect((await remote.list('tasks/snapshots'))).toHaveLength(1)
    expect((await remote.list('tasks/deltas'))).toHaveLength(25)

    // 同一设备再次同步，不应重复生成第 2 份快照
    const resAgain = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: noDeleteRemote })
    expect(resAgain.synced).toBe(true)
    expect((await remote.list('tasks/snapshots'))).toHaveLength(1)

    // 切回已有前 24 条的设备 B 拉取快照，downloadedTasks 应精确为 1（而非 25）
    mockDb.tasks.clear()
    for (const t of tasksB) mockDb.tasks.set(t.id, t)
    mockDb.syncState = savedStateB
    useStore.setState({ tasks: tasksB })

    const resB = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: noDeleteRemote })
    expect(resB.synced).toBe(true)
    expect(resB.downloadedTasks).toBe(1)
    expect(useStore.getState().tasks).toHaveLength(25)
  })

  it('blocks sync during active batch queue and preserves unsent Agent draft while cleaning stale selection', async () => {
    const remote = createMemoryStorage()
    useStore.setState({ batchProgress: { total: 3, started: 1, finished: 1 } })
    const blocked = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(blocked.synced).toBe(false)

    // 结束批量，模拟用户在 Agent 新对话中写好未发送草稿，同时选中了一个将被远端删除的任务
    useStore.setState({
      batchProgress: null,
      appMode: 'agent',
      activeAgentConversationId: null,
      prompt: '草稿提示词',
      selectedTaskIds: ['t-deleted'],
      activeFavoriteCollectionId: 'fav-deleted',
    })
    const res = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(res.synced).toBe(true)
    expect(useStore.getState().prompt).toBe('草稿提示词')
    expect(useStore.getState().selectedTaskIds).toEqual([])
    expect(useStore.getState().activeFavoriteCollectionId).toBeNull()
  })

  it('strips runtime isDefault flag during settings sync and hides remote tasks pulled in privacy mode', async () => {
    const remote = createMemoryStorage()
    const withSettingsConfig: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: true }
    const dockerProfile = { ...DEFAULT_SETTINGS.profiles[0], id: 'p-default', isDefault: true as const, apiKey: 'sk-test' }

    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [dockerProfile], activeProfileId: 'p-default' },
      syncConfig: withSettingsConfig,
    })
    await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })

    // 切换到无预置客户端拉取配置
    mockDb.syncState = null
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS },
      syncConfig: withSettingsConfig,
    })
    const resClient1 = await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })
    expect(resClient1.synced).toBe(true)
    const syncedProfile = useStore.getState().settings.profiles.find((p) => p.id === 'p-default')
    expect(syncedProfile?.apiKey).toBe('sk-test')
    expect(syncedProfile?.isDefault).toBeUndefined()

    // 再次同步不应产生任何新的增量上传
    const settingsDeltasBefore = (await remote.list('settings/deltas')).length
    await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })
    expect((await remote.list('settings/deltas')).length).toBe(settingsDeltasBefore)

    // 隐私模式下同步拉取另一端新建的任务和会话：均应加入隐藏集合且不自动切换 activeAgentConversationId
    mockDb.syncState = null
    const now = Date.now()
    const taskNew = makeTask('t-remote-new', 'secret', ['img1'], now + 5000)
    const convNew = {
      id: 'conv-remote-secret',
      title: '私密会话标题',
      activeRoundId: 'r1',
      createdAt: now + 5000,
      updatedAt: now + 5000,
      rounds: [{
        id: 'r1',
        index: 0,
        userMessageId: 'm1',
        prompt: 'secret',
        inputImageIds: [],
        outputTaskIds: [],
        status: 'done' as const,
        error: null,
        createdAt: now + 5000,
        finishedAt: now + 5000,
      }],
      messages: [{ id: 'm1', role: 'user' as const, content: 'secret', roundId: 'r1', createdAt: now + 5000 }],
    }
    mockDb.tasks.set('t-remote-new', taskNew)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    mockDb.conversations.set(convNew.id, convNew)
    useStore.setState({ tasks: [taskNew], agentConversations: [convNew], privacyMode: null })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })

    // 回到隐私模式设备（原停留的已删会话 C1 不存在，同步拉回 C2 时不得切到已隐藏的 C2）
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.conversations.clear()
    mockDb.syncState = null
    useStore.setState({
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: 'conv-removed',
      detailTaskId: 't-remote-new',
      detailTaskSource: { type: 'gallery' },
      detailTaskImageIndex: 1,
      lightboxImageId: 'img-remote',
      lightboxImageList: ['img-remote'],
      lightboxCommentPrompt: 'comment',
      lightboxMarkupIds: { 'img-remote': 'markup-1' },
      lightboxContext: { type: 'task-output', taskId: 't-remote-new' },
      privacyMode: {
        startedAt: now - 10_000,
        hiddenTaskIds: new Set<string>(),
        hiddenConversationIds: new Set<string>(),
        stoppedBatchPrompts: 0,
        inputSnapshot: {
          appMode: 'gallery',
          prompt: '',
          inputImages: [],
          maskDraft: null,
          maskEditorImageId: null,
          galleryInputDraft: null,
          agentInputDrafts: {},
          activeAgentConversationId: null,
          agentEditingRoundId: null,
          reusedTaskApiProfileId: null,
          reusedTaskApiProfileName: null,
          reusedTaskApiProfileMissing: false,
          reusedTaskApiModel: null,
        },
      },
    })
    const resPrivacy = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resPrivacy.synced).toBe(true)
    expect(useStore.getState().privacyMode?.hiddenTaskIds.has('t-remote-new')).toBe(true)
    expect(useStore.getState().privacyMode?.hiddenConversationIds.has('conv-remote-secret')).toBe(true)
    expect(useStore.getState().activeAgentConversationId).toBeNull()
    expect(useStore.getState().detailTaskId).toBeNull()
    expect(useStore.getState().detailTaskSource).toBeNull()
    expect(useStore.getState().detailTaskImageIndex).toBe(0)
    expect(useStore.getState().lightboxImageId).toBeNull()
    expect(useStore.getState().lightboxImageList).toEqual([])
    expect(useStore.getState().lightboxCommentPrompt).toBeNull()
    expect(useStore.getState().lightboxMarkupIds).toEqual({})
    expect(useStore.getState().lightboxContext).toBeNull()
  })

  it('preserves latest local preset parameters while keeping remote apiKey on first sync', async () => {
    const remote = createMemoryStorage()
    const withSettingsConfig: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: true }

    // 旧设备同步了旧版预置（model: gpt-image-1, apiKey: sk-cloud）
    const oldPreset = {
      ...DEFAULT_SETTINGS.profiles[0],
      id: 'default-openai',
      baseUrl: 'https://proxy.example.com/v1',
      model: 'gpt-image-1',
      apiKey: 'sk-cloud',
    }
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [oldPreset], activeProfileId: 'default-openai' },
      syncConfig: withSettingsConfig,
    })
    await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })

    // 新设备打开升级后的新版预置部署（model: gpt-image-2, 未填 apiKey）并首次同步
    mockDb.syncState = null
    const newPreset = {
      ...oldPreset,
      model: 'gpt-image-2',
      apiKey: '',
      isDefault: true as const,
    }
    setPresetConfig({ profiles: [newPreset], customProviders: [] })
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [newPreset], activeProfileId: 'default-openai' },
      syncConfig: withSettingsConfig,
    })

    const res = await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })
    expect(res.synced).toBe(true)
    const merged = useStore.getState().settings.profiles.find((p) => p.id === 'default-openai')
    expect(merged?.apiKey).toBe('sk-cloud')
    expect(merged?.model).toBe('gpt-image-2')

    // 再次同步不应反复写入
    const settingsDeltasBefore = (await remote.list('settings/deltas')).length
    await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })
    expect((await remote.list('settings/deltas')).length).toBe(settingsDeltasBefore)
  })

  it('shows clear guidance when locked preset conflicts with remote profile and ignores tombstones when deletion is prevented', async () => {
    const remote = createMemoryStorage()
    const withSettingsConfig: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: true }
    const remoteProfile = {
      ...DEFAULT_SETTINGS.profiles[0],
      id: 'default-openai',
      name: '站点 A',
      baseUrl: 'https://site-a.example.com/v1',
      apiKey: 'sk-a',
    }
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [remoteProfile], activeProfileId: 'default-openai' },
      syncConfig: withSettingsConfig,
    })
    await syncCloudData({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })

    // 锁定预置参数且指向站点 B 时，同步配置应报清晰中文提示并建议取消勾选配置
    vi.stubEnv('VITE_LOCK_PRESET_CONFIG_PARAMS', 'true')
    vi.stubEnv('VITE_PREVENT_PRESET_CONFIG_DELETION', 'true')
    vi.resetModules()
    try {
      const { syncCloudData: lockedSync } = await import('./cloudSync')
      const { setPresetConfig: setLockedPreset } = await import('../lib/presetConfig')
      const { useStore: lockedStore } = await import('../store/state')
      const presetB = {
        ...DEFAULT_SETTINGS.profiles[0],
        id: 'default-openai',
        name: '站点 B',
        baseUrl: 'https://site-b.example.com/v1',
        apiKey: 'sk-b',
      }
      setLockedPreset({ profiles: [presetB], customProviders: [] })
      mockDb.syncState = null
      lockedStore.setState({
        settings: { ...DEFAULT_SETTINGS, profiles: [presetB], activeProfileId: 'default-openai' },
        syncConfig: withSettingsConfig,
        confirmDialog: null,
      })

      const res = await lockedSync({ reason: 'manual', configOverride: withSettingsConfig, storageOverride: remote })
      expect(res.synced).toBe(false)
      expect(lockedStore.getState().confirmDialog?.message).toContain('服务商或接口地址与当前部署锁定的预置配置不一致')
      expect(lockedStore.getState().confirmDialog?.message).toContain('取消勾选「包含配置」')
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it('respects configured sync concurrency when uploading images', async () => {
    const remote = createMemoryStorage()
    let activeBlobPuts = 0
    let maxBlobPuts = 0
    const trackedStorage: SyncStorage = {
      ...remote,
      put: async (path, data, contentType, signal) => {
        if (path.startsWith('blobs/')) {
          activeBlobPuts++
          maxBlobPuts = Math.max(maxBlobPuts, activeBlobPuts)
          await new Promise((resolve) => setTimeout(resolve, 15))
          try {
            await remote.put(path, data, contentType, signal)
          } finally {
            activeBlobPuts--
          }
          return
        }
        await remote.put(path, data, contentType, signal)
      },
    }

    const imageIds: string[] = []
    for (let i = 0; i < 6; i++) {
      const id = `img-conc-${i}`
      imageIds.push(id)
      mockDb.images.set(id, {
        id,
        dataUrl: `data:image/png;base64,${btoa(`img-bytes-${i}`)}`,
        createdAt: 1000 + i,
        source: 'generated',
      })
    }
    const task = makeTask('task-conc', 'concurrency-test', imageIds, 1_700_000_001_000)
    mockDb.tasks.set(task.id, task)
    useStore.setState({ tasks: [task] })

    const res = await syncCloudData({
      reason: 'manual',
      configOverride: { ...TEST_SYNC_CONFIG, concurrency: 2 },
      storageOverride: trackedStorage,
    })
    expect(res.synced).toBe(true)
    expect(res.uploadedImages).toBe(6)
    expect(maxBlobPuts).toBe(2)
  })

  it('rebuilds compaction snapshots authoritatively from cloud records even when local device is missing a record', async () => {
    const remote = createMemoryStorage()
    const syncedTasks: TaskRecord[] = []
    for (let i = 1; i <= 24; i++) {
      const t = makeTask(`seed-${i}`, `prompt-${i}`, [], 1_700_000_000_000 + i * 1000)
      syncedTasks.push(t)
      mockDb.tasks.set(t.id, t)
      useStore.setState({ tasks: [...syncedTasks] })
      const r = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
      expect(r.synced).toBe(true)
    }

    // 模拟本机意外缺少 seed-1，新增第 25 条触发压实：新快照必须权威保留云端已有的 seed-1
    mockDb.tasks.delete('seed-1')
    const task25 = makeTask('seed-25', 'prompt-25', [], 1_700_000_099_000)
    mockDb.tasks.set(task25.id, task25)
    useStore.setState({ tasks: Array.from(mockDb.tasks.values()) })
    const resCompact = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resCompact.synced).toBe(true)

    mockDb.syncState = null
    mockDb.tasks.clear()
    useStore.setState({ tasks: [] })
    const resFresh = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(resFresh.synced).toBe(true)
    const ids = new Set(useStore.getState().tasks.map((t) => t.id))
    expect(ids.has('seed-1')).toBe(true)
    expect(ids.has('seed-25')).toBe(true)
  })

  it('enforces unified meta.json lock across devices, allows same-device takeover, and stops concurrent deletes on first error', async () => {
    const remote = createMemoryStorage()
    const t1 = makeTask('t1', 'hello', ['img1'], 1_700_000_001_000)
    mockDb.tasks.set(t1.id, t1)
    mockDb.images.set('img1', { id: 'img1', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [t1] })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })

    const localDeviceId = JSON.parse(mockDb.syncState!).deviceId as string
    const baseMeta = JSON.parse(new TextDecoder().decode(remote.files.get('meta.json')!))

    // 其他设备持有未过期同步锁时，本机同步、清理与清空均被拒绝
    remote.files.set('meta.json', new TextEncoder().encode(JSON.stringify({
      ...baseMeta,
      lock: { action: 'sync', deviceId: 'other-device', lockedAt: Date.now() },
    })))
    expect((await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })).synced).toBe(false)
    expect(useStore.getState().confirmDialog?.message).toContain('另一台设备正在同步')
    expect((await cleanupUnusedCloudImages({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })).cleaned).toBe(false)
    expect((await clearCloudSyncData({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })).cleared).toBe(false)

    // 同一设备（相同 deviceId）中断遗留的锁可以直接接管并完成同步与解锁
    remote.files.set('meta.json', new TextEncoder().encode(JSON.stringify({
      ...baseMeta,
      lock: { action: 'sync', deviceId: localDeviceId, lockedAt: Date.now() },
    })))
    const takeoverRes = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(takeoverRes.synced).toBe(true)
    const unlockedMeta = JSON.parse(new TextDecoder().decode(remote.files.get('meta.json')!))
    expect(unlockedMeta.lock).toBeUndefined()

    // 其他设备的锁超过 5 分钟自动失效，允许正常同步
    remote.files.set('meta.json', new TextEncoder().encode(JSON.stringify({
      ...baseMeta,
      lock: { action: 'gc', deviceId: 'other-device', lockedAt: Date.now() - 6 * 60 * 1000 },
    })))
    expect((await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })).synced).toBe(true)

    // 清空在列出文件阶段取消时，必须恢复原 meta.json（保留原 vaultId 且不残留 clear 锁），且不重置本机同步状态
    const metaBeforeCancelClear = JSON.parse(new TextDecoder().decode(remote.files.get('meta.json')!))
    const syncStateBeforeCancelClear = mockDb.syncState!
    const cancelingListStorage: SyncStorage = {
      ...remote,
      listRecursive: async (_prefix, signal) => {
        cancelDataProgress()
        signal?.throwIfAborted()
        return []
      },
    }
    const clearCanceled = await clearCloudSyncData({
      configOverride: TEST_SYNC_CONFIG,
      storageOverride: cancelingListStorage,
    })
    expect(clearCanceled.canceled).toBe(true)
    expect(clearCanceled.deletedFiles).toBe(0)
    const metaAfterCancelClear = JSON.parse(new TextDecoder().decode(remote.files.get('meta.json')!))
    expect(metaAfterCancelClear.vaultId).toBe(metaBeforeCancelClear.vaultId)
    expect(metaAfterCancelClear.lock).toBeUndefined()
    expect(mockDb.syncState).toBe(syncStateBeforeCancelClear)

    // 并发删除首个文件报错后应立即中止其余删除，且保留 meta.json
    for (let i = 0; i < 8; i++) {
      const h = `${i.toString(16).padStart(2, '0')}${'f'.repeat(62)}`
      remote.files.set(`blobs/${h.slice(0, 2)}/${h}`, new Uint8Array([i]))
    }
    let deleteAttempts = 0
    const failingDeleteStorage: SyncStorage = {
      ...remote,
      delete: async (path, signal) => {
        deleteAttempts++
        if (deleteAttempts === 1) throw new Error('AccessDenied')
        await new Promise((r) => setTimeout(r, 20))
        if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
        await remote.delete(path, signal)
      },
    }
    const clearFailed = await clearCloudSyncData({
      configOverride: { ...TEST_SYNC_CONFIG, concurrency: 2 },
      storageOverride: failingDeleteStorage,
    })
    expect(clearFailed.cleared).toBe(false)
    expect(deleteAttempts).toBeLessThanOrEqual(3)
    expect(remote.files.has('meta.json')).toBe(true)
  })

  it('preserves remoteBlobsGcAt on settings-only sync, handles sequential multi-device GC, and rolls back canceled delta publish', async () => {
    const remote = createMemoryStorage()
    const withSettingsOnly: SyncConfig = { ...TEST_SYNC_CONFIG, syncTasks: false, syncSettings: true }
    const tx = makeTask('t-seq-x', 'x', ['img-seq-x'], 1_700_000_070_000)
    mockDb.tasks.set(tx.id, tx)
    mockDb.images.set('img-seq-x', { id: 'img-seq-x', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [tx] })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    const stateA = mockDb.syncState!
    const blobXKey = Array.from(remote.files.keys()).find((k) => k.startsWith('blobs/'))!

    // 设备 B 同步到包含 X 的状态
    mockDb.syncState = null
    mockDb.tasks.clear()
    mockDb.images.clear()
    useStore.setState({ tasks: [] })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    const stateB = mockDb.syncState!

    // 设备 A 删除 X 并同步（自动清理云端 X 并推进 blobsGcAt）
    mockDb.syncState = stateA
    mockDb.tasks.clear()
    useStore.setState({ tasks: [] })
    await recordSyncDeletion('tasks', [tx.id])
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(remote.files.has(blobXKey)).toBe(false)
    const gcAtAfterA = JSON.parse(new TextDecoder().decode(remote.files.get('meta.json')!)).blobsGcAt
    expect(typeof gcAtAfterA).toBe('number')

    // 另一设备仅拉取远端删除（自身未发出删除）时，不得重复推进 meta.blobsGcAt
    mockDb.syncState = stateB
    mockDb.tasks.set(tx.id, tx)
    mockDb.images.set('img-seq-x', { id: 'img-seq-x', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [tx] })
    const pullDeleteRes = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(pullDeleteRes.synced).toBe(true)
    expect(JSON.parse(new TextDecoder().decode(remote.files.get('meta.json')!)).blobsGcAt).toBe(gcAtAfterA)

    // 设备 B 先只同步配置，再执行一次手动清理，随后复用 X 建任务并同步任务：必须补传 X
    mockDb.syncState = stateB
    mockDb.tasks.clear()
    mockDb.images.set('img-seq-x', { id: 'img-seq-x', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [] })
    await syncCloudData({ reason: 'manual', configOverride: withSettingsOnly, storageOverride: remote })
    const orphanBlobKey = `blobs/cc/${'c'.repeat(64)}`
    await remote.put(orphanBlobKey, new Uint8Array([1]))
    const cleanupRes = await cleanupUnusedCloudImages({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(cleanupRes.cleaned).toBe(true)
    expect(cleanupRes.deletedCount).toBe(1)
    expect(remote.files.has(orphanBlobKey)).toBe(false)

    const txReuse = makeTask('t-seq-x-reuse', 'reuse-x', ['img-seq-x'], 1_700_000_090_000)
    mockDb.tasks.set(txReuse.id, txReuse)
    useStore.setState({ tasks: [txReuse] })
    const bSyncRes = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(bSyncRes.synced).toBe(true)
    expect(bSyncRes.uploadedImages).toBe(1)
    expect(remote.files.has(blobXKey)).toBe(true)

    // 发布增量收到响应前取消时，必须按预先登记的路径回滚删掉该增量
    const remoteCancel = createMemoryStorage()
    const tCancel = makeTask('t-cancel', 'cancel during put', ['img-cancel'], 1_700_000_100_000)
    mockDb.syncState = null
    mockDb.tasks.clear()
    mockDb.images.clear()
    mockDb.tasks.set(tCancel.id, tCancel)
    mockDb.images.set('img-cancel', { id: 'img-cancel', dataUrl: IMG_PNG_1 })
    useStore.setState({ tasks: [tCancel] })
    const origPut = remoteCancel.put.bind(remoteCancel)
    remoteCancel.put = async (key, data, contentType, signal) => {
      await origPut(key, data, contentType)
      if (key.startsWith('tasks/deltas/')) {
        cancelDataProgress()
        signal?.throwIfAborted()
      }
    }
    const cancelRes = await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remoteCancel })
    expect(cancelRes.canceled).toBe(true)
    expect(Array.from(remoteCancel.files.keys()).filter((k) => k.startsWith('tasks/deltas/'))).toHaveLength(0)
  })

  it('syncs profile order, sourceUrl, all-favorites view, unseen conversation tombstones, old ZIP preferences, transient read failure, and storage event sync', async () => {
    const remote = createMemoryStorage()
    const withSettings: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: true }

    // 1. API 配置排序、sourceUrl、全部收藏视图保留、删除摘要显示「已同步变更」
    const p1 = { ...DEFAULT_SETTINGS.profiles[0], id: 'p-1', name: '第一', apiKey: 'sk-1' }
    const p2 = { ...DEFAULT_SETTINGS.profiles[0], id: 'p-2', name: '第二', apiKey: 'sk-2' }
    const tSrc = makeTask('t-src', 'with-source', ['img-src'], 1_700_000_001_000)
    mockDb.tasks.set(tSrc.id, tSrc)
    mockDb.images.set('img-src', { id: 'img-src', dataUrl: IMG_PNG_1 })
    useStore.setState({
      tasks: [tSrc],
      imageSourceUrls: { 'img-src': 'https://cdn.example.com/ref.png' },
      activeFavoriteCollectionId: ALL_FAVORITES_COLLECTION_ID,
      settings: { ...DEFAULT_SETTINGS, profiles: [p2, p1], activeProfileId: 'p-2' },
    })
    await syncCloudData({ reason: 'manual', configOverride: withSettings, storageOverride: remote })
    expect(useStore.getState().activeFavoriteCollectionId).toBe(ALL_FAVORITES_COLLECTION_ID)

    // 另一设备已有本地图片但无 sourceUrl，同步后应恢复排序与 sourceUrl
    mockDb.syncState = null
    mockDb.tasks.clear()
    useStore.setState({
      tasks: [],
      imageSourceUrls: {},
      settings: { ...DEFAULT_SETTINGS },
      activeFavoriteCollectionId: ALL_FAVORITES_COLLECTION_ID,
    })
    await syncCloudData({ reason: 'manual', configOverride: withSettings, storageOverride: remote })
    expect(useStore.getState().settings.profiles.map((p) => p.id)).toEqual(['p-2', 'p-1'])
    expect(useStore.getState().imageSourceUrls['img-src']).toBe('https://cdn.example.com/ref.png')
    expect(useStore.getState().activeFavoriteCollectionId).toBe(ALL_FAVORITES_COLLECTION_ID)

    // 仅删除任务后同步，摘要应显示「已同步变更」
    mockDb.tasks.delete(tSrc.id)
    useStore.setState({ tasks: [] })
    await recordSyncDeletion('tasks', [tSrc.id])
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    expect(useStore.getState().toast?.message).toContain('已同步变更')

    // 2. 启动非严格读取失败时，不覆写已有 syncState
    const savedBeforeFail = mockDb.syncState!
    const dbMod = await import('../lib/db')
    vi.mocked(dbMod.getSyncStateRecord).mockRejectedValueOnce(new Error('transient read error'))
    await refreshSyncStatusFromStorage()
    expect(mockDb.syncState).toBe(savedBeforeFail)

    // 3. 未加载到内存的 Agent 会话收到远端墓碑时，必须从 DB 显式删除
    const remoteConv = createMemoryStorage()
    const conv1 = {
      id: 'c1',
      title: '会话 1',
      activeRoundId: 'r1',
      createdAt: 1_700_000_001_000,
      updatedAt: 1_700_000_001_000,
      rounds: [{
        id: 'r1',
        index: 1,
        parentRoundId: null,
        userMessageId: 'u1',
        prompt: 'hello',
        inputImageIds: [],
        outputTaskIds: [],
        status: 'done' as const,
        error: null,
        createdAt: 1_700_000_001_000,
        finishedAt: 1_700_000_001_500,
      }],
      messages: [{ id: 'u1', role: 'user' as const, content: 'hello', roundId: 'r1', createdAt: 1_700_000_001_000 }],
    }
    mockDb.syncState = null
    mockDb.tasks.clear()
    mockDb.conversations.set('c1', conv1)
    useStore.setState({ tasks: [], agentConversations: [conv1] })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remoteConv })
    const tabAState = mockDb.syncState!

    mockDb.conversations.delete('c1')
    useStore.setState({ agentConversations: [] })
    await recordSyncDeletion('agentConversations', ['c1'])
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remoteConv })

    mockDb.syncState = tabAState
    mockDb.conversations.set('c1', conv1)
    useStore.setState({ agentConversations: [] })
    await syncCloudData({ reason: 'manual', configOverride: TEST_SYNC_CONFIG, storageOverride: remoteConv })
    expect(mockDb.conversations.has('c1')).toBe(false)

    // 4. 旧版 ZIP 导入仅覆盖备份中实际存在的偏好键
    const { mergeImportedSettings } = await import('../providers/presetMerge')
    const mergedBackup = mergeImportedSettings(
      { ...DEFAULT_SETTINGS, colorMode: 'dark', language: 'en', privacyModeShortcut: 'Alt+H' },
      { profiles: [{ ...DEFAULT_SETTINGS.profiles[0], id: 'backup-1', name: '旧备份', apiKey: 'sk-old' }], enterSubmit: true },
      { preserveInternalIds: true, importPreferences: true },
    )
    expect(mergedBackup.enterSubmit).toBe(true)
    expect(mergedBackup.colorMode).toBe('dark')
    expect(mergedBackup.language).toBe('en')
    expect(mergedBackup.privacyModeShortcut).toBe('Alt+H')

    // 5. 跨标签页 storage 事件同步配置时不触发回写循环
    const externalState = JSON.parse(window.localStorage.getItem('gpt-image-playground')!)
    externalState.state.settings.profiles[0].apiKey = 'sk-from-other-tab'
    const externalRaw = JSON.stringify(externalState)
    window.localStorage.setItem('gpt-image-playground', externalRaw)
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    window.dispatchEvent(new StorageEvent('storage', { key: 'gpt-image-playground', newValue: externalRaw }))
    expect(setItemSpy).not.toHaveBeenCalled()
    expect(useStore.getState().settings.profiles[0]?.apiKey).toBe('sk-from-other-tab')
    setItemSpy.mockRestore()
  })

  it('isolates WebDAV accounts on the same URL, migrates legacy scopeKey via vaultId, and checks vaultId on image GC', async () => {
    const webdavAlice: SyncConfig = {
      ...DEFAULT_SYNC_CONFIG,
      enabled: true,
      protocol: 'webdav',
      syncTasks: true,
      syncSettings: false,
      webdav: { url: 'https://dav.example.com/dav', username: 'alice', password: 'secret' },
    }
    const webdavBob: SyncConfig = {
      ...webdavAlice,
      webdav: { ...webdavAlice.webdav, username: 'bob' },
    }

    // 1. 同一 WebDAV 地址切换账号时，即使远端 vaultId 相同，也按新 scopeKey 重置游标
    const storageAlice = createMemoryStorage()
    const taskA = makeTask('task-a', 'alice task', [])
    mockDb.tasks.set(taskA.id, taskA)
    useStore.setState({ tasks: [taskA], syncConfig: webdavAlice })

    const resA = await syncCloudData({ reason: 'manual', configOverride: webdavAlice, storageOverride: storageAlice })
    expect(resA.synced).toBe(true)
    const stateAfterAlice = JSON.parse(mockDb.syncState!)
    expect(stateAfterAlice.scopeKey).toBe(getSyncScopeKey(webdavAlice))

    // 模拟账号 B 是从账号 A 复制的目录（相同 vaultId），并在切换前记录一条针对 A 的本地删除
    const storageBob = createMemoryStorage()
    for (const [k, v] of storageAlice.files.entries()) storageBob.files.set(k, new Uint8Array(v))
    mockDb.tasks.delete(taskA.id)
    useStore.setState({ tasks: [] })
    await recordSyncDeletion('tasks', [taskA.id])

    const resB = await syncCloudData({ reason: 'manual', configOverride: webdavBob, storageOverride: storageBob })
    expect(resB.synced).toBe(true)
    // 因为 scopeKey 已切换为 bob，针对 alice 记录的删除不会误删 bob 云端数据，而是拉回 bob 的 task-a
    expect(mockDb.tasks.has(taskA.id)).toBe(true)
    expect(JSON.parse(mockDb.syncState!).scopeKey).toBe(getSyncScopeKey(webdavBob))

    // 2. 旧格式 scopeKey（不含用户名）在 vaultId 一致时原地升级，保留待同步删除
    const stateBeforeUpgrade = JSON.parse(mockDb.syncState!)
    mockDb.syncState = JSON.stringify({
      ...stateBeforeUpgrade,
      scopeKey: 'webdav:https://DAV.Example.com:443/dav',
    })
    mockDb.tasks.delete(taskA.id)
    useStore.setState({ tasks: [] })
    await recordSyncDeletion('tasks', [taskA.id])

    const migratedRes = await syncCloudData({ reason: 'manual', configOverride: webdavBob, storageOverride: storageBob })
    expect(migratedRes.synced).toBe(true)
    expect(mockDb.tasks.has(taskA.id)).toBe(false)
    expect(JSON.parse(mockDb.syncState!).scopeKey).toBe(getSyncScopeKey(webdavBob))

    // 3. 旧格式 scopeKey 遇到不同 vaultId（升级同时换了账号）时正常重置，不携带旧删除标记
    const storageOther = createMemoryStorage()
    const taskOther = makeTask('task-other', 'other account', [])
    mockDb.syncState = null
    mockDb.tasks.clear()
    mockDb.tasks.set(taskOther.id, taskOther)
    useStore.setState({ tasks: [taskOther] })
    await syncCloudData({ reason: 'manual', configOverride: webdavAlice, storageOverride: storageOther })

    // 恢复成指向 storageBob 旧格式的本地状态，再对 storageOther 执行同步
    const staleLegacyState = JSON.parse(JSON.stringify(stateBeforeUpgrade))
    staleLegacyState.scopeKey = 'webdav:https://dav.example.com/dav'
    staleLegacyState.pendingDeletes.tasks[taskOther.id] = '9999999999999-0001-other'
    mockDb.syncState = JSON.stringify(staleLegacyState)
    mockDb.tasks.clear()
    useStore.setState({ tasks: [] })

    const resetRes = await syncCloudData({ reason: 'manual', configOverride: webdavAlice, storageOverride: storageOther })
    expect(resetRes.synced).toBe(true)
    expect(mockDb.tasks.has(taskOther.id)).toBe(true)

    // 4. cleanupUnusedCloudImages 检测到同 scopeKey 下远端 vaultId 已变化时，不复用旧 remoteImages 也不改写旧 knownRemoteBlobs
    const orphanHash = 'a'.repeat(64)
    const gcStorage = createMemoryStorage()
    gcStorage.files.set('meta.json', new TextEncoder().encode(JSON.stringify({
      formatVersion: 1,
      createdAt: Date.now(),
      vaultId: 'remote-new-vault',
    })))
    gcStorage.files.set(`blobs/${orphanHash.slice(0, 2)}/${orphanHash}`, new Uint8Array([1, 2, 3]))
    const localTaskUsingStaleImg = makeTask('t-local', 'local only', ['img-stale'])
    mockDb.tasks.clear()
    mockDb.tasks.set(localTaskUsingStaleImg.id, localTaskUsingStaleImg)
    useStore.setState({ tasks: [localTaskUsingStaleImg] })
    mockDb.syncState = JSON.stringify({
      ...JSON.parse(mockDb.syncState!),
      scopeKey: getSyncScopeKey(webdavAlice),
      remoteVaultId: 'local-old-vault',
      knownRemoteBlobs: [orphanHash],
      remoteImages: {
        'img-stale': {
          id: 'img-stale',
          blobHash: orphanHash,
          mime: 'image/png',
          width: 1,
          height: 1,
          source: 'generated',
          createdAt: 1,
        },
      },
    })

    const gcRes = await cleanupUnusedCloudImages({ configOverride: webdavAlice, storageOverride: gcStorage })
    expect(gcRes.cleaned).toBe(true)
    expect(gcRes.deletedCount).toBe(1)
    expect(gcStorage.files.has(`blobs/${orphanHash.slice(0, 2)}/${orphanHash}`)).toBe(false)
    // 本地记录仍属于旧 vault，清理新 vault 不应误改旧 vault 的 knownRemoteBlobs
    expect(JSON.parse(mockDb.syncState!).knownRemoteBlobs).toEqual([orphanHash])

    // 5. 旧格式 scopeKey 且 vaultId 匹配时直接清理云端图片，保留旧 remoteImages 引用并原地升级 scopeKey
    const keptHash = 'b'.repeat(64)
    const gcLegacyStorage = createMemoryStorage()
    gcLegacyStorage.files.set('meta.json', new TextEncoder().encode(JSON.stringify({
      formatVersion: 1,
      createdAt: Date.now(),
      vaultId: 'same-legacy-vault',
    })))
    gcLegacyStorage.files.set(`blobs/${keptHash.slice(0, 2)}/${keptHash}`, new Uint8Array([4, 5, 6]))
    gcLegacyStorage.files.set(`blobs/${orphanHash.slice(0, 2)}/${orphanHash}`, new Uint8Array([1, 2, 3]))
    mockDb.syncState = JSON.stringify({
      ...JSON.parse(mockDb.syncState!),
      scopeKey: 'webdav:https://DAV.Example.com/dav',
      remoteVaultId: 'same-legacy-vault',
      knownRemoteBlobs: [keptHash, orphanHash],
      remoteImages: {
        'img-stale': {
          id: 'img-stale',
          blobHash: keptHash,
          mime: 'image/png',
          width: 1,
          height: 1,
          source: 'generated',
          createdAt: 1,
        },
      },
    })

    const gcLegacyRes = await cleanupUnusedCloudImages({ configOverride: webdavAlice, storageOverride: gcLegacyStorage })
    expect(gcLegacyRes.cleaned).toBe(true)
    expect(gcLegacyRes.deletedCount).toBe(1)
    expect(gcLegacyStorage.files.has(`blobs/${keptHash.slice(0, 2)}/${keptHash}`)).toBe(true)
    expect(gcLegacyStorage.files.has(`blobs/${orphanHash.slice(0, 2)}/${orphanHash}`)).toBe(false)
    const afterLegacyGc = JSON.parse(mockDb.syncState!)
    expect(afterLegacyGc.scopeKey).toBe(getSyncScopeKey(webdavAlice))
    expect(afterLegacyGc.knownRemoteBlobs).toEqual([keptHash])
  })

  it('本地重传参考图清除 sourceUrl 后，再次同步不会从旧缓存回填过期链接', async () => {
    const storage = createMemoryStorage()
    const syncConfig: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: false, syncTasks: true }
    const taskRecord: TaskRecord = {
      ...makeTask('task-reupload', 'reupload ref', ['img-out'], 1000),
      inputImageIds: ['img-ref'],
    }
    mockDb.images.set('img-out', { id: 'img-out', dataUrl: IMG_PNG_1, createdAt: 1000, source: 'generated', width: 1, height: 1 })
    mockDb.images.set('img-ref', { id: 'img-ref', dataUrl: IMG_PNG_2, createdAt: 1000, source: 'upload', width: 1, height: 1 })
    mockDb.tasks.set(taskRecord.id, taskRecord)
    useStore.setState({
      tasks: [taskRecord],
      imageSourceUrls: { 'img-ref': 'https://cdn.example.com/expired.png' },
    })

    const first = await syncCloudData({ configOverride: syncConfig, storageOverride: storage })
    expect(first.synced).toBe(true)

    // 用户改为本地上传相同参考图，清除已过期的 sourceUrl 后再次同步
    useStore.setState({ imageSourceUrls: {} })
    const second = await syncCloudData({ configOverride: syncConfig, storageOverride: storage })
    expect(second.synced).toBe(true)
    expect(useStore.getState().imageSourceUrls['img-ref']).toBeUndefined()
  })

  it('拉取压实快照时保留本机对过期参考图链接的清除，仍可接收新链接', async () => {
    const remote = createMemoryStorage()
    const sync = () => syncCloudData({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    const task = { ...makeTask('task', 'example', []), inputImageIds: ['ref'] }
    const expired = 'https://cdn.example.com/expired.png'
    mockDb.tasks.set(task.id, task)
    mockDb.images.set('ref', { id: 'ref', dataUrl: IMG_PNG_1, source: 'upload' })
    useStore.setState({ tasks: [task], imageSourceUrls: { ref: expired } })
    await sync()
    const deviceA = mockDb.syncState

    mockDb.syncState = null
    mockDb.tasks.clear()
    mockDb.images.clear()
    useStore.setState({ tasks: [], imageSourceUrls: {} })
    expect((await sync()).downloadedImages).toBe(1)
    expect(useStore.getState().imageSourceUrls.ref).toBe(expired)
    // B 清除链接后复核云端原图，仍需记住上次看到的链接。
    useStore.setState({ imageSourceUrls: {} })
    await remote.put(`blobs/aa/${'a'.repeat(64)}`, new Uint8Array([1]))
    await cleanupUnusedCloudImages({ configOverride: TEST_SYNC_CONFIG, storageOverride: remote })
    await sync()
    expect(useStore.getState().imageSourceUrls.ref).toBeUndefined()
    expect((await loadLocalSyncState()).remoteImages.ref.sourceUrl).toBe(expired)
    const deviceB = mockDb.syncState

    // A 的其他任务触发压实，快照仍包含原参考图链接。
    mockDb.syncState = deviceA
    useStore.setState({ imageSourceUrls: { ref: expired } })
    for (let i = 1; i < COMPACTION_DELTA_THRESHOLD; i++) {
      mockDb.tasks.set('other', makeTask('other', String(i), []))
      await sync()
    }
    expect(await remote.list('tasks/snapshots')).toHaveLength(1)
    const compactedA = mockDb.syncState

    mockDb.syncState = deviceB
    mockDb.tasks.delete('other')
    useStore.setState({ tasks: [task], imageSourceUrls: {} })
    expect((await sync()).downloadedTasks).toBe(1)
    expect(useStore.getState().imageSourceUrls.ref).toBeUndefined()
    const compactedB = mockDb.syncState

    mockDb.syncState = compactedA
    const fresh = 'https://cdn.example.com/fresh.png'
    mockDb.tasks.set(task.id, { ...task, prompt: 'updated' })
    useStore.setState({ imageSourceUrls: { ref: fresh } })
    await sync()

    mockDb.syncState = compactedB
    mockDb.tasks.set(task.id, task)
    useStore.setState({ imageSourceUrls: {} })
    await sync()
    expect(useStore.getState().imageSourceUrls.ref).toBe(fresh)
  })

  it('远端删除最后一个有效 API 配置后，接收端连续同步仍保留空白占位和删除墓碑', async () => {
    const remote = createMemoryStorage()
    const config = { ...TEST_SYNC_CONFIG, syncSettings: true, syncTasks: false }
    const sync = () => syncCloudData({ configOverride: config, storageOverride: remote })
    const profile = { ...DEFAULT_SETTINGS.profiles[0], id: 'x', name: 'Example', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-example' }
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [...DEFAULT_SETTINGS.profiles, profile], activeProfileId: profile.id },
    })
    await sync()
    const deviceA = mockDb.syncState

    mockDb.syncState = null
    useStore.setState({ settings: DEFAULT_SETTINGS })
    await sync()
    const deviceB = mockDb.syncState
    const settingsB = useStore.getState().settings
    expect(settingsB.profiles).toMatchObject([{ id: profile.id, apiKey: profile.apiKey }])

    mockDb.syncState = deviceA
    useStore.setState({ settings: DEFAULT_SETTINGS })
    await recordSyncDeletion('profiles', [profile.id])
    await sync()
    const tombstone = (await loadLocalSyncState()).baseline.profiles[profile.id]
    expect(tombstone.deleted).toBe(true)

    mockDb.syncState = deviceB
    useStore.setState({ settings: settingsB })
    for (let i = 0; i < 2; i++) {
      expect((await sync()).synced).toBe(true)
      expect(useStore.getState().settings).toMatchObject({
        profiles: DEFAULT_SETTINGS.profiles, activeProfileId: DEFAULT_SETTINGS.activeProfileId, apiKey: '',
      })
      expect((await loadLocalSyncState()).baseline.profiles[profile.id]).toEqual(tombstone)
    }
  })

  it.each([false, true])('两端分别删除一个配置后，空白占位不会重新上传已删的默认配置，预置=%s', async (preset) => {
    const remote = createMemoryStorage()
    const config = { ...TEST_SYNC_CONFIG, syncSettings: true, syncTasks: false }
    const sync = () => syncCloudData({ configOverride: config, storageOverride: remote })
    const keyed = { ...DEFAULT_SETTINGS.profiles[0], apiKey: 'sk-example' }
    const other = { ...keyed, id: 'other', name: 'Example' }
    if (preset) setPresetConfig({ profiles: [keyed], customProviders: [] })
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, profiles: [keyed, other] } })
    await sync()
    const deviceA = mockDb.syncState
    mockDb.syncState = null
    await sync()
    const deviceB = mockDb.syncState

    mockDb.syncState = deviceA
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, profiles: [other], activeProfileId: other.id } })
    await recordSyncDeletion('profiles', [keyed.id])
    await sync()

    mockDb.syncState = deviceB
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, profiles: [keyed] } })
    await recordSyncDeletion('profiles', [other.id])
    await sync()
    const deltas = await remote.list('settings/deltas')
    await sync()
    expect(useStore.getState().settings.profiles).toMatchObject([{ apiKey: '' }])
    expect((await loadLocalSyncState()).baseline.profiles[keyed.id]?.deleted).toBe(true)
    if (preset) expect(useStore.getState().dismissedPresetProfileIds).toContain(keyed.id)
    expect(await remote.list('settings/deltas')).toEqual(deltas)
  })

  it('两台空白设备同步后，一端导入其他配置不影响另一端填写并上传默认配置的密钥', async () => {
    const remote = createMemoryStorage()
    const config = { ...TEST_SYNC_CONFIG, syncSettings: true, syncTasks: false }
    const sync = () => syncCloudData({ configOverride: config, storageOverride: remote })

    await sync()
    const deviceA = mockDb.syncState
    mockDb.syncState = null
    useStore.setState({ settings: DEFAULT_SETTINGS })
    await sync()
    const deviceB = mockDb.syncState

    mockDb.syncState = deviceA
    const imported = { ...DEFAULT_SETTINGS.profiles[0], id: 'imported', name: 'Example', apiKey: 'sk-imported' }
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [...DEFAULT_SETTINGS.profiles, imported], activeProfileId: imported.id },
    })
    await sync()
    expect(await uploadedProfiles(remote)).toMatchObject([{ id: imported.id, apiKey: imported.apiKey }])
    // 其他配置已有基线时，空白占位仍不参与同步。
    await sync()
    expect(await uploadedProfiles(remote)).toHaveLength(1)

    mockDb.syncState = deviceB
    const keyed = { ...DEFAULT_SETTINGS.profiles[0], apiKey: 'sk-device-b' }
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, profiles: [keyed] } })
    await sync()
    const expected = expect.objectContaining({ id: 'default-openai', apiKey: keyed.apiKey })
    expect(useStore.getState().settings.profiles).toContainEqual(expected)
    expect(await uploadedProfiles(remote)).toContainEqual(expected)
  })

  it('空白新设备直接采纳云端配置，不保留默认占位', async () => {
    const remote = createMemoryStorage()
    const config = { ...TEST_SYNC_CONFIG, syncSettings: true, syncTasks: false }
    const cloud = { ...DEFAULT_SETTINGS.profiles[0], id: 'cloud', name: 'Example', apiKey: 'sk-cloud' }
    useStore.setState({ settings: { ...DEFAULT_SETTINGS, profiles: [cloud], activeProfileId: cloud.id } })
    await syncCloudData({ configOverride: config, storageOverride: remote })

    mockDb.syncState = null
    useStore.setState({ settings: DEFAULT_SETTINGS })
    await syncCloudData({ configOverride: config, storageOverride: remote })
    expect(useStore.getState().settings.profiles).toMatchObject([{ id: cloud.id, apiKey: cloud.apiKey }])
    expect(useStore.getState().settings.activeProfileId).toBe(cloud.id)
  })

  it('首次同步不上传空白默认占位配置，不覆盖另一端的自定义地址与密钥', async () => {
    const storage = createMemoryStorage()
    const syncConfig: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: true, syncTasks: false }

    // 1. 设备 A 仅有空白默认占位配置，首次同步不上传空白 default-openai
    useStore.setState({ settings: DEFAULT_SETTINGS })
    const aSync = await syncCloudData({ configOverride: syncConfig, storageOverride: storage })
    expect(aSync.synced).toBe(true)

    // 2. 设备 B 已在 default-openai 填好自定义地址与 API Key，接入同一云端目录不会被覆盖
    mockDb.syncState = null
    const configuredProfile = {
      ...DEFAULT_SETTINGS.profiles[0],
      baseUrl: 'https://custom.example.com/v1',
      apiKey: 'sk-device-b',
    }
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [configuredProfile], activeProfileId: 'default-openai' },
    })
    const bSync = await syncCloudData({ configOverride: syncConfig, storageOverride: storage })
    expect(bSync.synced).toBe(true)
    expect(useStore.getState().settings.profiles[0]).toMatchObject({
      id: 'default-openai',
      baseUrl: 'https://custom.example.com/v1',
      apiKey: 'sk-device-b',
    })
  })

  it('已有基线的默认配置主动清空密钥后，首次接入的设备也会清空旧密钥', async () => {
    const syncConfig = { ...TEST_SYNC_CONFIG, syncSettings: true, syncTasks: false }
    const clearedStorage = createMemoryStorage()
    const keyedDefault = { ...DEFAULT_SETTINGS.profiles[0], apiKey: 'sk-old' }
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [keyedDefault], activeProfileId: 'default-openai' },
    })
    await syncCloudData({ configOverride: syncConfig, storageOverride: clearedStorage })
    useStore.setState({ settings: DEFAULT_SETTINGS })
    await syncCloudData({ configOverride: syncConfig, storageOverride: clearedStorage })
    expect(await uploadedProfiles(clearedStorage)).toMatchObject([
      { id: 'default-openai', apiKey: 'sk-old' },
      { id: 'default-openai', apiKey: '' },
    ])

    mockDb.syncState = null
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, profiles: [keyedDefault], activeProfileId: 'default-openai' },
    })
    const bClearedSync = await syncCloudData({ configOverride: syncConfig, storageOverride: clearedStorage })
    expect(bClearedSync.synced).toBe(true)
    expect(useStore.getState().settings.profiles[0].apiKey).toBe('')
  })

  it('启动阶段未完成旧版 Agent 会话基线迁移时，直接同步也能识别旧哈希并避免覆盖云端新增轮次', async () => {
    const storage = createMemoryStorage()
    const syncConfig: SyncConfig = { ...TEST_SYNC_CONFIG, syncSettings: false, syncTasks: true }
    const [baseConv] = normalizeAgentConversations([{
      id: 'conv-unmigrated',
      title: '旧会话',
      createdAt: 1000,
      updatedAt: 1000,
      activeRoundId: 'r1',
      rounds: [{ id: 'r1', userMessageId: 'm1', createdAt: 1000 }],
      messages: [{ id: 'm1', role: 'user', roundId: 'r1', content: '第一轮', createdAt: 1000 }],
    }])
    const [updatedRemoteConv] = normalizeAgentConversations([{
      ...baseConv,
      updatedAt: 2000,
      activeRoundId: 'r2',
      rounds: [
        ...baseConv.rounds,
        { id: 'r2', parentRoundId: 'r1', userMessageId: 'm2', createdAt: 2000 },
      ],
      messages: [
        ...baseConv.messages,
        { id: 'm2', role: 'user', roundId: 'r2', content: '第二轮', createdAt: 2000 },
      ],
    }])

    const remoteDelta = {
      formatVersion: 1,
      kind: 'delta',
      deviceId: 'device-a',
      vaultId: 'vault-conv',
      hlc: '1700000005000-0000-device-a',
      createdAt: 1700000005000,
      changes: {
        tasks: {},
        favoriteCollections: {},
        agentConversations: {
          [updatedRemoteConv.id]: { hlc: '1700000005000-0000-device-a', value: updatedRemoteConv },
        },
        images: {},
      },
    }
    storage.files.set('meta.json', new TextEncoder().encode(JSON.stringify({
      formatVersion: 1,
      createdAt: 1700000001000,
      vaultId: 'vault-conv',
    })))
    storage.files.set('tasks/deltas/1700000005000-0000-device-a.json.gz', gzipJson(remoteDelta))

    mockDb.conversations.set(baseConv.id, baseConv)
    useStore.setState({ agentConversations: [baseConv] })
    // 模拟启动迁移未执行：baseline 仍保留不带 content: 前缀的旧版整条对象哈希
    mockDb.syncState = JSON.stringify({
      deviceId: 'device-b',
      lastHlc: '1700000001000-0000-device-b',
      scopeKey: getSyncScopeKey(syncConfig),
      remoteVaultId: 'vault-conv',
      remoteBlobsGcAt: null,
      appliedTaskFiles: [],
      coveredTaskDeltas: [],
      appliedSettingsFiles: [],
      coveredSettingsDeltas: [],
      knownRemoteBlobs: [],
      remoteImages: {},
      baseline: {
        tasks: {},
        favoriteCollections: {},
        agentConversations: {
          [baseConv.id]: { hlc: '1700000001000-0000-device-b', hash: hashEntity(baseConv) },
        },
        profiles: {},
        customProviders: {},
      },
      pendingDeletes: { tasks: {}, favoriteCollections: {}, agentConversations: {}, profiles: {}, customProviders: {} },
      lastSyncAt: 1700000001000,
      lastSyncSummary: null,
    })

    const res = await syncCloudData({ configOverride: syncConfig, storageOverride: storage })
    expect(res.synced).toBe(true)
    expect(useStore.getState().agentConversations[0].rounds).toHaveLength(2)
  })
})
