import type { SyncConfig } from '../types'
import { hasActiveDataOperations, runExclusiveDataOperation } from '../lib/dataOperations'
import { endDataProgress, setDataProgressCancelable, startDataProgress, updateDataProgress, useSettingsDataTransfer } from '../lib/dataProgress'
import { getAllAgentConversations, getAllTasks } from '../lib/db'
import { t } from '../lib/i18n'
import { createSettingsErrorDialog, translateSettingsMessage, translateSyncSummary } from '../lib/settingsMessages'
import { collectReferencedImageIds } from '../lib/imageReferences'
import { isTauri } from '../lib/platform'
import { isPresetConfigOnlyEnabled } from '../lib/presetConfig'
import { throwIfAborted } from '../lib/serverSentEvents'
import { getSyncScopeKey, hasSyncContentSelected, isLegacySyncScopeKey, normalizeSyncConcurrency, validateSyncConnectionConfig } from '../lib/syncConfig'
import {
  blobHashToRemoteKey,
  gzipJson,
  nextHlc,
  pruneSyncBaseline,
  receiveHlc,
  SYNC_FORMAT_VERSION,
  type SyncImageMeta,
  type SyncLockAction,
  type SyncMetaFile,
} from '../lib/syncModel'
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
import type { SyncStorage } from '../lib/syncStorage'
import { flushAgentConversations } from '../store/persistence'
import { useStore } from '../store/state'
import {
  applySyncedSettingsAndCalibrateBaseline,
  applySyncedTaskDomain,
  reconcileSettingsDomain,
  reconcileTaskDomainAndImages,
} from './cloudSyncDomains'
import {
  assertNotLockedByOther,
  BLOB_HASH_RE,
  BLOB_TMP_RE,
  COMPACTION_DELTA_THRESHOLD,
  compactRemoteDomain,
  createSyncStorage,
  isManagedSyncPath,
  pullRemoteDomain,
  putRemoteMeta,
  readRemoteMeta,
  releaseRemoteMetaLock,
  runParallelAbortOnError,
  runWithConcurrency,
} from './cloudSyncRemote'
import { SettingsConflictError } from './dataApply'

const CROSS_TAB_SYNC_LOCK_NAME = 'gpt-image-playground-cloud-sync'

function isLegacyScopeMigratable(state: LocalSyncState, config: SyncConfig, scopeKey: string): boolean {
  return state.scopeKey !== scopeKey
    && state.remoteVaultId !== null
    && isLegacySyncScopeKey(state.scopeKey, config)
}

async function loadSyncStateForTarget(config: SyncConfig, scopeKey: string) {
  const stored = await loadLocalSyncState({ strict: true })
  const canMigrateLegacyScope = isLegacyScopeMigratable(stored, config, scopeKey)
  return {
    localSync: canMigrateLegacyScope ? stored : resetScopeIfChanged(stored, scopeKey),
    canMigrateLegacyScope,
  }
}

interface CloudSyncOperationContext {
  config: SyncConfig
  storage: SyncStorage
  concurrency: number
  scopeKey: string
  signal: AbortSignal
}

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

async function runCloudSyncOperation<T>(opts: {
  configOverride?: SyncConfig
  storageOverride?: SyncStorage
  silent?: boolean
  progressTitle?: string
  activeTaskMessage: string
  activeTaskToastType?: 'error' | 'info'
  emptyResult: T
  validateExtra?: (config: SyncConfig) => string | null
  run: (ctx: CloudSyncOperationContext) => Promise<T>
  onError: (err: unknown, signal: AbortSignal) => T
}): Promise<T> {
  if (useSettingsDataTransfer.getState().mode) return opts.emptyResult

  const state = useStore.getState()
  const config = opts.configOverride ?? state.syncConfig
  const configError = validateSyncConnectionConfig(config) ?? opts.validateExtra?.(config) ?? null
  if (configError) {
    if (!opts.silent) state.showToast(translateSettingsMessage(configError), 'error')
    return opts.emptyResult
  }
  if (hasActiveDataOperations(state.tasks, state.agentConversations, state.batchProgress)) {
    state.showToast(translateSettingsMessage(opts.activeTaskMessage), opts.activeTaskToastType ?? 'error')
    return opts.emptyResult
  }

  return runExclusiveDataOperation('sync', () => runWithCrossTabSyncLock(async () => {
    useSyncStatus.setState({ syncing: true })
    const signal = startDataProgress('sync', true, opts.progressTitle)
    try {
      const storage = opts.storageOverride ?? createSyncStorage(config)
      const concurrency = normalizeSyncConcurrency(config.concurrency)
      const scopeKey = getSyncScopeKey(config)
      await flushPendingSyncStateWrites()
      return await opts.run({ config, storage, concurrency, scopeKey, signal })
    } catch (err) {
      return opts.onError(err, signal)
    } finally {
      endDataProgress()
      useSyncStatus.setState({ syncing: false })
    }
  }, () => {
    if (!opts.silent) state.showToast(t('cloudSync.anotherTabIsSyncingTryAgainShortly'), 'info')
    return opts.emptyResult
  }), () => opts.emptyResult)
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
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const emptyResult: CloudSyncResult = {
    synced: false,
    uploadedTasks: 0,
    downloadedTasks: 0,
    uploadedImages: 0,
    downloadedImages: 0,
    settingsUpdated: false,
  }
  let syncSettingsEnabled = false

  return runCloudSyncOperation<CloudSyncResult>({
    configOverride: options.configOverride,
    storageOverride: options.storageOverride,
    silent: reason !== 'manual',
    activeTaskMessage: reason === 'manual'
      ? '有任务正在进行，完成或停止后再同步'
      : '有任务正在进行，已跳过启动自动同步',
    activeTaskToastType: reason === 'manual' ? 'error' : 'info',
    emptyResult,
    validateExtra: (cfg) => (hasSyncContentSelected(cfg, presetConfigOnly) ? null : '请至少选择一项同步内容'),
    run: async ({ config, storage, concurrency, scopeKey, signal }) => {
      const syncTasks = config.syncTasks
      const syncSettings = !presetConfigOnly && config.syncSettings
      syncSettingsEnabled = syncSettings

      // 网页版尝试向浏览器申请持久化存储，降低磁盘紧张时自动回收 IndexedDB 的概率
      if (!isTauri && typeof navigator !== 'undefined') {
        void navigator.storage?.persist?.().catch(() => undefined)
      }

      let localSync = (await loadSyncStateForTarget(config, scopeKey)).localSync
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
        } else {
          if (localSync.scopeKey !== scopeKey) {
            localSync = { ...localSync, scopeKey }
          }
          if (syncTasks && remoteBlobsGcAt !== null && remoteBlobsGcAt !== localSync.remoteBlobsGcAt) {
            // 其他设备清理过云端原图，清空本机已知图片缓存并对存活引用重新校验补传
            localSync = { ...localSync, knownRemoteBlobs: [] }
            needFullBlobVerify = true
          }
        }
        activeVaultId = remoteVaultId
        // 仅在本次包含任务域同步时更新本机记录的云端图片清理纪元，避免只同步配置时跳过图片复核
        activeBlobsGcAt = syncTasks ? remoteBlobsGcAt : localSync.remoteBlobsGcAt
        lockedMeta = {
          ...remoteMeta,
          lock: { action: 'sync' as SyncLockAction, deviceId: localSync.deviceId, lockedAt: Date.now() },
        }
      } else {
        if (hasLocalHistory || localSync.scopeKey !== scopeKey) {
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
        // 2. 并行拉取远端未消费的快照和增量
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

        // 3. 合并任务+图片域与配置域（先以本机时钟标记本机离线变更，合并后再吸收远端 HLC）
        updateDataProgress('对比本地与云端变更')
        if (syncTasks) await flushAgentConversations()
        const latestStore = useStore.getState()
        const knownRemoteBlobs = new Set(localSync.knownRemoteBlobs)

        const taskResult = syncTasks && taskPull
          ? await reconcileTaskDomainAndImages({
            storage,
            taskPull,
            localSync,
            activeVaultId,
            needFullBlobVerify,
            concurrency,
            signal,
            bumpHlc,
            knownRemoteBlobs,
            favoriteCollections: latestStore.favoriteCollections,
            defaultFavoriteCollectionId: latestStore.defaultFavoriteCollectionId,
            imageSourceUrls: latestStore.imageSourceUrls,
          })
          : null

        const settingsResult = syncSettings && settingsPull
          ? reconcileSettingsDomain({
            rawSettings: latestStore.settings,
            settingsPull,
            localSync,
            activeVaultId,
            bumpHlc,
          })
          : null

        let nextBaseline = {
          ...localSync.baseline,
          ...(taskResult?.baselinePatch ?? {}),
          ...(settingsResult?.baselinePatch ?? {}),
        }
        let nextAppliedTaskFiles = taskPull?.appliedFiles ?? localSync.appliedTaskFiles
        let nextCoveredTaskDeltas = taskPull?.coveredDeltas ?? localSync.coveredTaskDeltas
        let nextAppliedSettingsFiles = settingsPull?.appliedFiles ?? localSync.appliedSettingsFiles
        let nextCoveredSettingsDeltas = settingsPull?.coveredDeltas ?? localSync.coveredSettingsDeltas

        // 4. 吸收远端时钟并发布本次增量（出错或取消时回滚本次刚上传的增量）
        advanceHlc(taskPull?.latestHlc ?? null)
        advanceHlc(settingsPull?.latestHlc ?? null)
        const outboundTaskDelta = taskResult?.outboundDelta ? { ...taskResult.outboundDelta, hlc: bumpHlc() } : null
        const outboundSettingsDelta = settingsResult?.outboundDelta ? { ...settingsResult.outboundDelta, hlc: bumpHlc() } : null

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

        // 5. 不可取消阶段：原子落盘到本地数据库与界面状态，并校准配置基线
        setDataProgressCancelable(false)
        throwIfAborted(signal)
        updateDataProgress('应用到本地数据')

        if (taskResult) {
          await applySyncedTaskDomain(taskResult.applyPayload)
        }
        if (settingsResult?.mergedSettings) {
          nextBaseline = applySyncedSettingsAndCalibrateBaseline(settingsResult.mergedSettings, nextBaseline)
        }

        const uploadedTasks = taskResult?.uploadedTasks ?? 0
        const downloadedTasks = taskResult?.downloadedTasks ?? 0
        const uploadedImages = taskResult?.uploadedImages ?? 0
        const downloadedImages = taskResult?.downloadedImages ?? 0
        const settingsUpdated = settingsResult?.settingsUpdated ?? false

        const summaryParts: string[] = []
        if (uploadedTasks) summaryParts.push(`上传 ${uploadedTasks} 个任务`)
        if (downloadedTasks) summaryParts.push(`拉取 ${downloadedTasks} 个任务`)
        if (uploadedImages) summaryParts.push(`上传 ${uploadedImages} 张图片`)
        if (downloadedImages) summaryParts.push(`下载 ${downloadedImages} 张图片`)
        if (settingsUpdated) summaryParts.push('已更新配置')
        const hasAnySyncedChange = Boolean(outboundTaskDelta || outboundSettingsDelta || taskResult?.hasEntityChanges || settingsUpdated)
        const isUpToDate = !summaryParts.length && !hasAnySyncedChange
        const summary = summaryParts.length ? summaryParts.join('，') : (isUpToDate ? '已是最新' : '已同步变更')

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
            remoteImages: taskResult?.activeRemoteImages ?? localSync.remoteImages,
            baseline: nextBaseline,
            pendingDeletes: nextPendingDeletes,
            lastSyncAt: Date.now(),
            lastSyncSummary: summary,
          }
          await saveLocalSyncState(nextState)
        }

        await persistSyncState()

        // 6. 后置维护（可取消，不影响已完成的同步）：清理本次删除释放的云端原图 + 定期压实快照
        const cloudBlobsToDelete = taskResult?.cloudBlobsToDelete ?? []
        const taskDeltasCount = taskPull ? taskPull.activeDeltaPaths.length + (pushedTaskDeltaPath ? 1 : 0) : 0
        const settingsDeltasCount = settingsPull ? settingsPull.activeDeltaPaths.length + (pushedSettingsDeltaPath ? 1 : 0) : 0
        const needsTaskCompaction = taskDeltasCount >= COMPACTION_DELTA_THRESHOLD
        const needsSettingsCompaction = settingsDeltasCount >= COMPACTION_DELTA_THRESHOLD

        if (cloudBlobsToDelete.length || needsTaskCompaction || needsSettingsCompaction) {
          setDataProgressCancelable(true)
        }

        if (cloudBlobsToDelete.length && !signal.aborted) {
          updateDataProgress('清理云端未引用图片', 0, cloudBlobsToDelete.length, 'image')
          let cleanedDone = 0
          let attemptedAnyCloudBlob = false
          try {
            await runWithConcurrency(cloudBlobsToDelete, concurrency, signal, async (hash, workerSignal) => {
              knownRemoteBlobs.delete(hash)
              attemptedAnyCloudBlob = true
              await storage.delete(blobHashToRemoteKey(hash), workerSignal)
              updateDataProgress('清理云端未引用图片', ++cleanedDone, cloudBlobsToDelete.length, 'image')
            })
          } catch (cleanErr) {
            if (!signal.aborted) console.warn('同步后清理云端未引用图片失败', cleanErr)
          }
          if (attemptedAnyCloudBlob) {
            const nextGcAt = Math.max(Date.now(), (metaBlobsGcAtForUnlock ?? 0) + 1)
            metaBlobsGcAtForUnlock = nextGcAt
            activeBlobsGcAt = nextGcAt
            await persistSyncState()
          }
        }

        const domainsToCompact = [
          needsTaskCompaction ? { domain: 'tasks' as const, warn: '压缩任务同步快照失败' } : null,
          needsSettingsCompaction ? { domain: 'settings' as const, warn: '压缩配置同步快照失败' } : null,
        ].filter((item): item is NonNullable<typeof item> => item !== null)

        if (domainsToCompact.length && !signal.aborted) {
          updateDataProgress('整理云端记录')
          for (const item of domainsToCompact) {
            if (signal.aborted) break
            const isTasks = item.domain === 'tasks'
            try {
              const compacted = await compactRemoteDomain({
                storage,
                domain: item.domain,
                deviceId: localSync.deviceId,
                activeVaultId,
                concurrency,
                signal,
                bumpHlc,
                appliedFiles: isTasks ? nextAppliedTaskFiles : nextAppliedSettingsFiles,
                coveredDeltas: isTasks ? nextCoveredTaskDeltas : nextCoveredSettingsDeltas,
              })
              if (isTasks) {
                nextAppliedTaskFiles = compacted.appliedFiles
                nextCoveredTaskDeltas = compacted.coveredDeltas
              } else {
                nextAppliedSettingsFiles = compacted.appliedFiles
                nextCoveredSettingsDeltas = compacted.coveredDeltas
              }
              await persistSyncState()
            } catch (err) {
              if (!signal.aborted) console.warn(item.warn, err)
            }
          }
        }

        useStore.getState().showToast(isUpToDate
          ? t('cloudSync.syncCompleteYouReUpToDate')
          : t('cloudSync.syncComplete', { translateSyncSummary: translateSyncSummary(summary) }), 'success')

        return {
          synced: true,
          uploadedTasks,
          downloadedTasks,
          uploadedImages,
          downloadedImages,
          settingsUpdated,
        }
      } finally {
        await releaseRemoteMetaLock(storage, lockedMeta, metaBlobsGcAtForUnlock, '释放同步锁失败')
      }
    },
    onError: (err, signal) => {
      if (signal.aborted) {
        useStore.getState().showToast(t('cloudSync.syncCanceled'), 'info')
        return { ...emptyResult, canceled: true }
      }
      console.error('syncCloudData failed', err)
      if (reason === 'manual') {
        const dialog = createSettingsErrorDialog(t('cloudSync.cloudSyncFailed'), err)
        if (syncSettingsEnabled && err instanceof SettingsConflictError) {
          dialog.message += '\n\n' + t('cloudSync.toSyncHistoryOnlyClearIncludeConfigurations')
        }
        useStore.getState().setConfirmDialog(dialog)
      } else {
        const detail = err instanceof Error ? err.message.trim() : String(err).trim()
        useStore.getState().showToast(detail ? t('cloudSync.startupSyncFailedWithDetail', { detail: translateSettingsMessage(detail) }) : t('cloudSync.startupSyncFailed'), 'error')
      }
      return emptyResult
    },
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
  let deletedCount = 0

  return runCloudSyncOperation<CleanupCloudImagesResult>({
    configOverride: options.configOverride,
    storageOverride: options.storageOverride,
    progressTitle: '正在清理云端图片',
    activeTaskMessage: '有任务正在进行，完成或停止后再清理云端图片',
    emptyResult: { cleaned: false, deletedCount: 0 },
    run: async ({ config, storage, concurrency, scopeKey, signal }) => {
      const loaded = await loadSyncStateForTarget(config, scopeKey)
      let localSync = loaded.localSync
      const canMigrateLegacyScope = loaded.canMigrateLegacyScope

      updateDataProgress('检查云端版本')
      const remoteMeta = await readRemoteMeta(storage, signal)
      assertNotLockedByOther(remoteMeta, localSync.deviceId)
      const remoteVaultId = typeof remoteMeta?.vaultId === 'string' && remoteMeta.vaultId ? remoteMeta.vaultId : null
      const isVaultMatched = remoteMeta !== null
        && remoteMeta.lock?.action !== 'clear'
        && (
          (localSync.remoteVaultId !== null && localSync.remoteVaultId === remoteVaultId)
          || (!canMigrateLegacyScope && localSync.remoteVaultId === null && remoteVaultId === null)
        )
      if (!isVaultMatched) {
        localSync = resetSyncStateForScope(localSync, scopeKey)
      }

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
          useStore.getState().showToast(t('cloudSync.noUnreferencedCloudImagesToCleanUp'), 'info')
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
          await releaseRemoteMetaLock(storage, lockedMeta, nextBlobsGcAt, '释放清理锁失败')
        }
        // 仅移除本次删掉的图片哈希，不推进本机 remoteBlobsGcAt，避免落后于他端清理的设备跳过全量复核
        if (attemptedHashes.size > 0 && isVaultMatched) {
          try {
            const latestLocal = await loadLocalSyncState({ strict: true })
            const latestMatchesScope = latestLocal.scopeKey === scopeKey
              || isLegacyScopeMigratable(latestLocal, config, scopeKey)
            const latestMatchesVault = remoteVaultId !== null
              ? latestLocal.remoteVaultId === remoteVaultId
              : latestLocal.remoteVaultId === null
            if (latestMatchesScope && latestMatchesVault) {
              await saveLocalSyncState({
                ...latestLocal,
                scopeKey,
                knownRemoteBlobs: latestLocal.knownRemoteBlobs.filter((hash) => !attemptedHashes.has(hash.toLowerCase())),
              })
            }
          } catch (saveErr) {
            console.warn('保存清理后的同步状态失败', saveErr)
          }
        }
      }

      useStore.getState().showToast(t('cloudSync.removedUnreferencedCloudImageFiles', { count: deletedCount }), 'success')
      return { cleaned: true, deletedCount }
    },
    onError: (err, signal) => {
      if (signal.aborted) {
        useStore.getState().showToast(
          deletedCount > 0 ? t('cloudSync.cloudImageCleanupCanceledRemovedFiles', { count: deletedCount }) : t('cloudSync.cloudImageCleanupCanceled'),
          'info',
        )
        return { cleaned: false, deletedCount, canceled: true }
      }
      console.error('cleanupUnusedCloudImages failed', err)
      useStore.getState().setConfirmDialog(createSettingsErrorDialog(t('cloudSync.couldNotCleanUpCloudImages'), err))
      return { cleaned: false, deletedCount }
    },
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
  let deletedFiles = 0

  return runCloudSyncOperation<ClearCloudDataResult>({
    configOverride: options.configOverride,
    storageOverride: options.storageOverride,
    progressTitle: '正在清空云端数据',
    activeTaskMessage: '有任务正在进行，完成或停止后再清空云端数据',
    emptyResult: { cleared: false, deletedFiles: 0 },
    run: async ({ storage, concurrency, scopeKey, signal }) => {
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

      useStore.getState().showToast(deletedFiles ? t('cloudSync.cloudDataClearedRemovedFiles', { count: deletedFiles }) : t('cloudSync.noSyncedDataInCloudStorage'), 'success')
      return { cleared: true, deletedFiles }
    },
    onError: (err, signal) => {
      if (signal.aborted) {
        useStore.getState().showToast(
          deletedFiles > 0 ? t('cloudSync.cloudDataClearingCanceledAfterRemovingFiles', { count: deletedFiles }) : t('cloudSync.cloudDataClearingCanceled'),
          'info',
        )
        return { cleared: false, deletedFiles, canceled: true }
      }
      console.error('clearCloudSyncData failed', err)
      const dialog = createSettingsErrorDialog(t('cloudSync.couldNotClearCloudData'), err)
      if (deletedFiles > 0) {
        dialog.message += '\n\n' + t('cloudSync.removedCloudFilesRunTheOperationAgain', { count: deletedFiles })
      }
      useStore.getState().setConfirmDialog(dialog)
      return { cleared: false, deletedFiles }
    },
  })
}
