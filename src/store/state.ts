import type { ReactNode } from 'react'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { AgentConversation, AgentInputDraft, ApiProfile, AppSettings, BatchProgress, PresetConfig, AppMode, SyncConfig, TaskParams, InputImage, MaskDraft, LightboxContext, SketchBoardRequest, TaskRecord, FavoriteCollection } from '../types'
import { DEFAULT_PARAMS } from '../types'
import { DEFAULT_SYNC_CONFIG, normalizeSyncConfig } from '../lib/syncConfig'
import { recordSyncDeletion } from '../lib/syncStateStorage'
import { DEFAULT_SETTINGS, getAgentImageApiProfile, getAgentTextApiProfile, normalizeSettings } from './settingsSchema'
import { isAgentTextApiProfile, validateApiProfile } from '../providers/profileConfig'
import { remapProfileHistory } from '../lib/profileHistory'
import { mergePresetImportedSettings } from '../providers/presetMerge'
import { enforcePresetConfigPolicy, getPresetConfig, getPresetProfileIds, getPresetProviderIds, isPresetConfigDeletionPrevented, isPresetConfigParamsLocked, isPresetProviderDeletionPrevented } from '../lib/presetConfig'
import { dismissAllTooltips } from '../lib/tooltipDismiss'
import { remapImageMentionsForOrder } from '../lib/promptImageMentions'
import { getInputImageProfile, getImageEditSupport, isAgentTextModel, supportsResponsesApi } from '../domain/image'
import { getAgentConversationTaskIds, isEmptyAgentConversation, selectAgentBranch } from '../lib/agentConversationState'
import { agentDraftKey, getAgentDraftOwner, removeConversationInputDrafts, clearInputDraftState, restoreAgentInputDraftState, restoreGalleryInputDraftState, saveActiveAgentInputDrafts, saveGalleryInputDraft, syncActiveInputDraft, updateInputDraftImages } from '../lib/inputDraftState'
import { DEFAULT_FAVORITE_COLLECTION_ID, createDefaultFavoriteCollection, ensureDefaultFavoriteCollection, normalizeFavoriteCollections, resolveDefaultFavoriteCollectionId } from '../lib/favoriteState'
import { type PersistedAppState, createPersistedState, migratePersistedState, normalizePersistedState } from '../lib/persistedState'
import { getGeneratedImageCount } from '../lib/taskState'
import { isTauri } from '../lib/platform'
import { useSettingsDataTransfer } from '../lib/dataProgress'
import { tauriStorage } from '../lib/tauriStorage'
import { createPrivacyModeState, isPrivacyHiddenConversation, restorePrivacyInputState, type PrivacyModeState } from '../lib/privacyMode'

export const SUPPORT_PROMPT_IMAGE_THRESHOLD = 50
const AGENT_CONVERSATION_TITLE_MAX_LENGTH = 28
const ERROR_TOAST_MAX_LENGTH = 80

export type ToastType = 'info' | 'success' | 'warning' | 'error'
export type AgentDeletionResult = 'deleted' | 'deleted-with-warning' | 'running' | 'not-found'

export function getErrorToastMessage(message: string): string {
  const text = message.trim()
  if (!text) return '操作失败'

  const firstLine = text.split(/\r?\n/)[0]?.trim() ?? ''
  const separatorIndex = firstLine.search(/[：:]/)
  if (separatorIndex > 0) {
    const title = firstLine.slice(0, separatorIndex).trim()
    if (isErrorToastTitle(title)) return title
  }

  if (firstLine.length > ERROR_TOAST_MAX_LENGTH) return '操作失败，请查看详情'
  return firstLine || '操作失败'
}

function getToastMessage(message: string, type: ToastType): string {
  return type === 'error' ? getErrorToastMessage(message) : message
}

function isErrorToastTitle(title: string): boolean {
  return /(?:失败|错误|异常|报错|无法|不能|超时|中断|断开|请先|请输入|已达上限|不存在|已丢失)$/.test(title)
}

export type SettingsTab = 'general' | 'appearance' | 'agent' | 'skill' | 'api' | 'sync' | 'data' | 'about'

let uid = 0

export function genId(): string {
  return Date.now().toString(36) + (++uid).toString(36) + Math.random().toString(36).slice(2, 6)
}

export function orderImagesWithMaskFirst(images: InputImage[], maskTargetImageId: string | null | undefined) {
  if (!maskTargetImageId) return images
  const maskIdx = images.findIndex((img) => img.id === maskTargetImageId)
  if (maskIdx <= 0) return images
  const next = [...images]
  const [maskImage] = next.splice(maskIdx, 1)
  next.unshift(maskImage)
  return next
}

export function isAgentTask(task: TaskRecord) {
  return task.sourceMode === 'agent' || Boolean(task.agentConversationId || task.agentRoundId)
}

export function countSuccessfulOutputImages(tasks: TaskRecord[]) {
  return tasks.reduce((count, task) => count + (task.status === 'done' && !isAgentTask(task) ? getGeneratedImageCount(task) : 0), 0)
}

export function getAgentProfileValidationError(settings: AppSettings, textProfile = getAgentTextApiProfile(settings), imageProfile = getAgentImageApiProfile(settings)): { profile: ApiProfile | null; message: string } | null {
  if (textProfile && !isAgentTextModel(textProfile.model) && settings.profiles.some((item) => item.id === textProfile.id && isAgentTextApiProfile(item))) {
    return { profile: textProfile, message: `「${textProfile.name}」当前使用图像模型。请选择文本模型，或在「设置 → API 配置」中添加文本模型。` }
  }
  if (!textProfile || !isAgentTextApiProfile(textProfile)) {
    return { profile: textProfile, message: 'Agent 模式需要使用支持 Responses API 的文本模型配置。' }
  }
  const textProfileError = validateApiProfile(textProfile)
  if (textProfileError) return { profile: textProfile, message: `文本模型 API 配置不完整：${textProfileError}` }

  if (settings.agentApiConfigMode === 'hybrid') {
    if (!imageProfile) return { profile: null, message: '图像模型 API 配置不存在，请在「设置 → Agent 配置」中选择可用的图像模型配置。' }
    const imageProfileError = validateApiProfile(imageProfile)
    if (imageProfileError) return { profile: imageProfile, message: `图像模型 API 配置不完整：${imageProfileError}` }
  }

  return null
}

export function mergeImportedAgentConversations(current: AgentConversation[], imported: AgentConversation[]) {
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

export function createAgentConversation(now = Date.now()): AgentConversation {
  return {
    id: genId(),
    title: '新对话',
    activeRoundId: null,
    createdAt: now,
    updatedAt: now,
    rounds: [],
    messages: [],
  }
}

export function createAgentConversationTitle(prompt: string, fallbackTitle: string) {
  const title = prompt.replace(/\s+/g, ' ').trim()
  if (!title) return fallbackTitle
  const chars = Array.from(title)
  if (chars.length <= AGENT_CONVERSATION_TITLE_MAX_LENGTH) return title
  return `${chars.slice(0, AGENT_CONVERSATION_TITLE_MAX_LENGTH - 3).join('')}...`
}

function getLatestAgentConversation(conversations: AgentConversation[]) {
  return conversations.reduce<AgentConversation | null>((latest, conversation) => {
    if (!latest) return conversation
    if (conversation.updatedAt !== latest.updatedAt) return conversation.updatedAt > latest.updatedAt ? conversation : latest
    return conversation.createdAt > latest.createdAt ? conversation : latest
  }, null)
}

let agentConversationPersistenceReady = false
let agentConversationMigrationPending = false

export function setAgentConversationPersistenceReady(ready = true) {
  agentConversationPersistenceReady = ready
}

export function markAgentConversationMigrationPending(pending = true) {
  agentConversationMigrationPending = pending
}

export function getAgentConversationPersistenceState() {
  return { ready: agentConversationPersistenceReady, migrationPending: agentConversationMigrationPending }
}

export function getPersistedState(state: AppState) {
  // 隐私模式中输入框已清空，仍保存进入前的输入，刷新后不丢失
  const source = state.privacyMode ? { ...state, ...state.privacyMode.inputSnapshot } : state
  return createPersistedState(source, agentConversationMigrationPending)
}

function mergePersistedState(persistedState: unknown, currentState: AppState): AppState {
  const plan = normalizePersistedState(persistedState, currentState)
  if (!plan) return currentState
  if (plan.shouldMigrateAgentConversations) agentConversationMigrationPending = true
  return {
    ...currentState,
    ...plan.state,
    activeFavoriteCollectionId: null,
    favoritePickerTaskIds: null,
  }
}

export interface AppState {
  // 模式
  appMode: AppMode
  setAppMode: (mode: AppMode) => void

  // 设置
  settings: AppSettings
  syncConfig: SyncConfig
  setSyncConfig: (config: Partial<SyncConfig>) => void
  previousPresetConfig: PresetConfig | null
  pendingProfileReferences?: PersistedAppState['pendingProfileReferences']
  pendingTaskProviderMigration?: PersistedAppState['pendingTaskProviderMigration']
  setSettings: (s: Partial<AppSettings>) => void
  setPresetImportedSettings: (
    importedSettings: Partial<AppSettings> | unknown,
    transform?: (settings: AppSettings) => Partial<AppSettings>,
  ) => Promise<void>
  dismissedPresetProfileIds: string[]
  dismissPresetProfile: (id: string) => void
  restorePresetProfile: (id: string) => void
  dismissedPresetProviderIds: string[]
  dismissPresetProvider: (id: string) => void
  restorePresetProvider: (id: string) => void
  dismissedCodexCliPrompts: string[]
  dismissCodexCliPrompt: (key: string) => void

  // 输入
  prompt: string
  setPrompt: (p: string) => void
  /**
   * 输入框最后一次的选区（可见文本偏移），供画板等外部入口插入胶囊并覆盖选中内容；未聚焦过时为 null。
   * 同时记下当时的提示词，提示词被其他途径替换后选区即失效，使用前需比对。
   */
  promptSelection: { start: number; end: number; prompt: string } | null
  setPromptSelection: (selection: { start: number; end: number }) => void
  inputImages: InputImage[]
  addInputImage: (img: InputImage) => void
  replaceInputImage: (idx: number, img: InputImage) => void
  /** 设置或清除参考图上的 markup 标注层 */
  setInputImageMarkup: (imageId: string, markupImageId: string | undefined) => void
  removeInputImage: (idx: number) => void
  clearInputImages: () => void
  setInputImages: (imgs: InputImage[], options?: { equivalentImageIds?: Record<string, string> }) => void
  moveInputImage: (fromIdx: number, toIdx: number) => void
  maskDraft: MaskDraft | null
  setMaskDraft: (draft: MaskDraft | null) => void
  clearMaskDraft: () => void
  maskEditorImageId: string | null
  setMaskEditorImageId: (id: string | null) => void
  galleryInputDraft: AgentInputDraft | null

  // 参数
  params: TaskParams
  setParams: (p: Partial<TaskParams>) => void
  reusedTaskApiProfileId: string | null
  reusedTaskApiProfileName: string | null
  reusedTaskApiProfileMissing: boolean
  /** 临时复用其他配置时使用的模型，只在本次复用中生效，不写入该配置 */
  reusedTaskApiModel: string | null
  setReusedTaskApiProfile: (profileId: string | null, missing?: boolean, profileName?: string | null, model?: string | null) => void
  setReusedTaskApiModel: (model: string) => void
  /** 正在进行的批量提交进度，仅保存在内存中 */
  batchProgress: BatchProgress | null
  setBatchProgress: (progress: BatchProgress | null) => void

  // Agent
  agentConversations: AgentConversation[]
  agentConversationsLoaded: boolean
  activeAgentConversationId: string | null
  agentInputDrafts: Record<string, AgentInputDraft>
  agentSidebarCollapsed: boolean
  agentAssetTab: 'references' | 'outputs'
  agentAssetPanelCollapsed: boolean
  agentMobileHeaderVisible: boolean
  agentEditingRoundId: string | null
  agentEditingConversationId: string | null
  agentGeneratingTitleIds: Record<string, true>
  createAgentConversation: () => string
  setActiveAgentConversationId: (id: string | null) => void
  setActiveAgentRoundId: (conversationId: string, roundId: string | null) => void
  renameAgentConversation: (id: string, title: string) => void
  deleteAgentConversation: (id: string, deleteRelatedTasks?: boolean) => Promise<void>
  deleteAgentRound: (conversationId: string, roundId: string) => Promise<AgentDeletionResult>
  deleteAgentAssistantMessage: (conversationId: string, messageId: string) => Promise<AgentDeletionResult>
  setAgentSidebarCollapsed: (collapsed: boolean) => void
  setAgentAssetTab: (tab: 'references' | 'outputs') => void
  setAgentAssetPanelCollapsed: (collapsed: boolean) => void
  setAgentMobileHeaderVisible: (visible: boolean) => void
  setAgentEditingRoundId: (id: string | null) => void
  setAgentEditingConversationId: (id: string | null) => void

  // 任务列表
  tasks: TaskRecord[]
  setTasks: (t: TaskRecord[]) => void
  favoriteCollections: FavoriteCollection[]
  setFavoriteCollections: (collections: FavoriteCollection[]) => void
  defaultFavoriteCollectionId: string | null
  setDefaultFavoriteCollectionId: (id: string | null) => void
  activeFavoriteCollectionId: string | null
  isManageCollectionsModalOpen: boolean
  setActiveFavoriteCollectionId: (id: string | null) => void
  openManageCollectionsModal: () => void
  closeManageCollectionsModal: () => void
  favoritePickerTaskIds: string[] | null
  openFavoritePicker: (taskIds: string[]) => void
  closeFavoritePicker: () => void
  streamPreviews: Record<string, string>
  streamPreviewSlots: Record<string, Record<string, string>>
  setTaskStreamPreview: (taskId: string, image?: string, requestIndex?: number) => void

  // 搜索和筛选
  searchQuery: string
  setSearchQuery: (q: string) => void
  filterStatus: 'all' | 'running' | 'done' | 'error'
  setFilterStatus: (status: AppState['filterStatus']) => void
  filterFavorite: boolean
  setFilterFavorite: (f: boolean) => void

  // 多选
  selectedTaskIds: string[]
  setSelectedTaskIds: (ids: string[] | ((prev: string[]) => string[])) => void
  toggleTaskSelection: (id: string, force?: boolean) => void
  clearSelection: () => void
  selectedFavoriteCollectionIds: string[]
  setSelectedFavoriteCollectionIds: (ids: string[] | ((prev: string[]) => string[])) => void
  toggleFavoriteCollectionSelection: (id: string, force?: boolean) => void
  clearFavoriteCollectionSelection: () => void

  // 界面
  detailTaskId: string | null
  setDetailTaskId: (id: string | null) => void
  lightboxImageId: string | null
  lightboxImageList: string[]
  /** 预览参考图时对应的提示词，按图片在列表中的位置取其评论；为空时不显示评论 */
  lightboxCommentPrompt: string | null
  /** 预览参考图时各图片对应的 markup 标注层 image store id；同一参考图在不同任务中的标注不同，需随预览传入 */
  lightboxMarkupIds: Record<string, string | undefined>
  lightboxContext: LightboxContext | null
  setLightboxImageId: (id: string | null, list?: string[], commentPrompt?: string | null, markupIds?: Record<string, string | undefined>, context?: LightboxContext | null) => void
  /** 画板；baseImageSrc 为画布底图，replaceImageId 为完成后要替换的参考图 */
  sketchBoard: SketchBoardRequest | null
  setSketchBoard: (board: SketchBoardRequest | null) => void
  showSettings: boolean
  settingsTabRequest: SettingsTab | null
  setShowSettings: (v: boolean, tab?: SettingsTab) => void
  supportPromptOpen: boolean
  supportPromptDismissed: boolean
  supportPromptSkippedForImportedData: boolean
  /** 通过链接添加的参考图 id 到原链接，供只接受链接参考图的自定义服务商使用 */
  imageSourceUrls: Record<string, string>
  setSupportPromptOpen: (v: boolean) => void
  dismissSupportPrompt: () => void

  // 提示
  toast: { message: string; type: ToastType } | null
  showToast: (message: string, type?: ToastType) => void

  // 确认弹窗
  confirmDialog: {
    title: string
    message: string
    /** 显示在 message 下方的自定义内容，过长时可滚动 */
    content?: ReactNode
    checkbox?: {
      label: string
      defaultChecked?: boolean
      disabled?: boolean
      tone?: 'primary' | 'danger'
    }
    confirmText?: string
    cancelText?: string
    showCancel?: boolean
    buttons?: Array<{
      label: string
      tone?: 'primary' | 'secondary' | 'danger' | 'warning'
      action: (checkboxChecked?: boolean) => void
    }>
    icon?: 'info' | 'copy' | 'error'
    minConfirmDelayMs?: number
    messageAlign?: 'left' | 'center'
    tone?: 'danger' | 'warning'
    awaitAction?: boolean
    /** awaitAction 执行期间确认按钮显示的文字 */
    busyText?: string
    action?: (checkboxChecked?: boolean) => void | boolean | Promise<void | boolean>
    cancelAction?: (checkboxChecked?: boolean) => void
  } | null
  setConfirmDialog: (d: AppState['confirmDialog']) => void

  // 隐私模式：不持久化，刷新页面后自然退出
  privacyMode: PrivacyModeState | null
  /** 每次进入隐私模式时递增，作为弹窗组件的 key，丢弃组件内部打开的弹窗和未保存内容 */
  privacyModeEpoch: number
  /** 设置弹窗的 key；导入导出中进入隐私模式时不变，保留进行中的传输状态 */
  settingsModalEpoch: number
  togglePrivacyMode: () => void
}

export interface StoreRuntimeHooks {
  persistMigratedProfileHistory: (tasks: TaskRecord[]) => Promise<void>
  deleteAgentRound: AppState['deleteAgentRound']
  deleteAgentAssistantMessage: AppState['deleteAgentAssistantMessage']
  /** 在移除会话前取消准备、恢复和执行中的任务。 */
  onAgentConversationDeleted: (conversation: AgentConversation, tasks: TaskRecord[]) => void
  removeMultipleTasks: (taskIds: string[]) => Promise<void>
  getPreparingConversations: () => Pick<ReadonlyMap<string, unknown>, 'has' | 'keys'>
  /** 隐私模式只停止后续批量提交，退出时统一提示。 */
  stopActiveBatch: () => void
  deleteImageIfUnreferenced: (id: string) => Promise<void>
  deleteCachedImage: (id: string) => void
}

let runtimeHooks: StoreRuntimeHooks | undefined

/** 应用入口在开放交互前注册运行时回调。 */
export function registerStoreRuntimeHooks(hooks: StoreRuntimeHooks) {
  runtimeHooks = hooks
}

function getRuntimeHooks() {
  if (!runtimeHooks) throw new Error('尚未注册 Store 运行时回调')
  return runtimeHooks
}

const PERSIST_STORAGE_KEY = 'gpt-image-playground'
let suppressWebPersist = false

const webLocalStorage = {
  getItem(name: string) {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(name)
  },
  setItem(name: string, value: string) {
    if (typeof window === 'undefined' || suppressWebPersist) return
    window.localStorage.setItem(name, value)
  },
  removeItem(name: string) {
    if (typeof window === 'undefined') return
    window.localStorage.removeItem(name)
  },
}

export const useStore = create<AppState>()(
  persist(
    (set, get) => ({
      // 模式
      appMode: 'gallery',
      setAppMode: (appMode) => {
        if (appMode === 'agent' && get().appMode === 'agent') return
        if (appMode === 'gallery') {
          const state = get()
          const agentInputDrafts = saveActiveAgentInputDrafts(state)
          const galleryInputDraft = saveGalleryInputDraft(state)
          set((state) => ({
            appMode,
            agentInputDrafts,
            galleryInputDraft,
            agentMobileHeaderVisible: true,
            selectedTaskIds: [],
            selectedFavoriteCollectionIds: [],
            agentEditingRoundId: null,
            ...(state.appMode === 'agent' ? restoreGalleryInputDraftState(galleryInputDraft) : {}),
          }))
          return
        }

        const state = get()
        const settings = normalizeSettings(state.settings)
        const activeProfile = settings.profiles.find((item) => item.id === settings.activeProfileId)!
        const agentValidationError = getAgentProfileValidationError(settings)

        if (!agentValidationError) {
          const galleryInputDraft = saveGalleryInputDraft(state)
          set((state) => ({
            appMode: 'agent',
            galleryInputDraft,
            agentMobileHeaderVisible: false,
            agentSidebarCollapsed: true,
            agentAssetPanelCollapsed: true,
            selectedTaskIds: [],
            selectedFavoriteCollectionIds: [],
            ...restoreAgentInputDraftState(state.agentInputDrafts, state.activeAgentConversationId),
          }))
          return
        }

        if (settings.agentApiConfigMode === 'off' && supportsResponsesApi(activeProfile.provider) && activeProfile.apiMode !== 'responses') {
          state.setConfirmDialog({
            title: '需要 Responses API 配置',
            message: `当前配置「${activeProfile.name}」使用的是 Images API，仅支持生成图片，无 Agent 模式需要的对话能力。\n\n请在「设置 → API 配置」中将当前配置调整为 Responses API，或切换/新建一个支持 Responses API 的配置。`,
            confirmText: '去设置',
            cancelText: '取消',
            action: () => {
              useStore.getState().setShowSettings(true, 'api')
            },
          })
          return
        }

        if (settings.agentApiConfigMode !== 'off') {
          state.setConfirmDialog({
            title: 'Agent API 配置不完整',
            message: `${agentValidationError.message}\n\n请在「设置 → Agent 配置」中选择或新建可用配置。`,
            confirmText: '去设置',
            cancelText: '取消',
            action: () => {
              useStore.getState().setShowSettings(true, 'agent')
            },
          })
          return
        }

        state.setConfirmDialog({
          title: supportsResponsesApi(activeProfile.provider) ? 'Agent API 配置不完整' : '配置不支持 Agent 模式',
          message: supportsResponsesApi(activeProfile.provider) ? agentValidationError.message : `当前配置「${activeProfile.name}」所属的服务商暂不支持 Agent 模式。Agent 模式需要使用支持 Responses API 的文本模型配置。\n\n请在「设置 → API 配置」中切换或新建一个支持 Responses API 的配置。`,
          confirmText: '去设置',
          cancelText: '取消',
          action: () => {
            useStore.getState().setShowSettings(true, 'api')
          },
        })
      },

      // 设置
      settings: { ...DEFAULT_SETTINGS },
      syncConfig: DEFAULT_SYNC_CONFIG,
      setSyncConfig: (patch) => set((st) => ({
        syncConfig: normalizeSyncConfig({
          ...st.syncConfig,
          ...patch,
          ...(patch.webdav ? { webdav: { ...st.syncConfig.webdav, ...patch.webdav } } : {}),
          ...(patch.s3 ? { s3: { ...st.syncConfig.s3, ...patch.s3 } } : {}),
        }),
      })),
      previousPresetConfig: null,
      dismissedPresetProfileIds: [],
      dismissPresetProfile: (id) => set((state) => ({
        dismissedPresetProfileIds: state.dismissedPresetProfileIds.includes(id)
          ? state.dismissedPresetProfileIds
          : [...state.dismissedPresetProfileIds, id],
      })),
      restorePresetProfile: (id) => set((state) => ({
        dismissedPresetProfileIds: state.dismissedPresetProfileIds.filter((item) => item !== id),
      })),
      dismissedPresetProviderIds: [],
      dismissPresetProvider: (id) => set((state) => ({
        dismissedPresetProviderIds: state.dismissedPresetProviderIds.includes(id)
          ? state.dismissedPresetProviderIds
          : [...state.dismissedPresetProviderIds, id],
      })),
      restorePresetProvider: (id) => set((state) => ({
        dismissedPresetProviderIds: state.dismissedPresetProviderIds.filter((item) => item !== id),
      })),
      setSettings: (s) => set((st) => {
        const previous = normalizeSettings(st.settings)
        const incoming = s as Partial<AppSettings>
        const hasLegacyOverrides =
          incoming.baseUrl !== undefined ||
          incoming.apiKey !== undefined ||
          incoming.model !== undefined ||
          incoming.timeout !== undefined ||
          incoming.apiMode !== undefined ||
          incoming.codexCli !== undefined ||
          incoming.apiProxy !== undefined ||
          incoming.streamImages !== undefined ||
          incoming.streamPartialImages !== undefined
        const merged = normalizeSettings({ ...previous, ...incoming })
        if (hasLegacyOverrides && incoming.profiles === undefined) {
          merged.profiles = merged.profiles.map((profile) =>
            profile.id === merged.activeProfileId
              ? {
                  ...profile,
                  baseUrl: incoming.baseUrl ?? profile.baseUrl,
                  apiKey: incoming.apiKey ?? profile.apiKey,
                  model: incoming.model ?? profile.model,
                  timeout: incoming.timeout ?? profile.timeout,
                  apiMode: incoming.apiMode === 'images' || incoming.apiMode === 'responses' ? incoming.apiMode : profile.apiMode,
                  codexCli: incoming.codexCli ?? profile.codexCli,
                  apiProxy: incoming.apiProxy ?? profile.apiProxy,
                  streamImages: incoming.streamImages ?? profile.streamImages,
                  streamPartialImages: incoming.streamPartialImages ?? profile.streamPartialImages,
                }
              : profile,
          )
        }
        const effectiveDismissedPresetProviderIds = st.dismissedPresetProviderIds.filter((id) =>
          !isPresetProviderDeletionPrevented(id, previous.profiles),
        )
        const settings = normalizeSettings(enforcePresetConfigPolicy(merged, {
          dismissedPresetProviderIds: effectiveDismissedPresetProviderIds,
        }))
        const shouldClearReusedProfile = st.reusedTaskApiProfileId && settings.activeProfileId === st.reusedTaskApiProfileId
        return {
          settings,
          ...(shouldClearReusedProfile
            ? { reusedTaskApiProfileId: null, reusedTaskApiProfileName: null, reusedTaskApiProfileMissing: false, reusedTaskApiModel: null }
            : {}),
        }
      }),
      setPresetImportedSettings: async (importedSettings, transform) => {
        let updatedTasks: TaskRecord[] = []
        const references: NonNullable<AppState['pendingProfileReferences']> = {}
        set((state) => {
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
            await getRuntimeHooks().persistMigratedProfileHistory(updatedTasks)
            set((state) => {
              const pending = Object.entries(state.pendingProfileReferences ?? {}).filter(([key, id]) => references[key] !== id)
              return { pendingProfileReferences: pending.length ? Object.fromEntries(pending) : undefined }
            })
          } catch (err) {
            console.warn('保存配置迁移后的历史记录失败', err)
            get().showToast('历史配置引用将在下次启动时重新保存', 'warning')
          }
        }
      },
      dismissedCodexCliPrompts: [],
      dismissCodexCliPrompt: (key) => set((st) => ({
        dismissedCodexCliPrompts: st.dismissedCodexCliPrompts.includes(key)
          ? st.dismissedCodexCliPrompts
          : [...st.dismissedCodexCliPrompts, key],
      })),

      // 输入
      prompt: '',
      setPrompt: (prompt) => set((s) => syncActiveInputDraft(s, { prompt })),
      promptSelection: null,
      setPromptSelection: (selection) => set((s) => ({ promptSelection: { ...selection, prompt: s.prompt } })),
      inputImages: [],
      addInputImage: (img) =>
        set((s) => {
          if (s.inputImages.find((i) => i.id === img.id)) return s
          return syncActiveInputDraft(s, { inputImages: [...s.inputImages, img] })
        }),
      replaceInputImage: (idx, img) => {
        let removed = null as InputImage | null
        set((s) => {
          if (idx < 0 || idx >= s.inputImages.length) return s
          const previous = s.inputImages[idx]
          if (!previous || previous.id === img.id) return s
          if (s.inputImages.some((item, itemIdx) => itemIdx !== idx && item.id === img.id)) return s
          removed = previous
          const inputImages = s.inputImages.map((item, itemIdx) => itemIdx === idx ? img : item)
          return syncActiveInputDraft(s, updateInputDraftImages(s, inputImages, {
            equivalentImageIds: { [previous.id]: img.id },
            clearMissingMask: previous.id === s.maskDraft?.targetImageId,
          }))
        })
        // 换了图片后旧标注对不上新图，随旧图一起清理
        for (const id of [removed?.id, removed?.markupImageId]) {
          if (id) void getRuntimeHooks().deleteImageIfUnreferenced(id)
        }
      },
      setInputImageMarkup: (imageId, markupImageId) => {
        let previousMarkupId: string | undefined
        set((s) => {
          const target = s.inputImages.find((img) => img.id === imageId)
          if (!target || target.markupImageId === markupImageId) return s
          previousMarkupId = target.markupImageId
          const inputImages = s.inputImages.map((img) => {
            if (img.id !== imageId) return img
            const { markupImageId: _previous, ...rest } = img
            return markupImageId ? { ...rest, markupImageId } : rest
          })
          return syncActiveInputDraft(s, { inputImages })
        })
        if (previousMarkupId) void getRuntimeHooks().deleteImageIfUnreferenced(previousMarkupId)
      },
      removeInputImage: (idx) =>
        set((s) => {
          const removed = s.inputImages[idx]
          const inputImages = s.inputImages.filter((_, i) => i !== idx)
          return syncActiveInputDraft(s, updateInputDraftImages(s, inputImages, {
            clearMissingMask: removed?.id === s.maskDraft?.targetImageId,
          }))
        }),
      clearInputImages: () =>
        set((s) => {
          for (const img of s.inputImages) getRuntimeHooks().deleteCachedImage(img.id)
          return syncActiveInputDraft(s, {
            ...updateInputDraftImages(s, []),
            maskDraft: null,
            maskEditorImageId: null,
          })
        }),
      setInputImages: (imgs, options) =>
        set((s) => {
          const inputImages = orderImagesWithMaskFirst(imgs, s.maskDraft?.targetImageId)
          return syncActiveInputDraft(s, updateInputDraftImages(s, inputImages, {
            equivalentImageIds: options?.equivalentImageIds,
          }))
        }),
      moveInputImage: (fromIdx, toIdx) =>
        set((s) => {
          const images = [...s.inputImages]
          if (fromIdx < 0 || fromIdx >= images.length) return s
          const maskTargetImageId = s.maskDraft?.targetImageId
          if (maskTargetImageId && images[fromIdx]?.id === maskTargetImageId) return s
          const minTargetIdx = maskTargetImageId && images.some((img) => img.id === maskTargetImageId) ? 1 : 0
          const targetIdx = Math.max(minTargetIdx, Math.min(images.length, toIdx))
          const insertIdx = fromIdx < targetIdx ? targetIdx - 1 : targetIdx
          if (insertIdx === fromIdx) return s
          const [moved] = images.splice(fromIdx, 1)
          images.splice(insertIdx, 0, moved)
          return syncActiveInputDraft(s, updateInputDraftImages(s, images, { clearMissingMask: false }))
        }),
      maskDraft: null,
      setMaskDraft: (maskDraft) =>
        set((s) => {
          const inputImages = orderImagesWithMaskFirst(s.inputImages, maskDraft?.targetImageId)
          return syncActiveInputDraft(s, {
            maskDraft,
            inputImages,
            prompt: remapImageMentionsForOrder(s.prompt, s.inputImages, inputImages),
          })
        }),
      clearMaskDraft: () => set((s) => syncActiveInputDraft(s, { maskDraft: null })),
      maskEditorImageId: null,
      setMaskEditorImageId: (maskEditorImageId) => {
        const state = get()
        const reason = maskEditorImageId && getImageEditSupport(getInputImageProfile(state), state.params, state.settings, state.appMode === 'agent', state.inputImages.length).maskDisabledReason
        if (reason) {
          state.showToast(reason, 'info')
          return
        }
        if (maskEditorImageId) dismissAllTooltips()
        set((s) => syncActiveInputDraft(s, { maskEditorImageId }))
      },
      galleryInputDraft: null,

      // 参数
      params: { ...DEFAULT_PARAMS },
      setParams: (p) => set((s) => ({ params: { ...s.params, ...p } })),
      reusedTaskApiProfileId: null,
      reusedTaskApiProfileName: null,
      reusedTaskApiProfileMissing: false,
      reusedTaskApiModel: null,
      setReusedTaskApiProfile: (profileId, missing = false, profileName = null, model = null) => set({
        reusedTaskApiProfileId: profileId,
        reusedTaskApiProfileName: profileName,
        reusedTaskApiProfileMissing: missing,
        reusedTaskApiModel: profileId ? model : null,
      }),
      setReusedTaskApiModel: (reusedTaskApiModel) => set({ reusedTaskApiModel }),
      batchProgress: null,
      setBatchProgress: (batchProgress) => set({ batchProgress }),

      // Agent
      agentConversations: [],
      agentConversationsLoaded: false,
      activeAgentConversationId: null,
      agentInputDrafts: {},
      agentSidebarCollapsed: true,
      agentAssetTab: 'outputs',
      agentAssetPanelCollapsed: false,
      agentMobileHeaderVisible: false,
      agentEditingRoundId: null,
      agentEditingConversationId: null,
      agentGeneratingTitleIds: {},
      createAgentConversation: () => {
        const now = Date.now()
        const latestConversation = getLatestAgentConversation(get().agentConversations)
        if (latestConversation && isEmptyAgentConversation(latestConversation) && !runtimeHooks?.getPreparingConversations().has(latestConversation.id)) {
          set((state) => {
            const agentInputDrafts = saveActiveAgentInputDrafts(state)
            return {
              agentConversations: state.agentConversations.map((conversation) =>
                conversation.id === latestConversation.id
                  ? { ...conversation, createdAt: now, updatedAt: now }
                  : conversation,
              ),
              activeAgentConversationId: latestConversation.id,
              agentInputDrafts,
              agentSidebarCollapsed: true,
              agentEditingRoundId: null,
              ...restoreAgentInputDraftState(agentInputDrafts, latestConversation.id),
            }
          })
          return latestConversation.id
        }

        const conversation = createAgentConversation(now)
        set((state) => {
          const agentInputDrafts = saveActiveAgentInputDrafts(!state.activeAgentConversationId && !state.agentConversations.length
            ? { ...state, activeAgentConversationId: conversation.id, agentEditingRoundId: null }
            : state)
          return {
            agentConversations: [
              ...state.agentConversations,
              conversation,
            ],
            activeAgentConversationId: conversation.id,
            agentInputDrafts,
            agentSidebarCollapsed: true,
            agentEditingRoundId: null,
            ...restoreAgentInputDraftState(agentInputDrafts, conversation.id),
          }
        })
        return conversation.id
      },
      setActiveAgentConversationId: (id) => set((state) => {
        const agentInputDrafts = saveActiveAgentInputDrafts(state)
        return {
          activeAgentConversationId: id,
          agentInputDrafts,
          agentSidebarCollapsed: true,
          agentAssetPanelCollapsed: true,
          agentEditingRoundId: null,
          ...restoreAgentInputDraftState(agentInputDrafts, id),
        }
      }),
      setActiveAgentRoundId: (conversationId, roundId) => set((state) => {
        const conversation = state.agentConversations.find((item) => item.id === conversationId)
        if (!conversation) return {}
        const visible = state.appMode === 'agent' && state.activeAgentConversationId === conversationId
        const drafts = { ...(visible ? saveActiveAgentInputDrafts(state) : state.agentInputDrafts) }
        if (roundId !== conversation.activeRoundId) {
          const from = agentDraftKey(conversationId, 'branch', conversation.activeRoundId ?? null)
          const to = agentDraftKey(conversationId, 'branch', roundId)
          if (drafts[conversationId]) drafts[from] = drafts[conversationId]
          else delete drafts[from]
          if (drafts[to]) drafts[conversationId] = drafts[to]
          else delete drafts[conversationId]
          delete drafts[to]
        }
        return {
          agentConversations: state.agentConversations.map((item) => item === conversation
            ? { ...item, ...selectAgentBranch(item, roundId), updatedAt: Date.now() } : item),
          agentInputDrafts: drafts,
          ...(visible ? { agentEditingRoundId: null, ...restoreAgentInputDraftState(drafts, conversationId) } : {}),
        }
      }),
      renameAgentConversation: (id, title) => set((state) => ({ agentConversations: state.agentConversations.map((c) => (c.id === id ? { ...c, title, updatedAt: Date.now() } : c)) })),
      deleteAgentConversation: async (id, deleteRelatedTasks = false) => {
        const state = get()
        const conversation = state.agentConversations.find((item) => item.id === id)
        if (!conversation) return
        const taskIds = new Set(getAgentConversationTaskIds(conversation, state.tasks, state.agentConversations))
        getRuntimeHooks().onAgentConversationDeleted(conversation, state.tasks.filter((task) => taskIds.has(task.id)))
        set((latest) => {
          const activeDeleted = latest.activeAgentConversationId === id
          const privacy = latest.privacyMode
          const snapshot = privacy?.inputSnapshot
          return {
            agentConversations: latest.agentConversations.filter((item) => item.id !== id),
            agentInputDrafts: removeConversationInputDrafts(latest.agentInputDrafts, id),
            ...(activeDeleted ? {
              activeAgentConversationId: null,
              agentEditingRoundId: null,
              ...(latest.appMode === 'agent' ? clearInputDraftState() : {}),
            } : {}),
            ...(privacy && snapshot ? {
              privacyMode: { ...privacy, inputSnapshot: {
                ...snapshot,
                agentInputDrafts: removeConversationInputDrafts(snapshot.agentInputDrafts, id),
                ...(snapshot.activeAgentConversationId === id ? {
                  activeAgentConversationId: null, agentEditingRoundId: null,
                  ...(snapshot.appMode === 'agent' ? clearInputDraftState() : {}),
                } : {}),
              } },
            } : {}),
          }
        })
        if (deleteRelatedTasks) await getRuntimeHooks().removeMultipleTasks([...taskIds])
        void recordSyncDeletion('agentConversations', [id])
      },
      deleteAgentRound: (conversationId, roundId) => getRuntimeHooks().deleteAgentRound(conversationId, roundId),
      deleteAgentAssistantMessage: (conversationId, messageId) => getRuntimeHooks().deleteAgentAssistantMessage(conversationId, messageId),
      setAgentSidebarCollapsed: (agentSidebarCollapsed) => set({ agentSidebarCollapsed }),
      setAgentAssetTab: (agentAssetTab) => set({ agentAssetTab }),
      setAgentAssetPanelCollapsed: (agentAssetPanelCollapsed) => set({ agentAssetPanelCollapsed }),
      setAgentMobileHeaderVisible: (agentMobileHeaderVisible) => set({ agentMobileHeaderVisible }),
      setAgentEditingRoundId: (agentEditingRoundId) => set((state) => {
        if (state.agentEditingRoundId === agentEditingRoundId) return {}
        const id = state.activeAgentConversationId
        if (!id || state.appMode !== 'agent') return { agentEditingRoundId }
        const drafts = { ...state.agentInputDrafts }
        const editKey = agentEditingRoundId ? agentDraftKey(id, 'edit', agentEditingRoundId) : null
        for (const key of Object.keys(drafts)) {
          const owner = getAgentDraftOwner(key)
          if (owner.conversationId === id && owner.kind === 'edit' && key !== editKey) delete drafts[key]
        }
        if (editKey) delete drafts[id]
        return { agentEditingRoundId, agentInputDrafts: drafts, ...restoreAgentInputDraftState(drafts, editKey ?? id) }
      }),
      setAgentEditingConversationId: (agentEditingConversationId) => set({ agentEditingConversationId }),

      // 任务
      tasks: [],
      setTasks: (tasks) => set(() => ({
        tasks,
        ...(countSuccessfulOutputImages(tasks) <= SUPPORT_PROMPT_IMAGE_THRESHOLD
          ? { supportPromptSkippedForImportedData: false }
          : {}),
      })),
      favoriteCollections: [createDefaultFavoriteCollection()],
      setFavoriteCollections: (favoriteCollections) => set((state) => {
        const nextCollections = ensureDefaultFavoriteCollection(normalizeFavoriteCollections(favoriteCollections))
        return {
          favoriteCollections: nextCollections,
          defaultFavoriteCollectionId: resolveDefaultFavoriteCollectionId(nextCollections, state.defaultFavoriteCollectionId),
        }
      }),
      defaultFavoriteCollectionId: DEFAULT_FAVORITE_COLLECTION_ID,
      setDefaultFavoriteCollectionId: (defaultFavoriteCollectionId) => set((state) => (
        defaultFavoriteCollectionId === null || state.favoriteCollections.some((collection) => collection.id === defaultFavoriteCollectionId)
          ? { defaultFavoriteCollectionId }
          : state
      )),
      activeFavoriteCollectionId: null,
      isManageCollectionsModalOpen: false,
      setActiveFavoriteCollectionId: (activeFavoriteCollectionId) => set({ activeFavoriteCollectionId, selectedTaskIds: [], selectedFavoriteCollectionIds: [] }),
      openManageCollectionsModal: () => set({ isManageCollectionsModalOpen: true }),
      closeManageCollectionsModal: () => set({ isManageCollectionsModalOpen: false }),
      favoritePickerTaskIds: null,
      openFavoritePicker: (taskIds) => {
        if (!taskIds.length) return
        dismissAllTooltips()
        set({ favoritePickerTaskIds: Array.from(new Set(taskIds)).filter(Boolean) })
      },
      closeFavoritePicker: () => set({ favoritePickerTaskIds: null }),
      streamPreviews: {},
      streamPreviewSlots: {},
      setTaskStreamPreview: (taskId, image, requestIndex = 0) => set((s) => {
        if (image) {
          if (!s.tasks.some((task) => task.id === taskId)) return s
          const slotKey = String(requestIndex)
          const currentSlots = s.streamPreviewSlots[taskId] ?? {}
          if (s.streamPreviews[taskId] === image && currentSlots[slotKey] === image) return s
          return {
            streamPreviews: { ...s.streamPreviews, [taskId]: image },
            streamPreviewSlots: {
              ...s.streamPreviewSlots,
              [taskId]: { ...currentSlots, [slotKey]: image },
            },
          }
        }

        if (!(taskId in s.streamPreviews) && !(taskId in s.streamPreviewSlots)) return s
        const next = { ...s.streamPreviews }
        const nextSlots = { ...s.streamPreviewSlots }
        delete next[taskId]
        delete nextSlots[taskId]
        return { streamPreviews: next, streamPreviewSlots: nextSlots }
      }),

      // 搜索和筛选
      searchQuery: '',
      setSearchQuery: (searchQuery) => set({ searchQuery }),
      filterStatus: 'all',
      setFilterStatus: (filterStatus) => set({ filterStatus }),
      filterFavorite: false,
      setFilterFavorite: (filterFavorite) => set(filterFavorite ? { filterFavorite, selectedTaskIds: [], selectedFavoriteCollectionIds: [] } : { filterFavorite, activeFavoriteCollectionId: null, selectedTaskIds: [], selectedFavoriteCollectionIds: [] }),

      // 多选
      selectedTaskIds: [],
      setSelectedTaskIds: (updater) => set((s) => ({
        selectedTaskIds: typeof updater === 'function' ? updater(s.selectedTaskIds) : updater
      })),
      toggleTaskSelection: (id, force) => set((s) => {
        const isSelected = s.selectedTaskIds.includes(id)
        const shouldSelect = force !== undefined ? force : !isSelected
        if (shouldSelect === isSelected) return s
        return {
          selectedTaskIds: shouldSelect
            ? [...s.selectedTaskIds, id]
            : s.selectedTaskIds.filter((x) => x !== id)
        }
      }),
      clearSelection: () => set({ selectedTaskIds: [] }),
      selectedFavoriteCollectionIds: [],
      setSelectedFavoriteCollectionIds: (updater) => set((s) => ({
        selectedFavoriteCollectionIds: typeof updater === 'function' ? updater(s.selectedFavoriteCollectionIds) : updater
      })),
      toggleFavoriteCollectionSelection: (id, force) => set((s) => {
        const isSelected = s.selectedFavoriteCollectionIds.includes(id)
        const shouldSelect = force !== undefined ? force : !isSelected
        if (shouldSelect === isSelected) return s
        return {
          selectedFavoriteCollectionIds: shouldSelect
            ? [...s.selectedFavoriteCollectionIds, id]
            : s.selectedFavoriteCollectionIds.filter((x) => x !== id)
        }
      }),
      clearFavoriteCollectionSelection: () => set({ selectedFavoriteCollectionIds: [] }),

      // 界面
      detailTaskId: null,
      setDetailTaskId: (detailTaskId) => {
        if (detailTaskId) dismissAllTooltips()
        set({ detailTaskId })
      },
      lightboxImageId: null,
      lightboxImageList: [],
      lightboxCommentPrompt: null,
      lightboxMarkupIds: {},
      lightboxContext: null,
      setLightboxImageId: (lightboxImageId, list, commentPrompt = null, markupIds = {}, context = null) => {
        if (lightboxImageId) dismissAllTooltips()
        set({
          lightboxImageId,
          lightboxImageList: list ?? (lightboxImageId ? [lightboxImageId] : []),
          lightboxCommentPrompt: lightboxImageId ? commentPrompt : null,
          lightboxMarkupIds: lightboxImageId ? markupIds : {},
          lightboxContext: lightboxImageId ? context : null,
        })
      },
      sketchBoard: null,
      setSketchBoard: (sketchBoard) => {
        if (sketchBoard) dismissAllTooltips()
        set({ sketchBoard })
      },
      showSettings: false,
      settingsTabRequest: null,
      setShowSettings: (showSettings, settingsTabRequest) => {
        if (showSettings) dismissAllTooltips()
        set({
          showSettings,
          ...(settingsTabRequest ? { settingsTabRequest } : {}),
          ...(!showSettings ? { settingsTabRequest: null } : {}),
        })
      },
      supportPromptOpen: false,
      supportPromptDismissed: false,
      supportPromptSkippedForImportedData: false,
      imageSourceUrls: {},
      setSupportPromptOpen: (supportPromptOpen) => set({ supportPromptOpen }),
      dismissSupportPrompt: () => set({ supportPromptOpen: false, supportPromptDismissed: true }),

      // 提示
      toast: null,
      showToast: (message, type = 'info') => {
        const toastMessage = getToastMessage(message, type)
        const toast = { message: toastMessage, type }
        set({ toast })
        setTimeout(() => {
          if (get().toast === toast) set({ toast: null })
        }, 3000)
      },

      // 确认弹窗
      confirmDialog: null,
      setConfirmDialog: (confirmDialog) => {
        if (confirmDialog) dismissAllTooltips()
        set({ confirmDialog })
      },

      privacyMode: null,
      privacyModeEpoch: 0,
      settingsModalEpoch: 0,
      togglePrivacyMode: () => {
        const state = get()
        if (state.privacyMode) {
          set({
            privacyMode: null,
            ...restorePrivacyInputState(state.privacyMode.inputSnapshot, state),
          })
          const stopped = state.privacyMode.stoppedBatchPrompts
          if (stopped > 0) get().showToast(`进入隐私模式时停止了批量提交，${stopped} 条提示词未提交`, 'info')
          return
        }

        const privacyMode = createPrivacyModeState(state, Date.now())
        for (const id of runtimeHooks?.getPreparingConversations().keys() ?? []) privacyMode.hiddenConversationIds.add(id)
        // 继续批量会用旧提示词创建新的可见任务；已开始的任务继续执行
        if (state.batchProgress) getRuntimeHooks().stopActiveBatch()
        dismissAllTooltips()
        // 导入导出进行中保留设置弹窗和其中的确认框，传输期间的限制与提示照旧，其余照常进入隐私模式
        const keepSettings = Boolean(useSettingsDataTransfer.getState().mode)
        const activeConversation = state.agentConversations.find((c) => c.id === state.activeAgentConversationId)
        set({
          privacyMode,
          privacyModeEpoch: state.privacyModeEpoch + 1,
          appMode: 'gallery',
          ...clearInputDraftState(),
          galleryInputDraft: null,
          agentInputDrafts: {},
          activeAgentConversationId: activeConversation && !isPrivacyHiddenConversation(privacyMode, activeConversation) ? activeConversation.id : null,
          reusedTaskApiProfileId: null,
          reusedTaskApiProfileName: null,
          reusedTaskApiProfileMissing: false,
          reusedTaskApiModel: null,
          agentMobileHeaderVisible: true,
          agentEditingRoundId: null,
          agentEditingConversationId: null,
          searchQuery: '',
          filterStatus: 'all',
          filterFavorite: false,
          activeFavoriteCollectionId: null,
          selectedTaskIds: [],
          selectedFavoriteCollectionIds: [],
          // 直接关闭，不经过各弹窗的关闭流程，不保存草稿也不弹出确认
          ...(keepSettings ? {} : {
            showSettings: false,
            settingsTabRequest: null,
            confirmDialog: null,
            settingsModalEpoch: state.settingsModalEpoch + 1,
          }),
          detailTaskId: null,
          lightboxImageId: null,
          lightboxImageList: [],
          lightboxCommentPrompt: null,
          lightboxMarkupIds: {},
          lightboxContext: null,
          sketchBoard: null,
          favoritePickerTaskIds: null,
          isManageCollectionsModalOpen: false,
          toast: null,
        })
      },
    }),
    {
      name: PERSIST_STORAGE_KEY,
      // 网页版通过包装的 localStorage 在跨标签页同步时抑制回写；客户端改用预加载到内存的 SQLite kv
      storage: createJSONStorage(() => isTauri ? tauriStorage : webLocalStorage),
      version: 2,
      migrate: migratePersistedState,
      partialize: getPersistedState,
      merge: mergePersistedState,
    },
  ),
)

if (!isTauri && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key !== PERSIST_STORAGE_KEY || typeof event.newValue !== 'string') return
    try {
      const parsed = JSON.parse(event.newValue)
      if (!parsed || typeof parsed !== 'object' || !parsed.state || typeof parsed.state !== 'object') return
      const current = useStore.getState()
      const plan = normalizePersistedState(parsed.state, current)
      if (!plan) return
      suppressWebPersist = true
      try {
        useStore.setState({
          settings: plan.state.settings,
          syncConfig: plan.state.syncConfig,
          favoriteCollections: plan.state.favoriteCollections,
          defaultFavoriteCollectionId: plan.state.defaultFavoriteCollectionId,
          imageSourceUrls: plan.state.imageSourceUrls,
          dismissedPresetProfileIds: plan.state.dismissedPresetProfileIds,
          dismissedPresetProviderIds: plan.state.dismissedPresetProviderIds,
        })
      } finally {
        suppressWebPersist = false
      }
    } catch {
      // 忽略损坏的跨标签页存储事件
    }
  })
}
