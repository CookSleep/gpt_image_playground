import type { SyncConfig } from '../types'
import { throwIfAborted } from '../lib/serverSentEvents'
import {
  compareHlc,
  createEmptyChangeSet,
  gunzipJson,
  gzipJson,
  isValidDeltaFile,
  isValidMetaFile,
  isValidSnapshotFile,
  mergeChangeSets,
  parseHlc,
  pruneChangeSetTombstones,
  SYNC_FORMAT_VERSION,
  type SyncChangeSet,
  type SyncMetaFile,
  type SyncSnapshotFile,
} from '../lib/syncModel'
import { createS3Storage } from '../lib/syncS3'
import type { SyncStorage } from '../lib/syncStorage'
import { createWebDavStorage } from '../lib/syncWebDav'

export const COMPACTION_DELTA_THRESHOLD = 25
export const BLOB_HASH_RE = /^[0-9a-f]{64}$/
export const BLOB_TMP_RE = /^[0-9a-f]{64}\.[a-z0-9]+\.tmp$/

const LOCK_TTL_MS = 5 * 60 * 1000
const MANAGED_DOMAIN_FILE_RE = /^(tasks|settings)\/(snapshots|deltas)\/\d{13}-[0-9a-f]{4}-[a-zA-Z0-9_-]+\.json\.gz(\.[a-z0-9]+\.tmp)?$/
const MANAGED_BLOB_PATH_RE = /^blobs\/([0-9a-f]{2})\/\1[0-9a-f]{62}(\.[a-z0-9]+\.tmp)?$/

export type SyncDomain = 'tasks' | 'settings'

export interface RemoteDomainPull {
  changes: SyncChangeSet
  appliedFiles: string[]
  coveredDeltas: string[]
  latestHlc: string | null
  activeSnapshotPath: string | null
  activeDeltaPaths: string[]
  obsoletePaths: string[]
}

export interface CompactRemoteDomainResult {
  appliedFiles: string[]
  coveredDeltas: string[]
}

export function createSyncStorage(config: SyncConfig): SyncStorage {
  return config.protocol === 's3' ? createS3Storage(config.s3) : createWebDavStorage(config.webdav)
}

export function isManagedSyncPath(path: string): boolean {
  const clean = path.replace(/^\/+/, '')
  return clean === 'meta.json' || MANAGED_DOMAIN_FILE_RE.test(clean) || MANAGED_BLOB_PATH_RE.test(clean)
}

export function getActiveOtherDeviceLock(meta: SyncMetaFile | null, deviceId: string, now = Date.now()) {
  const lock = meta?.lock
  if (!lock || typeof lock.lockedAt !== 'number' || !Number.isFinite(lock.lockedAt)) return null
  if (now - lock.lockedAt >= LOCK_TTL_MS) return null
  if (lock.deviceId === deviceId) return null
  return lock
}

export function assertNotLockedByOther(meta: SyncMetaFile | null, deviceId: string) {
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

export async function readRemoteMeta(storage: SyncStorage, signal?: AbortSignal): Promise<SyncMetaFile | null> {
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

export async function putRemoteMeta(storage: SyncStorage, meta: SyncMetaFile, signal?: AbortSignal) {
  await storage.put('meta.json', new TextEncoder().encode(JSON.stringify(meta)), 'application/json', signal)
}

export async function releaseRemoteMetaLock(
  storage: SyncStorage,
  lockedMeta: SyncMetaFile,
  blobsGcAt: number | null,
  warnLabel: string,
) {
  const { lock: _lock, ...unlockedBase } = lockedMeta
  const unlockedMeta: SyncMetaFile = {
    ...unlockedBase,
    ...(blobsGcAt !== null ? { blobsGcAt } : {}),
  }
  await putRemoteMeta(storage, unlockedMeta).catch((err) => console.warn(warnLabel, err))
}

async function withAbortableScope(
  signal: AbortSignal,
  run: (controller: AbortController) => Promise<void>,
): Promise<void> {
  const controller = new AbortController()
  const forwardAbort = () => controller.abort(signal.reason)
  if (signal.aborted) {
    controller.abort(signal.reason)
    throwIfAborted(signal)
  }
  signal.addEventListener('abort', forwardAbort, { once: true })
  try {
    await run(controller)
  } finally {
    signal.removeEventListener('abort', forwardAbort)
  }
}

export async function runParallelAbortOnError<T extends readonly unknown[]>(
  signal: AbortSignal,
  tasks: { [K in keyof T]: (workerSignal: AbortSignal) => Promise<T[K]> },
): Promise<T> {
  let firstError: unknown = null
  const results = new Array(tasks.length)
  await withAbortableScope(signal, async (controller) => {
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
  })
  if (signal.aborted) throwIfAborted(signal)
  if (firstError) throw firstError
  return results as unknown as T
}

/** 受控并发执行异步任务；首个错误或外部取消发生时立即中止其余 worker，并等待全部在途请求结束 */
export async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  signal: AbortSignal,
  worker: (item: T, workerSignal: AbortSignal) => Promise<void>,
): Promise<void> {
  if (!items.length) return
  let cursor = 0
  let firstError: unknown = null
  const workerCount = Math.max(1, Math.min(limit, items.length))
  await withAbortableScope(signal, async (controller) => {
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
    await Promise.allSettled(workers)
  })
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

export async function pullRemoteDomain(
  storage: SyncStorage,
  domain: SyncDomain,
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

export async function compactRemoteDomain(params: {
  storage: SyncStorage
  domain: SyncDomain
  deviceId: string
  activeVaultId: string | null
  concurrency: number
  signal: AbortSignal
  bumpHlc: () => string
  appliedFiles: string[]
  coveredDeltas: string[]
}): Promise<CompactRemoteDomainResult> {
  const fullPull = await pullRemoteDomain(params.storage, params.domain, new Set(), new Set(), params.signal, params.activeVaultId)
  const snapHlc = params.bumpHlc()
  const snapshotPath = `${params.domain}/snapshots/${snapHlc}.json.gz`
  const snapshot: SyncSnapshotFile = {
    formatVersion: SYNC_FORMAT_VERSION,
    kind: 'snapshot',
    deviceId: params.deviceId,
    ...(params.activeVaultId ? { vaultId: params.activeVaultId } : {}),
    hlc: snapHlc,
    createdAt: Date.now(),
    coveredDeltas: fullPull.activeDeltaPaths,
    state: pruneChangeSetTombstones(fullPull.changes),
  }
  await params.storage.put(snapshotPath, gzipJson(snapshot), 'application/gzip', params.signal)

  const toDelete = Array.from(new Set([
    ...fullPull.obsoletePaths,
    ...(fullPull.activeSnapshotPath ? [fullPull.activeSnapshotPath] : []),
    ...fullPull.activeDeltaPaths,
  ]))
  const deletedSet = new Set<string>()
  await runWithConcurrency(toDelete, params.concurrency, params.signal, async (oldPath, workerSignal) => {
    try {
      await params.storage.delete(oldPath, workerSignal)
      deletedSet.add(oldPath)
    } catch {
      // 删除失败时保留 covered 标记，避免下次重复下载与死循环压实
    }
  })

  const appliedFiles = Array.from(new Set([...params.appliedFiles, snapshotPath])).filter((p) => !deletedSet.has(p))
  const coveredDeltas = Array.from(new Set([...params.coveredDeltas, ...fullPull.activeDeltaPaths])).filter((p) => !deletedSet.has(p))
  return { appliedFiles, coveredDeltas }
}
