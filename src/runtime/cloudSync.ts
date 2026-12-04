import type {
  AgentConversation,
  ApiProfile,
  AppSettings,
  CustomProviderDefinition,
  FavoriteCollection,
  SyncConfig,
  TaskRecord,
} from '../types'
import { isEmptyAgentConversation, normalizeAgentConversations } from '../lib/agentConversationState'
import { getPersistableAgentConversations } from '../lib/agentResponseState'
import { hasActiveDataOperations, trackDataTransfer } from '../lib/dataOperations'
import { endDataProgress, setDataProgressCancelable, startDataProgress, updateDataProgress, useSettingsDataTransfer } from '../lib/dataProgress'
import { getAllAgentConversations, getAllImageIds, getAllTasks, getImage, putImage } from '../lib/db'
import { dataUrlToPayload, getExistingImageIds, getImageFile, payloadToDataUrl } from '../lib/dbTauri'
import { createErrorDialog } from '../lib/errorDialog'
import { cacheImage } from '../lib/imageCache'
import { addConversationReferencedImageIds, addTaskReferencedImageIds } from '../lib/imageReferences'
import { isTauri } from '../lib/platform'
import {
  getPresetConfig, isPresetConfigDeletionPrevented, isPresetConfigOnlyEnabled,
  isPresetProviderDeletionPrevented, getPresetProfileIds,
} from '../lib/presetConfig'
import { throwIfAborted } from '../lib/serverSentEvents'
import { getSyncScopeKey, hasSyncContentSelected, normalizeSyncConcurrency, validateSyncConnectionConfig } from '../lib/syncConfig'
import { sha256HexAsync } from '../lib/syncCrypto'
import {
  blobHashToRemoteKey,
  compareHlc,
  createEmptyChangeSet,
  diffEntityMap,
  diffSingleton,
  extractSyncSettingsPreferences,
  gunzipJson,
  gzipJson,
  hashEntity,
  isValidDeltaFile,
  isValidMetaFile,
  isValidSnapshotFile,
  mergeChangeSets,
  nextHlc,
  parseHlc,
  pruneChangeSetTombstones,
  pruneSyncBaseline,
  receiveHlc,
  resolveEntityMap,
  resolveSingleton,
  SYNC_FORMAT_VERSION,
  type SyncChangeSet,
  type SyncDeltaFile,
  type SyncEntityRecord,
  type SyncImageMeta,
  type SyncLockAction,
  type SyncMetaFile,
  type SyncSnapshotFile,
} from '../lib/syncModel'
import { createS3Storage } from '../lib/syncS3'
import {
  flushPendingSyncStateWrites,
  generateSyncId,
  loadLocalSyncState,
  resetScopeIfChanged,
  resetSyncStateForScope,
  saveLocalSyncState,
  useSyncStatus,
  type LocalSyncState,
  type PendingSyncDeletes,
} from '../lib/syncStateStorage'
import { type SyncStorage } from '../lib/syncStorage'
import { createWebDavStorage } from '../lib/syncWebDav'
import { isHttpUrl } from '../providers/imagePipeline'
import { BUILT_IN_PROVIDER_IDS, hasOnlyDefaultProfiles } from '../providers/profileConfig'
import { deleteUnreferencedImageIds } from '../store/helpers'
import { flushAgentConversations, getPersistableTask } from '../store/persistence'
import { normalizeSettings } from '../store/settingsSchema'
import { useStore } from '../store/state'
import { applyTaskDomainState, isSamePresetTarget, syncPresetVisibility, validateIncomingSettingsSafety } from './dataApply'

const COMPACTION_DELTA_THRESHOLD = 25
const LOCK_TTL_MS = 5 * 60 * 1000
const CROSS_TAB_SYNC_LOCK_NAME = 'gpt-image-playground-cloud-sync'
const BLOB_HASH_RE = /^[0-9a-f]{64}$/
const BLOB_TMP_RE = /^[0-9a-f]{64}\.[a-z0-9]+\.tmp$/
const MANAGED_DOMAIN_FILE_RE = /^(tasks|settings)\/(snapshots|deltas)\/\d{13}-[0-9a-f]{4}-[a-zA-Z0-9_-]+\.json\.gz(\.[a-z0-9]+\.tmp)?$/
const MANAGED_BLOB_PATH_RE = /^blobs\/([0-9a-f]{2})\/\1[0-9a-f]{62}(\.[a-z0-9]+\.tmp)?$/

function isManagedSyncPath(path: string): boolean {
  const clean = path.replace(/^\/+/, '')
  return clean === 'meta.json' || MANAGED_DOMAIN_FILE_RE.test(clean) || MANAGED_BLOB_PATH_RE.test(clean)
}

function getActiveOtherDeviceLock(meta: SyncMetaFile | null, deviceId: string, now = Date.now()) {
  const lock = meta?.lock
  if (!lock || typeof lock.lockedAt !== 'number' || !Number.isFinite(lock.lockedAt)) return null
  if (now - lock.lockedAt >= LOCK_TTL_MS) return null
  if (lock.deviceId === deviceId) return null
  return lock
}

function assertNotLockedByOther(meta: SyncMetaFile | null, deviceId: string) {
  const lock = getActiveOtherDeviceLock(meta, deviceId)
  if (!lock) return
  if (lock.action === 'clear') {
    throw new Error('云端数据正在被另一台设备清空，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。')
  }
  if (lock.action === 'gc') {
    throw new Error('另一台设备正在清理云端图片，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。')
  }
  throw new Error('另一台设备正在同步，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。')
}

async function putRemoteMeta(storage: SyncStorage, meta: SyncMetaFile, signal?: AbortSignal) {
  await storage.put('meta.json', new TextEncoder().encode(JSON.stringify(meta)), 'application/json', signal)
}

async function runParallelAbortOnError<T extends readonly unknown[]>(
  signal: AbortSignal,
  tasks: { [K in keyof T]: (workerSignal: AbortSignal) => Promise<T[K]> },
): Promise<T> {
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(signal.reason)
  if (signal.aborted) {
    controller.abort(signal.reason)
    throwIfAborted(signal)
  }
  signal.addEventListener('abort', forwardAbort, { once: true })

  let firstError: unknown = null
  const results = new Array(tasks.length)
  try {
    await Promise.allSettled(tasks.map(async (task, idx) => {
      try {
        results[idx] = await task(controller.signal)
      } catch (err) {
        if (!firstError) {
          firstError = err
          controller.abort(err)
        }
      }
    }))
  } finally {
    signal.removeEventListener('abort', forwardAbort)
  }
  if (signal.aborted) throwIfAborted(signal)
  if (firstError) throw firstError
  return results as unknown as T
}

function createSyncStorage(config: SyncConfig): SyncStorage {
  return config.protocol === 's3' ? createS3Storage(config.s3) : createWebDavStorage(config.webdav)
}

let syncInFlight = false

async function runWithCrossTabSyncLock<T>(
  run: () => Promise<T>,
  onBusy: () => T,
): Promise<T> {
  if (isTauri || typeof navigator === 'undefined' || typeof navigator.locks?.request !== 'function') {
    return run()
  }
  let acquired = false
  const result = await navigator.locks.request(
    CROSS_TAB_SYNC_LOCK_NAME,
    { ifAvailable: true },
    async (lock) => {
      if (!lock) return undefined as T
      acquired = true
      return run()
    },
  )
  return acquired ? result : onBusy()
}

async function readRemoteMeta(storage: SyncStorage, signal?: AbortSignal): Promise<SyncMetaFile | null> {
  const metaBytes = await storage.get('meta.json', signal)
  if (signal) throwIfAborted(signal)
  if (!metaBytes) return null
  let parsedMeta: unknown
  try {
    parsedMeta = JSON.parse(new TextDecoder().decode(metaBytes))
  } catch {
    throw new Error('云端 meta.json 已损坏，无法解析。')
  }
  if (!isValidMetaFile(parsedMeta)) throw new Error('云端 meta.json 格式无效。')
  if (parsedMeta.formatVersion > SYNC_FORMAT_VERSION) {
    throw new Error('云端同步数据版本高于当前应用，请升级应用后再同步。')
  }
  return parsedMeta
}

/** 受控并发执行异步任务；首个错误或外部取消发生时立即中止其余 worker，并等待全部在途请求结束 */
async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  signal: AbortSignal,
  worker: (item: T, workerSignal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (!items.length) return
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(signal.reason)
  if (signal.aborted) {
    controller.abort(signal.reason)
    throwIfAborted(signal)
  }
  signal.addEventListener('abort', forwardAbort, { once: true })

  let cursor = 0
  let firstError: unknown = null
  const workerCount = Math.max(1, Math.min(limit, items.length))
  const workers = Array.from({ length: workerCount }, async () => {
    while (!controller.signal.aborted) {
      const idx = cursor++
      if (idx >= items.length) return
      try {
        await worker(items[idx], controller.signal)
      } catch (err) {
        if (!firstError) {
          firstError = err
          controller.abort(err)
        }
        return
      }
    }
  })

  try {
    await Promise.allSettled(workers)
  } finally {
    signal.removeEventListener('abort', forwardAbort)
  }
  if (signal.aborted) throwIfAborted(signal)
  if (firstError) throw firstError
}

function extractHlcFromPath(path: string): string {
  const fileName = path.split('/').pop() ?? ''
  const base = fileName.replace(/\.json\.gz$/, '')
  return parseHlc(base) ? base : ''
}

function sortPathsByHlc(paths: string[]): string[] {
  return [...paths].sort((a, b) => compareHlc(extractHlcFromPath(a), extractHlcFromPath(b)))
}

async function readLocalImageBinary(id: string): Promise<{
  bytes: Uint8Array
  mime: string
  width?: number
  height?: number
  source?: 'upload' | 'generated' | 'mask'
  createdAt?: number
} | null> {
  if (isTauri) {
    const file = await getImageFile(id)
    if (!file) return null
    return {
      bytes: file.bytes,
      mime: file.meta.mime,
      width: file.meta.width ?? undefined,
      height: file.meta.height ?? undefined,
      source: file.meta.source ?? undefined,
      createdAt: file.meta.createdAt ?? undefined,
    }
  }
  const image = await getImage(id)
  if (!image) return null
  const payload = dataUrlToPayload(image.dataUrl)
  return {
    bytes: payload.bytes,
    mime: payload.mime,
    width: image.width,
    height: image.height,
    source: image.source,
    createdAt: image.createdAt,
  }
}

interface RemoteDomainPull {
  changes: SyncChangeSet
  appliedFiles: string[]
  coveredDeltas: string[]
  latestHlc: string | null
  activeSnapshotPath: string | null
  activeDeltaPaths: string[]
  obsoletePaths: string[]
}

async function pullRemoteDomain(
  storage: SyncStorage,
  domain: 'tasks' | 'settings',
  alreadyApplied: Set<string>,
  alreadyCoveredDeltas: Set<string>,
  signal: AbortSignal,
  activeVaultId: string | null = null,
): Promise<RemoteDomainPull> {
  const [snapshotList, deltaList] = await runParallelAbortOnError(signal, [
    (s) => storage.list(`${domain}/snapshots`, s),
    (s) => storage.list(`${domain}/deltas`, s),
  ] as const)

  const snapshots = sortPathsByHlc(snapshotList.filter((p) => p.endsWith('.json.gz')))
  const deltas = sortPathsByHlc(deltaList.filter((p) => p.endsWith('.json.gz')))

  let merged = createEmptyChangeSet()
  const newlyApplied: string[] = []
  let latestHlc: string | null = null
  const coveredDeltas = new Set<string>(alreadyCoveredDeltas)
  const obsoletePaths: string[] = []

  const trackHlc = (hlc: string) => {
    if (parseHlc(hlc) && (!latestHlc || compareHlc(hlc, latestHlc) > 0)) latestHlc = hlc
  }

  let activeSnapshotPath: string | null = null
  for (let i = snapshots.length - 1; i >= 0; i--) {
    const candidate = snapshots[i]
    if (alreadyApplied.has(candidate)) {
      activeSnapshotPath = candidate
      obsoletePaths.push(...snapshots.slice(0, i))
      break
    }
    throwIfAborted(signal)
    const bytes = await storage.get(candidate, signal)
    if (!bytes) continue
    const snapshot = gunzipJson<unknown>(bytes)
    if (!isValidSnapshotFile(snapshot)) throw new Error(`云端快照文件格式无效：${candidate}`)
    if (snapshot.formatVersion > SYNC_FORMAT_VERSION) {
      throw new Error('云端同步数据版本高于当前应用，请升级应用后再同步。')
    }
    if (activeVaultId && snapshot.vaultId && snapshot.vaultId !== activeVaultId) {
      obsoletePaths.push(candidate)
      newlyApplied.push(candidate)
      continue
    }
    activeSnapshotPath = candidate
    obsoletePaths.push(...snapshots.slice(0, i))
    for (const item of snapshot.coveredDeltas ?? []) coveredDeltas.add(item)
    merged = mergeChangeSets(merged, snapshot.state)
    trackHlc(snapshot.hlc)
    newlyApplied.push(candidate)
    break
  }

  const activeDeltaPaths: string[] = []
  for (const deltaPath of deltas) {
    if (coveredDeltas.has(deltaPath)) {
      obsoletePaths.push(deltaPath)
      continue
    }
    if (alreadyApplied.has(deltaPath)) {
      activeDeltaPaths.push(deltaPath)
      continue
    }
    throwIfAborted(signal)
    const bytes = await storage.get(deltaPath, signal)
    if (!bytes) continue
    const delta = gunzipJson<unknown>(bytes)
    if (!isValidDeltaFile(delta)) throw new Error(`云端增量文件格式无效：${deltaPath}`)
    if (delta.formatVersion > SYNC_FORMAT_VERSION) {
      throw new Error('云端同步数据版本高于当前应用，请升级应用后再同步。')
    }
    if (activeVaultId && delta.vaultId && delta.vaultId !== activeVaultId) {
      obsoletePaths.push(deltaPath)
      newlyApplied.push(deltaPath)
      continue
    }
    activeDeltaPaths.push(deltaPath)
    merged = mergeChangeSets(merged, delta.changes)
    trackHlc(delta.hlc)
    newlyApplied.push(deltaPath)
  }

  const validRemoteSet = new Set([...snapshots, ...deltas])
  const nextApplied = Array.from(new Set([
    ...Array.from(alreadyApplied).filter((p) => validRemoteSet.has(p)),
    ...newlyApplied,
  ]))
  const nextCoveredDeltas = Array.from(coveredDeltas).filter((p) => validRemoteSet.has(p))

  return {
    changes: merged,
    appliedFiles: nextApplied,
    coveredDeltas: nextCoveredDeltas,
    latestHlc,
    activeSnapshotPath,
    activeDeltaPaths,
    obsoletePaths,
  }
}

function hasAnyEntityRecord<T>(map: Record<string, SyncEntityRecord<T>> | undefined): boolean {
  return Boolean(map && Object.keys(map).length > 0)
}

function collectReferencedImageIds(tasks: TaskRecord[], conversations: AgentConversation[]): Set<string> {
  const ids = new Set<string>()
  for (const task of tasks) addTaskReferencedImageIds(ids, task)
  for (const conversation of conversations) addConversationReferencedImageIds(ids, conversation)
  return ids
}

function sanitizeIncomingTask(task: TaskRecord): TaskRecord {
  const normalized = getPersistableTask(task)
  return Number.isFinite(normalized.startedAt) || normalized.startedAt === undefined
    ? normalized
    : { ...normalized, startedAt: undefined }
}

function stripRuntimeProfileFields(profile: ApiProfile): ApiProfile {
  if (!profile.isDefault) return profile
  const { isDefault: _ignored, ...rest } = profile
  return rest
}

function sanitizeRemoteProfilesMap(
  raw: Record<string, SyncEntityRecord<ApiProfile>> | undefined,
): Record<string, SyncEntityRecord<ApiProfile>> {
  if (!raw) return {}
  const out: Record<string, SyncEntityRecord<ApiProfile>> = {}
  for (const [id, rec] of Object.entries(raw)) {
    out[id] = rec.value ? { ...rec, value: stripRuntimeProfileFields(rec.value) } : rec
  }
  return out
}

function applyProfileOrder(profiles: ApiProfile[], order: string[] | undefined): ApiProfile[] {
  if (!order?.length) return profiles
  const rank = new Map(order.map((id, idx) => [id, idx]))
  return [...profiles].sort((a, b) => {
    const ra = rank.get(a.id)
    const rb = rank.get(b.id)
    if (ra !== undefined && rb !== undefined) return ra - rb
    if (ra !== undefined) return -1
    if (rb !== undefined) return 1
    return 0
  })
}

export async function testCloudSyncConnection(config: SyncConfig, signal?: AbortSignal): Promise<void> {
  const error = validateSyncConnectionConfig(config)
  if (error) throw new Error(error)
  const storage = createSyncStorage(config)
  await storage.testConnection(signal)
}

export interface CloudSyncOptions {
  reason?: 'manual' | 'startup'
  configOverride?: SyncConfig
  storageOverride?: SyncStorage
}

export interface CloudSyncResult {
  synced: boolean
  canceled?: boolean
  uploadedTasks: number
  downloadedTasks: number
  uploadedImages: number
  downloadedImages: number
  settingsUpdated: boolean
}

export async function syncCloudData(options: CloudSyncOptions = {}): Promise<CloudSyncResult> {
  const reason = options.reason ?? 'manual'
  const emptyResult: CloudSyncResult = {
    synced: false,
    uploadedTasks: 0,
    downloadedTasks: 0,
    uploadedImages: 0,
    downloadedImages: 0,
    settingsUpdated: false,
  }

  if (syncInFlight || useSettingsDataTransfer.getState().mode) return emptyResult

  const state = useStore.getState()
  const config = options.configOverride ?? state.syncConfig
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const syncTasks = config.syncTasks
  const syncSettings = !presetConfigOnly && config.syncSettings

  const configError = validateSyncConnectionConfig(config)
  if (configError) {
    if (reason === 'manual') state.showToast(configError, 'error')
    return emptyResult
  }
  if (!hasSyncContentSelected(config, presetConfigOnly)) {
    if (reason === 'manual') state.showToast('请至少选择一项同步内容', 'error')
    return emptyResult
  }
  if (hasActiveDataOperations(state.tasks, state.agentConversations) || state.batchProgress) {
    if (reason === 'manual') {
      state.showToast('有任务正在进行，完成或停止后再同步', 'error')
    } else {
      state.showToast('有任务正在进行，已跳过启动自动同步', 'info')
    }
    return emptyResult
  }

  return runWithCrossTabSyncLock(async () => {
    syncInFlight = true
    useSyncStatus.setState({ syncing: true })
    useSettingsDataTransfer.setState({ mode: 'sync' })
    const signal = startDataProgress('sync', true)

    try {
      return await trackDataTransfer(async () => {
        // 网页版尝试向浏览器申请持久化存储，降低磁盘紧张时自动回收 IndexedDB 的概率
        if (!isTauri && typeof navigator !== 'undefined') {
          void navigator.storage?.persist?.().catch(() => undefined)
        }
        const storage = options.storageOverride ?? createSyncStorage(config)
        const concurrency = normalizeSyncConcurrency(config.concurrency)
        const scopeKey = getSyncScopeKey(config)
        await flushPendingSyncStateWrites()
        let localSync = resetScopeIfChanged(await loadLocalSyncState({ strict: true }), scopeKey)
        let currentHlc = localSync.lastHlc

        const bumpHlc = () => {
          currentHlc = nextHlc(currentHlc, localSync.deviceId)
          return currentHlc
        }
        const advanceHlc = (remoteHlc: string | null) => {
          if (remoteHlc) currentHlc = receiveHlc(currentHlc, remoteHlc, localSync.deviceId)
        }

        // 1. 检查云端 meta.json 与操作锁，感知清空重置或图片清理，并写入本次同步锁
        updateDataProgress('连接同步服务器')
        const hasLocalHistory = localSync.lastSyncAt !== null
          || localSync.appliedTaskFiles.length > 0
          || localSync.appliedSettingsFiles.length > 0
          || localSync.knownRemoteBlobs.length > 0
        const remoteMeta = await readRemoteMeta(storage, signal)
        assertNotLockedByOther(remoteMeta, localSync.deviceId)

        let activeVaultId: string | null = null
        let activeBlobsGcAt: number | null = localSync.remoteBlobsGcAt
        let needFullBlobVerify = false
        let lockedMeta: SyncMetaFile

        const isExpiredClearLock = remoteMeta?.lock?.action === 'clear'
        if (remoteMeta && !isExpiredClearLock) {
          const remoteVaultId = typeof remoteMeta.vaultId === 'string' && remoteMeta.vaultId ? remoteMeta.vaultId : null
          const remoteBlobsGcAt = typeof remoteMeta.blobsGcAt === 'number' && Number.isFinite(remoteMeta.blobsGcAt) ? remoteMeta.blobsGcAt : null
          const vaultReset = (localSync.remoteVaultId !== null && localSync.remoteVaultId !== remoteVaultId)
            || (localSync.remoteVaultId === null && remoteVaultId !== null && hasLocalHistory)
          if (vaultReset) {
            localSync = resetSyncStateForScope(localSync, scopeKey)
            needFullBlobVerify = true
          } else if (syncTasks && remoteBlobsGcAt !== null && remoteBlobsGcAt !== localSync.remoteBlobsGcAt) {
            // 其他设备清理过云端原图，清空本机已知图片缓存并对存活引用重新校验补传
            localSync = { ...localSync, knownRemoteBlobs: [] }
            needFullBlobVerify = true
          }
          activeVaultId = remoteVaultId
          // 仅在本次包含任务域同步时更新本机记录的云端图片清理纪元，避免只同步配置时跳过图片复核
          activeBlobsGcAt = syncTasks ? remoteBlobsGcAt : localSync.remoteBlobsGcAt
          lockedMeta = {
            ...remoteMeta,
            lock: { action: 'sync' as SyncLockAction, deviceId: localSync.deviceId, lockedAt: Date.now() },
          }
        } else {
          if (hasLocalHistory) {
            localSync = resetSyncStateForScope(localSync, scopeKey)
          }
          needFullBlobVerify = true
          activeVaultId = generateSyncId()
          activeBlobsGcAt = null
          lockedMeta = {
            formatVersion: SYNC_FORMAT_VERSION,
            createdAt: Date.now(),
            vaultId: activeVaultId,
            lock: { action: 'sync', deviceId: localSync.deviceId, lockedAt: Date.now() },
          }
        }

        await putRemoteMeta(storage, lockedMeta, signal)
        let metaBlobsGcAtForUnlock: number | null = typeof lockedMeta.blobsGcAt === 'number' ? lockedMeta.blobsGcAt : null

        try {
          // 2. 拉取远端未消费的快照和增量
          updateDataProgress('检查云端更新')
          const [taskPull, settingsPull] = await runParallelAbortOnError(signal, [
            (s) => syncTasks
              ? pullRemoteDomain(storage, 'tasks', new Set(localSync.appliedTaskFiles), new Set(localSync.coveredTaskDeltas), s, activeVaultId)
              : Promise.resolve(null),
            (s) => syncSettings
              ? pullRemoteDomain(storage, 'settings', new Set(localSync.appliedSettingsFiles), new Set(localSync.coveredSettingsDeltas), s, activeVaultId)
              : Promise.resolve(null),
          ] as const)
          throwIfAborted(signal)

          // 3. 读取本地当前数据并计算增量合并（先以本机时钟标记本机离线变更，合并后再吸收远端 HLC）
          updateDataProgress('对比本地与云端变更')
          if (syncTasks) await flushAgentConversations()
          const latestStore = useStore.getState()
          const knownRemoteBlobs = new Set(localSync.knownRemoteBlobs)
          const remoteImagesMap: Record<string, SyncImageMeta> = {
            ...localSync.remoteImages,
            ...(taskPull?.changes.images ?? {}),
          }

          let nextBaseline = { ...localSync.baseline }
          let nextAppliedTaskFiles = taskPull?.appliedFiles ?? localSync.appliedTaskFiles
          let nextCoveredTaskDeltas = taskPull?.coveredDeltas ?? localSync.coveredTaskDeltas
          let nextAppliedSettingsFiles = settingsPull?.appliedFiles ?? localSync.appliedSettingsFiles
          let nextCoveredSettingsDeltas = settingsPull?.coveredDeltas ?? localSync.coveredSettingsDeltas

          let mergedTasksList: TaskRecord[] | null = null
          let deletedTaskIds: string[] = []
          let preDownloadTasksById = new Map<string, TaskRecord>()
          let deletedConversationIds = new Set<string>()
          let preDownloadConversationsById = new Map<string, AgentConversation>()
          let updatedTasksToPut: TaskRecord[] = []
          let remoteUpdatedTaskIds = new Set<string>()
          let remoteUpdatedConversationIds = new Set<string>()
          let mergedFavoriteCollections: FavoriteCollection[] | null = null
          let mergedDefaultFavoriteId: string | null = latestStore.defaultFavoriteCollectionId
          let mergedAgentConversations: AgentConversation[] | null = null
          let outboundTaskDelta: SyncDeltaFile | null = null
          let uploadedImagesCount = 0
          let downloadedImagesCount = 0
          let uploadedTasksCount = 0
          let downloadedTasksCount = 0
          let hasTaskEntityChanges = false
          let imageSourceUrlsPatch: Record<string, string> = {}
          let importedImageIds: string[] = []
          let activeRemoteImagesForState: Record<string, SyncImageMeta> | null = null
          let cloudBlobsToDelete: string[] = []

          if (syncTasks && taskPull) {
            const storedTasks = (await getAllTasks())
              .filter((task) => task.status !== 'running')
              .map(getPersistableTask)
            const storedConversations = getPersistableAgentConversations(
              normalizeAgentConversations(await getAllAgentConversations()).filter((conv) => !isEmptyAgentConversation(conv)),
            )
            const localTaskMap = Object.fromEntries(storedTasks.map((t) => [t.id, t]))
            preDownloadTasksById = new Map(storedTasks.map((t) => [t.id, t]))
            const localFavMap = Object.fromEntries(latestStore.favoriteCollections.map((c) => [c.id, c]))
            const localConvMap = Object.fromEntries(storedConversations.map((c) => [c.id, c]))
            preDownloadConversationsById = new Map(storedConversations.map((c) => [c.id, c]))

            // 仅对显式删除标记生成墓碑，绝不从本地缺少记录反推删除
            const localTaskDiff = diffEntityMap(localTaskMap, localSync.baseline.tasks, bumpHlc, localSync.pendingDeletes.tasks)
            const localFavDiff = diffEntityMap(localFavMap, localSync.baseline.favoriteCollections, bumpHlc, localSync.pendingDeletes.favoriteCollections)
            const localFavMetaDiff = diffSingleton(
              { defaultFavoriteCollectionId: latestStore.defaultFavoriteCollectionId },
              localSync.baseline.favoriteMeta,
              bumpHlc,
            )
            const localConvDiff = diffEntityMap(localConvMap, localSync.baseline.agentConversations, bumpHlc, localSync.pendingDeletes.agentConversations)

            const taskRes = resolveEntityMap(localTaskMap, localSync.baseline.tasks, localTaskDiff, taskPull.changes.tasks, { preferRemoteOnFirstSyncConflict: true })
            const favRes = resolveEntityMap(localFavMap, localSync.baseline.favoriteCollections, localFavDiff, taskPull.changes.favoriteCollections, { preferRemoteOnFirstSyncConflict: true })
            const favMetaRes = resolveSingleton(
              { defaultFavoriteCollectionId: latestStore.defaultFavoriteCollectionId },
              localSync.baseline.favoriteMeta,
              localFavMetaDiff,
              taskPull.changes.favoriteMeta,
            )
            const convRes = resolveEntityMap(localConvMap, localSync.baseline.agentConversations, localConvDiff, taskPull.changes.agentConversations, { preferRemoteOnFirstSyncConflict: true })

            nextBaseline = {
              ...nextBaseline,
              tasks: taskRes.baseline,
              favoriteCollections: favRes.baseline,
              favoriteMeta: favMetaRes.baseline,
              agentConversations: convRes.baseline,
            }

            const sanitizedTasksMap: Record<string, TaskRecord> = {}
            for (const [id, task] of Object.entries(taskRes.items)) {
              sanitizedTasksMap[id] = sanitizeIncomingTask(task)
            }
            mergedTasksList = Object.values(sanitizedTasksMap).sort((a, b) => b.createdAt - a.createdAt)
            deletedTaskIds = Object.keys(localTaskMap).filter((id) => !(id in sanitizedTasksMap))
            deletedConversationIds = new Set(Object.keys(localConvMap).filter((id) => !(id in convRes.items)))
            remoteUpdatedTaskIds = taskRes.remoteUpdatedIds
            remoteUpdatedConversationIds = convRes.remoteUpdatedIds
            updatedTasksToPut = Array.from(taskRes.remoteUpdatedIds)
              .map((id) => sanitizedTasksMap[id])
              .filter((task): task is TaskRecord => Boolean(task))
            downloadedTasksCount = taskRes.remoteUpdatedIds.size
            uploadedTasksCount = Object.values(taskRes.outbound).filter((rec) => !rec.deleted).length
            hasTaskEntityChanges = taskRes.changed || favRes.changed || favMetaRes.changed || convRes.changed

            mergedFavoriteCollections = Object.values(favRes.items).sort((a, b) => a.createdAt - b.createdAt)
            mergedDefaultFavoriteId = favMetaRes.value.defaultFavoriteCollectionId
            mergedAgentConversations = normalizeAgentConversations(Object.values(convRes.items))
              .filter((conv) => !isEmptyAgentConversation(conv))
              .sort((a, b) => b.updatedAt - a.updatedAt)

            // 4. 计算需要上传、下载和本次删除释放的云端原图集合
            const outboundReferencedImageIds = collectReferencedImageIds(
              Object.values(taskRes.outbound).map((r) => r.value).filter((v): v is TaskRecord => Boolean(v)),
              Object.values(convRes.outbound).map((r) => r.value).filter((v): v is AgentConversation => Boolean(v)),
            )
            const allMergedReferencedIds = collectReferencedImageIds(mergedTasksList, mergedAgentConversations)
            const allReferencedList = Array.from(new Set([...outboundReferencedImageIds, ...allMergedReferencedIds]))
            const localImageIds = isTauri
              ? await getExistingImageIds(allReferencedList)
              : new Set(await getAllImageIds())

            for (const id of allMergedReferencedIds) {
              const remoteSourceUrl = remoteImagesMap[id]?.sourceUrl
              if (isHttpUrl(remoteSourceUrl) && !latestStore.imageSourceUrls[id]) {
                imageSourceUrlsPatch[id] = remoteSourceUrl
              }
            }

            const imagesToUploadMeta: Record<string, SyncImageMeta> = {}
            const uploadSourceIds = needFullBlobVerify ? allMergedReferencedIds : outboundReferencedImageIds
            const uploadCandidates = Array.from(uploadSourceIds).filter((id) => localImageIds.has(id))
            const missingOutboundImageIds = Array.from(outboundReferencedImageIds).filter(
              (id) => !localImageIds.has(id) && !remoteImagesMap[id],
            )
            if (missingOutboundImageIds.length) {
              throw new Error(`本机缺少待上传任务引用的图片文件（${missingOutboundImageIds[0].slice(0, 12)}），同步已中止。`)
            }
            let uploadedDone = 0

            if (uploadCandidates.length) {
              updateDataProgress('上传图片', 0, uploadCandidates.length, 'image')
              await runWithConcurrency(uploadCandidates, concurrency, signal, async (imageId, workerSignal) => {
                const binary = await readLocalImageBinary(imageId)
                if (!binary) {
                  if (!remoteImagesMap[imageId]) {
                    throw new Error(`本机缺少待上传任务引用的图片文件（${imageId.slice(0, 12)}），同步已中止。`)
                  }
                  return
                }
                const blobHash = await sha256HexAsync(binary.bytes)
                const effectiveSourceUrl = latestStore.imageSourceUrls[imageId]
                  || imageSourceUrlsPatch[imageId]
                  || remoteImagesMap[imageId]?.sourceUrl
                const meta: SyncImageMeta = {
                  id: imageId,
                  blobHash,
                  mime: binary.mime,
                  width: binary.width,
                  height: binary.height,
                  source: binary.source,
                  createdAt: binary.createdAt,
                  ...(isHttpUrl(effectiveSourceUrl) ? { sourceUrl: effectiveSourceUrl } : {}),
                }
                const wasOutbound = outboundReferencedImageIds.has(imageId)
                if (wasOutbound || !remoteImagesMap[imageId]) {
                  imagesToUploadMeta[imageId] = meta
                }
                remoteImagesMap[imageId] = meta

                if (!knownRemoteBlobs.has(blobHash)) {
                  const remoteKey = blobHashToRemoteKey(blobHash)
                  const exists = await storage.head(remoteKey, workerSignal)
                  if (!exists) {
                    await storage.put(remoteKey, binary.bytes, binary.mime || 'application/octet-stream', workerSignal)
                    uploadedImagesCount++
                  }
                  knownRemoteBlobs.add(blobHash)
                }
                updateDataProgress('上传图片', ++uploadedDone, uploadCandidates.length, 'image')
              })
            }

            const missingImageMetas = Array.from(allMergedReferencedIds)
              .filter((id) => !localImageIds.has(id))
              .map((id) => remoteImagesMap[id])
              .filter((meta): meta is SyncImageMeta => Boolean(meta?.blobHash))

            if (missingImageMetas.length) {
              let downloadDone = 0
              updateDataProgress('下载图片', 0, missingImageMetas.length, 'image')
              await runWithConcurrency(missingImageMetas, concurrency, signal, async (meta, workerSignal) => {
                const remoteKey = blobHashToRemoteKey(meta.blobHash)
                const bytes = await storage.get(remoteKey, workerSignal)
                if (!bytes) throw new Error(`云端缺少图片文件（${meta.blobHash.slice(0, 12)}），同步已中止。`)
                const actualHash = await sha256HexAsync(bytes)
                if (actualHash !== meta.blobHash) {
                  throw new Error(`云端图片文件校验失败（${meta.blobHash.slice(0, 12)}），文件可能已损坏。`)
                }
                const dataUrl = payloadToDataUrl(meta.mime, bytes)
                await putImage({
                  id: meta.id,
                  dataUrl,
                  createdAt: meta.createdAt,
                  source: meta.source,
                  width: meta.width,
                  height: meta.height,
                })
                cacheImage(meta.id, dataUrl)
                if (isHttpUrl(meta.sourceUrl)) {
                  imageSourceUrlsPatch[meta.id] = meta.sourceUrl
                }
                knownRemoteBlobs.add(meta.blobHash)
                importedImageIds.push(meta.id)
                downloadedImagesCount++
                updateDataProgress('下载图片', ++downloadDone, missingImageMetas.length, 'image')
              })
            }

            const hasOutboundTasks = hasAnyEntityRecord(taskRes.outbound)
              || hasAnyEntityRecord(favRes.outbound)
              || Boolean(favMetaRes.outbound)
              || hasAnyEntityRecord(convRes.outbound)
              || Object.keys(imagesToUploadMeta).length > 0

            if (hasOutboundTasks) {
              const deltaHlc = bumpHlc()
              outboundTaskDelta = {
                formatVersion: SYNC_FORMAT_VERSION,
                kind: 'delta',
                deviceId: localSync.deviceId,
                ...(activeVaultId ? { vaultId: activeVaultId } : {}),
                hlc: deltaHlc,
                createdAt: Date.now(),
                changes: {
                  tasks: taskRes.outbound,
                  favoriteCollections: favRes.outbound,
                  ...(favMetaRes.outbound ? { favoriteMeta: favMetaRes.outbound } : {}),
                  agentConversations: convRes.outbound,
                  images: imagesToUploadMeta,
                },
              }
            }

            // 本机本次确实发出了任务或会话删除、且未丢失已有基线记录时，顺手计算已无存活引用的云端原图以便自动清理
            const hasOutboundRecordDeletion = Object.values(taskRes.outbound).some((r) => r.deleted)
              || Object.values(convRes.outbound).some((r) => r.deleted)
            if (hasOutboundRecordDeletion) {
              const allLiveBaselinePresent = Object.entries(nextBaseline.tasks).every(([id, entry]) => entry.deleted || id in sanitizedTasksMap)
                && Object.entries(nextBaseline.agentConversations).every(([id, entry]) => entry.deleted || id in convRes.items)
              if (allLiveBaselinePresent) {
                const survivingBlobHashes = new Set<string>()
                for (const id of allMergedReferencedIds) {
                  const hash = remoteImagesMap[id]?.blobHash?.toLowerCase()
                  if (hash) survivingBlobHashes.add(hash)
                }
                const unreferencedHashes = new Set<string>()
                for (const meta of Object.values(localSync.remoteImages)) {
                  const hash = meta?.blobHash?.toLowerCase()
                  if (hash && BLOB_HASH_RE.test(hash) && !survivingBlobHashes.has(hash)) {
                    unreferencedHashes.add(hash)
                  }
                }
                cloudBlobsToDelete = Array.from(unreferencedHashes)
              }
            }

            const activeRemoteImages: Record<string, SyncImageMeta> = {}
            for (const id of allMergedReferencedIds) {
              if (remoteImagesMap[id]) activeRemoteImages[id] = remoteImagesMap[id]
            }
            activeRemoteImagesForState = activeRemoteImages
          }

          // 5. 配置域增量合并
          let mergedSettingsToApply: AppSettings | null = null
          let settingsUpdated = false
          let outboundSettingsDelta: SyncDeltaFile | null = null

          if (syncSettings && settingsPull) {
            const currentSettings = normalizeSettings(latestStore.settings)
            const presetConfig = getPresetConfig()
            const presetProfileIds = getPresetProfileIds()
            const deletionPrevented = isPresetConfigDeletionPrevented()
            const rawRemoteProfiles = sanitizeRemoteProfilesMap(settingsPull.changes.profiles)
            const remoteProfiles: Record<string, SyncEntityRecord<ApiProfile>> = {}
            for (const [id, rec] of Object.entries(rawRemoteProfiles)) {
              if (deletionPrevented && rec.deleted && presetProfileIds.has(id)) continue
              remoteProfiles[id] = rec
            }
            const rawRemoteProviders = settingsPull.changes.customProviders ?? {}
            const remoteProviders: Record<string, SyncEntityRecord<CustomProviderDefinition>> = {}
            for (const [id, rec] of Object.entries(rawRemoteProviders)) {
              if (rec.deleted && isPresetProviderDeletionPrevented(id, currentSettings.profiles)) continue
              remoteProviders[id] = rec
            }

            const hasRemoteProfiles = Object.values(remoteProfiles).some((rec) => !rec.deleted && rec.value)
            const isFirstSettingsSync = Object.keys(localSync.baseline.profiles).length === 0
            // 首次同步且云端已有配置时忽略本机默认空占位配置，直接以云端为准
            const skipDefaultEmptyLocalProfile = isFirstSettingsSync
              && hasRemoteProfiles
              && hasOnlyDefaultProfiles(currentSettings)
              && !currentSettings.profiles[0]?.isDefault
              && currentSettings.customProviders.length === 0

            const localProfiles = skipDefaultEmptyLocalProfile
              ? {}
              : Object.fromEntries(currentSettings.profiles.map((p) => [p.id, stripRuntimeProfileFields(p)]))
            const localProviders = Object.fromEntries(currentSettings.customProviders.map((p) => [p.id, p]))
            const localPrefs = extractSyncSettingsPreferences(currentSettings)

            const localProfileDiff = diffEntityMap(localProfiles, localSync.baseline.profiles, bumpHlc, localSync.pendingDeletes.profiles)
            const localProviderDiff = diffEntityMap(localProviders, localSync.baseline.customProviders, bumpHlc, localSync.pendingDeletes.customProviders)
            const localPrefsDiff = diffSingleton(localPrefs, localSync.baseline.settingsPrefs, bumpHlc)

            const profileRes = resolveEntityMap(localProfiles, localSync.baseline.profiles, localProfileDiff, remoteProfiles, { preferRemoteOnFirstSyncConflict: true })
            const providerRes = resolveEntityMap(localProviders, localSync.baseline.customProviders, localProviderDiff, remoteProviders, { preferRemoteOnFirstSyncConflict: true })
            const prefsRes = resolveSingleton(localPrefs, localSync.baseline.settingsPrefs, localPrefsDiff, settingsPull.changes.settingsPrefs)

            const nextProviders = Object.values(providerRes.items)
            const validProviderIds = new Set([...BUILT_IN_PROVIDER_IDS, ...nextProviders.map((p) => p.id)])
            const sanitizedProfilesMap: Record<string, ApiProfile> = {}
            for (const [id, profile] of Object.entries(profileRes.items)) {
              sanitizedProfilesMap[id] = validProviderIds.has(profile.provider)
                ? profile
                : { ...profile, provider: 'openai' }
            }
            validateIncomingSettingsSafety(Object.values(sanitizedProfilesMap), nextProviders)

            // 首次打开升级后的预置部署并同步时，同目标预置保留云端密钥与所选模型，同时保留本端最新预置参数
            let presetRefreshed = false
            if (isFirstSettingsSync && presetConfig?.profiles.length) {
              for (const preset of presetConfig.profiles) {
                const incoming = sanitizedProfilesMap[preset.id]
                if (!incoming || !isSamePresetTarget(preset, incoming)) continue
                const refreshed = {
                  ...stripRuntimeProfileFields(preset),
                  apiKey: incoming.apiKey,
                  selectedModel: incoming.selectedModel ?? preset.selectedModel,
                }
                if (hashEntity(refreshed) !== hashEntity(incoming)) {
                  sanitizedProfilesMap[preset.id] = refreshed
                  presetRefreshed = true
                }
              }
            }
            const nextProfiles = applyProfileOrder(Object.values(sanitizedProfilesMap), prefsRes.value.profileOrder)

            nextBaseline = {
              ...nextBaseline,
              profiles: profileRes.baseline,
              customProviders: providerRes.baseline,
              settingsPrefs: prefsRes.baseline,
            }

            if (profileRes.changed || providerRes.changed || prefsRes.changed || presetRefreshed) {
              settingsUpdated = true
              mergedSettingsToApply = normalizeSettings({
                ...currentSettings,
                ...prefsRes.value,
                customProviders: nextProviders,
                profiles: nextProfiles.length ? nextProfiles : currentSettings.profiles,
                saveLocationMode: currentSettings.saveLocationMode,
                writeLogFile: currentSettings.writeLogFile,
              })
            }

            if (hasAnyEntityRecord(profileRes.outbound) || hasAnyEntityRecord(providerRes.outbound) || prefsRes.outbound) {
              const deltaHlc = bumpHlc()
              outboundSettingsDelta = {
                formatVersion: SYNC_FORMAT_VERSION,
                kind: 'delta',
                deviceId: localSync.deviceId,
                ...(activeVaultId ? { vaultId: activeVaultId } : {}),
                hlc: deltaHlc,
                createdAt: Date.now(),
                changes: {
                  tasks: {},
                  favoriteCollections: {},
                  agentConversations: {},
                  images: {},
                  profiles: profileRes.outbound,
                  customProviders: providerRes.outbound,
                  ...(prefsRes.outbound ? { settingsPrefs: prefsRes.outbound } : {}),
                },
              }
            }
          }

          // 6. 吸收远端时钟并上传本次增量（出错或取消时回滚本次刚上传的增量）
          advanceHlc(taskPull?.latestHlc ?? null)
          advanceHlc(settingsPull?.latestHlc ?? null)
          if (outboundTaskDelta) outboundTaskDelta.hlc = bumpHlc()
          if (outboundSettingsDelta) outboundSettingsDelta.hlc = bumpHlc()

          let pushedTaskDeltaPath: string | null = null
          let pushedSettingsDeltaPath: string | null = null
          if (outboundTaskDelta || outboundSettingsDelta) {
            updateDataProgress('上传变更记录')
            try {
              if (outboundTaskDelta) {
                pushedTaskDeltaPath = `tasks/deltas/${outboundTaskDelta.hlc}.json.gz`
                await storage.put(pushedTaskDeltaPath, gzipJson(outboundTaskDelta), 'application/gzip', signal)
              }
              if (outboundSettingsDelta) {
                pushedSettingsDeltaPath = `settings/deltas/${outboundSettingsDelta.hlc}.json.gz`
                await storage.put(pushedSettingsDeltaPath, gzipJson(outboundSettingsDelta), 'application/gzip', signal)
              }
              throwIfAborted(signal)
              if (pushedTaskDeltaPath) nextAppliedTaskFiles = Array.from(new Set([...nextAppliedTaskFiles, pushedTaskDeltaPath]))
              if (pushedSettingsDeltaPath) nextAppliedSettingsFiles = Array.from(new Set([...nextAppliedSettingsFiles, pushedSettingsDeltaPath]))
            } catch (publishErr) {
              if (pushedTaskDeltaPath) await storage.delete(pushedTaskDeltaPath).catch(() => undefined)
              if (pushedSettingsDeltaPath) await storage.delete(pushedSettingsDeltaPath).catch(() => undefined)
              throw publishErr
            }
          }

          // 7. 不可取消阶段：原子应用到本地数据库与界面状态
          setDataProgressCancelable(false)
          throwIfAborted(signal)
          updateDataProgress('应用到本地数据')

          if (syncTasks && mergedTasksList && mergedFavoriteCollections && mergedAgentConversations) {
            await applyTaskDomainState({
              tasks: mergedTasksList,
              tasksToPut: updatedTasksToPut,
              deletedTaskIds,
              favoriteCollections: mergedFavoriteCollections,
              defaultFavoriteCollectionId: mergedDefaultFavoriteId,
              agentConversations: mergedAgentConversations,
              deletedConversationIds: Array.from(deletedConversationIds),
              hiddenTaskIdsToAdd: remoteUpdatedTaskIds,
              hiddenConversationIdsToAdd: remoteUpdatedConversationIds,
              imageSourceUrlsPatch,
              importedImageIds,
            })

            // 仅清理本次远端删除任务/会话释放、且本地不再被引用的图片
            if (deletedTaskIds.length || deletedConversationIds.size) {
              const releasedTasks = deletedTaskIds
                .map((id) => preDownloadTasksById.get(id))
                .filter((t): t is TaskRecord => Boolean(t))
              const releasedConvs = Array.from(deletedConversationIds)
                .map((id) => preDownloadConversationsById.get(id))
                .filter((c): c is AgentConversation => Boolean(c))
              const releasedImageIds = Array.from(collectReferencedImageIds(releasedTasks, releasedConvs))
              if (releasedImageIds.length) await deleteUnreferencedImageIds(releasedImageIds)
            }
          }

          if (syncSettings && mergedSettingsToApply) {
            syncPresetVisibility(
              Object.entries(nextBaseline.profiles).map(([id, entry]) => [id, Boolean(entry.deleted)]),
              Object.entries(nextBaseline.customProviders).map(([id, entry]) => [id, Boolean(entry.deleted)]),
            )
            useStore.getState().setSettings(mergedSettingsToApply)
            const settled = normalizeSettings(useStore.getState().settings)
            const calibratedProfiles = { ...nextBaseline.profiles }
            for (const profile of settled.profiles) {
              const existing = calibratedProfiles[profile.id]
              if (existing) {
                calibratedProfiles[profile.id] = { hlc: existing.hlc, hash: hashEntity(stripRuntimeProfileFields(profile)) }
              }
            }
            const calibratedProviders = { ...nextBaseline.customProviders }
            for (const provider of settled.customProviders) {
              const existing = calibratedProviders[provider.id]
              if (existing) {
                calibratedProviders[provider.id] = { hlc: existing.hlc, hash: hashEntity(provider) }
              }
            }
            nextBaseline = {
              ...nextBaseline,
              profiles: calibratedProfiles,
              customProviders: calibratedProviders,
              settingsPrefs: nextBaseline.settingsPrefs
                ? { ...nextBaseline.settingsPrefs, hash: hashEntity(extractSyncSettingsPreferences(settled)) }
                : undefined,
            }
          }

          const summaryParts: string[] = []
          if (uploadedTasksCount) summaryParts.push(`上传 ${uploadedTasksCount} 个任务`)
          if (downloadedTasksCount) summaryParts.push(`拉取 ${downloadedTasksCount} 个任务`)
          if (uploadedImagesCount) summaryParts.push(`上传 ${uploadedImagesCount} 张图片`)
          if (downloadedImagesCount) summaryParts.push(`下载 ${downloadedImagesCount} 张图片`)
          if (settingsUpdated) summaryParts.push('已更新配置')
          const hasAnySyncedChange = Boolean(outboundTaskDelta || outboundSettingsDelta || hasTaskEntityChanges || settingsUpdated)
          const summary = summaryParts.length ? summaryParts.join('，') : (hasAnySyncedChange ? '已同步变更' : '已是最新')

          const nextPendingDeletes: PendingSyncDeletes = {
            tasks: syncTasks ? {} : localSync.pendingDeletes.tasks,
            favoriteCollections: syncTasks ? {} : localSync.pendingDeletes.favoriteCollections,
            agentConversations: syncTasks ? {} : localSync.pendingDeletes.agentConversations,
            profiles: syncSettings ? {} : localSync.pendingDeletes.profiles,
            customProviders: syncSettings ? {} : localSync.pendingDeletes.customProviders,
          }
          nextBaseline = pruneSyncBaseline(nextBaseline)

          const persistSyncState = async () => {
            const nextState: LocalSyncState = {
              deviceId: localSync.deviceId,
              lastHlc: currentHlc,
              scopeKey,
              remoteVaultId: activeVaultId,
              remoteBlobsGcAt: activeBlobsGcAt,
              appliedTaskFiles: nextAppliedTaskFiles,
              coveredTaskDeltas: nextCoveredTaskDeltas,
              appliedSettingsFiles: nextAppliedSettingsFiles,
              coveredSettingsDeltas: nextCoveredSettingsDeltas,
              knownRemoteBlobs: Array.from(knownRemoteBlobs),
              remoteImages: activeRemoteImagesForState ?? remoteImagesMap,
              baseline: nextBaseline,
              pendingDeletes: nextPendingDeletes,
              lastSyncAt: Date.now(),
              lastSyncSummary: summary,
            }
            await saveLocalSyncState(nextState)
          }

          await persistSyncState()

          // 8. 后置维护（可取消，不影响已完成的同步）：自动清理本次删除释放的云端原图 + 定期压实快照
          const taskDeltasToCompact = syncTasks && taskPull
            ? (pushedTaskDeltaPath ? [...taskPull.activeDeltaPaths, pushedTaskDeltaPath] : taskPull.activeDeltaPaths)
            : []
          const settingsDeltasToCompact = syncSettings && settingsPull
            ? (pushedSettingsDeltaPath ? [...settingsPull.activeDeltaPaths, pushedSettingsDeltaPath] : settingsPull.activeDeltaPaths)
            : []
          const needsCompaction = taskDeltasToCompact.length >= COMPACTION_DELTA_THRESHOLD
            || settingsDeltasToCompact.length >= COMPACTION_DELTA_THRESHOLD

          if (cloudBlobsToDelete.length || needsCompaction) {
            setDataProgressCancelable(true)
          }

          // 自动清理本次删除记录释放的云端无引用原图，并在解锁写回 meta.json 时顺带更新 blobsGcAt
          if (cloudBlobsToDelete.length && !signal.aborted) {
            updateDataProgress('清理云端无引用图片', 0, cloudBlobsToDelete.length, 'image')
            let cleanedDone = 0
            let attemptedAnyCloudBlob = false
            try {
              await runWithConcurrency(cloudBlobsToDelete, concurrency, signal, async (hash, workerSignal) => {
                knownRemoteBlobs.delete(hash)
                attemptedAnyCloudBlob = true
                await storage.delete(blobHashToRemoteKey(hash), workerSignal)
                updateDataProgress('清理云端无引用图片', ++cleanedDone, cloudBlobsToDelete.length, 'image')
              })
            } catch (cleanErr) {
              if (!signal.aborted) console.warn('同步后清理云端无引用图片失败', cleanErr)
            }
            if (attemptedAnyCloudBlob) {
              const prevGcAt = metaBlobsGcAtForUnlock ?? 0
              const nextGcAt = Math.max(Date.now(), prevGcAt + 1)
              metaBlobsGcAtForUnlock = nextGcAt
              activeBlobsGcAt = nextGcAt
              await persistSyncState()
            }
          }

          if (needsCompaction && !signal.aborted) {
            updateDataProgress('整理云端记录')
          }

          if (taskDeltasToCompact.length >= COMPACTION_DELTA_THRESHOLD && !signal.aborted) {
            try {
              const fullPull = await pullRemoteDomain(storage, 'tasks', new Set(), new Set(), signal, activeVaultId)
              const snapHlc = bumpHlc()
              const snapshotPath = `tasks/snapshots/${snapHlc}.json.gz`
              const snapshot: SyncSnapshotFile = {
                formatVersion: SYNC_FORMAT_VERSION,
                kind: 'snapshot',
                deviceId: localSync.deviceId,
                ...(activeVaultId ? { vaultId: activeVaultId } : {}),
                hlc: snapHlc,
                createdAt: Date.now(),
                coveredDeltas: fullPull.activeDeltaPaths,
                state: pruneChangeSetTombstones(fullPull.changes),
              }
              await storage.put(snapshotPath, gzipJson(snapshot), 'application/gzip', signal)
              nextAppliedTaskFiles = Array.from(new Set([...nextAppliedTaskFiles, snapshotPath]))
              nextCoveredTaskDeltas = Array.from(new Set([...nextCoveredTaskDeltas, ...fullPull.activeDeltaPaths]))
              const toDelete = Array.from(new Set([
                ...fullPull.obsoletePaths,
                ...(fullPull.activeSnapshotPath ? [fullPull.activeSnapshotPath] : []),
                ...fullPull.activeDeltaPaths,
              ]))
              const deletedSet = new Set<string>()
              await runWithConcurrency(toDelete, concurrency, signal, async (oldPath, workerSignal) => {
                try {
                  await storage.delete(oldPath, workerSignal)
                  deletedSet.add(oldPath)
                } catch {
                  // 删除失败时保留 covered 标记，避免下次重复下载与死循环压实
                }
              })
              nextAppliedTaskFiles = nextAppliedTaskFiles.filter((p) => !deletedSet.has(p))
              nextCoveredTaskDeltas = nextCoveredTaskDeltas.filter((p) => !deletedSet.has(p))
              await persistSyncState()
            } catch (err) {
              if (!signal.aborted) console.warn('压缩任务同步快照失败', err)
            }
          }

          if (settingsDeltasToCompact.length >= COMPACTION_DELTA_THRESHOLD && !signal.aborted) {
            try {
              const fullPull = await pullRemoteDomain(storage, 'settings', new Set(), new Set(), signal, activeVaultId)
              const snapHlc = bumpHlc()
              const snapshotPath = `settings/snapshots/${snapHlc}.json.gz`
              const snapshot: SyncSnapshotFile = {
                formatVersion: SYNC_FORMAT_VERSION,
                kind: 'snapshot',
                deviceId: localSync.deviceId,
                ...(activeVaultId ? { vaultId: activeVaultId } : {}),
                hlc: snapHlc,
                createdAt: Date.now(),
                coveredDeltas: fullPull.activeDeltaPaths,
                state: pruneChangeSetTombstones(fullPull.changes),
              }
              await storage.put(snapshotPath, gzipJson(snapshot), 'application/gzip', signal)
              nextAppliedSettingsFiles = Array.from(new Set([...nextAppliedSettingsFiles, snapshotPath]))
              nextCoveredSettingsDeltas = Array.from(new Set([...nextCoveredSettingsDeltas, ...fullPull.activeDeltaPaths]))
              const toDelete = Array.from(new Set([
                ...fullPull.obsoletePaths,
                ...(fullPull.activeSnapshotPath ? [fullPull.activeSnapshotPath] : []),
                ...fullPull.activeDeltaPaths,
              ]))
              const deletedSet = new Set<string>()
              await runWithConcurrency(toDelete, concurrency, signal, async (oldPath, workerSignal) => {
                try {
                  await storage.delete(oldPath, workerSignal)
                  deletedSet.add(oldPath)
                } catch {
                  // 删除失败时保留 covered 标记，避免下次重复下载与死循环压实
                }
              })
              nextAppliedSettingsFiles = nextAppliedSettingsFiles.filter((p) => !deletedSet.has(p))
              nextCoveredSettingsDeltas = nextCoveredSettingsDeltas.filter((p) => !deletedSet.has(p))
              await persistSyncState()
            } catch (err) {
              if (!signal.aborted) console.warn('压缩配置同步快照失败', err)
            }
          }

          useStore.getState().showToast(summary === '已是最新' ? '同步完成，当前已是最新' : `同步完成：${summary}`, 'success')

          return {
            synced: true,
            uploadedTasks: uploadedTasksCount,
            downloadedTasks: downloadedTasksCount,
            uploadedImages: uploadedImagesCount,
            downloadedImages: downloadedImagesCount,
            settingsUpdated,
          }
        } finally {
          const { lock: _lock, ...unlockedBase } = lockedMeta
          const unlockedMeta: SyncMetaFile = {
            ...unlockedBase,
            ...(metaBlobsGcAtForUnlock !== null ? { blobsGcAt: metaBlobsGcAtForUnlock } : {}),
          }
          await putRemoteMeta(storage, unlockedMeta).catch((err) => console.warn('释放同步锁失败', err))
        }
      })
    } catch (err) {
      if (signal.aborted) {
        useStore.getState().showToast('已取消同步', 'info')
        return { ...emptyResult, canceled: true }
      }
      console.error('syncCloudData failed', err)
      if (reason === 'manual') {
        const dialog = createErrorDialog('云同步失败', err)
        if (syncSettings && /与内置服务商冲突|与当前部署锁定的预置配置不一致/.test(dialog.message)) {
          dialog.message += '\n\n如需跳过配置仅同步历史数据，可在「设置 → 云同步」中取消勾选「包含配置」。'
        }
        useStore.getState().setConfirmDialog(dialog)
      } else {
        const detail = err instanceof Error ? err.message.trim() : String(err).trim()
        useStore.getState().showToast(detail ? `启动自动同步失败：${detail}` : '启动自动同步失败', 'error')
      }
      return emptyResult
    } finally {
      endDataProgress()
      useSettingsDataTransfer.setState({ mode: null })
      useSyncStatus.setState({ syncing: false })
      syncInFlight = false
    }
  }, () => {
    if (reason === 'manual') state.showToast('另一个标签页正在执行云同步操作，请稍后再试', 'info')
    return emptyResult
  })
}

export interface CleanupCloudImagesResult {
  cleaned: boolean
  deletedCount: number
  canceled?: boolean
}

/** 扫描云端存活记录与本地引用，清理云端因中断残留的孤立图片和临时文件 */
export async function cleanupUnusedCloudImages(
  options: { configOverride?: SyncConfig; storageOverride?: SyncStorage } = {},
): Promise<CleanupCloudImagesResult> {
  if (syncInFlight || useSettingsDataTransfer.getState().mode) return { cleaned: false, deletedCount: 0 }
  const state = useStore.getState()
  const config = options.configOverride ?? state.syncConfig
  const configError = validateSyncConnectionConfig(config)
  if (configError) {
    state.showToast(configError, 'error')
    return { cleaned: false, deletedCount: 0 }
  }
  if (hasActiveDataOperations(state.tasks, state.agentConversations) || state.batchProgress) {
    state.showToast('有任务正在进行，完成或停止后再清理云端图片', 'error')
    return { cleaned: false, deletedCount: 0 }
  }

  return runWithCrossTabSyncLock(async () => {
    syncInFlight = true
    useSyncStatus.setState({ syncing: true })
    useSettingsDataTransfer.setState({ mode: 'sync' })
    const signal = startDataProgress('sync', true, '正在清理云端图片')
    let deletedCount = 0

    try {
      return await trackDataTransfer(async () => {
        const storage = options.storageOverride ?? createSyncStorage(config)
        const concurrency = normalizeSyncConcurrency(config.concurrency)
        const scopeKey = getSyncScopeKey(config)
        await flushPendingSyncStateWrites()
        const localSync = resetScopeIfChanged(await loadLocalSyncState({ strict: true }), scopeKey)

        updateDataProgress('检查云端版本')
        const remoteMeta = await readRemoteMeta(storage, signal)
        assertNotLockedByOther(remoteMeta, localSync.deviceId)

        let lockedMeta: SyncMetaFile | null = null
        if (remoteMeta) {
          lockedMeta = {
            ...remoteMeta,
            lock: { action: 'gc', deviceId: localSync.deviceId, lockedAt: Date.now() },
          }
          await putRemoteMeta(storage, lockedMeta, signal)
        }

        const attemptedHashes = new Set<string>()
        try {
          updateDataProgress('扫描云端记录')
          const remoteVaultId = typeof remoteMeta?.vaultId === 'string' && remoteMeta.vaultId ? remoteMeta.vaultId : null
          const pull = await pullRemoteDomain(storage, 'tasks', new Set(), new Set(), signal, remoteVaultId)
          throwIfAborted(signal)

          const remoteLiveTasks = Object.values(pull.changes.tasks)
            .filter((rec) => !rec.deleted && rec.value)
            .map((rec) => rec.value!)
          const remoteLiveConvs = Object.values(pull.changes.agentConversations)
            .filter((rec) => !rec.deleted && rec.value)
            .map((rec) => rec.value!)
          const usedImageIds = collectReferencedImageIds(remoteLiveTasks, remoteLiveConvs)

          // 同时保留本机存活记录引用的图片，防止误删本机尚未同步上云的图片
          const localTasks = await getAllTasks()
          const localConvs = await getAllAgentConversations()
          for (const id of collectReferencedImageIds(localTasks, localConvs)) usedImageIds.add(id)

          const allImageMetas: Record<string, SyncImageMeta> = {
            ...localSync.remoteImages,
            ...pull.changes.images,
          }
          const usedBlobHashes = new Set<string>()
          for (const imageId of usedImageIds) {
            const meta = allImageMetas[imageId]
            if (meta?.blobHash) usedBlobHashes.add(meta.blobHash.toLowerCase())
          }

          updateDataProgress('列出云端图片文件')
          const blobKeys = await storage.listRecursive('blobs', signal)
          throwIfAborted(signal)

          const unusedKeys = blobKeys.filter((key) => {
            if (!isManagedSyncPath(key)) return false
            const fileName = key.split('/').pop()?.toLowerCase() ?? ''
            if (BLOB_TMP_RE.test(fileName)) return true
            return BLOB_HASH_RE.test(fileName) && !usedBlobHashes.has(fileName)
          })

          if (!unusedKeys.length) {
            useStore.getState().showToast('云端没有可清理的未引用图片', 'info')
            return { cleaned: true, deletedCount: 0 }
          }

          updateDataProgress('清理云端未引用图片', 0, unusedKeys.length, 'image')
          await runWithConcurrency(unusedKeys, concurrency, signal, async (key, workerSignal) => {
            const hash = key.split('/').pop()?.toLowerCase() ?? ''
            if (BLOB_HASH_RE.test(hash)) attemptedHashes.add(hash)
            await storage.delete(key, workerSignal)
            updateDataProgress('清理云端未引用图片', ++deletedCount, unusedKeys.length, 'image')
          })
        } finally {
          if (lockedMeta) {
            const prevGcAt = typeof lockedMeta.blobsGcAt === 'number' && Number.isFinite(lockedMeta.blobsGcAt) ? lockedMeta.blobsGcAt : 0
            const nextBlobsGcAt = attemptedHashes.size > 0 ? Math.max(Date.now(), prevGcAt + 1) : (lockedMeta.blobsGcAt ?? null)
            const { lock: _lock, ...cleanBase } = lockedMeta
            const finalMeta: SyncMetaFile = {
              ...cleanBase,
              ...(nextBlobsGcAt !== null ? { blobsGcAt: nextBlobsGcAt } : {}),
            }
            await putRemoteMeta(storage, finalMeta).catch((err) => console.warn('释放清理锁失败', err))
          }
          // 仅移除本次删掉的图片哈希，不推进本机 remoteBlobsGcAt，避免落后于他端清理的设备跳过全量复核
          if (attemptedHashes.size > 0) {
            try {
              const latestLocal = await loadLocalSyncState({ strict: true })
              if (latestLocal.scopeKey === scopeKey) {
                await saveLocalSyncState({
                  ...latestLocal,
                  knownRemoteBlobs: latestLocal.knownRemoteBlobs.filter((hash) => !attemptedHashes.has(hash.toLowerCase())),
                })
              }
            } catch (saveErr) {
              console.warn('保存清理后的同步状态失败', saveErr)
            }
          }
        }

        useStore.getState().showToast(`已清理 ${deletedCount} 个云端未引用图片文件`, 'success')
        return { cleaned: true, deletedCount }
      })
    } catch (err) {
      if (signal.aborted) {
        useStore.getState().showToast(
          deletedCount > 0 ? `已取消清理云端图片（已删除 ${deletedCount} 个文件）` : '已取消清理云端图片',
          'info',
        )
        return { cleaned: false, deletedCount, canceled: true }
      }
      console.error('cleanupUnusedCloudImages failed', err)
      useStore.getState().setConfirmDialog(createErrorDialog('清理云端图片失败', err))
      return { cleaned: false, deletedCount }
    } finally {
      endDataProgress()
      useSettingsDataTransfer.setState({ mode: null })
      useSyncStatus.setState({ syncing: false })
      syncInFlight = false
    }
  }, () => {
    state.showToast('另一个标签页正在执行云同步操作，请稍后再试', 'info')
    return { cleaned: false, deletedCount: 0 }
  })
}

export interface ClearCloudDataResult {
  cleared: boolean
  deletedFiles: number
  canceled?: boolean
}

/** 清空远端同步目录下的全部数据并重置本机同步状态，不影响本机已保存的任务、图片和配置 */
export async function clearCloudSyncData(
  options: { configOverride?: SyncConfig; storageOverride?: SyncStorage } = {},
): Promise<ClearCloudDataResult> {
  if (syncInFlight || useSettingsDataTransfer.getState().mode) return { cleared: false, deletedFiles: 0 }
  const state = useStore.getState()
  const config = options.configOverride ?? state.syncConfig
  const configError = validateSyncConnectionConfig(config)
  if (configError) {
    state.showToast(configError, 'error')
    return { cleared: false, deletedFiles: 0 }
  }
  if (hasActiveDataOperations(state.tasks, state.agentConversations) || state.batchProgress) {
    state.showToast('有任务正在进行，完成或停止后再清空云端数据', 'error')
    return { cleared: false, deletedFiles: 0 }
  }

  return runWithCrossTabSyncLock(async () => {
    syncInFlight = true
    useSyncStatus.setState({ syncing: true })
    useSettingsDataTransfer.setState({ mode: 'sync' })
    const signal = startDataProgress('sync', true, '正在清空云端数据')
    let deletedFiles = 0

    try {
      return await trackDataTransfer(async () => {
        const storage = options.storageOverride ?? createSyncStorage(config)
        const concurrency = normalizeSyncConcurrency(config.concurrency)
        const scopeKey = getSyncScopeKey(config)
        await flushPendingSyncStateWrites()
        const localSync = await loadLocalSyncState({ strict: true })

        updateDataProgress('检查云端同步目录')
        const remoteMeta = await readRemoteMeta(storage, signal)
        assertNotLockedByOther(remoteMeta, localSync.deviceId)
        const hasMeta = remoteMeta !== null

        let wroteClearingLock = false
        let attemptedAnyDelete = false
        let clearCompleted = false
        const writeClearingLock = async () => {
          const now = Date.now()
          const lockMeta: SyncMetaFile = {
            formatVersion: SYNC_FORMAT_VERSION,
            createdAt: remoteMeta?.createdAt ?? now,
            vaultId: generateSyncId(),
            lock: { action: 'clear', deviceId: localSync.deviceId, lockedAt: now },
          }
          wroteClearingLock = true
          await putRemoteMeta(storage, lockMeta, signal)
        }

        try {
          if (hasMeta) await writeClearingLock()

          updateDataProgress('列出云端数据文件')
          const [taskFiles, settingsFiles, blobFiles] = await runParallelAbortOnError(signal, [
            (s) => storage.listRecursive('tasks', s),
            (s) => storage.listRecursive('settings', s),
            (s) => storage.listRecursive('blobs', s),
          ] as const)
          throwIfAborted(signal)
          // 仅删除符合本应用同步协议路径与命名规则的文件，绝不误删目录中的其他用户文件
          const remainingKeys = Array.from(new Set([...taskFiles, ...settingsFiles, ...blobFiles])).filter(isManagedSyncPath)
          if (!hasMeta && remainingKeys.length > 0) await writeClearingLock()

          const totalFiles = remainingKeys.length + (hasMeta ? 1 : 0)
          if (totalFiles > 0) {
            updateDataProgress('清空云端数据', 0, totalFiles, 'file')
            await runWithConcurrency(remainingKeys, concurrency, signal, async (key, workerSignal) => {
              attemptedAnyDelete = true
              await storage.delete(key, workerSignal)
              updateDataProgress('清空云端数据', ++deletedFiles, totalFiles, 'file')
            })
            // 全部数据文件清理完成后再删除 meta.json
            if (hasMeta || wroteClearingLock) {
              attemptedAnyDelete = true
              await storage.delete('meta.json', signal)
              if (hasMeta) updateDataProgress('清空云端数据', ++deletedFiles, totalFiles, 'file')
            }
          }
          clearCompleted = true
        } finally {
          // 尚未发起任何文件删除就取消或失败时，恢复原 meta.json，避免残留 clear 锁和新 vaultId
          if (!clearCompleted && !attemptedAnyDelete && deletedFiles === 0 && wroteClearingLock) {
            if (remoteMeta && remoteMeta.lock?.action !== 'clear') {
              const restoredMeta: SyncMetaFile = {
                formatVersion: remoteMeta.formatVersion,
                createdAt: remoteMeta.createdAt,
                ...(remoteMeta.vaultId ? { vaultId: remoteMeta.vaultId } : {}),
                ...(typeof remoteMeta.blobsGcAt === 'number' ? { blobsGcAt: remoteMeta.blobsGcAt } : {}),
              }
              await putRemoteMeta(storage, restoredMeta).catch((restoreErr) => {
                console.warn('恢复云端同步元数据失败', restoreErr)
              })
            } else if (!hasMeta) {
              await storage.delete('meta.json').catch((restoreErr) => {
                console.warn('清理临时同步元数据失败', restoreErr)
              })
            }
          }
          if (clearCompleted || attemptedAnyDelete || deletedFiles > 0) {
            try {
              await saveLocalSyncState(resetSyncStateForScope(localSync, scopeKey))
            } catch (saveErr) {
              console.warn('重置本机同步状态失败', saveErr)
            }
          }
        }

        useStore.getState().showToast(deletedFiles ? `已清空云端数据（共删除 ${deletedFiles} 个文件）` : '云端当前没有同步数据', 'success')
        return { cleared: true, deletedFiles }
      })
    } catch (err) {
      if (signal.aborted) {
        useStore.getState().showToast(
          deletedFiles > 0 ? `已取消清空云端数据（已删除 ${deletedFiles} 个文件，建议重新执行清空）` : '已取消清空云端数据',
          'info',
        )
        return { cleared: false, deletedFiles, canceled: true }
      }
      console.error('clearCloudSyncData failed', err)
      const dialog = createErrorDialog('清空云端数据失败', err)
      if (deletedFiles > 0) {
        dialog.message += `\n\n已有 ${deletedFiles} 个云端文件被删除，建议重新执行清空。`
      }
      useStore.getState().setConfirmDialog(dialog)
      return { cleared: false, deletedFiles }
    } finally {
      endDataProgress()
      useSettingsDataTransfer.setState({ mode: null })
      useSyncStatus.setState({ syncing: false })
      syncInFlight = false
    }
  }, () => {
    state.showToast('另一个标签页正在执行云同步操作，请稍后再试', 'info')
    return { cleared: false, deletedFiles: 0 }
  })
}
