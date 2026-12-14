import type { AgentConversation, AppSettings, InputImage, TaskRecord } from '../types'
import { DEFAULT_PARAMS } from '../types'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { mergeImportedSettings, mergePresetImportedSettings } from '../providers/presetMerge'
import {
  enforcePresetConfigPolicy, getPresetConfig, getPresetProfileIds, getPresetProviderIds,
  isPresetConfigDeletionPrevented, isPresetConfigParamsLocked, isPresetProviderDeletionPrevented,
} from '../lib/presetConfig'
import {
  getAllTasks, clearTasks as dbClearTasks, getAllAgentConversations, getImage, getAllImageIds,
  putImage, putImageThumbnail, clearImages, storeImage,
} from '../lib/db'
import { getExistingImageIds } from '../lib/dbTauri'
import { t } from '../lib/i18n'
import { createSettingsErrorDialog, translateSettingsMessage } from '../lib/settingsMessages'
import { isHttpUrl } from '../providers/imagePipeline'
import { toApiInputImageDataUrl } from '../lib/canvasImage'
import { blobToDataUrl, fileToDataUrl } from '../lib/dataUrl'
import { cacheImage, cacheThumbnail, clearImageCaches, scheduleMissingThumbnailBackfill } from '../lib/imageCache'
import { migrateImagesToBlob } from '../lib/imageBlob'
import { remapProfileHistory } from '../lib/profileHistory'
import { hasActiveDataOperations, runExclusiveDataOperation } from '../lib/dataOperations'
import { formatExportFileTime } from '../lib/exportFileName'
import {
  buildExportZip, createExportBlob, getExportZipPlan, MAX_EXPORT_ZIP_BYTES, readExportZip,
  readExportZipFileAsDataUrl, readExportZipManifest,
} from '../lib/exportZip'
import { getExportImageSizes, readExportImages } from '../lib/exportImages'
import { isEmptyAgentConversation, normalizeAgentConversations } from '../lib/agentConversationState'
import { getPersistableAgentConversations } from '../lib/agentResponseState'
import {
  cleanStaleAgentInputDrafts, hydrateInputDraftImages, normalizeAgentInputDrafts,
  restoreAgentInputDraftState,
} from '../lib/inputDraftState'
import { mergeFavoriteCollections, normalizeLoadedFavoriteState, resolveDefaultFavoriteCollectionId } from '../lib/favoriteState'
import { mergePersistedAgentConversations } from '../lib/persistedState'
import { AGENT_STOPPED_MESSAGE, getTaskRecoveryKind, markInterruptedRunningTasks } from '../lib/taskState'
import { collectReferencedImageIds, getReferencedImageIds } from '../lib/imageReferences'
import { apiFetch, isTauri } from '../lib/platform'
import { pickSaveDir, saveFile, saveFileToDir, type SaveOptions } from '../lib/saveFile'
import { endDataProgress, setDataProgressCancelable, startDataProgress, updateDataProgress, useSettingsDataTransfer } from '../lib/dataProgress'
import { throwIfAborted } from '../lib/serverSentEvents'
import { refreshSyncStatusFromStorage, resetLocalSyncBaseline } from '../lib/syncStateStorage'
import { useStore, endBatch, forgetImageSourceUrl, type AppState } from '../store/state'
import { getPersistableTask, putTask, flushAgentConversations, initAgentConversationPersistence, persistMigratedProfileHistory } from '../store/persistence'
import { deleteUnreferencedImageIds, showSupportPromptForExistingLocalData } from '../store/helpers'
import { applyTaskDomainState, sanitizeIncomingTask, SettingsConflictError, syncPresetVisibility, validateIncomingSettingsSafety } from './dataApply'
import { clearTaskExecution } from './taskRunner'
import { getAgentRoundControllerKey } from './agentHelpers'
import { clearAllTaskRecoveries, scheduleTaskRecovery } from './asyncRecovery'

let blobMigrationTimer: ReturnType<typeof setTimeout> | null = null
let blobMigrationUnsubscribe: (() => void) | null = null

function scheduleImageBlobMigration() {
  if (isTauri) return
  if (blobMigrationTimer) {
    clearTimeout(blobMigrationTimer)
    blobMigrationTimer = null
  }
  if (blobMigrationUnsubscribe) {
    blobMigrationUnsubscribe()
    blobMigrationUnsubscribe = null
  }
  const runWhenIdle = () => {
    blobMigrationTimer = null
    if (!useSettingsDataTransfer.getState().mode) {
      void migrateImagesToBlob()
      return
    }
    blobMigrationUnsubscribe = useSettingsDataTransfer.subscribe((transfer) => {
      if (transfer.mode) return
      blobMigrationUnsubscribe?.()
      blobMigrationUnsubscribe = null
      blobMigrationTimer = setTimeout(runWhenIdle, 2_000)
    })
  }
  blobMigrationTimer = setTimeout(runWhenIdle, 2_000)
}

/** 初始化：从 IndexedDB 加载任务与同步状态，按需恢复输入图片，并清理孤立图片 */
export async function initStore(applyPresetSettings?: () => Promise<void>) {
  const legacyAgentConversations = normalizeAgentConversations(useStore.getState().agentConversations)
  const [storedTasks, conversations, imageIds] = await Promise.all([
    getAllTasks(),
    getAllAgentConversations(),
    getAllImageIds({ includeThumbnails: true }).catch((err) => {
      console.warn('读取图片清理列表失败', err)
      return [] as string[]
    }),
  ])
  const storedAgentConversations = normalizeAgentConversations(conversations)
  await refreshSyncStatusFromStorage(getPersistableAgentConversations(storedAgentConversations)).catch((err) => {
    console.warn('加载同步状态失败', err)
  })
  let loadedAgentConversations = mergePersistedAgentConversations(storedAgentConversations, legacyAgentConversations)
  const currentAgentConversations = normalizeAgentConversations(useStore.getState().agentConversations)
  loadedAgentConversations = mergePersistedAgentConversations(loadedAgentConversations, currentAgentConversations)
  const migration = useStore.getState().pendingTaskProviderMigration
  const renamed = new Map(Object.entries(migration?.providers ?? {}))
  // 配置与任务分库存储，写回中断时只重试本次启动前的任务。
  const taskIds = new Set(migration?.taskIds ?? storedTasks.filter((task) => task.apiProvider && renamed.has(task.apiProvider)).map((task) => task.id))
  if (migration && !migration.taskIds) useStore.setState({ pendingTaskProviderMigration: { ...migration, taskIds: [...taskIds] } })
  const references = useStore.getState().pendingProfileReferences
  const retryReferences: NonNullable<typeof references> = {}
  const migratedTasks = migration ? storedTasks.map((task) => {
    const provider = task.apiProvider && renamed.get(task.apiProvider)
    return provider && taskIds.has(task.id) ? { ...task, apiProvider: provider } : task
  }) : storedTasks
  const history = references ? remapProfileHistory(migratedTasks, loadedAgentConversations, (id, ...recordIds) => {
    const key = JSON.stringify(recordIds)
    const ref = references[key]
    if (ref?.from !== id) return
    retryReferences[key] = ref
    return ref.to
  }) : null
  if (history) loadedAgentConversations = history.agentConversations
  const { tasks: markedTasks } = markInterruptedRunningTasks(history?.tasks ?? migratedTasks, Date.now())
  const favoriteState = useStore.getState()
  const normalizedFavorites = normalizeLoadedFavoriteState(markedTasks.map(getPersistableTask), favoriteState.favoriteCollections, favoriteState.defaultFavoriteCollectionId)
  const tasks = normalizedFavorites.tasks
  if (normalizedFavorites.collections !== favoriteState.favoriteCollections) {
    favoriteState.setFavoriteCollections(normalizedFavorites.collections)
  }
  if (normalizedFavorites.defaultFavoriteCollectionId !== favoriteState.defaultFavoriteCollectionId) {
    useStore.getState().setDefaultFavoriteCollectionId(normalizedFavorites.defaultFavoriteCollectionId)
  }
  const migrationWrites: Promise<unknown>[] = tasks
    .filter((task, index) => task !== storedTasks[index])
    .map((task) => putTask(task))
  useStore.getState().setTasks(tasks)
  const recoveringRounds = new Set(tasks
    .filter((task) => task.agentConversationId && task.agentRoundId && getTaskRecoveryKind(task))
    .map((task) => getAgentRoundControllerKey(task.agentConversationId!, task.agentRoundId!)))
  loadedAgentConversations = loadedAgentConversations.map((conversation) => ({
    ...conversation,
    rounds: conversation.rounds.map((round) =>
      round.status === 'error' && round.error !== AGENT_STOPPED_MESSAGE && round.responseOutput?.length && recoveringRounds.has(getAgentRoundControllerKey(conversation.id, round.id))
        ? { ...round, status: 'running', error: null, finishedAt: null }
        : round),
  }))
  const activeAgentConversationId = useStore.getState().activeAgentConversationId && loadedAgentConversations.some((conversation) => conversation.id === useStore.getState().activeAgentConversationId)
    ? useStore.getState().activeAgentConversationId
    : loadedAgentConversations[0]?.id ?? null
  if (loadedAgentConversations.length > 0 || legacyAgentConversations.length > 0) {
    useStore.setState((state) => {
      const agentInputDrafts = cleanStaleAgentInputDrafts(
        normalizeAgentInputDrafts(state.agentInputDrafts, loadedAgentConversations),
        activeAgentConversationId,
      )
      return {
        agentConversations: loadedAgentConversations,
        agentConversationsLoaded: true,
        activeAgentConversationId,
        agentInputDrafts,
        ...(state.appMode === 'agent' ? restoreAgentInputDraftState(agentInputDrafts, activeAgentConversationId) : {}),
      }
    })
  } else {
    useStore.setState({ agentConversationsLoaded: true })
  }
  migrationWrites.push(initAgentConversationPersistence())
  const results = await Promise.allSettled(migrationWrites)
  if (migration || references) {
    const saved = results.every((result) => result.status === 'fulfilled')
    useStore.setState({
      ...(saved && { pendingTaskProviderMigration: undefined }),
      pendingProfileReferences: !saved && Object.keys(retryReferences).length ? retryReferences : undefined,
    })
  }
  for (const result of results) {
    if (result.status === 'rejected') console.warn('启动时保存迁移数据失败', result.reason)
  }
  showSupportPromptForExistingLocalData(tasks)
  const state = useStore.getState()
  const snapshot = state.privacyMode?.inputSnapshot
  const background = [
    state.galleryInputDraft, ...Object.values(state.agentInputDrafts),
    snapshot, snapshot?.galleryInputDraft, ...Object.values(snapshot?.agentInputDrafts ?? {}),
  ]
  const seen = new Set<string>()
  let draftImageReadFailed = false
  // 先恢复输入框，其他分支的图片可以在用户继续输入时加载。
  for (const group of [[state], background]) {
    const images = new Map<string, string | undefined>()
    for (const draft of group) {
      if (!draft) continue
      for (const img of draft.inputImages) {
        if (seen.has(img.id)) continue
        seen.add(img.id)
        try {
          const dataUrl = img.dataUrl || (await getImage(img.id))?.dataUrl
          if (dataUrl) cacheImage(img.id, dataUrl)
          images.set(img.id, dataUrl)
        } catch (err) {
          console.warn('读取草稿图片失败', err)
          draftImageReadFailed = true
        }
      }
    }
    if (!images.size) continue
    useStore.setState((latest) => {
      const patch = hydrateInputDraftImages(latest, images)
      const privacy = latest.privacyMode
      if (!privacy) return patch
      return {
        ...patch,
        privacyMode: {
          ...privacy,
          inputSnapshot: { ...privacy.inputSnapshot, ...hydrateInputDraftImages(privacy.inputSnapshot, images) },
        },
      }
    })
  }

  if (draftImageReadFailed) useStore.getState().showToast(t('dataTransfer.couldNotLoadSomeDraftReferenceImages'), 'error')

  // 启动时只枚举 ID，逐张清理未被引用的孤立图片。
  await deleteUnreferencedImageIds(imageIds, {
    onError: (imgId, err) => console.warn('清理孤立图片失败', imgId, err),
  })
  const currentIds = getReferencedImageIds(useStore.getState())
  const imageSourceUrls = useStore.getState().imageSourceUrls
  if (Object.keys(imageSourceUrls).some((id) => !currentIds.has(id))) {
    useStore.setState({ imageSourceUrls: Object.fromEntries(Object.entries(imageSourceUrls).filter(([id]) => currentIds.has(id))) })
  }
  void scheduleMissingThumbnailBackfill(imageIds.filter((id) => currentIds.has(id)))
  // 网页版旧数据在首屏恢复后逐条转换，避免与输入图片读取或启动自动同步争用资源。
  scheduleImageBlobMigration()

  // 历史任务和 Agent 回合须先绑定到迁移后的配置，再开始轮询。
  try {
    await applyPresetSettings?.()
  } finally {
    for (const task of useStore.getState().tasks) {
      if (getTaskRecoveryKind(task)) scheduleTaskRecovery(task.id, 0)
    }
  }
}

export interface ClearOptions {
  clearConfig?: boolean
  clearTasks?: boolean
}

export async function clearData(
  options: ClearOptions = { clearConfig: true, clearTasks: true },
): Promise<boolean> {
  return runExclusiveDataOperation('clear', async () => {
    const { setTasks, clearInputImages, clearMaskDraft, setSettings, setParams, showToast } = useStore.getState()
    // 清空后剩余的批量提示词已没有对应的任务、配置或图片，直接结束批量
    if (useStore.getState().batchProgress) endBatch()

    if (options.clearTasks) {
      clearAllTaskRecoveries()
      for (const task of useStore.getState().tasks) clearTaskExecution(task.id)
      setTasks([])
      await dbClearTasks()
      await clearImages()
      clearImageCaches()
      setTasks([])
      useStore.setState({
        agentConversations: [],
        activeAgentConversationId: null,
        supportPromptOpen: false,
        supportPromptSkippedForImportedData: false,
        imageSourceUrls: {},
      })
      await flushAgentConversations(true)
      clearInputImages()
      clearMaskDraft()
    }

    if (options.clearConfig) {
      const presetConfig = getPresetConfig()
      useStore.setState({
        dismissedPresetProfileIds: [],
        dismissedPresetProviderIds: [],
        dismissedCodexCliPrompts: [],
        supportPromptDismissed: false,
      })
      if (presetConfig) {
        useStore.setState({ settings: { ...DEFAULT_SETTINGS } })
        await setPresetImportedSettings(presetConfig)
      } else {
        setSettings({ ...DEFAULT_SETTINGS })
      }
      setParams({ ...DEFAULT_PARAMS })
    }

    if (options.clearTasks || options.clearConfig) {
      await resetLocalSyncBaseline({ clearTasks: options.clearTasks, clearConfig: options.clearConfig })
    }

    showToast(t('dataTransfer.selectedDataCleared'), 'success')
    return true
  }, () => {
    useStore.getState().showToast(t('dataTransfer.anotherDataOperationIsInProgressTry'), 'error')
    return false
  })
}

export interface ExportOptions {
  exportConfig?: boolean
  exportTasks?: boolean
}

export async function exportData(options: ExportOptions = { exportConfig: true, exportTasks: true }) {
  await runExclusiveDataOperation('export', async () => {
    // 导出全程可取消：网页版放弃后续下载，客户端丢弃正在写入的临时文件
    const signal = startDataProgress('export', true)
    let savedParts = 0
    try {
      const state = useStore.getState()
      if (options.exportTasks && hasActiveDataOperations(state.tasks, state.agentConversations, state.batchProgress)) throw new Error('有任务正在进行，完成或停止后再导出。')
      const tasks = options.exportTasks ? await getAllTasks() : []
      const { settings, agentConversations, favoriteCollections, defaultFavoriteCollectionId } = state
      const exportedAgentConversations = options.exportTasks ? getPersistableAgentConversations(agentConversations) : []
      const referencedImageIds = options.exportTasks ? collectReferencedImageIds(tasks, exportedAgentConversations) : null
      const imageIds = referencedImageIds?.size
        ? isTauri
          ? Array.from(await getExistingImageIds(Array.from(referencedImageIds)))
          : (await getAllImageIds()).filter((id) => referencedImageIds.has(id))
        : []
      const exportedAt = Date.now()
      const params = {
        options,
        exportedAt,
        settings,
        tasks,
        imageTasks: tasks,
        imageSourceUrls: state.imageSourceUrls,
        favoriteCollections,
        defaultFavoriteCollectionId,
        agentConversations: exportedAgentConversations,
      }
      // 进度回调中检查取消，逐张读取时也能及时中断
      const imageSizes = await getExportImageSizes(imageIds, (done) => {
        throwIfAborted(signal)
        updateDataProgress('统计图片', done, imageIds.length, 'image')
      })
      throwIfAborted(signal)
      const plan = getExportZipPlan(params, imageSizes)
      const backupId = `${exportedAt}`
      // 客户端分卷备份时先选择目录，一次写入全部分卷，替代浏览器的多文件下载
      if (isTauri && plan.length > 1) updateDataProgress('选择保存位置')
      const dir = isTauri && plan.length > 1 ? await pickSaveDir() : null
      if (isTauri && plan.length > 1 && !dir) return
      let savedPath = ''
      const imageTotal = plan.reduce((sum, part) => sum + part.imageIds.length, 0)
      let imagesRead = 0

      for (let index = 0; index < plan.length; index++) {
        const partNumber = index + 1
        const part = plan.length > 1 ? { position: partNumber, itemCount: plan.length } : null
        const readStage = part ? () => t('dataProgressDialog.readingImagesPart', part) : '读取图片'
        throwIfAborted(signal)
        const { images, thumbnailsByImageId } = await readExportImages(plan[index].imageIds, (done) => {
          throwIfAborted(signal)
          updateDataProgress(readStage, imagesRead + done, imageTotal, 'image')
        })
        imagesRead += plan[index].imageIds.length
        throwIfAborted(signal)
        updateDataProgress(part ? () => t('dataProgressDialog.packagingPart', part) : '打包')

        const result = await buildExportZip({
          ...params,
          tasks: plan[index].tasks,
          agentConversations: plan[index].agentConversations,
          images,
          thumbnailsByImageId,
          includeManifestData: plan[index].includeBaseData,
          backupPart: plan.length > 1 ? { id: backupId, index: partNumber, total: plan.length } : undefined,
        })
        const suffix = plan.length > 1 ? `_${String(plan.length).padStart(2, '0')}parts_part${String(partNumber).padStart(2, '0')}` : ''
        const fileName = `gpt-image-playground-backup_${formatExportFileTime(new Date(exportedAt))}${suffix}.zip`
        throwIfAborted(signal)
        const saveStage = part ? () => t('dataProgressDialog.savingFilesPart', part) : '保存文件'
        updateDataProgress(saveStage)
        const saveOpts: SaveOptions = { signal, onProgress: (written, total) => updateDataProgress(saveStage, written, total, 'byte') }
        if (dir) {
          await saveFileToDir(dir, result.bytes, fileName, saveOpts)
          savedParts++
          continue
        }
        // 客户端直接传字节给 Rust 写入，不再复制一份 Blob
        const saved = await saveFile(isTauri ? result.bytes : createExportBlob(result.bytes), fileName, saveOpts)
        if (!saved) return
        savedParts++
        savedPath = saved
        if (partNumber < plan.length) await new Promise((resolve) => setTimeout(resolve, 150))
      }
      const msg = dir
        ? t('dataTransfer.exportedZipFilesTo', { count: plan.length, path: dir.path })
        : plan.length > 1 ? t('dataTransfer.downloadingZipFilesIfBlockedAllowMultiple', { count: plan.length }) : isTauri ? t('dataTransfer.exportedTo', { savedPath }) : t('dataTransfer.dataExported')
      useStore.getState().showToast(msg, 'success')
    } catch (e) {
      if (signal.aborted) {
        useStore.getState().showToast(savedParts ? isTauri
          ? t('dataTransfer.exportCanceledYouCanDeleteTheIncomplete', { count: savedParts })
          : t('dataTransfer.exportCanceledYouCanDeleteTheIncomplete2', { count: savedParts }) : t('dataTransfer.exportCanceled'), 'info')
        return
      }
      console.error('exportData failed', e)
      const detail = e instanceof Error ? e.message.trim() : String(e).trim()
      useStore.getState().showToast(detail ? t('dataTransfer.exportFailed', { detail: translateSettingsMessage(detail) }) : t('dataTransfer.exportFailed2'), 'error')
    } finally {
      endDataProgress()
    }
  }, () => {
    useStore.getState().showToast(t('dataTransfer.anotherDataOperationIsInProgressTry'), 'error')
  })
}

export interface ImportOptions {
  importConfig?: boolean
  importTasks?: boolean
}

export async function setPresetImportedSettings(
  importedSettings: Partial<AppSettings> | unknown,
  transform?: (settings: AppSettings) => Partial<AppSettings>,
) {
  let updatedTasks: TaskRecord[] = []
  const references: NonNullable<AppState['pendingProfileReferences']> = {}
  useStore.setState((state) => {
    const presetIds = getPresetProfileIds()
    const presetProviderIds = getPresetProviderIds()
    const dismissedPresetProfileIds = state.dismissedPresetProfileIds.filter((id) => presetIds.has(id))
    const deletionPrevented = isPresetConfigDeletionPrevented()
    const remainingPresetProfiles = (getPresetConfig()?.profiles ?? state.settings.profiles)
      .filter((profile) => !dismissedPresetProfileIds.includes(profile.id))
    const dismissedPresetProviderIds = state.dismissedPresetProviderIds
      .filter((id) => presetProviderIds.has(id))
    const effectiveDismissedPresetProviderIds = dismissedPresetProviderIds
      .filter((id) => !isPresetProviderDeletionPrevented(id, remainingPresetProfiles))
    const merged = mergePresetImportedSettings(state.settings, importedSettings, {
      lockPresetParams: isPresetConfigParamsLocked(),
      dismissedPresetProfileIds: deletionPrevented ? [] : dismissedPresetProfileIds,
      dismissedPresetProviderIds: effectiveDismissedPresetProviderIds,
      previousPresetConfig: state.previousPresetConfig,
      usedPresetProfileIds: [
        ...state.tasks.flatMap((task) => task.apiProfileId ? [task.apiProfileId] : []),
        ...state.agentConversations.flatMap((conversation) => conversation.rounds.flatMap((round) => round.textProfile ? [round.textProfile.id] : [])),
      ],
    })
    const settings = normalizeSettings(enforcePresetConfigPolicy(
      normalizeSettings(transform?.(merged.settings) ?? merged.settings),
      { dismissedPresetProviderIds: effectiveDismissedPresetProviderIds },
    ))
    const ids = merged.migratedProfileIds
    const history: Partial<AppState> = {}
    if (ids.size) {
      const remapped = remapProfileHistory(state.tasks, state.agentConversations, (profileId, ...recordIds) => {
        const id = ids.get(profileId)
        if (id) references[JSON.stringify(recordIds)] = { from: profileId, to: id }
        return id
      })
      if (Object.keys(references).length) {
        Object.assign(history, remapped)
        history.pendingProfileReferences = { ...state.pendingProfileReferences, ...references }
        updatedTasks = remapped.tasks.filter((task, index) => task !== state.tasks[index])
      }
      const privacy = state.privacyMode
      const snapshotId = privacy?.inputSnapshot.reusedTaskApiProfileId
      if (privacy && snapshotId && ids.has(snapshotId)) {
        history.privacyMode = { ...privacy, inputSnapshot: { ...privacy.inputSnapshot, reusedTaskApiProfileId: ids.get(snapshotId)! } }
      }
    }
    const reusedId = ids.get(state.reusedTaskApiProfileId ?? '') ?? state.reusedTaskApiProfileId
    const shouldClearReusedProfile = reusedId && settings.activeProfileId === reusedId
    return {
      settings,
      ...history,
      previousPresetConfig: getPresetConfig() ? merged.presetConfig : null,
      dismissedPresetProfileIds,
      dismissedPresetProviderIds,
      reusedTaskApiProfileId: shouldClearReusedProfile ? null : reusedId,
      ...(shouldClearReusedProfile
        ? { reusedTaskApiProfileName: null, reusedTaskApiProfileMissing: false, reusedTaskApiModel: null }
        : {}),
    }
  })
  if (Object.keys(references).length) {
    try {
      await persistMigratedProfileHistory(updatedTasks)
      useStore.setState((state) => {
        const pending = Object.entries(state.pendingProfileReferences ?? {}).filter(([key, id]) => references[key] !== id)
        return { pendingProfileReferences: pending.length ? Object.fromEntries(pending) : undefined }
      })
    } catch (err) {
      console.warn('保存配置迁移后的历史记录失败', err)
      useStore.getState().showToast(t('dataTransfer.historicalConfigurationReferencesWillBeSavedOn'), 'warning')
    }
  }
}

export async function restoreExplicitPresetConfig(ids: { providerIds: string[], profileIds: string[] }) {
  const presetProviderIds = getPresetProviderIds()
  const presetProfileIds = getPresetProfileIds()
  const providerIds = ids.providerIds.filter((id) => presetProviderIds.has(id))
  const profileIds = ids.profileIds.filter((id) => presetProfileIds.has(id))
  if (!providerIds.length && !profileIds.length) return false

  const state = useStore.getState()
  for (const id of providerIds) state.restorePresetProvider(id)
  for (const id of profileIds) state.restorePresetProfile(id)
  const presetConfig = getPresetConfig()
  if (presetConfig) await setPresetImportedSettings(presetConfig)
  return true
}

function mergeImportedAgentConversations(current: AgentConversation[], imported: AgentConversation[]) {
  const merged = [...current]
  const indexes = new Map(merged.map((conversation, index) => [conversation.id, index]))

  for (const conversation of imported) {
    const index = indexes.get(conversation.id)
    if (index == null) {
      indexes.set(conversation.id, merged.length)
      merged.push(conversation)
    } else {
      merged[index] = conversation
    }
  }

  return merged
}

class ToastError extends Error {}

export async function importData(
  input: File | File[],
  options: ImportOptions = { importConfig: true, importTasks: true },
): Promise<boolean> {
  return runExclusiveDataOperation('import', async () => {
    // 只允许在解析备份阶段取消；开始写入后取消会留下半份数据
    const signal = startDataProgress('import', true)
    try {
      const state = useStore.getState()
      if (options.importTasks && hasActiveDataOperations(state.tasks, state.agentConversations, state.batchProgress)) throw new ToastError('有任务正在进行，完成或停止后再导入')
      const files = Array.isArray(input) ? input : [input]
      if (!files.length) throw new ToastError('没有选择备份文件')
      if (files.some((file) => file.size >= MAX_EXPORT_ZIP_BYTES)) {
        throw new ToastError('单个 ZIP 不能超过 2 GB，请使用分卷备份')
      }

      const selected = [] as Array<{ file: File; manifest: Awaited<ReturnType<typeof readExportZipManifest>> }>
      for (const [idx, file] of files.entries()) {
        updateDataProgress('解析备份', idx, files.length > 1 ? files.length : 0, files.length > 1 ? 'file' : undefined)
        const manifest = await readExportZipManifest(new Uint8Array(await file.arrayBuffer()), options.importTasks)
        selected.push({ file, manifest })
        throwIfAborted(signal)
      }
      const multipart = selected.some((part) => part.manifest.backupPart != null)
      if (multipart) {
        if (selected.some((part) => !part.manifest.backupPart)) throw new ToastError('不能同时选择分卷备份和普通备份')
        const first = selected[0].manifest.backupPart!
        const indexes = new Set(selected.map((part) => part.manifest.backupPart!.index))
        const validSet = selected.every((part) => {
          const backupPart = part.manifest.backupPart!
          return backupPart.id === first.id && backupPart.total === first.total && backupPart.index >= 1 && backupPart.index <= first.total
        })
        if (!validSet || indexes.size !== selected.length) throw new ToastError('所选分卷不属于同一份备份，或有重复')
        if (options.importTasks && (selected.length !== first.total || indexes.size !== first.total)) {
          throw new ToastError(`分卷不全，请一次选择全部 ${first.total} 个 ZIP`)
        }
        selected.sort((a, b) => a.manifest.backupPart!.index - b.manifest.backupPart!.index)
      }

      const settingsManifests = options.importConfig ? selected.filter((part) => part.manifest.settings) : []
      if (options.importConfig && !options.importTasks && !settingsManifests.length) throw new ToastError('这份备份里没有配置')
      for (const { manifest } of settingsManifests) {
        validateIncomingSettingsSafety(
          () => normalizeSettings(manifest.settings).profiles,
          manifest.settings?.customProviders,
          { sourceLabel: '备份中的配置', checkPresetOnly: true },
        )
      }
      const importedTasks = selected.flatMap((part) => part.manifest.tasks ?? [])
      const importedAgentConversations = selected.flatMap((part) => part.manifest.agentConversations ?? [])
      const hasTaskData = selected.some((part) => part.manifest.tasks != null || part.manifest.imageFiles != null)

      // 先关闭取消再检查，确保点了取消就不会进入写入阶段
      setDataProgressCancelable(false)
      throwIfAborted(signal)

      const importedImageIds: string[] = []
      if (options.importTasks && hasTaskData) {
        // 原图和缩略图合并计数，分片交替写入时进度条也只增不减
        const fileTotal = selected.reduce((sum, part) => sum + Object.keys(part.manifest.imageFiles ?? {}).length + Object.keys(part.manifest.thumbnailFiles ?? {}).length, 0)
        let filesDone = 0
        for (const [idx, part] of selected.entries()) {
          const readStage = selected.length > 1
            ? () => t('dataProgressDialog.readingBackupFile', { position: idx + 1, itemCount: selected.length })
            : '读取备份'
          updateDataProgress(readStage, filesDone, fileTotal, 'file')
          const { manifest, files: zipFiles } = await readExportZip(new Uint8Array(await part.file.arrayBuffer()))
          for (const [id, info] of Object.entries(manifest.imageFiles ?? {})) {
            // 先计入当前文件，写到最后一个时进度到 100%
            updateDataProgress('写入图片和缩略图', ++filesDone, fileTotal, 'file')
            const dataUrl = readExportZipFileAsDataUrl(zipFiles, info.path)
            if (!dataUrl) continue
            await putImage({
              id,
              dataUrl,
              createdAt: info.createdAt,
              source: info.source,
              width: info.width,
              height: info.height,
            })
            cacheImage(id, dataUrl)
            // 备份文件来自外部，只接受 http(s) 链接
            if (isHttpUrl(info.sourceUrl)) {
              const sourceUrl = info.sourceUrl
              useStore.setState((s) => ({ imageSourceUrls: { ...s.imageSourceUrls, [id]: sourceUrl } }))
            }
            importedImageIds.push(id)
          }

          for (const [id, info] of Object.entries(manifest.thumbnailFiles ?? {})) {
            updateDataProgress('写入图片和缩略图', ++filesDone, fileTotal, 'file')
            const thumbnailDataUrl = readExportZipFileAsDataUrl(zipFiles, info.path)
            if (!thumbnailDataUrl) continue
            await putImageThumbnail({
              id,
              thumbnailDataUrl,
              width: info.width,
              height: info.height,
              thumbnailVersion: info.thumbnailVersion,
            })
            cacheThumbnail(id, {
              src: thumbnailDataUrl,
              width: info.width,
              height: info.height,
              thumbnailVersion: info.thumbnailVersion,
            })
          }
        }

        updateDataProgress('写入任务和会话')
        for (const task of importedTasks) {
          await putTask(sanitizeIncomingTask(task))
        }

        const tasks = await getAllTasks()
        const state = useStore.getState()
        const importedFavoriteCollections = selected.flatMap((part) => part.manifest.favoriteCollections ?? [])
        const mergedFavorites = mergeFavoriteCollections(state.favoriteCollections, importedFavoriteCollections)
        const favoriteCollections = mergedFavorites.collections
        const importedDefaultFavoriteCollectionId = selected
          .map((part) => part.manifest.defaultFavoriteCollectionId)
          .find((id) => id === null || favoriteCollections.some((collection) => collection.id === id))
        const defaultFavoriteCollectionId = mergedFavorites.importedCollections.length
          ? resolveDefaultFavoriteCollectionId(favoriteCollections, importedDefaultFavoriteCollectionId)
          : state.defaultFavoriteCollectionId
        const normalizedAgentConversations = normalizeAgentConversations(importedAgentConversations)
          .filter((conversation) => !isEmptyAgentConversation(conversation))
        await applyTaskDomainState({
          tasks,
          tasksToPut: [],
          favoriteCollections,
          defaultFavoriteCollectionId,
          agentConversations: mergeImportedAgentConversations(state.agentConversations, normalizedAgentConversations),
          draftSourceConversations: normalizedAgentConversations,
          preferImportedActiveConversation: true,
          importedImageIds,
        })
      }

      if (settingsManifests.length) {
        const providerIds = new Set(settingsManifests.flatMap((part) =>
          part.manifest.settings?.customProviders?.map((provider) => provider.id) ?? [],
        ))
        const profileIds = new Set(settingsManifests.flatMap((part) =>
          part.manifest.settings?.profiles?.map((profile) => profile.id) ?? [],
        ))
        syncPresetVisibility(
          Array.from(profileIds, (id): [string, boolean] => [id, false]),
          Array.from(providerIds, (id): [string, boolean] => [id, false]),
        )
        const current = useStore.getState()
        const settings = settingsManifests.reduce(
          (current, part) => mergeImportedSettings(current, part.manifest.settings, { preserveInternalIds: true, importPreferences: true }),
          current.settings,
        )
        current.setSettings(settings)
      }

      let msg = t('dataTransfer.importComplete')
      if (options.importTasks && hasTaskData) {
        msg = t('dataTransfer.tasksImported', { count: importedTasks.length })
      } else if (settingsManifests.length) {
        msg = t('common.configurationImported')
      }

      useStore.getState().showToast(msg, 'success')
      return true
    } catch (e) {
      if (signal.aborted) {
        useStore.getState().showToast(t('dataTransfer.importCanceled'), 'info')
        return false
      }
      if (e instanceof ToastError) {
        useStore.getState().showToast(translateSettingsMessage(e.message), 'error')
        return false
      }
      console.error('importData failed', e)
      const dialog = createSettingsErrorDialog(t('dataTransfer.backupImportFailed'), e)
      if (options.importConfig && e instanceof SettingsConflictError) {
        dialog.message += '\n\n' + t('dataTransfer.clearIncludeConfigurationsToImportTasksAnd')
      }
      useStore.getState().setConfirmDialog(dialog)
      return false
    } finally {
      endDataProgress()
    }
  }, () => {
    useStore.getState().showToast(t('dataTransfer.anotherDataOperationIsInProgressTry'), 'error')
    return false
  })
}

export async function addImageFromFile(file: File): Promise<void> {
  const image = await createInputImageFromFile(file)
  if (!image) return
  useStore.getState().addInputImage(image)
}

export async function createInputImageFromFile(file: File): Promise<InputImage | null> {
  if (!file.type.startsWith('image/')) return null
  // 图像接口不接受 SVG 和 GIF，加入时就转成 PNG
  const dataUrl = await toApiInputImageDataUrl(await fileToDataUrl(file))
  const id = await storeImage(dataUrl, 'upload')
  cacheImage(id, dataUrl)
  // 本地添加的图片即使与链接添加的内容相同，也不再沿用当时的链接，以免提交已过期的链接
  forgetImageSourceUrl(id)
  return { id, dataUrl }
}

/** 添加图片到输入（右键菜单、添加链接）—— 支持 data/blob/http URL */
export async function addImageFromUrl(src: string): Promise<void> {
  const res = await apiFetch(src)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const blob = await res.blob()
  if (!blob.type.startsWith('image/')) throw new Error('不是有效的图片')
  // 图像接口不接受 SVG 和 GIF，加入时就转成 PNG
  const dataUrl = await toApiInputImageDataUrl(await blobToDataUrl(blob))
  const id = await storeImage(dataUrl, 'upload')
  cacheImage(id, dataUrl)
  // 内容相同的图片共用一个 id，记录最近一次添加的链接
  if (isHttpUrl(src)) useStore.setState((s) => ({ imageSourceUrls: { ...s.imageSourceUrls, [id]: src } }))
  useStore.getState().addInputImage({ id, dataUrl })
}
