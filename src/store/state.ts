import type { ReactNode } from 'react'
import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { AgentConversation, AgentInputDraft, ApiProfile, AppSettings, BatchProgress, DetailTaskSource, PresetConfig, AppMode, SyncConfig, TaskParams, InputImage, MaskDraft, LightboxContext, SketchBoardRequest, TaskRecord, FavoriteCollection } from '../types'
import { DEFAULT_PARAMS } from '../types'
import { DEFAULT_SYNC_CONFIG, normalizeSyncConfig } from '../lib/syncConfig'
import {
  DEFAULT_SETTINGS,
  getAgentImageApiProfile,
  getAgentTextApiProfile,
  LEGACY_ACTIVE_PROFILE_SETTING_KEYS,
  normalizeSettings,
} from './settingsSchema'
import { getCustomProviderDefinition, resolveApiProfileModel, validateApiProfile } from '../providers/profileConfig'
import { enforcePresetConfigPolicy, isPresetProviderDeletionPrevented } from '../lib/presetConfig'
import { dismissAllTooltips } from '../lib/tooltipDismiss'
import { remapImageMentionsForOrder } from '../lib/promptImageMentions'
import { getInputImageProfile, getImageEditSupport, isAgentTextModel, isGeminiTextModel, supportsResponsesApi, usesNativeGeminiTextApi } from '../domain/image'
import { getAgentTextModelIssue, getImageProfileUnsupportedReason } from '../lib/modelSupportHelpers'
import { isEmptyAgentConversation, selectAgentBranch } from '../lib/agentConversationState'
import { agentDraftKey, getAgentDraftOwner, clearInputDraftState, restoreAgentInputDraftState, restoreGalleryInputDraftState, saveActiveAgentInputDrafts, saveGalleryInputDraft, syncActiveInputDraft, updateInputDraftImages } from '../lib/inputDraftState'
import { deleteImage } from '../lib/db'
import { deleteCachedImage, deleteImageCacheEntry } from '../lib/imageCache'
import { getReferencedImageIds } from '../lib/imageReferences'
import { DEFAULT_FAVORITE_COLLECTION_ID, createDefaultFavoriteCollection, ensureDefaultFavoriteCollection, normalizeFavoriteCollections, resolveDefaultFavoriteCollectionId } from '../lib/favoriteState'
import { type PersistedAppState, createPersistedState, migratePersistedState, normalizePersistedState } from '../lib/persistedState'
import { getGeneratedImageCount } from '../lib/taskState'
import { isTauri } from '../lib/platform'
import { getApiProfileDisplayName } from '../lib/profileDisplay'
import { isPlainRecord } from '../lib/isRecord'
import { getLanguage, readSavedLanguageMode, setLanguageMode, t, translateMessage } from '../lib/i18n'
import { useSettingsDataTransfer } from '../lib/dataProgress'
import { tauriStorage } from '../lib/tauriStorage'
import { createPrivacyModeState, isPrivacyHiddenConversation, restorePrivacyInputState, type PrivacyModeState } from '../lib/privacyMode'

export const SUPPORT_PROMPT_IMAGE_THRESHOLD = 50
const AGENT_CONVERSATION_TITLE_MAX_LENGTH = 28
const ERROR_TOAST_MAX_LENGTH = 80
const ERROR_TOAST_MAX_LENGTH_EN = 200
const ZH_ERROR_TOAST_TITLE_RE = /(?:失败|错误|异常|报错|无法|不能|超时|中断|断开|请先|请输入|已达上限|不存在|已丢失)$/
const EN_ERROR_TOAST_TITLE_RE = /(?:^Could not | failed$)/i

export type ToastType = 'info' | 'success' | 'warning' | 'error'

export function getErrorToastMessage(message: string): string {
  const text = message.trim()
  if (!text) return t('state.operationFailed')

  const isEn = getLanguage() === 'en'
  const maxLength = isEn ? ERROR_TOAST_MAX_LENGTH_EN : ERROR_TOAST_MAX_LENGTH
  const lines = text.split(/\r?\n/)
  const firstLine = lines[0]?.trim() ?? ''
  const separatorIndex = firstLine.search(/[：:]/)
  if (separatorIndex > 0) {
    const title = firstLine.slice(0, separatorIndex).trim()
    if (ZH_ERROR_TOAST_TITLE_RE.test(title)) return title
    if (isEn && (lines.length > 1 || firstLine.length > maxLength) && title.length <= maxLength && EN_ERROR_TOAST_TITLE_RE.test(title)) {
      return title
    }
  }

  if (firstLine.length > maxLength) return t('state.operationFailedSeeDetails')
  return firstLine || t('state.operationFailed')
}

function getToastMessage(message: string, type: ToastType): string {
  return type === 'error' ? getErrorToastMessage(message) : message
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

export function translateAgentProfileValidationError(error: { profile: ApiProfile | null; message: string }) {
  const profileLabel = error.profile ? `「${error.profile.name}」` : ''
  const localized = error.profile && error.message.startsWith(profileLabel)
    ? `「${getApiProfileDisplayName(error.profile)}」${error.message.slice(profileLabel.length)}`
    : error.message
  return translateMessage(localized)
}

export function getAgentProfileValidationError(settings: AppSettings, textProfile = getAgentTextApiProfile(settings), imageProfile = getAgentImageApiProfile(settings)): { profile: ApiProfile | null; message: string } | null {
  const mode = settings.agentApiConfigMode
  if (!textProfile) {
    return {
      profile: null,
      message: mode === 'hybrid'
        ? '混合 Agent 模式需要选择支持 Responses API、Google 或 New API 的文本模型配置。'
        : '原生 Agent 模式需要使用支持 Responses API 的文本模型配置，或在「设置 → Agent 配置」中切换为「混合」模式。',
    }
  }
  // resolveApiProfileModel 会将多模型 Responses 配置中选中的图像模型降级为 images，图像模型提示需保留原配置的 apiMode
  const rawTextProfile = !isAgentTextModel(textProfile.model)
    ? settings.profiles.find((item) => item.id === textProfile.id && item.provider === textProfile.provider)
    : undefined
  const textCustomProvider = getCustomProviderDefinition(settings, textProfile.provider)
  const textIssue = getAgentTextModelIssue(rawTextProfile ?? textProfile, textProfile.model, mode, textCustomProvider)
  if (textIssue) {
    if (textIssue.kind === 'image-model') {
      return { profile: textProfile, message: `「${textProfile.name}」当前使用图像模型。请选择文本模型，或在「设置 → API 配置」中添加文本模型。` }
    }
    const message = textIssue.kind === 'unsupported-model'
      ? `文本模型不受支持：${textIssue.reason}`
      : `${textIssue.reason}。`
    return { profile: textProfile, message }
  }
  const textProfileError = validateApiProfile(textProfile, textCustomProvider, { checkImageGenerationModel: mode !== 'hybrid' })
  if (textProfileError) return { profile: textProfile, message: `文本模型 API 配置不完整：${textProfileError}` }

  if (mode === 'hybrid') {
    if (!imageProfile) return { profile: null, message: '图像模型 API 配置不存在，请在「设置 → Agent 配置」中选择可用的图像模型配置。' }
    const imageCustomProvider = getCustomProviderDefinition(settings, imageProfile.provider)
    const unsupportedImage = getImageProfileUnsupportedReason(imageProfile, { customProvider: imageCustomProvider })
    if (unsupportedImage) {
      if (usesNativeGeminiTextApi(imageProfile) && isGeminiTextModel(imageProfile.model)) {
        return { profile: imageProfile, message: `「${imageProfile.name}」当前使用文本模型，无法用于生成图像。请选择图像模型，或在「设置 → API 配置」中添加图像模型。` }
      }
      return { profile: imageProfile, message: `图像模型不受支持：${unsupportedImage}` }
    }
    const imageProfileError = validateApiProfile(imageProfile, imageCustomProvider)
    if (imageProfileError) return { profile: imageProfile, message: `图像模型 API 配置不完整：${imageProfileError}` }
  }

  return null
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
  // 持久化设置尚无 language 字段时，沿用独立的本地语言记录，避免首次水合覆盖原有选择
  const rawSettings = isPlainRecord(persistedState) && isPlainRecord(persistedState.settings)
    ? persistedState.settings
    : null
  const savedLanguage = rawSettings && !('language' in rawSettings) ? readSavedLanguageMode() : null
  const settings = savedLanguage
    ? { ...plan.state.settings, language: savedLanguage }
    : plan.state.settings
  return {
    ...currentState,
    ...plan.state,
    settings,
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
  detailTaskSource: DetailTaskSource | null
  detailTaskImageIndex: number
  setDetailTaskId: (id: string | null, source?: DetailTaskSource | null, imageIndex?: number) => void
  setDetailTaskImageIndex: (index: number) => void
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

export const preparingAgentConversations = new Map<string, Set<string>>()

export let activeBatch: { id: symbol; taskIds: Set<string> } | null = null

export function beginBatch(total: number) {
  const id = Symbol()
  activeBatch = { id, taskIds: new Set() }
  useStore.getState().setBatchProgress({ total, started: 0, finished: 0 })
  return id
}

export function endBatch(batchId: symbol | null = activeBatch?.id ?? null) {
  if (!batchId || batchId !== activeBatch?.id) return
  activeBatch = null
  useStore.getState().setBatchProgress(null)
}

export function forgetImageSourceUrl(imageId: string) {
  if (!(imageId in useStore.getState().imageSourceUrls)) return
  useStore.setState((s) => {
    const imageSourceUrls = { ...s.imageSourceUrls }
    delete imageSourceUrls[imageId]
    return { imageSourceUrls }
  })
}

export async function deleteStoredImage(imageId: string) {
  await deleteImage(imageId)
  deleteImageCacheEntry(imageId)
  forgetImageSourceUrl(imageId)
}

export async function deleteStoredImageIfUnreferenced(imageId: string) {
  if (getReferencedImageIds(useStore.getState()).has(imageId)) return
  await deleteStoredImage(imageId)
}

export async function deleteImageIfUnreferenced(imageId: string) {
  try {
    await deleteStoredImageIfUnreferenced(imageId)
  } catch {
    // 清理是内存/存储优化，失败不影响主流程。
  }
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

        const activeCustomProvider = getCustomProviderDefinition(settings, activeProfile.provider)
        const resolvedActiveProfile = resolveApiProfileModel(activeProfile, undefined, activeCustomProvider)
        const activeTextIssue = settings.agentApiConfigMode === 'off'
          ? getAgentTextModelIssue(activeProfile, resolvedActiveProfile.model, 'off', activeCustomProvider)
          : null
        if (activeTextIssue?.kind === 'unsupported-profile' || activeTextIssue?.kind === 'native-gemini-text') {
          const isUnsupportedNativeText = activeTextIssue.kind === 'native-gemini-text'
          const profileName = getApiProfileDisplayName(activeProfile)
          const reasonLine = isUnsupportedNativeText
            ? t('state.theTextModelSelectedInDoesNot', { profileName })
            : supportsResponsesApi(activeProfile.provider)
              ? t('state.usesTheImagesApiWhichOnlyGenerates', { profileName })
              : t('state.theProviderForDoesNotSupportNative', { profileName })
          const nativeOption = isUnsupportedNativeText
            ? t('state.2InSettingsApiConfigurationChooseA')
            : supportsResponsesApi(activeProfile.provider)
              ? t('state.2InSettingsApiConfigurationChangeThis')
              : t('state.2InSettingsApiConfigurationSelectOr')
          state.setConfirmDialog({
            title: t('state.thisConfigurationDoesNotSupportNativeAgent'),
            message: `${reasonLine}\n\n${t('state.youCanUseAgentInEitherOf')}\n${nativeOption}`,
            confirmText: t('state.openAgentConfiguration'),
            cancelText: t('common.cancel'),
            action: () => {
              useStore.getState().setShowSettings(true, 'agent')
            },
          })
          return
        }

        const separateConfig = settings.agentApiConfigMode !== 'off'
        const advice = separateConfig
          ? t('state.selectOrEditAWorkingConfigurationIn')
          : t('state.youCanAlsoSetUseSeparateApi')
        state.setConfirmDialog({
          title: t('state.agentApiConfigurationIsIncomplete'),
          message: `${translateAgentProfileValidationError(agentValidationError)}\n\n${advice}`,
          confirmText: t('state.openSettings'),
          cancelText: t('common.cancel'),
          action: () => {
            useStore.getState().setShowSettings(true, separateConfig ? 'agent' : 'api')
          },
        })
      },

      // 设置
      settings: {
        ...DEFAULT_SETTINGS,
        language: readSavedLanguageMode() ?? DEFAULT_SETTINGS.language,
      },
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
      setSettings: (s) => {
        let changedLanguage: AppSettings['language'] | null = null
        set((st) => {
          const previous = normalizeSettings(st.settings)
          const incoming = s as Partial<AppSettings>
          const hasLegacyOverrides = LEGACY_ACTIVE_PROFILE_SETTING_KEYS.some((key) => incoming[key] !== undefined)
          const merged = normalizeSettings({ ...previous, ...incoming })
          if (hasLegacyOverrides && incoming.profiles === undefined) {
            merged.profiles = merged.profiles.map((profile) => {
              if (profile.id !== merged.activeProfileId) return profile
              const next = { ...profile }
              for (const key of LEGACY_ACTIVE_PROFILE_SETTING_KEYS) {
                const value = incoming[key]
                if (value === undefined) continue
                if (key === 'apiMode') {
                  if (value === 'images' || value === 'responses') next.apiMode = value
                } else {
                  Object.assign(next, { [key]: value })
                }
              }
              return next
            })
          }
          const effectiveDismissedPresetProviderIds = st.dismissedPresetProviderIds.filter((id) =>
            !isPresetProviderDeletionPrevented(id, previous.profiles),
          )
          const settings = normalizeSettings(enforcePresetConfigPolicy(merged, {
            dismissedPresetProviderIds: effectiveDismissedPresetProviderIds,
          }))
          if (settings.language !== previous.language) changedLanguage = settings.language
          const shouldClearReusedProfile = st.reusedTaskApiProfileId && settings.activeProfileId === st.reusedTaskApiProfileId
          return {
            settings,
            ...(shouldClearReusedProfile
              ? { reusedTaskApiProfileId: null, reusedTaskApiProfileName: null, reusedTaskApiProfileMissing: false, reusedTaskApiModel: null }
              : {}),
          }
        })
        if (changedLanguage) setLanguageMode(changedLanguage)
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
          if (id) void deleteImageIfUnreferenced(id)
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
        if (previousMarkupId) void deleteImageIfUnreferenced(previousMarkupId)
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
          for (const img of s.inputImages) deleteCachedImage(img.id)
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
        if (latestConversation && isEmptyAgentConversation(latestConversation) && !preparingAgentConversations.has(latestConversation.id)) {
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
      detailTaskSource: null,
      detailTaskImageIndex: 0,
      setDetailTaskId: (detailTaskId, source = null, imageIndex = 0) => {
        if (detailTaskId) dismissAllTooltips()
        set({
          detailTaskId,
          detailTaskSource: detailTaskId ? source : null,
          detailTaskImageIndex: detailTaskId ? Math.max(0, imageIndex) : 0,
        })
      },
      setDetailTaskImageIndex: (index) => set({ detailTaskImageIndex: Math.max(0, index) }),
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
          if (stopped > 0) get().showToast(t('state.privacyModeStoppedTheBatchPromptsWere', { count: stopped }), 'info')
          return
        }

        const privacyMode = createPrivacyModeState(state, Date.now())
        for (const id of preparingAgentConversations.keys()) privacyMode.hiddenConversationIds.add(id)
        // 继续批量会用旧提示词创建新的可见任务；已开始的任务继续执行
        if (state.batchProgress) endBatch()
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
          detailTaskSource: null,
          detailTaskImageIndex: 0,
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
      version: 3,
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
