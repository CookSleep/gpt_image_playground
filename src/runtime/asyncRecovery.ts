import type { ApiProfile, TaskRecord } from '../types'
import { findProviderAdapter, pollProviderAsyncJob } from '../providers/registry'
import { getHybridAgentImage } from '../lib/agentApi'
import type { CallApiOptions, CallApiResult } from '../providers/imagePipeline'
import { getFalErrorMessage } from '../providers/fal'
import { resolveCustomProviderModel } from '../domain/image'
import { createTaskDonePatch, createTaskErrorPatch, getRecoverableTaskJob, getTaskAsyncJob } from '../lib/taskState'
import { useStore, isAgentTask } from '../store/state'
import { t } from '../lib/i18n'
import {
  getTaskApiProfile, updateTaskInStore, isNetworkRecoverableError, deleteUnreferencedImageIds, getRawErrorPayload,
  storeGalleryResult, storeAgentImageResult, showTaskCompletionNotification, showTaskFailureNotification, isTaskHiddenByPrivacyMode,
} from '../store/helpers'

export const taskExecutions = new Map<string, symbol>()
export const taskRequestControllers = new Map<string, AbortController>()

const recoveryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const pollingTasks = new Set<string>()
let continueAgentRound: ((taskId: string) => Promise<void>) | undefined

export function setAgentRecoveryContinuationHandler(handler: (taskId: string) => Promise<void>) {
  continueAgentRound = handler
}

export function getTaskQueueCallbacks(taskId: string, controller: AbortController): Pick<CallApiOptions, 'onFalRequestEnqueued' | 'onCustomTaskEnqueued'> {
  const isCurrent = () => !controller.signal.aborted && taskRequestControllers.get(taskId) === controller
  return {
    onFalRequestEnqueued(request) {
      if (isCurrent()) updateTaskInStore(taskId, {
        asyncJob: { kind: 'fal', jobId: request.requestId, endpoint: request.endpoint, recoverable: false },
      })
    },
    onCustomTaskEnqueued(request) {
      if (isCurrent()) updateTaskInStore(taskId, {
        asyncJob: { kind: 'custom', jobId: request.taskId, recoverable: false },
      })
    },
  }
}

function clearTaskRecovery(taskId: string) {
  clearTimeout(recoveryTimers.get(taskId))
  recoveryTimers.delete(taskId)
  if (pollingTasks.delete(taskId)) {
    taskRequestControllers.get(taskId)?.abort()
    taskRequestControllers.delete(taskId)
  }
}

export function clearAllTaskRecoveries() {
  for (const id of recoveryTimers.keys()) clearTaskRecovery(id)
  for (const id of pollingTasks) clearTaskRecovery(id)
}

export function stopTaskRequest(taskId: string) {
  clearTaskRecovery(taskId)
  taskExecutions.delete(taskId)
  taskRequestControllers.get(taskId)?.abort()
  taskRequestControllers.delete(taskId)
}

export function scheduleTaskRecovery(taskId: string, delayMs = 10_000) {
  if (recoveryTimers.has(taskId)) return
  const task = useStore.getState().tasks.find((item) => item.id === taskId)
  if (!task || !getRecoverableTaskJob(task)) return
  recoveryTimers.set(taskId, setTimeout(() => {
    recoveryTimers.delete(taskId)
    void recoverAsyncTask(taskId)
  }, delayMs))
}

export function pauseTaskForRecovery(task: TaskRecord, err: unknown) {
  if (task.status !== 'running' || !isNetworkRecoverableError(err)) return false
  const job = getRecoverableTaskJob(task)
  if (!job || !isCurrentRecovery(task)) return false
  const source = job.kind === 'fal' ? ' fal.ai ' : '自定义异步任务'
  useStore.getState().setTaskStreamPreview(task.id)
  updateTaskInStore(task.id, {
    asyncJob: { ...job, recoverable: true },
    status: 'error',
    error: `与${source}的连接已断开，之后会继续查询任务结果。`,
    finishedAt: null,
    elapsed: null,
  })
  scheduleTaskRecovery(task.id)
  return true
}

function isCurrentRecovery(task: TaskRecord, signal?: AbortSignal) {
  if (signal?.aborted) return false
  const latest = useStore.getState().tasks.find((item) => item.id === task.id)
  const current = latest && getRecoverableTaskJob(latest)
  const job = getTaskAsyncJob(task)
  return Boolean(current && job && current.jobId === job.jobId)
}

async function completeRecoveredTask(task: TaskRecord, profile: ApiProfile, result: CallApiResult, signal?: AbortSignal) {
  const job = getRecoverableTaskJob(task)
  if (!job || !isCurrentRecovery(task, signal)) return
  const agent = isAgentTask(task)
  let fields: Partial<TaskRecord> & Pick<TaskRecord, 'outputImages'>
  if (agent) {
    const image = getHybridAgentImage(result)
    if (!image) throw new Error(result.failedRequests?.[0]?.error ?? '接口未返回图片数据')
    fields = await storeAgentImageResult(image)
  } else {
    fields = await storeGalleryResult(task, profile, result)
  }
  if (!isCurrentRecovery(task, signal)) {
    await deleteUnreferencedImageIds([...fields.outputImages, ...(fields.transparentOriginalImages ?? [])])
    return
  }
  const state = useStore.getState()
  const partialImageIds = agent ? [] : state.tasks.find((item) => item.id === task.id)?.streamPartialImageIds ?? []
  updateTaskInStore(task.id, {
    ...fields,
    ...createTaskDonePatch(task, Date.now()),
  })
  state.setTaskStreamPreview(task.id)
  void deleteUnreferencedImageIds(partialImageIds)
  if (!isTaskHiddenByPrivacyMode(task)) {
    const source = job.kind === 'fal' ? t('asyncRecovery.falAiTask') : t('asyncRecovery.customAsynchronousTask')
    const count = fields.outputImages.length
    const message = fields.remoteOutputs?.length
      ? t('asyncRecovery.imagesGeneratedCouldNotBeDownloaded', { remoteOutputsCount: fields.remoteOutputs.length })
      : t('asyncRecovery.recoveredWithImages', { count, source })
    state.showToast(message, fields.remoteOutputs?.length ? 'warning' : 'success')
    if (!agent) showTaskCompletionNotification(t('common.imageGenerationComplete'), t('common.message', { message }))
  }
  if (agent) void continueAgentRound?.(task.id)
}

async function recoverAsyncTask(taskId: string) {
  const { settings, tasks } = useStore.getState()
  const task = tasks.find((item) => item.id === taskId)
  const job = task && getRecoverableTaskJob(task)
  if (!task || !job || taskRequestControllers.has(taskId)) return
  const original = getTaskApiProfile(settings, task)
  const profile = original && original.provider === task.apiProvider
    ? { ...original, model: job.kind === 'fal' ? original.model : task.apiModel || original.model } : null
  const adapter = profile && findProviderAdapter(settings, profile.provider)
  if (!profile || !adapter?.pollAsyncJob || (adapter.customProvider && !resolveCustomProviderModel(adapter.customProvider, profile.model).poll)) {
    scheduleTaskRecovery(taskId)
    return
  }

  clearTaskRecovery(taskId)
  const controller = new AbortController()
  taskRequestControllers.set(taskId, controller)
  pollingTasks.add(taskId)
  try {
    const result = await pollProviderAsyncJob(settings, profile, job, task.params, controller.signal)
    await completeRecoveredTask(task, profile, result, controller.signal)
  } catch (err) {
    if (!isCurrentRecovery(task, controller.signal)) return
    // 自定义适配器在轮询内部重试网络错误，返回的失败状态是最终结果。
    if (job.kind === 'fal' && isNetworkRecoverableError(err)) {
      scheduleTaskRecovery(taskId)
      return
    }
    const error = (job.kind === 'fal' ? getFalErrorMessage(err) : null) ?? (err instanceof Error ? err.message : String(err))
    updateTaskInStore(taskId, {
      ...createTaskErrorPatch(task, error, Date.now()),
      ...getRawErrorPayload(err),
    })
    showTaskFailureNotification(task)
    if (isAgentTask(task)) void continueAgentRound?.(taskId)
  } finally {
    if (taskRequestControllers.get(taskId) === controller) {
      taskRequestControllers.delete(taskId)
      pollingTasks.delete(taskId)
    }
  }
}
