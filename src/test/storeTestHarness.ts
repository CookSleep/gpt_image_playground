import { vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import type { AgentConversation, ExportData, StoredImage, StoredImageThumbnail, TaskRecord } from '../types'
import { DEFAULT_PARAMS } from '../types'
import type { AppState } from '../store/state'

/** 内存数据库存储，隔离模拟 IndexedDB 读写 */
const memoryDb = {
  tasks: new Map<string, TaskRecord>(),
  images: new Map<string, StoredImage>(),
  thumbnails: new Map<string, StoredImageThumbnail>(),
  agentConversations: new Map<string, AgentConversation>(),
  kv: new Map<string, string>(),
  imageSeq: 0,
  clear() {
    this.tasks.clear()
    this.images.clear()
    this.thumbnails.clear()
    this.agentConversations.clear()
    this.kv.clear()
    this.imageSeq = 0
  },
}

const SYNC_STATE_KV_KEY = 'syncState'

export const dbDefaults = {
  deleteTask: async (id: string) => {
    memoryDb.tasks.delete(id)
    return undefined
  },
  commitTaskDeletion: async (
    deletedTaskIds: string[],
    updatedTasks: TaskRecord[],
    updatedConversations: AgentConversation[],
  ) => {
    for (const id of deletedTaskIds) memoryDb.tasks.delete(id)
    for (const item of updatedTasks) memoryDb.tasks.set(item.id, item)
    for (const conversation of updatedConversations) memoryDb.agentConversations.set(conversation.id, conversation)
    return undefined
  },
  updateAgentConversations: async (conversations: AgentConversation[], deletedIds: string[]) => {
    for (const id of deletedIds) memoryDb.agentConversations.delete(id)
    for (const conversation of conversations) memoryDb.agentConversations.set(conversation.id, conversation)
    return undefined
  },
  getImage: async (id: string) => memoryDb.images.get(id),
  getAllImageIds: async (opts?: { includeThumbnails?: boolean }) => [
    ...new Set([...memoryDb.images.keys(), ...(opts?.includeThumbnails ? memoryDb.thumbnails.keys() : [])]),
  ],
  deleteImage: async (id: string) => {
    memoryDb.images.delete(id)
    memoryDb.thumbnails.delete(id)
    return undefined
  },
  storeImageWithSize: async (dataUrl: string, source: StoredImage['source'] = 'upload') => {
    const id = `stored-image-${++memoryDb.imageSeq}`
    const size = dataUrl.match(/(\d+)x(\d+)/)
    const width = size ? Number(size[1]) : undefined
    const height = size ? Number(size[2]) : undefined
    memoryDb.images.set(id, { id, dataUrl, source, createdAt: Date.now(), width, height })
    return { id, width, height }
  },
}

/** `../lib/db` 模块的统一内存替身，供各测试文件顶层 `vi.mock` 复用 */
export const dbMock = {
  CURRENT_THUMBNAIL_VERSION: 2,
  getSyncStateRecord: async () => memoryDb.kv.get(SYNC_STATE_KV_KEY) ?? null,
  putSyncStateRecord: async (value: string) => {
    memoryDb.kv.set(SYNC_STATE_KV_KEY, value)
  },
  getAllTasks: async () => [...memoryDb.tasks.values()],
  putTask: async (item: TaskRecord) => {
    memoryDb.tasks.set(item.id, item)
    return item.id
  },
  deleteTask: vi.fn(dbDefaults.deleteTask),
  commitTaskDeletion: vi.fn(dbDefaults.commitTaskDeletion),
  clearTasks: async () => {
    memoryDb.tasks.clear()
  },
  getAllAgentConversations: async () => [...memoryDb.agentConversations.values()],
  putAgentConversation: async (conversation: AgentConversation) => {
    memoryDb.agentConversations.set(conversation.id, conversation)
    return conversation.id
  },
  updateAgentConversations: vi.fn(dbDefaults.updateAgentConversations),
  clearAgentConversations: async () => {
    memoryDb.agentConversations.clear()
  },
  replaceAgentConversations: async (conversations: AgentConversation[]) => {
    memoryDb.agentConversations.clear()
    for (const conversation of conversations) memoryDb.agentConversations.set(conversation.id, conversation)
  },
  getImage: vi.fn(dbDefaults.getImage),
  getStoredImageThumbnail: async (id: string) => memoryDb.thumbnails.get(id),
  getImageThumbnail: async (id: string) => memoryDb.thumbnails.get(id),
  getImageMeta: async (id: string) => memoryDb.images.get(id),
  getAllImageIds: vi.fn(dbDefaults.getAllImageIds),
  getAllImages: async () => [...memoryDb.images.values()],
  putImage: async (image: StoredImage) => {
    memoryDb.images.set(image.id, image)
    return image.id
  },
  putImageThumbnail: async (thumbnail: StoredImageThumbnail) => {
    memoryDb.thumbnails.set(thumbnail.id, thumbnail)
    return thumbnail.id
  },
  deleteImage: vi.fn(dbDefaults.deleteImage),
  clearImages: async () => {
    memoryDb.images.clear()
    memoryDb.thumbnails.clear()
  },
  storeImage: async (dataUrl: string, source: StoredImage['source'] = 'upload') => {
    const id = `stored-image-${++memoryDb.imageSeq}`
    memoryDb.images.set(id, { id, dataUrl, source, createdAt: Date.now() })
    return id
  },
  storeImageWithSize: vi.fn(dbDefaults.storeImageWithSize),
}

const emptyImageResult = () => ({
  images: [] as string[],
  actualParams: {},
  actualParamsList: [],
  revisedPrompts: [] as Array<string | undefined>,
})

const defaultCallImageApi = async () => emptyImageResult()
const defaultGetFalErrorMessage = (err: unknown) => err instanceof Error ? err.message : String(err)
const defaultGetFalQueuedImageResult = async () => emptyImageResult()
const defaultCreateTransparentOutputMeta = (prompt: string) => ({
  transparentOutput: true,
  effectivePrompt: `transparent:${prompt}`,
})
const defaultRemoveKeyedBackgroundFromDataUrl = async (dataUrl: string) => `transparent:${dataUrl}`
const defaultCallAgentConversationTitleApi = async () => '标题'
const defaultCallAgentResponsesApi = () => new Promise<never>(() => {})
const defaultCallBatchImageSingle = async (opts: { batchItemId: string; prompt: string }) => ({
  batchItemId: opts.batchItemId,
  image: { dataUrl: 'data:image/png;base64,batch-output', revisedPrompt: opts.prompt },
  error: null,
})
const defaultShowBrowserNotification = () => true

export const registryMock = {
  callImageApi: vi.fn(defaultCallImageApi),
}

export const falMock = {
  getFalErrorMessage: vi.fn(defaultGetFalErrorMessage),
  getFalQueuedImageResult: vi.fn(defaultGetFalQueuedImageResult),
}

export const transparentImageMock = {
  GREEN_KEY_COLOR: '#00FF00',
  MAGENTA_KEY_COLOR: '#FF00FF',
  createTransparentOutputMeta: vi.fn(defaultCreateTransparentOutputMeta),
  removeKeyedBackgroundFromDataUrl: vi.fn(defaultRemoveKeyedBackgroundFromDataUrl),
}

export const agentApiMock = {
  callAgentConversationTitleApi: vi.fn(defaultCallAgentConversationTitleApi),
  callAgentResponsesApi: vi.fn(defaultCallAgentResponsesApi),
  callBatchImageSingle: vi.fn(defaultCallBatchImageSingle),
}

export const browserNotificationMock = {
  showBrowserNotification: vi.fn(defaultShowBrowserNotification),
}

/** 恢复所有共享 mock 的默认实现并清除调用记录 */
function resetHarnessMocks() {
  dbMock.deleteTask.mockReset().mockImplementation(dbDefaults.deleteTask)
  dbMock.commitTaskDeletion.mockReset().mockImplementation(dbDefaults.commitTaskDeletion)
  dbMock.updateAgentConversations.mockReset().mockImplementation(dbDefaults.updateAgentConversations)
  dbMock.getImage.mockReset().mockImplementation(dbDefaults.getImage)
  dbMock.getAllImageIds.mockReset().mockImplementation(dbDefaults.getAllImageIds)
  dbMock.deleteImage.mockReset().mockImplementation(dbDefaults.deleteImage)
  dbMock.storeImageWithSize.mockReset().mockImplementation(dbDefaults.storeImageWithSize)

  registryMock.callImageApi.mockReset().mockImplementation(defaultCallImageApi)
  falMock.getFalErrorMessage.mockReset().mockImplementation(defaultGetFalErrorMessage)
  falMock.getFalQueuedImageResult.mockReset().mockImplementation(defaultGetFalQueuedImageResult)
  transparentImageMock.createTransparentOutputMeta.mockReset().mockImplementation(defaultCreateTransparentOutputMeta)
  transparentImageMock.removeKeyedBackgroundFromDataUrl.mockReset().mockImplementation(defaultRemoveKeyedBackgroundFromDataUrl)
  agentApiMock.callAgentConversationTitleApi.mockReset().mockImplementation(defaultCallAgentConversationTitleApi)
  agentApiMock.callAgentResponsesApi.mockReset().mockImplementation(defaultCallAgentResponsesApi)
  agentApiMock.callBatchImageSingle.mockReset().mockImplementation(defaultCallBatchImageSingle)
  browserNotificationMock.showBrowserNotification.mockReset().mockImplementation(defaultShowBrowserNotification)
}

export interface ResetStoreOptions {
  /** 是否保持 Agent 会话持久化就绪（跳过 `initStore` 仍自动落盘时设为 true） */
  agentPersistenceReady?: boolean
}

interface StoreTestModules {
  stateMod: typeof import('../store/state')
  persistenceMod: typeof import('../store/persistence')
  recoveryMod: typeof import('../runtime/asyncRecovery')
  presetMod: typeof import('../lib/presetConfig')
}

let cachedStoreModules: Promise<StoreTestModules> | null = null

/** 缓存测试文件顶层对应的模块实例，避免单个用例调用 vi.resetModules() 后复位到孤立实例 */
function loadStoreTestModules(): Promise<StoreTestModules> {
  if (!cachedStoreModules) {
    cachedStoreModules = Promise.all([
      import('../store/state'),
      import('../store/persistence'),
      import('../runtime/asyncRecovery'),
      import('../lib/presetConfig'),
    ]).then(([stateMod, persistenceMod, recoveryMod, presetMod]) => ({
      stateMod,
      persistenceMod,
      recoveryMod,
      presetMod,
    }))
  }
  return cachedStoreModules
}

/** 复位 Zustand store、内存 DB、localStorage 与共享 mocks 到干净初始态 */
export async function resetStoreTestState(
  overrides?: Partial<AppState>,
  options: ResetStoreOptions = {},
) {
  resetHarnessMocks()

  const { stateMod, persistenceMod, recoveryMod, presetMod } = await loadStoreTestModules()

  recoveryMod.clearAllTaskRecoveries()
  presetMod.setPresetConfig(null)
  stateMod.setAgentConversationPersistenceReady(false)
  stateMod.markAgentConversationMigrationPending(false)
  stateMod.useStore.setState(stateMod.useStore.getInitialState(), true)

  // 排空旧测试残留的异步会话写入队列，避免串扰下一个测试
  await persistenceMod.flushAgentConversations().catch(() => {})

  memoryDb.clear()
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.clear()
  }
  resetHarnessMocks()

  if (options.agentPersistenceReady) {
    stateMod.setAgentConversationPersistenceReady(true)
  }
  if (overrides) {
    stateMod.useStore.setState(overrides)
  }
}

export const imageA = { id: 'image-a', dataUrl: 'data:image/png;base64,a' }
export const imageB = { id: 'image-b', dataUrl: 'data:image/png;base64,b' }

export function agentConversation(overrides: Partial<AgentConversation> = {}): AgentConversation {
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

export function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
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

export function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export function importFile(data: ExportData, files: Record<string, Uint8Array> = {}): File {
  const zipped = zipSync({ ...files, 'manifest.json': strToU8(JSON.stringify(data)) })
  const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength)
  return { name: 'backup.zip', size: zipped.byteLength, arrayBuffer: async () => buffer.slice(0) } as File
}
