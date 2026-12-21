import { describe, expect, it } from 'vitest'
import { normalizeAgentConversations } from './agentConversationState'
import {
  APP_SETTINGS_SCOPE,
  DEFAULT_SETTINGS,
  LEGACY_ACTIVE_PROFILE_SETTING_KEYS,
  LOCAL_ONLY_SETTING_KEYS,
  SYNC_PREFERENCE_SETTING_KEYS,
} from '../store/settingsSchema'
import {
  compareHlc,
  createEmptyBaseline,
  createEmptyChangeSet,
  diffEntityMap,
  diffSingleton,
  extractSyncSettingsPreferences,
  gunzipJson,
  gzipJson,
  hashConversationContent,
  hashEntity,
  nextHlc,
  pruneChangeSetTombstones,
  pruneSyncBaseline,
  receiveHlc,
  resolveEntityMap,
  TOMBSTONE_TTL_MS,
  upgradeConversationBaseline,
  upgradePreferenceBaseline,
  type BaselineEntry,
  type SyncEntityRecord,
} from './syncModel'

describe('syncModel', () => {
  it('maintains HLC monotonicity across clock skew and remote receives', () => {
    const h1 = nextHlc(null, 'devA', 1_700_000_000_000)
    const h2 = nextHlc(h1, 'devA', 1_700_000_000_000)
    // 物理时钟回拨时仍保持严格递增
    const h3 = nextHlc(h2, 'devA', 1_699_999_999_000)
    expect(compareHlc(h1, h2)).toBeLessThan(0)
    expect(compareHlc(h2, h3)).toBeLessThan(0)

    // 接收来自未来时钟设备的 HLC 后本地时钟自动前移
    const remoteFuture = nextHlc(null, 'devB', 1_700_000_060_000)
    const h4 = receiveHlc(h3, remoteFuture, 'devA', 1_700_000_001_000)
    expect(compareHlc(remoteFuture, h4)).toBeLessThan(0)
  })

  it('does not generate deletion tombstones when baseline is empty', () => {
    let clock: string | null = null
    const bump = () => {
      clock = nextHlc(clock, 'devA', 1_700_000_000_000)
      return clock
    }
    const diff = diffEntityMap({}, {}, bump)
    expect(Object.keys(diff)).toHaveLength(0)
  })

  it('merges concurrent adds, edits and deletes deterministically by HLC', () => {
    let clockA: string | null = null
    let clockB: string | null = null
    const bumpA = (t: number) => {
      clockA = nextHlc(clockA, 'devA', t)
      return clockA
    }
    const bumpB = (t: number) => {
      clockB = nextHlc(clockB, 'devB', t)
      return clockB
    }

    const baseHlc = bumpA(1_700_000_000_000)
    const baseline: Record<string, BaselineEntry> = {
      t1: { hlc: baseHlc, hash: 'old-hash' },
      t2: { hlc: baseHlc, hash: 'old-hash-2' },
    }

    // 设备 A 删除了 t1，保留 t2 未变，新增 t3
    const currentA: Record<string, { id: string; title: string }> = {
      t2: { id: 't2', title: 'v1' },
      t3: { id: 't3', title: 'from-A' },
    }
    // 调整 t2 baseline hash 为真实值
    const realBaseline: Record<string, BaselineEntry> = {
      t1: baseline.t1,
      t2: { hlc: baseHlc, hash: diffEntityMap({ t2: currentA.t2 }, {}, () => baseHlc).t2 ? '' : '' },
    }
    const seeded = resolveEntityMap({ t1: { id: 't1', title: 'v1' }, t2: { id: 't2', title: 'v1' } }, {}, {
      t1: { hlc: baseHlc, value: { id: 't1', title: 'v1' } },
      t2: { hlc: baseHlc, value: { id: 't2', title: 'v1' } },
    }, {})
    realBaseline.t1 = seeded.baseline.t1
    realBaseline.t2 = seeded.baseline.t2

    const deleteHlcA = bumpA(1_700_000_010_000)
    // 只有显式删除标记才会生成删除墓碑；没有显式标记时即便本地缺失也不反推删除
    const diffWithoutExplicitDelete = diffEntityMap(currentA, realBaseline, () => bumpA(1_700_000_010_000))
    expect(diffWithoutExplicitDelete.t1).toBeUndefined()

    const localDiffA = diffEntityMap(currentA, realBaseline, () => bumpA(1_700_000_010_000), { t1: deleteHlcA })
    expect(localDiffA.t1?.deleted).toBe(true)
    expect(localDiffA.t2).toBeUndefined()
    expect(localDiffA.t3?.value?.title).toBe('from-A')

    // 设备 B 稍晚修改了 t2，并新增了 t4
    const remoteChangesFromB: Record<string, SyncEntityRecord<{ id: string; title: string }>> = {
      t2: { hlc: bumpB(1_700_000_020_000), value: { id: 't2', title: 'v2-from-B' } },
      t4: { hlc: bumpB(1_700_000_020_001), value: { id: 't4', title: 'from-B' } },
    }

    const merged = resolveEntityMap(currentA, realBaseline, localDiffA, remoteChangesFromB)
    expect(merged.items.t1).toBeUndefined()
    expect(merged.items.t2?.title).toBe('v2-from-B')
    expect(merged.items.t3?.title).toBe('from-A')
    expect(merged.items.t4?.title).toBe('from-B')
    expect(merged.baseline.t1?.deleted).toBe(true)
    expect(merged.outbound.t1?.deleted).toBe(true)
    expect(merged.outbound.t3?.value?.title).toBe('from-A')
    expect(merged.outbound.t2).toBeUndefined()
  })

  it('round-trips JSON with gzip compression', () => {
    const payload = { version: 1, items: ['画廊', '同步', { ok: true }] }
    const compressed = gzipJson(payload)
    expect(compressed).toBeInstanceOf(Uint8Array)
    expect(gunzipJson<typeof payload>(compressed)).toEqual(payload)
  })

  it('prunes expired tombstones older than TTL while keeping live records and fresh tombstones', () => {
    const now = 1_750_000_000_000
    const oldHlc = nextHlc(null, 'devA', now - TOMBSTONE_TTL_MS - 1000)
    const freshHlc = nextHlc(null, 'devA', now - 1000)
    const baseline = {
      ...createEmptyBaseline(),
      tasks: {
        'live-old': { hlc: oldHlc, hash: 'h1' },
        'deleted-old': { hlc: oldHlc, hash: '', deleted: true },
        'deleted-fresh': { hlc: freshHlc, hash: '', deleted: true },
      },
    }
    const pruned = pruneSyncBaseline(baseline, now)
    expect(pruned.tasks['live-old']).toBeDefined()
    expect(pruned.tasks['deleted-fresh']).toBeDefined()
    expect(pruned.tasks['deleted-old']).toBeUndefined()

    const changeSet = {
      ...createEmptyChangeSet(),
      tasks: {
        'live-old': { hlc: oldHlc },
        'deleted-old': { hlc: oldHlc, deleted: true },
        'deleted-fresh': { hlc: freshHlc, deleted: true },
      },
    }
    const prunedChanges = pruneChangeSetTombstones(changeSet, now)
    expect(prunedChanges.tasks['live-old']).toBeDefined()
    expect(prunedChanges.tasks['deleted-fresh']).toBeDefined()
    expect(prunedChanges.tasks['deleted-old']).toBeUndefined()
  })

  it('旧会话哈希精确匹配时升级基线并保留原时钟，本地改名后不升级', () => {
    const [chat] = normalizeAgentConversations([{
      id: 'chat', title: '示例', createdAt: 1, updatedAt: 2,
      rounds: [{ id: 'a', userMessageId: 'a', createdAt: 1 }],
    }])
    const hlc = nextHlc(null, 'deviceA')
    const base = { chat: { hlc, hash: hashEntity(chat) } }
    expect(upgradeConversationBaseline([chat], base).chat).toEqual({ hlc, hash: hashConversationContent(chat) })

    const edited = { ...chat, title: '本地改名', updatedAt: 3 }
    expect(upgradeConversationBaseline([edited], base).chat).toEqual({ hlc, hash: hashEntity(chat) })
  })

  it('首次升级时修改新增偏好，或将已同步的偏好改回默认值，都生成本机变更', () => {
    const prefs = extractSyncSettingsPreferences(DEFAULT_SETTINGS)
    const { language, showTaskNavigationBar, showAllProfilesInModelList, ...legacy } = prefs
    const base = { hlc: nextHlc(null, 'deviceA'), hash: hashEntity(legacy) }
    const edited = { ...prefs, language: 'en' as const }
    expect(diffSingleton(edited, upgradePreferenceBaseline(edited, base), () => 'edited')?.value).toEqual(edited)
    const synced = { ...base, hash: hashEntity(edited), keys: SYNC_PREFERENCE_SETTING_KEYS }
    expect(diffSingleton(prefs, upgradePreferenceBaseline(prefs, synced), () => 'reset')?.value).toEqual(prefs)
  })

  it('按基线字段清单识别补齐的默认偏好，保留新旧字段的真实修改', () => {
    const prefs = extractSyncSettingsPreferences(DEFAULT_SETTINGS)
    const { zipDownloadRoutes, showAllProfilesInModelList, ...previous } = prefs
    const baseline = {
      hlc: nextHlc(null, 'deviceA'), hash: hashEntity(previous),
      keys: SYNC_PREFERENCE_SETTING_KEYS.filter((key) => key !== 'zipDownloadRoutes' && key !== 'showAllProfilesInModelList'),
    }
    const upgraded = upgradePreferenceBaseline({ ...prefs, zipDownloadRoutes: [...zipDownloadRoutes] }, baseline)
    expect(upgraded).toMatchObject({ hlc: baseline.hlc, hash: hashEntity(prefs) })
    for (const edited of [{ ...prefs, zipDownloadRoutes: [] }, { ...prefs, showAllProfilesInModelList: true }, { ...prefs, language: 'en' as const }]) {
      const diff = diffSingleton(edited, upgradePreferenceBaseline(edited, baseline), () => 'edited')
      expect(diff?.value).toEqual(edited)
    }
  })

  it('classifies every AppSettings key exhaustively and extracts only syncable preferences', () => {
    const schemaKeys = Object.keys(APP_SETTINGS_SCOPE).sort()
    const defaultKeys = Object.keys(DEFAULT_SETTINGS).sort()
    expect(schemaKeys).toEqual(defaultKeys)

    const entityKeys = schemaKeys.filter((key) => APP_SETTINGS_SCOPE[key as keyof typeof APP_SETTINGS_SCOPE] === 'entity')
    const combined = [
      ...SYNC_PREFERENCE_SETTING_KEYS,
      ...LOCAL_ONLY_SETTING_KEYS,
      ...LEGACY_ACTIVE_PROFILE_SETTING_KEYS,
      ...entityKeys,
    ].sort()
    expect(combined).toEqual(schemaKeys)

    expect(APP_SETTINGS_SCOPE.language).toBe('sync')
    expect(SYNC_PREFERENCE_SETTING_KEYS).toContain('language')
    expect(LOCAL_ONLY_SETTING_KEYS).not.toContain('language')
    expect(APP_SETTINGS_SCOPE.showTaskNavigationBar).toBe('sync')
    expect(SYNC_PREFERENCE_SETTING_KEYS).toContain('showTaskNavigationBar')
    expect(LOCAL_ONLY_SETTING_KEYS).not.toContain('showTaskNavigationBar')

    const prefs = extractSyncSettingsPreferences({ ...DEFAULT_SETTINGS, language: 'en' })
    for (const key of SYNC_PREFERENCE_SETTING_KEYS) {
      expect(prefs).toHaveProperty(key)
    }
    expect(prefs.language).toBe('en')
    expect(prefs.profileOrder).toEqual(DEFAULT_SETTINGS.profiles.map((p) => p.id))
    for (const key of [...LOCAL_ONLY_SETTING_KEYS, ...LEGACY_ACTIVE_PROFILE_SETTING_KEYS, ...entityKeys]) {
      expect(prefs).not.toHaveProperty(key)
    }
  })
})
