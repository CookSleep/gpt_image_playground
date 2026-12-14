import type {
  AgentConversation,
  ApiProfile,
  AppSettings,
  CustomProviderDefinition,
  FavoriteCollection,
  TaskRecord,
} from '../types'
import { isEmptyAgentConversation, normalizeAgentConversations } from '../lib/agentConversationState'
import { getPersistableAgentConversations } from '../lib/agentResponseState'
import { updateDataProgress } from '../lib/dataProgress'
import { getAllAgentConversations, getAllImageIds, getAllTasks, putImage } from '../lib/db'
import { getExistingImageIds, payloadToDataUrl } from '../lib/dbTauri'
import { readLocalImageBytes } from '../lib/exportImages'
import { cacheImage } from '../lib/imageCache'
import { t } from '../lib/i18n'
import { collectReferencedImageIds } from '../lib/imageReferences'
import { isTauri } from '../lib/platform'
import {
  getPresetConfig,
  getPresetProfileIds,
  isPresetConfigDeletionPrevented,
  isPresetProviderDeletionPrevented,
} from '../lib/presetConfig'
import { sha256HexAsync } from '../lib/syncCrypto'
import {
  blobHashToRemoteKey,
  diffEntityMap,
  diffSingleton,
  extractSyncSettingsPreferences,
  hashConversationContent,
  hashEntity,
  resolveEntityMap,
  resolveSingleton,
  SYNC_FORMAT_VERSION,
  upgradeConversationBaseline,
  upgradePreferenceBaseline,
  type BaselineEntry,
  type SyncBaseline,
  type SyncDeltaFile,
  type SyncEntityRecord,
  type SyncImageMeta,
} from '../lib/syncModel'
import type { LocalSyncState, SyncDeleteEntityType } from '../lib/syncStateStorage'
import type { SyncStorage } from '../lib/syncStorage'
import { isHttpUrl } from '../providers/imagePipeline'
import { BUILT_IN_PROVIDER_IDS, createDefaultOpenAIProfile, DEFAULT_OPENAI_PROFILE_ID, isDefaultOpenAIProfile } from '../providers/profileConfig'
import { deleteUnreferencedImageIds } from '../store/helpers'
import { getPersistableTask } from '../store/persistence'
import {
  LOCAL_ONLY_SETTING_KEYS,
  SYNC_PREFERENCE_SETTING_KEYS,
  normalizeSettings,
  pickSettingFields,
  stripProfileDefaultFlag,
} from '../store/settingsSchema'
import { useStore } from '../store/state'
import { BLOB_HASH_RE, runWithConcurrency, type RemoteDomainPull } from './cloudSyncRemote'
import {
  applyTaskDomainState,
  isSamePresetTarget,
  sanitizeIncomingTask,
  syncPresetVisibility,
  validateIncomingSettingsSafety,
} from './dataApply'

export interface TaskDomainApplyPayload {
  tasks: TaskRecord[]
  tasksToPut: TaskRecord[]
  deletedTaskIds: string[]
  preDownloadTasksById: Map<string, TaskRecord>
  favoriteCollections: FavoriteCollection[]
  defaultFavoriteCollectionId: string | null
  agentConversations: AgentConversation[]
  deletedConversationIds: string[]
  preDownloadConversationsById: Map<string, AgentConversation>
  remoteUpdatedTaskIds: Set<string>
  remoteUpdatedConversationIds: Set<string>
  imageSourceUrlsPatch: Record<string, string>
  importedImageIds: string[]
}

export interface TaskDomainReconcileResult {
  baselinePatch: Pick<SyncBaseline, 'tasks' | 'favoriteCollections' | 'favoriteMeta' | 'agentConversations'>
  applyPayload: TaskDomainApplyPayload
  outboundDelta: SyncDeltaFile | null
  uploadedTasks: number
  downloadedTasks: number
  uploadedImages: number
  downloadedImages: number
  hasEntityChanges: boolean
  activeRemoteImages: Record<string, SyncImageMeta>
  cloudBlobsToDelete: string[]
}

export interface SettingsDomainReconcileResult {
  baselinePatch: Pick<SyncBaseline, 'profiles' | 'customProviders' | 'settingsPrefs'>
  mergedSettings: AppSettings | null
  settingsUpdated: boolean
  outboundDelta: SyncDeltaFile | null
}

function reconcileEntityMap<T>(
  domain: SyncDeleteEntityType,
  local: Record<string, T>,
  remote: Record<string, SyncEntityRecord<T>>,
  state: LocalSyncState,
  bumpHlc: () => string,
  hashValue: (value: T) => string = hashEntity,
  baselineOverride?: Record<string, BaselineEntry>,
) {
  const baseline = baselineOverride ?? state.baseline[domain]
  const diff = diffEntityMap(local, baseline, bumpHlc, state.pendingDeletes[domain], hashValue)
  return resolveEntityMap(local, baseline, diff, remote, { preferRemoteOnFirstSyncConflict: true, hashValue })
}

function hasAnyEntityRecord<T>(map: Record<string, SyncEntityRecord<T>> | undefined): boolean {
  return Boolean(map && Object.keys(map).length > 0)
}

function sanitizeRemoteProfilesMap(
  raw: Record<string, SyncEntityRecord<ApiProfile>> | undefined,
): Record<string, SyncEntityRecord<ApiProfile>> {
  if (!raw) return {}
  const out: Record<string, SyncEntityRecord<ApiProfile>> = {}
  for (const [id, rec] of Object.entries(raw)) {
    out[id] = rec.value ? { ...rec, value: stripProfileDefaultFlag(rec.value) } : rec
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

export async function reconcileTaskDomainAndImages({
  storage,
  taskPull,
  localSync,
  activeVaultId,
  needFullBlobVerify,
  concurrency,
  signal,
  bumpHlc,
  knownRemoteBlobs,
  favoriteCollections,
  defaultFavoriteCollectionId,
  imageSourceUrls,
}: {
  storage: SyncStorage
  taskPull: RemoteDomainPull
  localSync: LocalSyncState
  activeVaultId: string | null
  needFullBlobVerify: boolean
  concurrency: number
  signal: AbortSignal
  bumpHlc: () => string
  knownRemoteBlobs: Set<string>
  favoriteCollections: FavoriteCollection[]
  defaultFavoriteCollectionId: string | null
  imageSourceUrls: Record<string, string>
}): Promise<TaskDomainReconcileResult> {
  const storedTasks = (await getAllTasks())
    .filter((task) => task.status !== 'running')
    .map(getPersistableTask)
  const storedConversations = getPersistableAgentConversations(
    normalizeAgentConversations(await getAllAgentConversations()).filter((conv) => !isEmptyAgentConversation(conv)),
  )
  const localTaskMap = Object.fromEntries(storedTasks.map((t) => [t.id, t]))
  const preDownloadTasksById = new Map(storedTasks.map((t) => [t.id, t]))
  const localFavMap = Object.fromEntries(favoriteCollections.map((c) => [c.id, c]))
  const localConvMap = Object.fromEntries(storedConversations.map((c) => [c.id, c]))
  const preDownloadConversationsById = new Map(storedConversations.map((c) => [c.id, c]))

  const taskRes = reconcileEntityMap('tasks', localTaskMap, taskPull.changes.tasks, localSync, bumpHlc)
  const favRes = reconcileEntityMap('favoriteCollections', localFavMap, taskPull.changes.favoriteCollections, localSync, bumpHlc)
  const localFavMetaDiff = diffSingleton(
    { defaultFavoriteCollectionId },
    localSync.baseline.favoriteMeta,
    bumpHlc,
  )
  const favMetaRes = resolveSingleton(
    { defaultFavoriteCollectionId },
    localSync.baseline.favoriteMeta,
    localFavMetaDiff,
    taskPull.changes.favoriteMeta,
  )
  const convBaseline = upgradeConversationBaseline(storedConversations, localSync.baseline.agentConversations).baseline
  const convRes = reconcileEntityMap('agentConversations', localConvMap, taskPull.changes.agentConversations, localSync, bumpHlc, hashConversationContent, convBaseline)

  const sanitizedTasksMap: Record<string, TaskRecord> = {}
  for (const [id, task] of Object.entries(taskRes.items)) {
    sanitizedTasksMap[id] = sanitizeIncomingTask(task)
  }
  const mergedTasksList = Object.values(sanitizedTasksMap).sort((a, b) => b.createdAt - a.createdAt)
  const deletedTaskIds = Object.keys(localTaskMap).filter((id) => !(id in sanitizedTasksMap))
  const deletedConversationIds = Object.keys(localConvMap).filter((id) => !(id in convRes.items))
  const tasksToPut = Array.from(taskRes.remoteUpdatedIds)
    .map((id) => sanitizedTasksMap[id])
    .filter((task): task is TaskRecord => Boolean(task))

  const mergedFavoriteCollections = Object.values(favRes.items).sort((a, b) => a.createdAt - b.createdAt)
  const mergedAgentConversations = normalizeAgentConversations(Object.values(convRes.items))
    .filter((conv) => !isEmptyAgentConversation(conv))
    .sort((a, b) => b.updatedAt - a.updatedAt)

  const outboundReferencedImageIds = collectReferencedImageIds(
    Object.values(taskRes.outbound).map((r) => r.value).filter((v): v is TaskRecord => Boolean(v)),
    Object.values(convRes.outbound).map((r) => r.value).filter((v): v is AgentConversation => Boolean(v)),
  )
  const allMergedReferencedIds = collectReferencedImageIds(mergedTasksList, mergedAgentConversations)
  const allReferencedList = Array.from(new Set([...outboundReferencedImageIds, ...allMergedReferencedIds]))
  const localImageIds = isTauri
    ? await getExistingImageIds(allReferencedList)
    : new Set(await getAllImageIds())

  const imageSourceUrlsPatch: Record<string, string> = {}
  for (const id of allMergedReferencedIds) {
    const remoteSourceUrl = taskPull.changes.images[id]?.sourceUrl
    // 压实快照会重复携带旧链接，本机清除后只回填远端新链接。
    if (!imageSourceUrls[id] && isHttpUrl(remoteSourceUrl) && remoteSourceUrl !== localSync.remoteImages[id]?.sourceUrl) {
      imageSourceUrlsPatch[id] = remoteSourceUrl
    }
  }

  const remoteImagesMap: Record<string, SyncImageMeta> = {
    ...localSync.remoteImages,
    ...taskPull.changes.images,
  }
  const imagesToUploadMeta: Record<string, SyncImageMeta> = {}
  const uploadSourceIds = needFullBlobVerify ? allMergedReferencedIds : outboundReferencedImageIds
  const uploadCandidates = Array.from(uploadSourceIds).filter((id) => localImageIds.has(id))
  const missingOutboundImageIds = Array.from(outboundReferencedImageIds).filter(
    (id) => !localImageIds.has(id) && !remoteImagesMap[id],
  )
  if (missingOutboundImageIds.length) {
    throw new Error(t('cloudSync.missingLocalImageAborted', { imageId: missingOutboundImageIds[0].slice(0, 12) }))
  }

  let uploadedImages = 0
  if (uploadCandidates.length) {
    let uploadedDone = 0
    updateDataProgress('上传图片', 0, uploadCandidates.length, 'image')
    await runWithConcurrency(uploadCandidates, concurrency, signal, async (imageId, workerSignal) => {
      const binary = await readLocalImageBytes(imageId)
      if (!binary) {
        if (!remoteImagesMap[imageId]) {
          throw new Error(t('cloudSync.missingLocalImageAborted', { imageId: imageId.slice(0, 12) }))
        }
        return
      }
      const blobHash = await sha256HexAsync(binary.bytes)
      const effectiveSourceUrl = imageSourceUrls[imageId] || imageSourceUrlsPatch[imageId]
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
      if (outboundReferencedImageIds.has(imageId) || !remoteImagesMap[imageId]) {
        imagesToUploadMeta[imageId] = meta
        remoteImagesMap[imageId] = meta
      }

      if (!knownRemoteBlobs.has(blobHash)) {
        const remoteKey = blobHashToRemoteKey(blobHash)
        const exists = await storage.head(remoteKey, workerSignal)
        if (!exists) {
          await storage.put(remoteKey, binary.bytes, binary.mime || 'application/octet-stream', workerSignal)
          uploadedImages++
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

  let downloadedImages = 0
  const importedImageIds: string[] = []
  if (missingImageMetas.length) {
    let downloadDone = 0
    updateDataProgress('下载图片', 0, missingImageMetas.length, 'image')
    await runWithConcurrency(missingImageMetas, concurrency, signal, async (meta, workerSignal) => {
      const remoteKey = blobHashToRemoteKey(meta.blobHash)
      const bytes = await storage.get(remoteKey, workerSignal)
      if (!bytes) throw new Error(t('cloudSync.missingRemoteImageAborted', { hash: meta.blobHash.slice(0, 12) }))
      const actualHash = await sha256HexAsync(bytes)
      if (actualHash !== meta.blobHash) {
        throw new Error(t('cloudSync.remoteImageChecksumFailed', { hash: meta.blobHash.slice(0, 12) }))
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
      downloadedImages++
      updateDataProgress('下载图片', ++downloadDone, missingImageMetas.length, 'image')
    })
  }

  const hasOutboundTasks = hasAnyEntityRecord(taskRes.outbound)
    || hasAnyEntityRecord(favRes.outbound)
    || Boolean(favMetaRes.outbound)
    || hasAnyEntityRecord(convRes.outbound)
    || Object.keys(imagesToUploadMeta).length > 0

  const outboundDelta: SyncDeltaFile | null = hasOutboundTasks
    ? {
      formatVersion: SYNC_FORMAT_VERSION,
      kind: 'delta',
      deviceId: localSync.deviceId,
      ...(activeVaultId ? { vaultId: activeVaultId } : {}),
      hlc: bumpHlc(),
      createdAt: Date.now(),
      changes: {
        tasks: taskRes.outbound,
        favoriteCollections: favRes.outbound,
        ...(favMetaRes.outbound ? { favoriteMeta: favMetaRes.outbound } : {}),
        agentConversations: convRes.outbound,
        images: imagesToUploadMeta,
      },
    }
    : null

  // 本机本次确实发出了任务或会话删除、且未丢失已有基线记录时，顺手计算已无存活引用的云端原图以便自动清理
  let cloudBlobsToDelete: string[] = []
  const hasOutboundRecordDeletion = Object.values(taskRes.outbound).some((r) => r.deleted)
    || Object.values(convRes.outbound).some((r) => r.deleted)
  if (hasOutboundRecordDeletion) {
    const allLiveBaselinePresent = Object.entries(taskRes.baseline).every(([id, entry]) => entry.deleted || id in sanitizedTasksMap)
      && Object.entries(convRes.baseline).every(([id, entry]) => entry.deleted || id in convRes.items)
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

  return {
    baselinePatch: {
      tasks: taskRes.baseline,
      favoriteCollections: favRes.baseline,
      favoriteMeta: favMetaRes.baseline,
      agentConversations: convRes.baseline,
    },
    applyPayload: {
      tasks: mergedTasksList,
      tasksToPut,
      deletedTaskIds,
      preDownloadTasksById,
      favoriteCollections: mergedFavoriteCollections,
      defaultFavoriteCollectionId: favMetaRes.value.defaultFavoriteCollectionId,
      agentConversations: mergedAgentConversations,
      deletedConversationIds,
      preDownloadConversationsById,
      remoteUpdatedTaskIds: taskRes.remoteUpdatedIds,
      remoteUpdatedConversationIds: convRes.remoteUpdatedIds,
      imageSourceUrlsPatch,
      importedImageIds,
    },
    outboundDelta,
    uploadedTasks: Object.values(taskRes.outbound).filter((rec) => !rec.deleted).length,
    downloadedTasks: taskRes.remoteUpdatedIds.size,
    uploadedImages,
    downloadedImages,
    hasEntityChanges: taskRes.changed || favRes.changed || favMetaRes.changed || convRes.changed,
    activeRemoteImages,
    cloudBlobsToDelete,
  }
}

export async function applySyncedTaskDomain(payload: TaskDomainApplyPayload): Promise<void> {
  await applyTaskDomainState({
    tasks: payload.tasks,
    tasksToPut: payload.tasksToPut,
    deletedTaskIds: payload.deletedTaskIds,
    favoriteCollections: payload.favoriteCollections,
    defaultFavoriteCollectionId: payload.defaultFavoriteCollectionId,
    agentConversations: payload.agentConversations,
    deletedConversationIds: payload.deletedConversationIds,
    hiddenTaskIdsToAdd: payload.remoteUpdatedTaskIds,
    hiddenConversationIdsToAdd: payload.remoteUpdatedConversationIds,
    imageSourceUrlsPatch: payload.imageSourceUrlsPatch,
    importedImageIds: payload.importedImageIds,
  })

  // 仅清理本次远端删除任务/会话释放、且本地不再被引用的图片
  if (payload.deletedTaskIds.length || payload.deletedConversationIds.length) {
    const releasedTasks = payload.deletedTaskIds
      .map((id) => payload.preDownloadTasksById.get(id))
      .filter((t): t is TaskRecord => Boolean(t))
    const releasedConvs = payload.deletedConversationIds
      .map((id) => payload.preDownloadConversationsById.get(id))
      .filter((c): c is AgentConversation => Boolean(c))
    const releasedImageIds = Array.from(collectReferencedImageIds(releasedTasks, releasedConvs))
    if (releasedImageIds.length) await deleteUnreferencedImageIds(releasedImageIds)
  }
}

export function reconcileSettingsDomain({
  rawSettings,
  settingsPull,
  localSync,
  activeVaultId,
  bumpHlc,
}: {
  rawSettings: AppSettings
  settingsPull: RemoteDomainPull
  localSync: LocalSyncState
  activeVaultId: string | null
  bumpHlc: () => string
}): SettingsDomainReconcileResult {
  const currentSettings = normalizeSettings(rawSettings)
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

  // 占位与预置共用 ID 时，预置策略会把它当作已恢复的配置。
  const placeholder = createDefaultOpenAIProfile()
  for (let suffix = 2; presetProfileIds.has(placeholder.id); suffix++) {
    placeholder.id = `${DEFAULT_OPENAI_PROFILE_ID}-${suffix}`
  }
  const isFirstSettingsSync = Object.keys(localSync.baseline.profiles).length === 0
  const localProfiles = Object.fromEntries(currentSettings.profiles
    .filter((p) => {
      // 已同步的配置即使为空，也可能是用户主动清空了密钥。
      const entry = localSync.baseline.profiles[p.id]
      return (entry && !entry.deleted) || !isDefaultOpenAIProfile(p, placeholder.id)
    })
    .map((p) => [p.id, stripProfileDefaultFlag(p)]))
  const localProviders = Object.fromEntries(currentSettings.customProviders.map((p) => [p.id, p]))
  const localPrefs = extractSyncSettingsPreferences(currentSettings)

  const profileRes = reconcileEntityMap('profiles', localProfiles, remoteProfiles, localSync, bumpHlc)
  const providerRes = reconcileEntityMap('customProviders', localProviders, remoteProviders, localSync, bumpHlc)
  const prefsBaseline = upgradePreferenceBaseline(localPrefs, localSync.baseline.settingsPrefs)
  const localPrefsDiff = diffSingleton(localPrefs, prefsBaseline, bumpHlc)
  const prefsRes = resolveSingleton(localPrefs, prefsBaseline, localPrefsDiff, settingsPull.changes.settingsPrefs)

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
        ...stripProfileDefaultFlag(preset),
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
  const settingsUpdated = profileRes.changed || providerRes.changed || prefsRes.changed || presetRefreshed
  const mergedSettings = settingsUpdated
    ? normalizeSettings({
      ...currentSettings,
      ...prefsRes.value,
      customProviders: nextProviders,
      // 空数组会触发旧版配置迁移，沿用已删配置的顶层地址和密钥。
      profiles: nextProfiles.length ? nextProfiles : [placeholder],
      ...pickSettingFields(currentSettings, LOCAL_ONLY_SETTING_KEYS),
    })
    : null

  const hasOutboundSettings = hasAnyEntityRecord(profileRes.outbound)
    || hasAnyEntityRecord(providerRes.outbound)
    || Boolean(prefsRes.outbound)

  const outboundDelta: SyncDeltaFile | null = hasOutboundSettings
    ? {
      formatVersion: SYNC_FORMAT_VERSION,
      kind: 'delta',
      deviceId: localSync.deviceId,
      ...(activeVaultId ? { vaultId: activeVaultId } : {}),
      hlc: bumpHlc(),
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
    : null

  return {
    baselinePatch: {
      profiles: profileRes.baseline,
      customProviders: providerRes.baseline,
      settingsPrefs: { ...prefsRes.baseline, keys: SYNC_PREFERENCE_SETTING_KEYS },
    },
    mergedSettings,
    settingsUpdated,
    outboundDelta,
  }
}

export function applySyncedSettingsAndCalibrateBaseline(
  mergedSettings: AppSettings,
  baseline: SyncBaseline,
): SyncBaseline {
  syncPresetVisibility(
    Object.entries(baseline.profiles).map(([id, entry]) => [id, Boolean(entry.deleted)]),
    Object.entries(baseline.customProviders).map(([id, entry]) => [id, Boolean(entry.deleted)]),
  )
  useStore.getState().setSettings(mergedSettings)
  const settled = normalizeSettings(useStore.getState().settings)

  const calibratedProfiles = { ...baseline.profiles }
  for (const profile of settled.profiles) {
    const existing = calibratedProfiles[profile.id]
    if (existing && !existing.deleted) {
      calibratedProfiles[profile.id] = { hlc: existing.hlc, hash: hashEntity(stripProfileDefaultFlag(profile)) }
    }
  }
  const calibratedProviders = { ...baseline.customProviders }
  for (const provider of settled.customProviders) {
    const existing = calibratedProviders[provider.id]
    if (existing) {
      calibratedProviders[provider.id] = { hlc: existing.hlc, hash: hashEntity(provider) }
    }
  }
  return {
    ...baseline,
    profiles: calibratedProfiles,
    customProviders: calibratedProviders,
    settingsPrefs: baseline.settingsPrefs
      ? { ...baseline.settingsPrefs, hash: hashEntity(extractSyncSettingsPreferences(settled)) }
      : undefined,
  }
}
