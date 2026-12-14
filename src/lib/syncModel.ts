import { gunzipSync, gzipSync, strFromU8, strToU8 } from 'fflate'
import type { AgentConversation, ApiProfile, AppSettings, CustomProviderDefinition, FavoriteCollection, TaskRecord } from '../types'
import {
  DEFAULT_SETTINGS,
  pickSettingFields,
  SYNC_PREFERENCE_SETTING_KEYS,
  type SyncPreferenceSettingKey,
} from '../store/settingsSchema'
import { isRecord } from './isRecord'
import { sha256Hex } from './syncCrypto'

export const SYNC_FORMAT_VERSION = 1
/** 删除墓碑保留时长（90 天），超过此时间在压实与基线更新时自动回收 */
export const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000

export type SyncLockAction = 'sync' | 'gc' | 'clear'

export interface SyncMetaLock {
  action: SyncLockAction
  deviceId: string
  lockedAt: number
}

export interface SyncMetaFile {
  formatVersion: number
  createdAt: number
  vaultId?: string
  blobsGcAt?: number
  lock?: SyncMetaLock
}

export interface SyncImageMeta {
  id: string
  blobHash: string
  mime: string
  width?: number
  height?: number
  source?: 'upload' | 'generated' | 'mask'
  createdAt?: number
  sourceUrl?: string
}

export interface SyncEntityRecord<T> {
  hlc: string
  deleted?: boolean
  value?: T
}

export interface SyncFavoriteMeta {
  defaultFavoriteCollectionId: string | null
}

/** 参与同步的全局偏好设置，不含仅本机有效字段与同步凭据 */
export type SyncSettingsPreferences = Pick<AppSettings, SyncPreferenceSettingKey> & {
  profileOrder?: string[]
}

export interface SyncChangeSet {
  tasks: Record<string, SyncEntityRecord<TaskRecord>>
  favoriteCollections: Record<string, SyncEntityRecord<FavoriteCollection>>
  favoriteMeta?: SyncEntityRecord<SyncFavoriteMeta>
  agentConversations: Record<string, SyncEntityRecord<AgentConversation>>
  images: Record<string, SyncImageMeta>
  profiles?: Record<string, SyncEntityRecord<ApiProfile>>
  customProviders?: Record<string, SyncEntityRecord<CustomProviderDefinition>>
  settingsPrefs?: SyncEntityRecord<SyncSettingsPreferences>
}

export interface SyncDeltaFile {
  formatVersion: number
  kind: 'delta'
  deviceId: string
  vaultId?: string
  hlc: string
  createdAt: number
  changes: SyncChangeSet
}

export interface SyncSnapshotFile {
  formatVersion: number
  kind: 'snapshot'
  deviceId: string
  vaultId?: string
  hlc: string
  createdAt: number
  coveredDeltas: string[]
  state: SyncChangeSet
}

export interface BaselineEntry {
  hlc: string
  hash: string
  deleted?: boolean
}

export interface SyncBaseline {
  tasks: Record<string, BaselineEntry>
  favoriteCollections: Record<string, BaselineEntry>
  favoriteMeta?: BaselineEntry
  agentConversations: Record<string, BaselineEntry>
  profiles: Record<string, BaselineEntry>
  customProviders: Record<string, BaselineEntry>
  settingsPrefs?: BaselineEntry & { keys?: string[] }
}

export function createEmptyChangeSet(): SyncChangeSet {
  return {
    tasks: {},
    favoriteCollections: {},
    agentConversations: {},
    images: {},
  }
}

export function createEmptyBaseline(): SyncBaseline {
  return {
    tasks: {},
    favoriteCollections: {},
    agentConversations: {},
    profiles: {},
    customProviders: {},
  }
}

// ===== 混合逻辑时钟（HLC） =====
// 格式：<13位十进制毫秒>-<4位十六进制计数>-<deviceId>，可直接按字典序比较。

interface ParsedHlc {
  wall: number
  counter: number
  deviceId: string
}

const MAX_WALL_MS = 9_999_999_999_999
const MAX_COUNTER = 0xffff

export function formatHlc(wall: number, counter: number, deviceId: string): string {
  const clampedWall = Math.max(0, Math.min(MAX_WALL_MS, Math.trunc(wall)))
  const clampedCounter = Math.max(0, Math.min(MAX_COUNTER, Math.trunc(counter)))
  return `${String(clampedWall).padStart(13, '0')}-${clampedCounter.toString(16).padStart(4, '0')}-${deviceId}`
}

export function parseHlc(hlc: string | null | undefined): ParsedHlc | null {
  if (typeof hlc !== 'string') return null
  const match = /^(\d{13})-([0-9a-f]{4})-([a-zA-Z0-9_-]+)$/.exec(hlc)
  if (!match) return null
  return {
    wall: Number(match[1]),
    counter: parseInt(match[2], 16),
    deviceId: match[3],
  }
}

export function compareHlc(a: string, b: string): number {
  if (a === b) return 0
  return a < b ? -1 : 1
}

export function nextHlc(lastHlc: string | null, deviceId: string, now = Date.now()): string {
  const prev = parseHlc(lastHlc)
  if (!prev) return formatHlc(now, 0, deviceId)
  if (now > prev.wall) return formatHlc(now, 0, deviceId)
  if (prev.counter < MAX_COUNTER) return formatHlc(prev.wall, prev.counter + 1, deviceId)
  return formatHlc(prev.wall + 1, 0, deviceId)
}

export function receiveHlc(localHlc: string | null, remoteHlc: string, deviceId: string, now = Date.now()): string {
  const local = parseHlc(localHlc)
  const remote = parseHlc(remoteHlc)
  if (!remote) return nextHlc(localHlc, deviceId, now)
  const localWall = local?.wall ?? 0
  const maxWall = Math.max(now, localWall, remote.wall)
  if (maxWall === localWall && maxWall === remote.wall) {
    const counter = Math.max(local?.counter ?? 0, remote.counter) + 1
    return counter <= MAX_COUNTER ? formatHlc(maxWall, counter, deviceId) : formatHlc(maxWall + 1, 0, deviceId)
  }
  if (maxWall === localWall) {
    const counter = (local?.counter ?? 0) + 1
    return counter <= MAX_COUNTER ? formatHlc(maxWall, counter, deviceId) : formatHlc(maxWall + 1, 0, deviceId)
  }
  if (maxWall === remote.wall) {
    const counter = remote.counter + 1
    return counter <= MAX_COUNTER ? formatHlc(maxWall, counter, deviceId) : formatHlc(maxWall + 1, 0, deviceId)
  }
  return formatHlc(maxWall, 0, deviceId)
}

// ===== 稳定序列化与哈希 =====

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? 'null' : stableStringify(item))).join(',')}]`
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).filter((k) => record[k] !== undefined).sort()
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`
}

export function hashEntity(value: unknown): string {
  return sha256Hex(stableStringify(value))
}

export function hashConversationContent(conversation: AgentConversation): string {
  const { activeRoundId, visitedRoundIds, ...content } = conversation
  return `content:${hashEntity(content)}`
}

/** 将旧版整条会话哈希无损升级为内容哈希，保留原时钟。 */
export function upgradeConversationBaseline(
  conversations: Iterable<AgentConversation>,
  baseline: Record<string, BaselineEntry>,
): Record<string, BaselineEntry> {
  let next = baseline
  for (const conversation of conversations) {
    const entry = baseline[conversation.id]
    if (!entry || entry.deleted || entry.hash.startsWith('content:')) continue
    if (entry.hash !== hashEntity(conversation)) continue
    if (next === baseline) next = { ...baseline }
    next[conversation.id] = { ...entry, hash: hashConversationContent(conversation) }
  }
  return next
}

// ===== 实体 Diff 与 LWW 合并 =====

/**
 * 对比当前本地实体与基线，仅检测新增与修改；删除必须由显式删除标记 pendingDeletes 提供，
 * 避免浏览器单方面清理 IndexedDB 时误判为批量删除。
 */
export function diffEntityMap<T>(
  current: Record<string, T>,
  baseline: Record<string, BaselineEntry>,
  bumpHlc: () => string,
  pendingDeletes: Record<string, string> = {},
  hashValue: (value: T) => string = hashEntity,
): Record<string, SyncEntityRecord<T>> {
  const changes: Record<string, SyncEntityRecord<T>> = {}

  for (const [id, value] of Object.entries(current)) {
    const hash = hashValue(value)
    const prev = baseline[id]
    if (!prev || prev.deleted || prev.hash !== hash) {
      changes[id] = { hlc: bumpHlc(), value }
    }
  }

  for (const [id, deleteHlc] of Object.entries(pendingDeletes)) {
    if (id in current) continue
    if (!parseHlc(deleteHlc)) continue
    const prev = baseline[id]
    if (!prev || !prev.deleted || compareHlc(deleteHlc, prev.hlc) > 0) {
      changes[id] = { hlc: deleteHlc, deleted: true }
    }
  }

  return changes
}

/** 清理早于保留窗口的已同步删除墓碑，防止墓碑无限增长 */
export function pruneExpiredTombstones<T extends { hlc: string; deleted?: boolean }>(
  map: Record<string, T>,
  now = Date.now(),
  ttlMs = TOMBSTONE_TTL_MS,
): Record<string, T> {
  const cutoff = now - ttlMs
  const out: Record<string, T> = {}
  for (const [id, entry] of Object.entries(map)) {
    if (entry.deleted) {
      const parsed = parseHlc(entry.hlc)
      if (!parsed || parsed.wall < cutoff) continue
    }
    out[id] = entry
  }
  return out
}

export function pruneChangeSetTombstones(
  changes: SyncChangeSet,
  now = Date.now(),
  ttlMs = TOMBSTONE_TTL_MS,
): SyncChangeSet {
  return {
    tasks: pruneExpiredTombstones(changes.tasks, now, ttlMs),
    favoriteCollections: pruneExpiredTombstones(changes.favoriteCollections, now, ttlMs),
    ...(changes.favoriteMeta ? { favoriteMeta: changes.favoriteMeta } : {}),
    agentConversations: pruneExpiredTombstones(changes.agentConversations, now, ttlMs),
    images: changes.images,
    ...(changes.profiles ? { profiles: pruneExpiredTombstones(changes.profiles, now, ttlMs) } : {}),
    ...(changes.customProviders ? { customProviders: pruneExpiredTombstones(changes.customProviders, now, ttlMs) } : {}),
    ...(changes.settingsPrefs ? { settingsPrefs: changes.settingsPrefs } : {}),
  }
}

export function pruneSyncBaseline(baseline: SyncBaseline, now = Date.now(), ttlMs = TOMBSTONE_TTL_MS): SyncBaseline {
  return {
    ...baseline,
    tasks: pruneExpiredTombstones(baseline.tasks, now, ttlMs),
    favoriteCollections: pruneExpiredTombstones(baseline.favoriteCollections, now, ttlMs),
    agentConversations: pruneExpiredTombstones(baseline.agentConversations, now, ttlMs),
    profiles: pruneExpiredTombstones(baseline.profiles, now, ttlMs),
    customProviders: pruneExpiredTombstones(baseline.customProviders, now, ttlMs),
  }
}

export function diffSingleton<T>(
  current: T,
  baseline: BaselineEntry | undefined,
  bumpHlc: () => string,
): SyncEntityRecord<T> | undefined {
  const hash = hashEntity(current)
  if (!baseline || baseline.deleted || baseline.hash !== hash) {
    return { hlc: bumpHlc(), value: current }
  }
  return undefined
}

export function mergeEntityChangeRecord<T>(
  target: Record<string, SyncEntityRecord<T>>,
  incoming: Record<string, SyncEntityRecord<T>> | undefined,
) {
  if (!incoming) return
  for (const [id, record] of Object.entries(incoming)) {
    if (!parseHlc(record?.hlc)) continue
    const existing = target[id]
    if (!existing || compareHlc(record.hlc, existing.hlc) > 0) {
      target[id] = record
    }
  }
}

export function mergeSingletonRecord<T>(
  existing: SyncEntityRecord<T> | undefined,
  incoming: SyncEntityRecord<T> | undefined,
): SyncEntityRecord<T> | undefined {
  if (!incoming || !parseHlc(incoming.hlc)) return existing
  if (!existing || compareHlc(incoming.hlc, existing.hlc) > 0) return incoming
  return existing
}

export function mergeChangeSets(base: SyncChangeSet, incoming: SyncChangeSet): SyncChangeSet {
  const merged: SyncChangeSet = {
    tasks: { ...base.tasks },
    favoriteCollections: { ...base.favoriteCollections },
    favoriteMeta: base.favoriteMeta,
    agentConversations: { ...base.agentConversations },
    images: { ...base.images },
    ...(base.profiles ? { profiles: { ...base.profiles } } : {}),
    ...(base.customProviders ? { customProviders: { ...base.customProviders } } : {}),
    ...(base.settingsPrefs ? { settingsPrefs: base.settingsPrefs } : {}),
  }

  mergeEntityChangeRecord(merged.tasks, incoming.tasks)
  mergeEntityChangeRecord(merged.favoriteCollections, incoming.favoriteCollections)
  merged.favoriteMeta = mergeSingletonRecord(merged.favoriteMeta, incoming.favoriteMeta)
  mergeEntityChangeRecord(merged.agentConversations, incoming.agentConversations)
  for (const [id, meta] of Object.entries(incoming.images ?? {})) {
    if (meta?.id && meta?.blobHash && meta?.mime) merged.images[id] = meta
  }
  if (incoming.profiles) {
    merged.profiles = merged.profiles ?? {}
    mergeEntityChangeRecord(merged.profiles, incoming.profiles)
  }
  if (incoming.customProviders) {
    merged.customProviders = merged.customProviders ?? {}
    mergeEntityChangeRecord(merged.customProviders, incoming.customProviders)
  }
  if (incoming.settingsPrefs) {
    merged.settingsPrefs = mergeSingletonRecord(merged.settingsPrefs, incoming.settingsPrefs)
  }
  return merged
}

export interface MergedMapResult<T> {
  items: Record<string, T>
  baseline: Record<string, BaselineEntry>
  outbound: Record<string, SyncEntityRecord<T>>
  remoteUpdatedIds: Set<string>
  changed: boolean
}

/**
 * 将本地当前实体、本地基线、本地变更与远端变更按 HLC 确定性合并。
 * 返回最终实体集合、新基线，以及需要推送给远端的本机变更（仅包含胜出方为本机变更的条目）。
 */
export function resolveEntityMap<T>(
  current: Record<string, T>,
  baseline: Record<string, BaselineEntry>,
  localChanges: Record<string, SyncEntityRecord<T>>,
  remoteChanges: Record<string, SyncEntityRecord<T>>,
  options: { preferRemoteOnFirstSyncConflict?: boolean; hashValue?: (value: T) => string } = {},
): MergedMapResult<T> {
  const hashValue = options.hashValue ?? hashEntity
  const allIds = new Set([
    ...Object.keys(current),
    ...Object.keys(baseline),
    ...Object.keys(localChanges),
    ...Object.keys(remoteChanges),
  ])

  const items: Record<string, T> = {}
  const nextBaseline: Record<string, BaselineEntry> = {}
  const outbound: Record<string, SyncEntityRecord<T>> = {}
  const remoteUpdatedIds = new Set<string>()
  let changed = false
  const isFirstSync = Object.keys(baseline).length === 0

  for (const id of allIds) {
    const localChange = localChanges[id]
    const baseEntry = baseline[id]
    const remote = remoteChanges[id]

    // 确定本地侧有效记录及其 HLC
    const localHlc = localChange?.hlc ?? baseEntry?.hlc ?? ''
    const remoteWins = Boolean(
      remote && (
        !localHlc
        || (options.preferRemoteOnFirstSyncConflict && isFirstSync && !baseEntry)
        || compareHlc(remote.hlc, localHlc) > 0
      ),
    )

    if (remoteWins && remote) {
      if (remote.deleted || remote.value === undefined) {
        nextBaseline[id] = { hlc: remote.hlc, hash: '', deleted: true }
        if (id in current) changed = true
      } else {
        const remoteHash = hashValue(remote.value)
        nextBaseline[id] = { hlc: remote.hlc, hash: remoteHash }
        const sameContent = id in current && hashValue(current[id]) === remoteHash
        items[id] = sameContent ? current[id] : remote.value
        if (!sameContent) {
          changed = true
          remoteUpdatedIds.add(id)
        }
      }
      continue
    }

    if (localChange) {
      outbound[id] = localChange
      if (localChange.deleted || localChange.value === undefined) {
        nextBaseline[id] = { hlc: localChange.hlc, hash: '', deleted: true }
      } else {
        items[id] = localChange.value
        nextBaseline[id] = { hlc: localChange.hlc, hash: hashValue(localChange.value) }
      }
      continue
    }

    // 既无本机变更，远端也未胜出：保持原状；若本地缺失但无显式删除标记，仍保留原基线以免后续误丢失
    if (id in current) {
      items[id] = current[id]
      if (baseEntry) nextBaseline[id] = baseEntry
    } else if (baseEntry) {
      nextBaseline[id] = baseEntry
    }
  }

  return { items, baseline: nextBaseline, outbound, remoteUpdatedIds, changed }
}

export function resolveSingleton<T>(
  current: T,
  baseline: BaselineEntry | undefined,
  localChange: SyncEntityRecord<T> | undefined,
  remote: SyncEntityRecord<T> | undefined,
): { value: T; baseline: BaselineEntry; outbound?: SyncEntityRecord<T>; changed: boolean } {
  const localHlc = localChange?.hlc ?? baseline?.hlc ?? ''
  // 首次同步某单例（本机无基线）且云端已有记录时，优先采用云端值，避免新设备默认值覆盖云端
  const remoteWins = Boolean(
    remote && !remote.deleted && remote.value !== undefined && (!baseline || !localHlc || compareHlc(remote.hlc, localHlc) > 0),
  )
  if (remoteWins && remote && remote.value !== undefined) {
    const hash = hashEntity(remote.value)
    return {
      value: remote.value,
      baseline: { hlc: remote.hlc, hash },
      changed: hash !== hashEntity(current),
    }
  }
  if (localChange && !localChange.deleted && localChange.value !== undefined) {
    return {
      value: localChange.value,
      baseline: { hlc: localChange.hlc, hash: hashEntity(localChange.value) },
      outbound: localChange,
      changed: false,
    }
  }
  return {
    value: current,
    baseline: baseline ?? { hlc: localHlc, hash: hashEntity(current) },
    changed: false,
  }
}

// ===== 设置偏好字段抽取 =====

export function extractSyncSettingsPreferences(settings: AppSettings): SyncSettingsPreferences {
  return {
    ...pickSettingFields(settings, SYNC_PREFERENCE_SETTING_KEYS),
    profileOrder: settings.profiles.map((p) => p.id),
  }
}

// 这两版基线未保存字段清单，需要按当时的同步范围还原哈希。
const PREFERENCE_KEYS_0_9_11: readonly string[] = [
  'providerOrder', 'clearInputAfterSubmit', 'persistInputOnRestart', 'reuseTaskApiProfileTemporarily',
  'alwaysShowRetryButton', 'saveTasksToActiveFavoriteCollection', 'retryMode', 'allowPromptRewrite',
  'imagePromptHints', 'taskCompletionNotification', 'autoCheckUpdate', 'enterSubmit', 'privacyModeShortcut',
  'colorMode', 'uiFont', 'uiFontName', 'monoFont', 'monoFontName', 'showBatchPrompt', 'batchPromptEnabled',
  'batchPromptMode', 'batchPromptConcurrencyLimited', 'batchPromptConcurrency', 'referenceImageEditAction',
  'zipDownloadRoutes', 'agentScrollToBottomAfterSubmit', 'agentMaxToolRounds', 'agentWebSearch',
  'agentMathFormattingPrompt', 'agentApiConfigMode', 'agentTextProfileId', 'agentImageProfileId', 'activeProfileId',
]
const PREFERENCE_KEYS_0_10_0: readonly string[] = [...PREFERENCE_KEYS_0_9_11, 'showTaskNavigationBar', 'language']

/** 只有缺失字段都取默认值且其余内容匹配时，才沿用旧基线的时钟。 */
export function upgradePreferenceBaseline(prefs: SyncSettingsPreferences, baseline: SyncBaseline['settingsPrefs']) {
  if (!baseline || baseline.deleted) return baseline
  for (const keys of baseline.keys ? [baseline.keys] : [PREFERENCE_KEYS_0_10_0, PREFERENCE_KEYS_0_9_11]) {
    const added = SYNC_PREFERENCE_SETTING_KEYS.filter((key) => !keys.includes(key))
    if (!added.length || added.some((key) => stableStringify(prefs[key]) !== stableStringify(DEFAULT_SETTINGS[key]))) continue
    const previous: Partial<SyncSettingsPreferences> = { ...prefs }
    for (const key of added) delete previous[key]
    if (hashEntity(previous) === baseline.hash) return { ...baseline, hash: hashEntity(prefs) }
  }
  return baseline
}

export function gzipJson(value: unknown): Uint8Array {
  return gzipSync(strToU8(JSON.stringify(value)), { level: 6 })
}

export function gunzipJson<T>(bytes: Uint8Array): T {
  const raw = gunzipSync(bytes)
  return JSON.parse(strFromU8(raw)) as T
}

export function isValidMetaFile(value: unknown): value is SyncMetaFile {
  return isRecord(value) && typeof value.formatVersion === 'number' && Number.isInteger(value.formatVersion) && value.formatVersion >= 1
}

export function isValidDeltaFile(value: unknown): value is SyncDeltaFile {
  return isRecord(value) && value.kind === 'delta' && typeof value.hlc === 'string' && isRecord(value.changes)
}

export function isValidSnapshotFile(value: unknown): value is SyncSnapshotFile {
  return isRecord(value) && value.kind === 'snapshot' && typeof value.hlc === 'string' && isRecord(value.state)
}

export function blobHashToRemoteKey(blobHash: string): string {
  const clean = blobHash.toLowerCase()
  return `blobs/${clean.slice(0, 2)}/${clean}`
}
