import { type AgentConversation, type AgentInputDraft, type AppMode, type AppSettings, type FavoriteCollection, type InputImage, type MaskDraft, type PresetConfig, type SyncConfig, type TaskParams } from '../types'
import { isPlainRecord } from './isRecord'
import { getStoredProviderIdMap, remapStoredProviderIds } from '../providers/customProviderSchema'
import { normalizePresetAgent } from '../providers/providerImport'
import { normalizeSettings } from '../store/settingsSchema'
import { normalizeAgentConversations } from './agentConversationState'
import { ensureDefaultFavoriteCollection, normalizeFavoriteCollections, resolveDefaultFavoriteCollectionId } from './favoriteState'
import { cleanStaleAgentInputDrafts, getPersistableAgentInputDrafts, isEmptyAgentInputDraft, normalizeAgentInputDraft, normalizeAgentInputDrafts, normalizeAgentInputDraftsByKey, saveGalleryInputDraft } from './inputDraftState'
import { getPersistableAgentConversations, stripPersistedAgentConversations } from './agentResponseState'
import { DEFAULT_SYNC_CONFIG, normalizeSyncConfig } from './syncConfig'
import { normalizeStoredTaskParams } from '../domain/image'
import { isHttpUrl } from '../providers/imagePipeline'

export interface PersistedAppState {
  settings: AppSettings
  syncConfig?: SyncConfig
  previousPresetConfig?: PresetConfig | null
  dismissedPresetProfileIds?: string[]
  dismissedPresetProviderIds?: string[]
  /** 按 [任务 ID] 或 [会话 ID, 回合 ID] 记录尚待写回历史库的配置引用。 */
  pendingProfileReferences?: Record<string, { from: string; to: string }>
  pendingTaskProviderMigration?: { providers: Record<string, string>; taskIds?: string[] }
  params: TaskParams
  prompt?: string
  inputImages?: InputImage[]
  dismissedCodexCliPrompts: string[]
  appMode: AppMode
  galleryInputDraft: AgentInputDraft | null
  agentConversations?: AgentConversation[]
  activeAgentConversationId: string | null
  agentInputDrafts: Record<string, AgentInputDraft>
  agentSidebarCollapsed: boolean
  agentAssetTab: 'references' | 'outputs'
  agentAssetPanelCollapsed: boolean
  favoriteCollections: FavoriteCollection[]
  defaultFavoriteCollectionId: string | null
  supportPromptDismissed: boolean
  supportPromptOpen: boolean
  supportPromptSkippedForImportedData: boolean
  imageSourceUrls: Record<string, string>
}

type PersistedStateSource = Omit<PersistedAppState, 'prompt' | 'inputImages' | 'agentConversations'> & {
  prompt: string
  inputImages: InputImage[]
  maskDraft: MaskDraft | null
  maskEditorImageId: string | null
  agentConversations: AgentConversation[]
}

type PersistedStateFallback = Pick<
  PersistedAppState,
  'settings' | 'params' | 'dismissedPresetProfileIds' | 'dismissedPresetProviderIds' | 'dismissedCodexCliPrompts' | 'favoriteCollections' | 'defaultFavoriteCollectionId'
> & {
  agentConversations: AgentConversation[]
}

export type NormalizedPersistedAppState = PersistedAppState & {
  syncConfig: SyncConfig
  previousPresetConfig: PresetConfig | null
  dismissedPresetProfileIds: string[]
  dismissedPresetProviderIds: string[]
  prompt: string
  inputImages: InputImage[]
  maskDraft: MaskDraft | null
  maskEditorImageId: string | null
  agentConversations: AgentConversation[]
}

export interface PersistedStateMergePlan {
  state: NormalizedPersistedAppState
  hasLegacyAgentConversations: boolean
  shouldMigrateAgentConversations: boolean
}

function normalizeStringArray(value: unknown, fallback: string[]) {
  if (!Array.isArray(value)) return fallback
  return value.filter((item): item is string => typeof item === 'string')
}

export function createPersistedState(state: PersistedStateSource, includeLegacyAgentConversations = false): PersistedAppState {
  const settings = normalizeSettings(state.settings)
  const galleryInputDraft = saveGalleryInputDraft(state)
  return {
    settings,
    ...(state.syncConfig ? { syncConfig: normalizeSyncConfig(state.syncConfig) } : {}),
    previousPresetConfig: state.previousPresetConfig ?? null,
    dismissedPresetProfileIds: state.dismissedPresetProfileIds ?? [],
    dismissedPresetProviderIds: state.dismissedPresetProviderIds ?? [],
    ...(state.pendingProfileReferences && { pendingProfileReferences: state.pendingProfileReferences }),
    ...(state.pendingTaskProviderMigration && { pendingTaskProviderMigration: state.pendingTaskProviderMigration }),
    params: state.params,
    ...(settings.persistInputOnRestart && (state.appMode === 'gallery' || galleryInputDraft)
      ? {
          prompt: galleryInputDraft?.prompt ?? '',
          inputImages: galleryInputDraft?.inputImages.map((img) => ({ id: img.id, dataUrl: '', markupImageId: img.markupImageId })) ?? [],
        }
      : {}),
    dismissedCodexCliPrompts: state.dismissedCodexCliPrompts,
    appMode: state.appMode,
    galleryInputDraft: settings.persistInputOnRestart && galleryInputDraft
      ? { ...galleryInputDraft, inputImages: galleryInputDraft.inputImages.map((img) => ({ id: img.id, dataUrl: '', markupImageId: img.markupImageId })) }
      : null,
    ...(includeLegacyAgentConversations
      ? { agentConversations: getPersistableAgentConversations(state.agentConversations) }
      : {}),
    activeAgentConversationId: state.activeAgentConversationId,
    agentInputDrafts: settings.persistInputOnRestart ? getPersistableAgentInputDrafts(state) : {},
    agentSidebarCollapsed: state.agentSidebarCollapsed,
    agentAssetTab: state.agentAssetTab,
    agentAssetPanelCollapsed: state.agentAssetPanelCollapsed,
    favoriteCollections: state.favoriteCollections,
    defaultFavoriteCollectionId: state.defaultFavoriteCollectionId,
    supportPromptDismissed: state.supportPromptDismissed,
    supportPromptOpen: state.supportPromptOpen,
    supportPromptSkippedForImportedData: state.supportPromptSkippedForImportedData,
    imageSourceUrls: state.imageSourceUrls,
  }
}

function upgradeGoogleDefaultsRecord(record: Record<string, unknown>): Record<string, unknown> | null {
  const patch: Record<string, unknown> = {}
  if (record.streamImages === false) patch.streamImages = true
  if (record.transparentBackgroundMethod === 'local') patch.transparentBackgroundMethod = 'api'
  return Object.keys(patch).length ? { ...record, ...patch } : null
}

function migrateGoogleDefaults(settings: unknown): unknown {
  if (!isPlainRecord(settings) || !Array.isArray(settings.profiles)) return settings
  let changed = false
  const profiles = settings.profiles.map((entry) => {
    if (!isPlainRecord(entry)) return entry
    let next = entry
    if (entry.provider === 'google') {
      const upgraded = upgradeGoogleDefaultsRecord(next)
      if (upgraded) {
        next = upgraded
        changed = true
      }
    }
    if (isPlainRecord(entry.providerDrafts) && isPlainRecord(entry.providerDrafts.google)) {
      const upgradedDraft = upgradeGoogleDefaultsRecord(entry.providerDrafts.google)
      if (upgradedDraft) {
        next = {
          ...next,
          providerDrafts: {
            ...entry.providerDrafts,
            google: upgradedDraft,
          },
        }
        changed = true
      }
    }
    return next
  })
  return changed ? { ...settings, profiles } : settings
}

export function migratePersistedState(persistedState: unknown, version?: number): unknown {
  if (!isPlainRecord(persistedState)) return persistedState
  const needsGoogleDefaultsMigration = (version ?? 0) < 3
  return {
    ...persistedState,
    ...(needsGoogleDefaultsMigration && 'settings' in persistedState ? { settings: migrateGoogleDefaults(persistedState.settings) } : {}),
    ...(needsGoogleDefaultsMigration && 'previousPresetConfig' in persistedState ? { previousPresetConfig: migrateGoogleDefaults(persistedState.previousPresetConfig) } : {}),
    agentConversations: stripPersistedAgentConversations(persistedState.agentConversations),
  }
}

export function normalizePersistedState(
  persistedState: unknown,
  fallback: PersistedStateFallback,
  now = Date.now(),
): PersistedStateMergePlan | null {
  if (!isPlainRecord(persistedState)) return null

  const rawSettings = persistedState.settings ?? fallback.settings
  const previous = persistedState.previousPresetConfig
  const renamed = getStoredProviderIdMap(rawSettings, previous)
  const pending = persistedState.pendingTaskProviderMigration
  const pendingTaskProviderMigration = renamed.size ? { providers: Object.fromEntries(renamed) }
    : isPlainRecord(pending) && isPlainRecord(pending.providers) ? {
      providers: Object.fromEntries(Object.entries(pending.providers).filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
      taskIds: Array.isArray(pending.taskIds) ? normalizeStringArray(pending.taskIds, []) : undefined,
    } : undefined
  const settings = normalizeSettings(remapStoredProviderIds(rawSettings, renamed))
  const previousPresetConfig = isPlainRecord(previous) && Array.isArray(previous.profiles)
    ? (() => {
        const normalized = normalizeSettings(remapStoredProviderIds(previous, renamed))
        let agent
        try {
          agent = normalizePresetAgent(previous.agent, normalized.profiles)
        } catch (err) {
          console.warn('忽略无效的 Agent 预置快照', err)
        }
        return {
          customProviders: normalized.customProviders,
          profiles: previous.profiles.length ? normalized.profiles : [],
          ...(agent ? { agent } : {}),
        }
      })()
    : null
  const hasLegacyAgentConversations = Array.isArray(persistedState.agentConversations)
  const agentConversations = hasLegacyAgentConversations
    ? normalizeAgentConversations(persistedState.agentConversations)
    : fallback.agentConversations
  const activeAgentConversationId = typeof persistedState.activeAgentConversationId === 'string' && (
    !hasLegacyAgentConversations || agentConversations.some((conversation) => conversation.id === persistedState.activeAgentConversationId)
  )
    ? persistedState.activeAgentConversationId
    : agentConversations[0]?.id ?? null
  const appMode = persistedState.appMode === 'agent' ? 'agent' : 'gallery'
  const legacyInputDraft = settings.persistInputOnRestart && !('galleryInputDraft' in persistedState)
    ? normalizeAgentInputDraft({ prompt: persistedState.prompt, inputImages: persistedState.inputImages }, now)
    : null
  const galleryInputDraft = settings.persistInputOnRestart && persistedState.galleryInputDraft
    ? normalizeAgentInputDraft(persistedState.galleryInputDraft, now)
    : appMode === 'gallery' ? legacyInputDraft : null
  const normalizedAgentInputDrafts = !settings.persistInputOnRestart
    ? {}
    : hasLegacyAgentConversations
      ? normalizeAgentInputDrafts(persistedState.agentInputDrafts, agentConversations)
      : normalizeAgentInputDraftsByKey(persistedState.agentInputDrafts)
  const cleanedAgentInputDrafts = cleanStaleAgentInputDrafts(normalizedAgentInputDrafts, activeAgentConversationId, now)
  const agentInputDrafts = appMode === 'agent' && activeAgentConversationId && !cleanedAgentInputDrafts[activeAgentConversationId] &&
    legacyInputDraft && !isEmptyAgentInputDraft(legacyInputDraft)
    ? { ...cleanedAgentInputDrafts, [activeAgentConversationId]: legacyInputDraft }
    : cleanedAgentInputDrafts
  const activeDraft = appMode === 'gallery' ? galleryInputDraft
    : activeAgentConversationId ? agentInputDrafts[activeAgentConversationId] : legacyInputDraft
  const favoriteCollections = Array.isArray(persistedState.favoriteCollections)
    ? ensureDefaultFavoriteCollection(normalizeFavoriteCollections(persistedState.favoriteCollections, now), now)
    : fallback.favoriteCollections
  const preferredDefaultFavoriteCollectionId = persistedState.defaultFavoriteCollectionId === null || typeof persistedState.defaultFavoriteCollectionId === 'string'
    ? persistedState.defaultFavoriteCollectionId
    : fallback.defaultFavoriteCollectionId

  return {
    state: {
      settings,
      syncConfig: persistedState.syncConfig ? normalizeSyncConfig(persistedState.syncConfig) : DEFAULT_SYNC_CONFIG,
      previousPresetConfig,
      dismissedPresetProfileIds: normalizeStringArray(persistedState.dismissedPresetProfileIds, fallback.dismissedPresetProfileIds ?? []),
      dismissedPresetProviderIds: normalizeStringArray(persistedState.dismissedPresetProviderIds, fallback.dismissedPresetProviderIds ?? [])
        .map((id) => renamed.get(id) ?? id),
      pendingTaskProviderMigration,
      pendingProfileReferences: isPlainRecord(persistedState.pendingProfileReferences)
        ? Object.fromEntries(Object.entries(persistedState.pendingProfileReferences).filter((entry): entry is [string, { from: string; to: string }] =>
            isPlainRecord(entry[1]) && typeof entry[1].from === 'string' && typeof entry[1].to === 'string'))
        : undefined,
      params: isPlainRecord(persistedState.params) ? normalizeStoredTaskParams(persistedState.params, fallback.params) : fallback.params,
      dismissedCodexCliPrompts: normalizeStringArray(persistedState.dismissedCodexCliPrompts, fallback.dismissedCodexCliPrompts),
      appMode,
      galleryInputDraft: galleryInputDraft && !isEmptyAgentInputDraft(galleryInputDraft) ? galleryInputDraft : null,
      agentConversations,
      activeAgentConversationId,
      agentInputDrafts,
      agentSidebarCollapsed: Boolean(persistedState.agentSidebarCollapsed),
      agentAssetTab: persistedState.agentAssetTab === 'references' ? 'references' : 'outputs',
      agentAssetPanelCollapsed: Boolean(persistedState.agentAssetPanelCollapsed),
      favoriteCollections,
      defaultFavoriteCollectionId: resolveDefaultFavoriteCollectionId(favoriteCollections, preferredDefaultFavoriteCollectionId),
      supportPromptDismissed: Boolean(persistedState.supportPromptDismissed),
      supportPromptOpen: Boolean(persistedState.supportPromptOpen),
      supportPromptSkippedForImportedData: Boolean(persistedState.supportPromptSkippedForImportedData),
      imageSourceUrls: isPlainRecord(persistedState.imageSourceUrls)
        ? Object.fromEntries(Object.entries(persistedState.imageSourceUrls).filter((entry): entry is [string, string] => isHttpUrl(entry[1])))
        : {},
      prompt: activeDraft?.prompt ?? '',
      inputImages: activeDraft?.inputImages ?? [],
      maskDraft: activeDraft?.maskDraft ?? null,
      maskEditorImageId: activeDraft?.maskEditorImageId ?? null,
    },
    hasLegacyAgentConversations,
    shouldMigrateAgentConversations: hasLegacyAgentConversations && agentConversations.length > 0,
  }
}

export function mergePersistedAgentConversations(stored: AgentConversation[], legacy: AgentConversation[]) {
  const merged = new Map<string, AgentConversation>()
  for (const conversation of stored) merged.set(conversation.id, conversation)
  for (const conversation of legacy) {
    const existing = merged.get(conversation.id)
    if (!existing || conversation.updatedAt >= existing.updatedAt) merged.set(conversation.id, conversation)
  }
  return [...merged.values()].sort((a, b) => a.createdAt - b.createdAt)
}
