import type { ApiProfile, AppSettings, InputImage, TaskRecord } from '../types'
import { createSettingsForApiProfile, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { getCustomProviderDefinition, getProfileById, splitModelList, validateApiProfile } from '../providers/profileConfig'
import { isPresetConfigOnlyEnabled, isPresetProfile } from '../lib/presetConfig'
import { remapImageMentionsForOrder, replaceImageMentionsForApi } from '../lib/promptImageMentions'
import { storeImage } from '../lib/db'
import { callImageApi } from '../providers/registry'
import { IMAGE_FETCH_CORS_HINT } from '../providers/imagePipeline'
import { resolveImageSpec, prepareImageRequest, usesResponsesApi } from '../domain/image'
import { getImageProfileUnsupportedReason } from '../lib/modelSupportHelpers'
import { validateMaskMatchesImage } from '../lib/canvasImage'
import { getInputImageUrls, persistTaskInputImages, toReferenceImage } from '../lib/inputImages'
import { orderInputImagesForMask } from '../lib/mask'
import { runWithConcurrency, splitBatchPrompts } from '../lib/batchPrompts'
import { cacheImage, deleteCachedImage, ensureImageCached } from '../lib/imageCache'
import { syncActiveInputDraft } from '../lib/inputDraftState'
import { getNewTaskFavoritePatch, getTaskFavoriteCollectionIds } from '../lib/favoriteState'
import { createRunningTask, createTaskErrorPatch, createTaskDonePatch, getTaskAsyncJob, getTaskLifecycle, isTaskActive } from '../lib/taskState'
import { useStore, genId, orderImagesWithMaskFirst, isAgentTask, activeBatch, beginBatch, endBatch } from '../store/state'
import { putTask } from '../store/persistence'
import {
  getTaskApiProfile, getTaskApiProfileName, updateTaskInStore, showCodexCliPrompt,
  createOpenAITimeoutError, type TimeoutStreamingHintProfile, getApiRequestNetworkErrorHint, getRawErrorPayload,
  isTaskHiddenByPrivacyMode, showTaskFailureNotification, showTaskCompletionNotification, storeGalleryResult,
  persistTaskStreamPartialImage, deleteUnreferencedImageIds,
} from '../store/helpers'
import { taskExecutions, taskRequestControllers, getTaskQueueCallbacks, stopTaskRequest, pauseTaskForRecovery } from './asyncRecovery'

const syncTaskWatchdogTimers = new Map<string, ReturnType<typeof setTimeout>>()

function isRunningSyncTask(task: TaskRecord) {
  return task.status === 'running' && (task.apiProvider ?? 'openai') !== 'fal' && !getTaskAsyncJob(task)
}

function clearSyncTaskWatchdogTimer(taskId: string) {
  const timer = syncTaskWatchdogTimers.get(taskId)
  clearTimeout(timer)
  syncTaskWatchdogTimers.delete(taskId)
}

export function clearTaskExecution(taskId: string) {
  clearSyncTaskWatchdogTimer(taskId)
  stopTaskRequest(taskId)
  activeBatch?.taskIds.delete(taskId)
}

function failSyncTaskIfStillRunning(taskId: string, error: string, now = Date.now()) {
  const task = useStore.getState().tasks.find((item) => item.id === taskId)
  if (!task || !isRunningSyncTask(task)) return false

  updateTaskInStore(taskId, {
    ...createTaskErrorPatch(task, error, now),
    elapsed: Math.max(0, now - (task.startedAt ?? task.createdAt)),
  })
  showTaskFailureNotification(task)
  return true
}

function scheduleSyncTaskWatchdog(taskId: string, timeoutSeconds: number, profile?: TimeoutStreamingHintProfile | null) {
  clearSyncTaskWatchdogTimer(taskId)
  const task = useStore.getState().tasks.find((item) => item.id === taskId)
  if (!task || !isRunningSyncTask(task)) return

  const timeoutMs = Math.max(0, timeoutSeconds * 1000)
  const remainingMs = Math.max(0, timeoutMs - (Date.now() - (task.startedAt ?? task.createdAt)))
  const timer = setTimeout(() => {
    syncTaskWatchdogTimers.delete(taskId)
    const failed = failSyncTaskIfStillRunning(taskId, createOpenAITimeoutError(timeoutSeconds, profile))
    if (failed && !isTaskHiddenByPrivacyMode(task)) useStore.getState().showToast('任务请求超时', 'error')
  }, remainingMs)
  syncTaskWatchdogTimers.set(taskId, timer)
}

function createMissingReusedProfileDialog(
  reusedProfileName: string | null | undefined,
  currentProfileName: string,
  onConfirm: () => void,
) {
  return {
    title: '找不到 API 配置',
    message: `找不到复用任务所使用的 API 配置「${reusedProfileName || '未知配置'}」，要使用当前的 API 配置「${currentProfileName}」提交任务吗？`,
    confirmText: '使用当前配置提交',
    cancelText: '放弃提交',
    action: onConfirm,
  }
}

export interface SubmitInput {
  settings: AppSettings
  prepared: ReturnType<typeof resolveImageSpec>
  prompts: string[]
  inputImages: InputImage[]
  inputImageUrls: (string | null)[]
}

/** 提交新任务，返回已开始的任务 id；批量提交时等全部任务结束后才返回 */
export async function submitTask(options: { allowFullMask?: boolean; useCurrentApiProfileWhenReusedMissing?: boolean; input?: SubmitInput } = {}): Promise<string[]> {
  const state = useStore.getState()
  const { showToast, setConfirmDialog } = state
  const input = options.input
  const settings = input?.settings ?? state.settings
  const prompt = input ? input.prompts[0] ?? '' : state.prompt
  const inputImages = input?.inputImages ?? state.inputImages
  const maskDraft = input ? null : state.maskDraft
  const { reusedTaskApiProfileId, reusedTaskApiProfileName, reusedTaskApiProfileMissing, reusedTaskApiModel } = input
    ? { reusedTaskApiProfileId: null, reusedTaskApiProfileName: null, reusedTaskApiProfileMissing: false, reusedTaskApiModel: null }
    : state

  const normalizedSettings = input?.settings ?? normalizeSettings(settings)
  let activeProfile = getActiveApiProfile(settings)
  if (normalizedSettings.reuseTaskApiProfileTemporarily && (reusedTaskApiProfileId || reusedTaskApiProfileMissing)) {
    const reusedProfile = getProfileById(normalizedSettings, reusedTaskApiProfileId, reusedTaskApiModel)
    if (!reusedProfile) {
      if (options.useCurrentApiProfileWhenReusedMissing) {
        useStore.getState().setReusedTaskApiProfile(null)
      } else {
        setConfirmDialog(createMissingReusedProfileDialog(
          reusedTaskApiProfileName,
          activeProfile.name,
          () => {
            void submitTask({ ...options, useCurrentApiProfileWhenReusedMissing: true })
          },
        ))
        return []
      }
    } else {
      activeProfile = reusedProfile
    }
  }

  const customProvider = getCustomProviderDefinition(normalizedSettings, activeProfile.provider)
  const profileError = validateApiProfile(activeProfile, customProvider)
  if (profileError) {
    showToast(`请先完善请求 API 配置：${profileError}`, 'error')
    useStore.getState().setShowSettings(true)
    return []
  }

  const unsupportedReason = getImageProfileUnsupportedReason(activeProfile, { customProvider })
  if (unsupportedReason) {
    showToast(unsupportedReason, 'error')
    return []
  }

  if (!prompt.trim()) {
    showToast('请输入提示词', 'error')
    return []
  }

  let orderedInputImages = inputImages
  if (maskDraft) {
    try {
      orderedInputImages = orderInputImagesForMask(inputImages, maskDraft.targetImageId)
    } catch (err) {
      state.clearMaskDraft()
      showToast(err instanceof Error ? err.message : String(err), 'error')
      return []
    }
  }
  const inputImageUrls = input?.inputImageUrls ?? getInputImageUrls(orderedInputImages, state.imageSourceUrls)
  const requestSettings = createSettingsForApiProfile(normalizedSettings, activeProfile)
  const prepared = input?.prepared ?? resolveImageSpec(requestSettings, activeProfile, state.params, {
    inputImageCount: orderedInputImages.length, inputImageUrls, hasMask: Boolean(maskDraft), formatPolicy: 'draft',
  })
  if (prepared.error) {
    showToast(prepared.error, 'error')
    return []
  }

  const batchPrompts = input && input.prompts.length > 1
    ? input.prompts
    : normalizedSettings.showBatchPrompt && normalizedSettings.batchPromptEnabled ? splitBatchPrompts(prompt) : []
  if (useStore.getState().batchProgress) {
    showToast('批量任务进行中，请等待完成或停止后再提交', 'error')
    return []
  }
  // 检查通过后立即占位，避免后续 await 期间重复提交启动第二批
  const batchId = batchPrompts.length ? beginBatch(batchPrompts.length) : null

  let maskImageId: string | null = null
  let maskTargetImageId: string | null = null

  if (maskDraft) {
    try {
      const coverage = await validateMaskMatchesImage(maskDraft.maskDataUrl, orderedInputImages[0].dataUrl)
      if (coverage === 'full' && !options.allowFullMask) {
        setConfirmDialog({
          title: '确认编辑整张图片？',
          message: '当前遮罩覆盖了整张图片，提交后可能会重绘全部内容。是否继续？',
          confirmText: '继续提交',
          tone: 'warning',
          action: () => {
            void submitTask({ allowFullMask: true })
          },
        })
        endBatch(batchId)
        return []
      }
      maskImageId = await storeImage(maskDraft.maskDataUrl, 'mask')
      cacheImage(maskImageId, maskDraft.maskDataUrl)
      maskTargetImageId = maskDraft.targetImageId
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error')
      endBatch(batchId)
      return []
    }
  }

  let taskInputImages = orderedInputImages
  try {
    taskInputImages = await persistTaskInputImages(orderedInputImages, true)
  } catch (err) {
    console.error('保存参考图失败', err)
    endBatch(batchId)
    showToast(`保存参考图失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    return []
  }

  if (!input && Object.keys(prepared.draftChanges).length) useStore.getState().setParams(prepared.draftChanges)

  // 命令行提交与当前界面无关，不加入收藏夹
  const saveToFavorite = !input && normalizedSettings.saveTasksToActiveFavoriteCollection
  const taskIds: string[] = []
  const startTask = async (taskPrompt: string) => {
    // 按点击提交时所在的收藏夹页决定；创建时该收藏夹已被删除则加入默认收藏夹
    const favoritePatch = saveToFavorite
      ? getNewTaskFavoritePatch({
        filterFavorite: state.filterFavorite,
        activeFavoriteCollectionId: state.activeFavoriteCollectionId,
        favoriteCollections: useStore.getState().favoriteCollections,
        defaultFavoriteCollectionId: useStore.getState().defaultFavoriteCollectionId,
      })
      : null
    const task = createRunningTask(activeProfile, prepared, {
      id: genId(),
      prompt: taskPrompt,
      createdAt: Date.now(),
      inputImageIds: taskInputImages.map((i) => i.id),
      maskTargetImageId,
      maskImageId,
      markupImageId: taskInputImages[0]?.markupImageId ?? null,
      ...favoritePatch,
    })

    useStore.getState().setTasks([task, ...useStore.getState().tasks])
    await putTask(task)
    if (activeBatch && activeBatch.id === batchId) activeBatch.taskIds.add(task.id)
    taskIds.push(task.id)
    executeTask(task.id, activeProfile, requestSettings, prepared, inputImageUrls)
    return task.id
  }

  if (batchPrompts.length) {
    useStore.getState().showToast(`已开始批量提交 ${batchPrompts.length} 条提示词`, 'success')
  } else {
    await startTask(prompt.trim())
    useStore.getState().showToast('任务已提交', 'success')
  }

  if (!input) {
    if (settings.clearInputAfterSubmit) {
      useStore.getState().setPrompt('')
      useStore.getState().clearInputImages()
    }
    useStore.getState().setReusedTaskApiProfile(null)
  }

  if (batchId) {
    const limit = normalizedSettings.batchPromptMode === 'queue'
      ? 1
      : normalizedSettings.batchPromptConcurrencyLimited ? normalizedSettings.batchPromptConcurrency : batchPrompts.length
    await runBatchPrompts(batchId, batchPrompts, limit, startTask)
  }
  return taskIds
}

export function waitForTaskSettled(taskId: string, batchStopped?: () => boolean) {
  const isSettled = (tasks: TaskRecord[]) => {
    const task = tasks.find((item) => item.id === taskId)
    if (!task || batchStopped?.()) return true
    // 批量提交在断线时释放并发名额，命令行继续等待最终图片。
    return batchStopped ? task.status !== 'running' : !isTaskActive(task)
  }
  return new Promise<void>((resolve) => {
    if (isSettled(useStore.getState().tasks)) {
      resolve()
      return
    }
    const unsubscribe = useStore.subscribe((state) => {
      if (!isSettled(state.tasks)) return
      unsubscribe()
      resolve()
    })
  })
}

async function runBatchPrompts(batchId: symbol, prompts: string[], limit: number, startTask: (taskPrompt: string) => Promise<string>) {
  const isStopped = () => batchId !== activeBatch?.id
  const total = prompts.length
  let started = 0
  let finished = 0
  const submittedIds = new Set<string>()
  await runWithConcurrency(prompts, limit, async (taskPrompt) => {
    started += 1
    useStore.getState().setBatchProgress({ total, started, finished })
    try {
      const taskId = await startTask(taskPrompt)
      submittedIds.add(taskId)
      await waitForTaskSettled(taskId, isStopped)
    } catch (err) {
      console.error('批量提交任务失败', err)
    }
    finished += 1
    if (!isStopped()) useStore.getState().setBatchProgress({ total, started, finished })
  }, isStopped)
  if (isStopped()) return

  endBatch(batchId)
  const submitted = useStore.getState().tasks.filter((task) => submittedIds.has(task.id))
  const phases = submitted.map((task) => getTaskLifecycle(task))
  const remoteCount = submitted.reduce((count, task) => count + (task.remoteOutputs?.length ?? 0), 0)
  const pending = phases.filter((phase) => phase === 'recovering' || phase === 'running').length
  const succeeded = phases.filter((phase) => phase === 'done').length
  const failed = total - submittedIds.size + phases.filter((phase) => phase === 'error').length
  const deleted = submittedIds.size - phases.length
  const title = pending ? '批量提交结束' : '批量生成完成'
  const counts = [`成功 ${succeeded} 条`, failed && `失败 ${failed} 条`, pending && `待恢复 ${pending} 条`, deleted && `已删除 ${deleted} 条`]
  const partialFailure = submitted.some((task) => task.outputErrors?.length)
  const summary = succeeded === total ? `${title}，${partialFailure ? '部分失败' : `共 ${total} 条`}` : `${title}：${counts.filter(Boolean).join('，')}`
  const message = remoteCount ? `${summary}，其中 ${remoteCount} 张图片未下载` : summary
  useStore.getState().showToast(message, failed ? 'error' : remoteCount || partialFailure ? 'warning' : pending || deleted ? 'info' : 'success')
  showTaskCompletionNotification(title, `${message}。`)
}

/** 停止批量提交：立即结束批量状态，不再启动剩余提示词，已开始的任务继续执行 */
export function stopBatchPrompts() {
  const progress = useStore.getState().batchProgress
  if (!progress) return
  endBatch()
  useStore.getState().showToast(`已停止批量提交，共提交 ${progress.started} / ${progress.total} 条，已开始的任务会继续完成`, 'info')
}

async function executeTask(taskId: string, activeProfile: ApiProfile, requestSettings: AppSettings, prepared: ReturnType<typeof prepareImageRequest>, inputImageUrls: (string | null)[]) {
  const task = useStore.getState().tasks.find((t) => t.id === taskId)
  if (!task) return
  const execution = Symbol(taskId)
  taskExecutions.set(taskId, execution)
  const requestController = new AbortController()
  taskRequestControllers.set(taskId, requestController)
  const taskProvider = activeProfile.provider
  if (taskProvider !== 'fal' && !prepared.output.request?.submit.taskIdPath && !prepared.output.concurrent) {
    scheduleSyncTaskWatchdog(taskId, activeProfile.timeout, activeProfile)
  }

  try {
    const inputDataUrls: string[] = []
    for (const imgId of task.inputImageIds) {
      const dataUrl = await ensureImageCached(imgId)
      if (!dataUrl) throw new Error('输入图片已不存在')
      inputDataUrls.push(dataUrl)
    }
    let maskDataUrl: string | undefined
    if (task.maskImageId) {
      maskDataUrl = await ensureImageCached(task.maskImageId)
      if (!maskDataUrl) throw new Error('遮罩图片已不存在')
    }
    const markupDataUrl = task.markupImageId ? await ensureImageCached(task.markupImageId) : undefined
    if (task.markupImageId && !markupDataUrl) throw new Error('标注图片已不存在')

    const requestPrompt = task.transparentOutput && task.transparentPrompt
      ? task.transparentPrompt
      : task.prompt

    const result = await callImageApi({
      settings: requestSettings,
      prepared,
      signal: requestController.signal,
      prompt: replaceImageMentionsForApi(requestPrompt, inputDataUrls.length),
      params: task.params,
      nativeTransparentBackground: task.params.transparent_output && !task.transparentOutput,
      inputImageDataUrls: inputDataUrls,
      inputImageUrls,
      maskDataUrl,
      markupDataUrl,
      agent: task.sourceMode === 'agent',
      onResultReceived: () => {
        if (taskExecutions.get(taskId) === execution) clearSyncTaskWatchdogTimer(taskId)
      },
      onPromptHintsPrepared: (promptHints) => {
        if (taskExecutions.get(taskId) !== execution) return
        updateTaskInStore(taskId, { promptHints })
      },
      ...getTaskQueueCallbacks(taskId, requestController),
      onPartialImage: (partial) => {
        if (taskExecutions.get(taskId) !== execution) return
        useStore.getState().setTaskStreamPreview(taskId, partial.image, partial.requestIndex)
        void persistTaskStreamPartialImage(taskId, partial.image, () => taskExecutions.get(taskId) === execution)
      },
    })

    const latestBeforeSuccess = useStore.getState().tasks.find((t) => t.id === taskId)
    if (taskExecutions.get(taskId) !== execution) return
    if (!latestBeforeSuccess || latestBeforeSuccess.status !== 'running') {
      useStore.getState().setTaskStreamPreview(taskId)
      return
    }

    const fields = await storeGalleryResult(latestBeforeSuccess, activeProfile, result)
    if (taskExecutions.get(taskId) === execution && usesResponsesApi(activeProfile) && !activeProfile.codexCli) {
      const returnedPrompts = [...(result.revisedPrompts ?? []), ...(fields.remoteOutputs ?? []).map((output) => output.revisedPrompt)]
      if (returnedPrompts.some((prompt) => prompt?.trim() && prompt.trim() !== requestPrompt.trim())) {
        showCodexCliPrompt()
      } else if (!returnedPrompts.some((prompt) => prompt?.trim())) {
        showCodexCliPrompt(false, '接口没有返回官方 API 会返回的部分信息')
      }
    }

    const latestBeforeUpdate = useStore.getState().tasks.find((t) => t.id === taskId)
    if (taskExecutions.get(taskId) !== execution || !latestBeforeUpdate || latestBeforeUpdate.status !== 'running') {
      if (taskExecutions.get(taskId) === execution) useStore.getState().setTaskStreamPreview(taskId)
      await deleteUnreferencedImageIds([...fields.outputImages, ...(fields.transparentOriginalImages ?? [])])
      return
    }
    const partialImageIdsToClean = latestBeforeUpdate.streamPartialImageIds || []
    clearSyncTaskWatchdogTimer(taskId)
    useStore.getState().setTaskStreamPreview(taskId)
    updateTaskInStore(taskId, {
      ...fields,
      ...createTaskDonePatch(latestBeforeUpdate, Date.now()),
    })
    void deleteUnreferencedImageIds(partialImageIdsToClean)

    const failedCount = result.failedRequests?.length ?? 0
    const remoteCount = result.remoteOutputs?.length ?? 0
    const count = fields.outputImages.length + remoteCount
    const completionMessage = (failedCount ? '生成完成，部分失败' : `生成完成，共 ${count} 张图片`)
      + (remoteCount ? `，其中 ${remoteCount} 张未下载` : '')
    // 批量任务只在整批结束时统一提示
    if (!activeBatch?.taskIds.has(taskId) && !isTaskHiddenByPrivacyMode(task)) {
      useStore.getState().showToast(completionMessage, failedCount || remoteCount ? 'warning' : 'success')
      if (!isAgentTask(task)) showTaskCompletionNotification('图像生成完成', `${completionMessage}。`)
    }
    const currentMask = useStore.getState().maskDraft
    if (
      maskDataUrl &&
      currentMask &&
      currentMask.targetImageId === task.maskTargetImageId &&
      currentMask.maskDataUrl === maskDataUrl
    ) {
      useStore.getState().clearMaskDraft()
    }
  } catch (err) {
    if (taskExecutions.get(taskId) !== execution) return
    clearSyncTaskWatchdogTimer(taskId)
    const latestTask = useStore.getState().tasks.find((t) => t.id === taskId)
    if (!latestTask || latestTask.status !== 'running') return
    if (pauseTaskForRecovery(latestTask, err)) return
    useStore.getState().setTaskStreamPreview(taskId)
    let errorMessage = err instanceof Error ? err.message : String(err)
    const networkErrorHint = getApiRequestNetworkErrorHint(err, latestTask.startedAt ?? latestTask.createdAt, activeProfile.apiProxy, activeProfile)
    if (networkErrorHint && !errorMessage.includes(IMAGE_FETCH_CORS_HINT)) {
      errorMessage += `\n${networkErrorHint}`
    }
    updateTaskInStore(taskId, {
      ...createTaskErrorPatch(latestTask, errorMessage, Date.now()),
      ...getRawErrorPayload(err),
    })
    // 批量任务不自动打开失败详情，避免连续弹窗打断
    if (!activeBatch?.taskIds.has(taskId) && !isTaskHiddenByPrivacyMode(task)) useStore.getState().setDetailTaskId(taskId)
    showTaskFailureNotification(task)
  } finally {
    if (taskRequestControllers.get(taskId) === requestController) taskRequestControllers.delete(taskId)
    if (taskExecutions.get(taskId) === execution) taskExecutions.delete(taskId)
    // 释放输入图片的内存缓存（已持久化到 IndexedDB，后续按需从 DB 加载）
    if (!taskExecutions.has(taskId)) {
      for (const imgId of task.inputImageIds) deleteCachedImage(imgId)
    }
  }
}

/** 按重试方式新建任务或覆盖原任务；Agent 对话中的任务始终新建 */
export async function retryTask(task: TaskRecord) {
  const state = useStore.getState()
  const { settings, tasks } = state
  const source = tasks.find((item) => item.id === task.id)
  if (!source || isTaskActive(source)) return
  const activeProfile = getActiveApiProfile(settings)
  const inputImageUrls = source.inputImageIds.map((id, idx) => idx === 0 && source.markupImageId ? null : state.imageSourceUrls[id] ?? null)
  const prepared = resolveImageSpec(settings, activeProfile, { ...source.params, ...source.searchPreferences }, {
    inputImageCount: source.inputImageIds.length, hasMask: Boolean(source.maskImageId), formatPolicy: 'retry', explicitParams: {},
    inputImageUrls,
  })
  if (prepared.error) {
    state.showToast(prepared.error, 'error')
    return
  }
  const overwrite = !isAgentTask(source) && (
    settings.retryMode === 'overwriteAll' || (settings.retryMode === 'overwriteFailed' && source.status === 'error')
  )
  const taskId = overwrite ? source.id : genId()
  const startedAt = Date.now()
  const favoritePatch = !overwrite && settings.saveTasksToActiveFavoriteCollection && state.appMode === 'gallery'
    ? getNewTaskFavoritePatch(state, getTaskFavoriteCollectionIds(source, state.defaultFavoriteCollectionId))
    : null
  const newTask = createRunningTask(activeProfile, prepared, {
    id: taskId,
    prompt: source.prompt,
    createdAt: overwrite ? source.createdAt : startedAt,
    startedAt,
    inputImageIds: [...source.inputImageIds],
    maskTargetImageId: source.maskTargetImageId ?? null,
    maskImageId: source.maskImageId ?? null,
    markupImageId: source.markupImageId ?? null,
    ...(overwrite ? { sourceMode: source.sourceMode, isFavorite: source.isFavorite, favoriteCollectionIds: source.favoriteCollectionIds } : favoritePatch),
  })

  if (overwrite) {
    clearTaskExecution(taskId)
    useStore.getState().setTaskStreamPreview(taskId)
  }
  useStore.getState().setTasks(overwrite
    ? tasks.map((item) => item.id === taskId ? newTask : item)
    : [newTask, ...tasks])
  await putTask(newTask)
  if (overwrite) {
    void deleteUnreferencedImageIds([
      ...source.outputImages,
      ...(source.transparentOriginalImages ?? []),
      ...(source.streamPartialImageIds ?? []),
    ])
  }

  executeTask(taskId, activeProfile, createSettingsForApiProfile(settings, activeProfile), prepared, inputImageUrls)
}

export async function reuseConfig(task: TaskRecord) {
  const imgs: InputImage[] = []
  for (const [idx, imgId] of task.inputImageIds.entries()) {
    const dataUrl = await ensureImageCached(imgId)
    if (!dataUrl) continue
    // 标注层始终属于第一张参考图
    const markupImageId = idx === 0 && task.markupImageId && await ensureImageCached(task.markupImageId) ? task.markupImageId : undefined
    imgs.push(markupImageId ? { id: imgId, dataUrl, markupImageId } : { id: imgId, dataUrl })
  }
  const target = task.maskTargetImageId ?? task.inputImageIds[0]
  const maskDataUrl = task.maskImageId && imgs.some((img) => img.id === target) ? await ensureImageCached(task.maskImageId) : undefined
  const maskDraft = maskDataUrl ? { targetImageId: target, maskDataUrl, updatedAt: Date.now() } : null
  const inputImages = orderImagesWithMaskFirst(imgs, maskDraft?.targetImageId)
  const prompt = remapImageMentionsForOrder(task.prompt, task.inputImageIds.map((id) => ({ id, dataUrl: '' })), inputImages)

  const { settings, showToast, setConfirmDialog } = useStore.getState()
  const normalizedSettings = normalizeSettings(settings)
  const currentProfile = getActiveApiProfile(settings)
  const taskProfile = normalizedSettings.reuseTaskApiProfileTemporarily ? getTaskApiProfile(normalizedSettings, task) : null
  const matchedProfile = taskProfile && (!isPresetConfigOnlyEnabled() || isPresetProfile(taskProfile.id)) ? taskProfile : null
  const temporaryProfile = matchedProfile?.id !== currentProfile.id ? matchedProfile : null
  const missingReusedProfile = normalizedSettings.reuseTaskApiProfileTemporarily && !matchedProfile
  const taskProfileName = matchedProfile?.name || getTaskApiProfileName(task)
  // 复用当前配置时，任务所用模型仍在模型列表中则同步切换首页选中的模型；临时复用其他配置时模型只随复用状态生效
  const currentProfileRecord = normalizedSettings.profiles.find((item) => item.id === currentProfile.id)
  if (!temporaryProfile && task.apiModel && currentProfileRecord && currentProfileRecord.selectedModel !== task.apiModel && splitModelList(currentProfileRecord.model).includes(task.apiModel)) {
    useStore.getState().setSettings({
      profiles: normalizedSettings.profiles.map((item) => item.id === currentProfile.id ? { ...item, selectedModel: task.apiModel } : item),
    })
  }
  const reuseSettings = normalizeSettings(useStore.getState().settings)
  const paramsSettings = temporaryProfile ? createSettingsForApiProfile(reuseSettings, temporaryProfile) : reuseSettings

  // 同时恢复参数和输入，让编辑任务始终按已恢复的参考图及遮罩计算。
  const requested = { ...task.params, ...task.searchPreferences }
  const restored = resolveImageSpec(paramsSettings, getActiveApiProfile(paramsSettings), requested, {
    inputImageCount: inputImages.length, hasMask: Boolean(maskDraft), formatPolicy: 'draft',
  })
  useStore.setState((state) => {
    const params = { ...restored.params }
    for (const key of ['google_search', 'image_search'] as const) {
      if (requested[key] === undefined || params[key] === undefined || restored.output.valueReason(key, !params[key])) params[key] = state.params[key] ?? false
    }
    return {
      ...syncActiveInputDraft(state, { inputImages, maskDraft, prompt, maskEditorImageId: null }),
      params,
      reusedTaskApiProfileId: temporaryProfile?.id ?? null,
      reusedTaskApiModel: temporaryProfile?.model ?? null,
      reusedTaskApiProfileMissing: missingReusedProfile,
      reusedTaskApiProfileName: taskProfileName,
    }
  })
  if (missingReusedProfile) {
    setConfirmDialog(createMissingReusedProfileDialog(
      taskProfileName,
      currentProfile.name,
      () => {
        void submitTask({ useCurrentApiProfileWhenReusedMissing: true })
      },
    ))
    return
  }

  showToast(
    temporaryProfile
      ? `已临时复用该任务的 API 配置「${temporaryProfile.name}」`
      : '已复用配置到输入框',
    'success',
  )
}

export async function editOutputs(task: TaskRecord) {
  const { inputImages, addInputImage, showToast } = useStore.getState()
  if (!task.outputImages?.length) return

  let added = 0
  for (const imgId of task.outputImages) {
    const dataUrl = await ensureImageCached(imgId)
    if (!dataUrl) continue
    const image = await toReferenceImage(imgId, dataUrl)
    if (inputImages.some((i) => i.id === image.id)) continue
    addInputImage(image)
    added++
  }
  showToast(`已添加 ${added} 张输出图到输入`, 'success')
}
