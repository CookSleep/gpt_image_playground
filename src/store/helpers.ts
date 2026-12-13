import type { ApiMode, ApiProfile, AppSettings, TaskRecord } from '../types'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from './settingsSchema'
import { getImageModelFamily, supportsResponsesApi, usesNativeGeminiTextApi } from '../domain/image/modelCatalog'
import { isNetworkRecoverableError } from '../providers/httpTemplate'
import { getProfileById } from '../providers/profileConfig'
import { getTaskPromptText } from '../lib/promptImageMentions'
import { storeImage, storeImageWithSize } from '../lib/db'
import { showBrowserNotification } from '../lib/browserNotification'
import { cacheImage } from '../lib/imageCache'
import { t, translateMessage } from '../lib/i18n'
import { getApiProfileDisplayName } from '../lib/profileDisplay'
import { ALL_FAVORITES_COLLECTION_ID, getTaskFavoriteCollectionIds, normalizeFavoritePatch } from '../lib/favoriteState'
import type { CallApiResult } from '../providers/imagePipeline'
import type { AgentApiResultImage } from '../lib/agentApi'
import { removeKeyedBackgroundFromDataUrl } from '../lib/transparentImage'
import { getGalleryResultFields, deriveAgentImageActualParams, getGeneratedImageCount, getTaskLifecycle } from '../lib/taskState'
import { getReferencedImageIds } from '../lib/imageReferences'
import { FetchConnectError, isTauri } from '../lib/platform'
import { isPrivacyHiddenTask } from '../lib/privacyMode'
import {
  activeBatch, deleteStoredImage,
  countSuccessfulOutputImages, isAgentTask, SUPPORT_PROMPT_IMAGE_THRESHOLD, useStore, type AppState,
} from './state'
import { putTask } from './persistence'

const TIMEOUT_STREAMING_HINT = '也可尝试打开「流式传输」，并提高「请求中间步骤图像数」来维持连接。'
const TIMEOUT_PARTIAL_IMAGES_ZERO_HINT = '官方流式接口不发送心跳，当前「请求中间步骤图像数」为 0，连接可能因无数据传输而断开。建议提高到 2 或 3。'
const TIMEOUT_PARTIAL_IMAGES_LOW_HINT = '也可尝试提高「请求中间步骤图像数」来维持连接，避免长时间无数据传输导致断开。'

export type TimeoutStreamingHintProfile = Pick<ApiProfile, 'provider' | 'model' | 'apiMode' | 'streamImages' | 'streamPartialImages'>

function getTimeoutStreamingHint(profile?: TimeoutStreamingHintProfile | null) {
  if (!profile || !supportsResponsesApi(profile.provider) || getImageModelFamily(profile) || usesNativeGeminiTextApi(profile)) return ''
  const partialImages = profile.streamPartialImages ?? DEFAULT_SETTINGS.streamPartialImages ?? 0
  if (profile.streamImages !== true) return TIMEOUT_STREAMING_HINT
  if (partialImages === 0) return TIMEOUT_PARTIAL_IMAGES_ZERO_HINT
  return partialImages < 3 ? TIMEOUT_PARTIAL_IMAGES_LOW_HINT : ''
}

export function createOpenAITimeoutError(timeoutSeconds: number, profile?: TimeoutStreamingHintProfile | null) {
  return `请求超时：超过 ${timeoutSeconds} 秒仍未完成，请稍后重试或提高超时时间。${getTimeoutStreamingHint(profile)}`
}

// 失败通知用独立 tag，避免与成功通知互相覆盖
export function showTaskCompletionNotification(title: string, body: string, tag = 'task-completion') {
  const settings = normalizeSettings(useStore.getState().settings)
  if (!settings.taskCompletionNotification) return
  showBrowserNotification(title, { body, tag })
}

// 隐私模式中丢弃进入前已开始的任务和对话的提示与通知，退出后也不补发
export function isTaskHiddenByPrivacyMode(task: TaskRecord) {
  return isPrivacyHiddenTask(useStore.getState().privacyMode, task)
}

export function isConversationHiddenByPrivacyMode(conversationId: string) {
  return Boolean(useStore.getState().privacyMode?.hiddenConversationIds.has(conversationId))
}

export function showTaskFailureNotification(task: TaskRecord) {
  // Agent 任务由所在回合统一通知，批量任务在整批结束时汇总失败数量
  if (isAgentTask(task) || activeBatch?.taskIds.has(task.id) || isTaskHiddenByPrivacyMode(task)) return
  showTaskCompletionNotification(t('helpers.imageGenerationFailed'), t('common.openTheAppForDetails'), 'task-failure')
}

export function skipSupportPromptForImportedData(tasks: TaskRecord[]) {
  const count = countSuccessfulOutputImages(tasks)
  useStore.setState((state) => {
    if (state.supportPromptDismissed) return {}
    if (count <= SUPPORT_PROMPT_IMAGE_THRESHOLD) {
      return { supportPromptSkippedForImportedData: false }
    }
    if (state.supportPromptOpen) return {}
    return { supportPromptSkippedForImportedData: true }
  })
}

export function showSupportPromptForExistingLocalData(tasks: TaskRecord[]) {
  const count = countSuccessfulOutputImages(tasks)
  useStore.setState((state) => {
    if (state.supportPromptDismissed || state.supportPromptOpen) return {}
    if (count <= SUPPORT_PROMPT_IMAGE_THRESHOLD) {
      return { supportPromptSkippedForImportedData: false }
    }
    if (state.supportPromptSkippedForImportedData) return {}
    return { supportPromptOpen: true }
  })
}

function maybeOpenSupportPrompt(previousTasks: TaskRecord[], nextTasks: TaskRecord[], taskId: string) {
  const state = useStore.getState()
  if (state.supportPromptDismissed || state.supportPromptOpen || state.supportPromptSkippedForImportedData) return

  const previousTask = previousTasks.find((task) => task.id === taskId)
  const nextTask = nextTasks.find((task) => task.id === taskId)
  if (!nextTask || previousTask?.status === 'done' || nextTask.status !== 'done' || getGeneratedImageCount(nextTask) === 0) return

  const previousCount = countSuccessfulOutputImages(previousTasks)
  const nextCount = countSuccessfulOutputImages(nextTasks)
  if (previousCount <= SUPPORT_PROMPT_IMAGE_THRESHOLD && nextCount > SUPPORT_PROMPT_IMAGE_THRESHOLD) {
    useStore.setState({ supportPromptOpen: true })
  }
}

export function getCodexCliPromptKey(settings: AppSettings): string {
  const profile = getActiveApiProfile(settings)
  return `${profile.baseUrl}\n${profile.apiKey}`
}

export function taskHasOutputErrors(task: Pick<TaskRecord, 'outputErrors'>) {
  return Boolean(task.outputErrors?.length)
}

export function taskMatchesFilterStatus(task: TaskRecord, filterStatus: AppState['filterStatus']) {
  if (filterStatus === 'all') return true
  const phase = getTaskLifecycle(task)
  if (filterStatus === 'error') return phase === 'error' || (phase === 'done' && taskHasOutputErrors(task))
  if (phase === 'recovering') return filterStatus === 'running'
  return phase === filterStatus
}

export function taskMatchesSearchQuery(task: TaskRecord, query: string) {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const prompt = getTaskPromptText(task.prompt || '', task.inputImageIds.length).toLowerCase()
  const paramStr = JSON.stringify(task.params).toLowerCase()
  const errorStr = [task.error, ...(task.outputErrors ?? []).map((item) => item.error)].filter(Boolean).join('\n').toLowerCase()
  return prompt.includes(q) || paramStr.includes(q) || errorStr.includes(q)
}

export type GalleryTaskFilterState = Pick<
  AppState,
  'tasks' | 'privacyMode' | 'searchQuery' | 'filterStatus' | 'filterFavorite' | 'activeFavoriteCollectionId' | 'defaultFavoriteCollectionId'
>

export function getFilteredGalleryTasks(state: GalleryTaskFilterState): TaskRecord[] {
  const q = state.searchQuery.trim().toLowerCase()
  const visible = state.privacyMode
    ? state.tasks.filter((task) => !isPrivacyHiddenTask(state.privacyMode, task))
    : state.tasks

  return visible
    .filter((task) => {
      if (state.filterFavorite) {
        if (!task.isFavorite) return false
        if (
          state.activeFavoriteCollectionId
          && state.activeFavoriteCollectionId !== ALL_FAVORITES_COLLECTION_ID
          && !getTaskFavoriteCollectionIds(task, state.defaultFavoriteCollectionId).includes(state.activeFavoriteCollectionId)
        ) return false
      }
      if (!taskMatchesFilterStatus(task, state.filterStatus)) return false
      return taskMatchesSearchQuery(task, q)
    })
    .sort((a, b) => b.createdAt - a.createdAt)
}

export function showCodexCliPrompt(force = false, reason = '接口返回的提示词已被改写') {
  const state = useStore.getState()
  const settings = state.settings
  const promptKey = getCodexCliPromptKey(settings)
  if (!force && (settings.codexCli || state.dismissedCodexCliPrompts.includes(promptKey))) return
  const promptRewriteGuardMessage = settings.allowPromptRewrite
    ? t('helpers.promptRewritingIsEnabled')
    : t('helpers.theAppAlsoAsksTheModelTo')

  state.setConfirmDialog({
    title: t('helpers.codexCliApiDetected'),
    message: t('helpers.theCurrentApiSourceIsLikelyCodex', { reason: translateMessage(reason), promptRewriteGuardMessage }),
    confirmText: t('helpers.enable'),
    action: () => {
      const state = useStore.getState()
      state.dismissCodexCliPrompt(promptKey)
      state.setSettings({ codexCli: true })
    },
    cancelAction: () => useStore.getState().dismissCodexCliPrompt(promptKey),
  })
}

export function getTaskApiProfile(settings: AppSettings, task: TaskRecord): ApiProfile | null {
  return getProfileById(settings, task.apiProfileId, task.apiModel)
}

export function getTaskApiProfileName(task: TaskRecord) {
  if (task.apiProfileId && task.apiProfileName) {
    return getApiProfileDisplayName({ id: task.apiProfileId, name: task.apiProfileName })
  }
  return task.apiProfileName || task.apiModel || t('taskRunner.unknownConfiguration')
}

export { isNetworkRecoverableError }

function isApiRequestNetworkError(err: unknown): boolean {
  if (err instanceof FetchConnectError) return true
  if (err instanceof TypeError) {
    const message = err.message.toLowerCase()
    return /failed to fetch|fetch failed|load failed|networkerror|network request failed/i.test(message)
  }
  return false
}

function getApiModeApiName(apiMode: ApiMode) {
  return apiMode === 'responses' ? 'Responses API' : 'Image API'
}

export function getApiRequestNetworkErrorHint(
  err: unknown,
  createdAt: number,
  usesApiProxy: boolean,
  profile?: TimeoutStreamingHintProfile | null,
): string | null {
  if (!isApiRequestNetworkError(err)) return null

  const elapsedSeconds = Math.max(0, (Date.now() - createdAt) / 1000)

  // 客户端的连接错误已由 Rust 侧给出具体原因，只有兜底的“无法连接到服务器”仍追加通用提示；
  // 超时、域名解析等发生在建立连接时，与网关超时无关，只有连接被重置或未响应就关闭才可能是等待较久后被网关断开
  if (err instanceof FetchConnectError && !err.message.startsWith('无法连接到服务器')) {
    if (elapsedSeconds <= 15 || !/^(连接被服务器重置|服务器未返回响应就关闭了连接)/.test(err.message)) return null
  }

  if (elapsedSeconds <= 15) {
    // 客户端忽略已保存的代理设置
    if (usesApiProxy && !isTauri) {
      return '提示：请求立即失败，请检查 API 代理服务是否正常运行。'
    }
    const unsupportedApiHint = profile && supportsResponsesApi(profile.provider) && !getImageModelFamily(profile) && !usesNativeGeminiTextApi(profile)
      ? `\n· API 不支持 ${getApiModeApiName(profile.apiMode)}`
      : ''
    // 客户端不受跨域限制，不提示跨域原因
    const corsHint = isTauri ? '' : '\n· 接口不支持浏览器跨域请求，可使用 Docker 部署版或本地运行版并配置 API 代理解决'
    return `提示：请求立即失败，可能原因：\n· API 服务器不可达或地址有误，请检查 API URL 是否正确、服务是否正常运行${unsupportedApiHint}${corsHint}`
  }

  if (elapsedSeconds >= 55 && elapsedSeconds <= 75) {
    return `提示：请求等待约 60 秒后被断开，这通常是 Nginx 等反向代理的默认超时，而非接口本身报错。可调大代理的超时时间（如 proxy_read_timeout），或降低图片尺寸/质量后重试。${getTimeoutStreamingHint(profile)}`
  }

  if (elapsedSeconds >= 110 && elapsedSeconds <= 140) {
    return `提示：请求等待约 120 秒后被断开，这通常是 Cloudflare 等 CDN/网关的超时限制，而非接口本身报错。如果使用 Cloudflare，可考虑升级套餐或使用不经过 CDN 的直连地址。${getTimeoutStreamingHint(profile)}`
  }

  return `提示：请求等待较长时间后被断开，通常是反向代理或网关的超时限制，而非接口本身报错。可检查代理超时设置，或降低图片尺寸/质量后重试。${getTimeoutStreamingHint(profile)}`
}

export function getRawErrorPayload(err: unknown): Pick<Partial<TaskRecord>, 'rawImageUrls' | 'rawResponsePayload'> {
  if (!(err instanceof Error)) return {}

  const rawImageUrls = 'rawImageUrls' in err ? (err as { rawImageUrls?: unknown }).rawImageUrls : undefined
  const rawResponsePayload = 'rawResponsePayload' in err ? (err as { rawResponsePayload?: unknown }).rawResponsePayload : undefined
  return {
    rawImageUrls: Array.isArray(rawImageUrls) && rawImageUrls.length ? rawImageUrls.filter((url): url is string => typeof url === 'string') : undefined,
    rawResponsePayload: typeof rawResponsePayload === 'string' ? rawResponsePayload : undefined,
  }
}

function createReferencedImageIdsReader() {
  let lastTasks: AppState['tasks'] | undefined
  let lastInputImages: AppState['inputImages'] | undefined
  let lastGalleryDraft: AppState['galleryInputDraft'] | undefined
  let lastAgentDrafts: AppState['agentInputDrafts'] | undefined
  let lastConversations: AppState['agentConversations'] | undefined
  let lastPrivacyMode: AppState['privacyMode'] | undefined
  let ids: Set<string> | null = null

  return () => {
    const state = useStore.getState()
    if (
      ids
      && lastTasks === state.tasks
      && lastInputImages === state.inputImages
      && lastGalleryDraft === state.galleryInputDraft
      && lastAgentDrafts === state.agentInputDrafts
      && lastConversations === state.agentConversations
      && lastPrivacyMode === state.privacyMode
    ) {
      return ids
    }
    lastTasks = state.tasks
    lastInputImages = state.inputImages
    lastGalleryDraft = state.galleryInputDraft
    lastAgentDrafts = state.agentInputDrafts
    lastConversations = state.agentConversations
    lastPrivacyMode = state.privacyMode
    ids = getReferencedImageIds(state)
    return ids
  }
}

export async function deleteUnreferencedImageIds(
  imageIds: Iterable<string>,
  options?: { onError?: (imageId: string, err: unknown) => void },
) {
  const candidates = Array.from(new Set(Array.from(imageIds).filter(Boolean)))
  if (candidates.length === 0) return

  const getStillUsed = createReferencedImageIdsReader()

  for (const imgId of candidates) {
    if (getStillUsed().has(imgId)) continue
    try {
      await deleteStoredImage(imgId)
    } catch (err) {
      if (!options?.onError) throw err
      options.onError(imgId, err)
    }
  }
}

export async function persistTaskStreamPartialImage(taskId: string, dataUrl: string, isCurrentExecution?: () => boolean) {
  try {
    const imgId = await storeImage(dataUrl, 'generated')
    cacheImage(imgId, dataUrl)

    const latestTask = useStore.getState().tasks.find((task) => task.id === taskId)
    if (!latestTask || latestTask.status === 'done' || (isCurrentExecution && !isCurrentExecution())) {
      await deleteUnreferencedImageIds([imgId])
      return
    }

    const currentIds = latestTask.streamPartialImageIds || []
    if (currentIds.includes(imgId)) return
    updateTaskInStore(taskId, { streamPartialImageIds: [...currentIds, imgId] })
  } catch (err) {
    console.error(err)
  }
}

export function updateTaskInStore(taskId: string, patch: Partial<TaskRecord>) {
  const { tasks, setTasks, defaultFavoriteCollectionId } = useStore.getState()
  const updated = tasks.map((t) =>
    t.id === taskId ? { ...t, ...normalizeFavoritePatch(t, patch, defaultFavoriteCollectionId) } : t,
  )
  const task = updated.find((t) => t.id === taskId)
  setTasks(updated)
  maybeOpenSupportPrompt(tasks, updated, taskId)
  if (task) putTask(task)
}

export async function storeGalleryResult(task: TaskRecord, profile: ApiProfile, result: CallApiResult) {
  const outputIds: string[] = []
  const transparentOriginalImageIds: string[] = []
  const storedImageIds: string[] = []

  try {
    for (const dataUrl of result.images) {
      let outputDataUrl = dataUrl
      if (task.transparentOutput) {
        const original = await storeImageWithSize(dataUrl, 'generated')
        storedImageIds.push(original.id)
        cacheImage(original.id, dataUrl)

        try {
          outputDataUrl = task.params.output_format === 'webp'
            ? await removeKeyedBackgroundFromDataUrl(dataUrl, undefined, 'webp', task.params.output_compression)
            : await removeKeyedBackgroundFromDataUrl(dataUrl)
          transparentOriginalImageIds.push(original.id)
        } catch (err) {
          console.warn('透明背景后处理失败，已回退为原始输出', err)
          outputIds.push(original.id)
          transparentOriginalImageIds.push('')
          continue
        }
      }

      const stored = await storeImageWithSize(outputDataUrl, 'generated')
      storedImageIds.push(stored.id)
      cacheImage(stored.id, outputDataUrl)
      outputIds.push(stored.id)
    }

    return {
      ...getGalleryResultFields(task, profile, result, outputIds),
      transparentOriginalImages: transparentOriginalImageIds.length ? transparentOriginalImageIds : undefined,
    }
  } catch (err) {
    await deleteUnreferencedImageIds(storedImageIds)
    throw err
  }
}

export async function storeAgentImageResult(image: AgentApiResultImage) {
  const actualParams = deriveAgentImageActualParams(image.actualParams)
  if ('url' in image) return {
    actualParams, outputImages: [], searchGrounding: image.searchGrounding,
    remoteOutputs: [{ requestIndex: 0, url: image.url, downloadError: image.downloadError, actualParams, revisedPrompt: image.revisedPrompt }],
  }
  const stored = await storeImageWithSize(image.dataUrl, 'generated')
  cacheImage(stored.id, image.dataUrl)
  return {
    actualParams, outputImages: [stored.id], searchGrounding: image.searchGrounding,
    downloadedImageUrls: image.sourceUrl ? [image.sourceUrl] : undefined,
    actualParamsByImage: { [stored.id]: actualParams },
    revisedPromptByImage: image.revisedPrompt ? { [stored.id]: image.revisedPrompt } : undefined,
  }
}
