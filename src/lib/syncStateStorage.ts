import { create } from 'zustand'
import type { AgentConversation } from '../types'
import { getSyncStateRecord, putSyncStateRecord } from './db'
import { isRecord } from './isRecord'
import { isTauri } from './platform'
import { createEmptyBaseline, nextHlc, parseHlc, upgradeConversationBaseline, type SyncBaseline, type SyncImageMeta } from './syncModel'

const LEGACY_LOCAL_STORAGE_KEY = 'gpt-image-playground-sync-state'

export type SyncDeleteEntityType = 'tasks' | 'favoriteCollections' | 'agentConversations' | 'profiles' | 'customProviders'

export type PendingSyncDeletes = Record<SyncDeleteEntityType, Record<string, string>>

export interface LocalSyncState {
  deviceId: string
  lastHlc: string | null
  scopeKey: string
  remoteVaultId: string | null
  remoteBlobsGcAt: number | null
  appliedTaskFiles: string[]
  coveredTaskDeltas: string[]
  appliedSettingsFiles: string[]
  coveredSettingsDeltas: string[]
  knownRemoteBlobs: string[]
  remoteImages: Record<string, SyncImageMeta>
  baseline: SyncBaseline
  pendingDeletes: PendingSyncDeletes
  lastSyncAt: number | null
  lastSyncSummary: string | null
}

export interface SyncStatusSnapshot {
  syncing: boolean
  scopeKey: string
  lastSyncAt: number | null
  lastSyncSummary: string | null
}

export function createEmptyPendingDeletes(): PendingSyncDeletes {
  return {
    tasks: {},
    favoriteCollections: {},
    agentConversations: {},
    profiles: {},
    customProviders: {},
  }
}

export function generateSyncId(): string {
  const bytes = new Uint8Array(6)
  if (globalThis.crypto?.getRandomValues) {
    globalThis.crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

function readLegacyLocalStorage(): string | null {
  if (isTauri) return null
  try {
    return window.localStorage.getItem(LEGACY_LOCAL_STORAGE_KEY)
  } catch {
    return null
  }
}

function removeLegacyLocalStorage() {
  if (isTauri) return
  try {
    window.localStorage.removeItem(LEGACY_LOCAL_STORAGE_KEY)
  } catch {
    // 忽略受限存储环境的清理错误
  }
}

async function readRaw(strict = false): Promise<{ raw: string | null; failed: boolean }> {
  try {
    const stored = await getSyncStateRecord()
    if (stored) return { raw: stored, failed: false }
    const legacy = readLegacyLocalStorage()
    if (legacy) {
      try {
        await putSyncStateRecord(legacy)
        removeLegacyLocalStorage()
      } catch (err) {
        console.warn('迁移同步状态失败', err)
      }
      return { raw: legacy, failed: false }
    }
    return { raw: null, failed: false }
  } catch (err) {
    if (strict) throw err
    console.warn('读取同步状态失败', err)
    return { raw: readLegacyLocalStorage(), failed: true }
  }
}

async function writeRaw(value: string): Promise<void> {
  await putSyncStateRecord(value)
  removeLegacyLocalStorage()
}

function normalizeStringList(input: unknown): string[] {
  return Array.isArray(input) ? input.filter((item): item is string => typeof item === 'string') : []
}

function normalizeBaselineEntry(input: unknown): SyncBaseline['favoriteMeta'] {
  if (!isRecord(input) || typeof input.hlc !== 'string' || typeof input.hash !== 'string') return undefined
  return {
    hlc: input.hlc,
    hash: input.hash,
    ...(typeof input.deleted === 'boolean' ? { deleted: input.deleted } : {}),
  }
}

function normalizeBaselineMap(input: unknown): Record<string, NonNullable<SyncBaseline['favoriteMeta']>> {
  if (!isRecord(input)) return {}
  const out: Record<string, NonNullable<SyncBaseline['favoriteMeta']>> = {}
  for (const [id, raw] of Object.entries(input)) {
    const entry = normalizeBaselineEntry(raw)
    if (entry) out[id] = entry
  }
  return out
}

function normalizeBaseline(input: unknown): SyncBaseline {
  const empty = createEmptyBaseline()
  if (!isRecord(input)) return empty
  const settingsPrefs: SyncBaseline['settingsPrefs'] = normalizeBaselineEntry(input.settingsPrefs)
  if (settingsPrefs && isRecord(input.settingsPrefs) && Array.isArray(input.settingsPrefs.keys)) {
    settingsPrefs.keys = normalizeStringList(input.settingsPrefs.keys)
  }
  return {
    tasks: normalizeBaselineMap(input.tasks),
    favoriteCollections: normalizeBaselineMap(input.favoriteCollections),
    favoriteMeta: normalizeBaselineEntry(input.favoriteMeta),
    agentConversations: normalizeBaselineMap(input.agentConversations),
    profiles: normalizeBaselineMap(input.profiles),
    customProviders: normalizeBaselineMap(input.customProviders),
    settingsPrefs,
  }
}

function normalizeDeleteMap(input: unknown): Record<string, string> {
  if (!isRecord(input)) return {}
  const out: Record<string, string> = {}
  for (const [id, hlc] of Object.entries(input)) {
    if (typeof hlc === 'string' && parseHlc(hlc)) out[id] = hlc
  }
  return out
}

function normalizePendingDeletes(input: unknown): PendingSyncDeletes {
  if (!isRecord(input)) return createEmptyPendingDeletes()
  return {
    tasks: normalizeDeleteMap(input.tasks),
    favoriteCollections: normalizeDeleteMap(input.favoriteCollections),
    agentConversations: normalizeDeleteMap(input.agentConversations),
    profiles: normalizeDeleteMap(input.profiles),
    customProviders: normalizeDeleteMap(input.customProviders),
  }
}

function createInitialState(): LocalSyncState {
  return {
    deviceId: generateSyncId(),
    lastHlc: null,
    scopeKey: '',
    remoteVaultId: null,
    remoteBlobsGcAt: null,
    appliedTaskFiles: [],
    coveredTaskDeltas: [],
    appliedSettingsFiles: [],
    coveredSettingsDeltas: [],
    knownRemoteBlobs: [],
    remoteImages: {},
    baseline: createEmptyBaseline(),
    pendingDeletes: createEmptyPendingDeletes(),
    lastSyncAt: null,
    lastSyncSummary: null,
  }
}

function parseSyncState(raw: string | null): LocalSyncState {
  if (!raw) return createInitialState()
  try {
    const parsed = JSON.parse(raw)
    if (!isRecord(parsed)) throw new Error('invalid sync state')
    const deviceId = typeof parsed.deviceId === 'string' && /^[a-zA-Z0-9_-]+$/.test(parsed.deviceId)
      ? parsed.deviceId
      : generateSyncId()
    return {
      deviceId,
      lastHlc: typeof parsed.lastHlc === 'string' ? parsed.lastHlc : null,
      scopeKey: typeof parsed.scopeKey === 'string' ? parsed.scopeKey : '',
      remoteVaultId: typeof parsed.remoteVaultId === 'string' && parsed.remoteVaultId ? parsed.remoteVaultId : null,
      remoteBlobsGcAt: typeof parsed.remoteBlobsGcAt === 'number' && Number.isFinite(parsed.remoteBlobsGcAt) ? parsed.remoteBlobsGcAt : null,
      appliedTaskFiles: normalizeStringList(parsed.appliedTaskFiles),
      coveredTaskDeltas: normalizeStringList(parsed.coveredTaskDeltas),
      appliedSettingsFiles: normalizeStringList(parsed.appliedSettingsFiles),
      coveredSettingsDeltas: normalizeStringList(parsed.coveredSettingsDeltas),
      knownRemoteBlobs: normalizeStringList(parsed.knownRemoteBlobs),
      remoteImages: isRecord(parsed.remoteImages) ? (parsed.remoteImages as Record<string, SyncImageMeta>) : {},
      baseline: normalizeBaseline(parsed.baseline),
      pendingDeletes: normalizePendingDeletes(parsed.pendingDeletes),
      lastSyncAt: typeof parsed.lastSyncAt === 'number' && Number.isFinite(parsed.lastSyncAt) ? parsed.lastSyncAt : null,
      lastSyncSummary: typeof parsed.lastSyncSummary === 'string' ? parsed.lastSyncSummary : null,
    }
  } catch {
    return createInitialState()
  }
}

// 串行化本机同步状态读写，避免连续删除记录墓碑时相互覆盖
let stateQueue: Promise<unknown> = Promise.resolve()

function enqueueStateTask<T>(run: () => Promise<T>): Promise<T> {
  const next = stateQueue.then(run, run)
  stateQueue = next.then(() => undefined, () => undefined)
  return next
}

export async function flushPendingSyncStateWrites(): Promise<void> {
  await stateQueue
}

export function loadLocalSyncState(options: { strict?: boolean; createIfMissing?: boolean } = {}): Promise<LocalSyncState> {
  return enqueueStateTask(async () => {
    const { raw, failed } = await readRaw(options.strict)
    if (!raw) {
      const initial = createInitialState()
      // 仅在明确确认记录不存在且调用方允许初始化时写入，避免读取暂败时用空基线覆写已有同步状态
      if (!failed && options.createIfMissing !== false) {
        try {
          await writeRaw(JSON.stringify(initial))
        } catch (err) {
          if (options.strict) throw err
          console.warn('初始化同步状态失败', err)
        }
      }
      return initial
    }
    return parseSyncState(raw)
  })
}

export const useSyncStatus = create<SyncStatusSnapshot>(() => ({
  syncing: false,
  scopeKey: '',
  lastSyncAt: null,
  lastSyncSummary: null,
}))

function publishSyncStatus(state: LocalSyncState) {
  useSyncStatus.setState({
    scopeKey: state.scopeKey,
    lastSyncAt: state.lastSyncAt,
    lastSyncSummary: state.lastSyncSummary,
  })
}

export function refreshSyncStatusFromStorage(conversations: AgentConversation[] = []): Promise<void> {
  return enqueueStateTask(async () => {
    const { raw, failed } = await readRaw()
    const state = parseSyncState(raw)
    publishSyncStatus(state)
    if (failed || !raw) return

    // 在首次切换分支前迁移整条会话哈希，保留尚未同步的编辑。
    const upgraded = upgradeConversationBaseline(conversations, state.baseline.agentConversations)
    if (!upgraded.migrated) return
    state.baseline.agentConversations = upgraded.baseline
    await writeRaw(JSON.stringify(state))
  })
}

export function saveLocalSyncState(state: LocalSyncState): Promise<void> {
  return enqueueStateTask(async () => {
    await writeRaw(JSON.stringify(state))
    publishSyncStatus(state)
  })
}

/** 仅在用户显式执行删除操作时记录删除标记，绝不靠“本地缺少某条记录”反推删除 */
export function recordSyncDeletion(entityType: SyncDeleteEntityType, ids: Iterable<string>): Promise<void> {
  const uniqueIds = Array.from(new Set(ids)).filter(Boolean)
  if (!uniqueIds.length) return Promise.resolve()
  return enqueueStateTask(async () => {
    try {
      const { raw } = await readRaw(true)
      const current = parseSyncState(raw)
      let hlc = current.lastHlc
      let changed = false
      const nextMap = { ...current.pendingDeletes[entityType] }
      for (const id of uniqueIds) {
        if (!(id in current.baseline[entityType])) continue
        if (nextMap[id]) continue
        hlc = nextHlc(hlc, current.deviceId)
        nextMap[id] = hlc
        changed = true
      }
      if (!changed) return
      const nextState: LocalSyncState = {
        ...current,
        lastHlc: hlc,
        pendingDeletes: {
          ...current.pendingDeletes,
          [entityType]: nextMap,
        },
      }
      await writeRaw(JSON.stringify(nextState))
    } catch (err) {
      console.warn('保存删除标记失败', err)
    }
  })
}

/** 无条件重置指定同步目标的游标、基线和远端缓存，仅保留设备 ID 与时钟 */
export function resetSyncStateForScope(state: LocalSyncState, scopeKey: string): LocalSyncState {
  return {
    ...state,
    scopeKey,
    remoteVaultId: null,
    remoteBlobsGcAt: null,
    appliedTaskFiles: [],
    coveredTaskDeltas: [],
    appliedSettingsFiles: [],
    coveredSettingsDeltas: [],
    knownRemoteBlobs: [],
    remoteImages: {},
    baseline: createEmptyBaseline(),
    pendingDeletes: createEmptyPendingDeletes(),
    lastSyncAt: null,
    lastSyncSummary: null,
  }
}

/** 切换同步目标时保留设备 ID 与时钟，清空旧目标的游标与基线 */
export function resetScopeIfChanged(state: LocalSyncState, scopeKey: string): LocalSyncState {
  if (state.scopeKey === scopeKey) return state
  return resetSyncStateForScope(state, scopeKey)
}

/** 清空本地任务或配置时重置对应基线和待推送删除，避免下次同步误删云端数据 */
export function resetLocalSyncBaseline(options: { clearTasks?: boolean; clearConfig?: boolean }): Promise<void> {
  return enqueueStateTask(async () => {
    const { raw, failed } = await readRaw()
    if (failed || !raw) return
    const current = parseSyncState(raw)
    const nextBaseline: SyncBaseline = { ...current.baseline }
    const nextPendingDeletes: PendingSyncDeletes = { ...current.pendingDeletes }
    let appliedTaskFiles = current.appliedTaskFiles
    let coveredTaskDeltas = current.coveredTaskDeltas
    let appliedSettingsFiles = current.appliedSettingsFiles
    let coveredSettingsDeltas = current.coveredSettingsDeltas
    if (options.clearTasks) {
      nextBaseline.tasks = {}
      nextBaseline.favoriteCollections = {}
      nextBaseline.favoriteMeta = undefined
      nextBaseline.agentConversations = {}
      nextPendingDeletes.tasks = {}
      nextPendingDeletes.favoriteCollections = {}
      nextPendingDeletes.agentConversations = {}
      appliedTaskFiles = []
      coveredTaskDeltas = []
    }
    if (options.clearConfig) {
      nextBaseline.profiles = {}
      nextBaseline.customProviders = {}
      nextBaseline.settingsPrefs = undefined
      nextPendingDeletes.profiles = {}
      nextPendingDeletes.customProviders = {}
      appliedSettingsFiles = []
      coveredSettingsDeltas = []
    }
    const next: LocalSyncState = {
      ...current,
      appliedTaskFiles,
      coveredTaskDeltas,
      appliedSettingsFiles,
      coveredSettingsDeltas,
      baseline: nextBaseline,
      pendingDeletes: nextPendingDeletes,
    }
    try {
      await writeRaw(JSON.stringify(next))
    } catch (err) {
      console.warn('重置同步基线失败', err)
    }
    publishSyncStatus(next)
  })
}
