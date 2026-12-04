import type { ApiProfile, ApiProvider, TaskAsyncJob, TaskParams, TaskRecord } from '../types'
import { usesCompatibleImageTaskProtocol } from '../providers/customProviderSchema'
import type { CallApiResult } from '../providers/imagePipeline'
import { stripInjectedCodexCliSizePrompt } from './size'
import { type prepareImageRequest, isVectorOrAnimatedFormat } from '../domain/image'
import { createTransparentOutputMeta } from './transparentImage'

type TaskInput = Pick<TaskRecord, 'id' | 'prompt' | 'createdAt' | 'startedAt' | 'inputImageIds' | 'maskTargetImageId' | 'maskImageId' | 'markupImageId' | 'sourceMode'
  | 'isFavorite' | 'favoriteCollectionIds' | 'agentConversationId' | 'agentRoundId' | 'agentMessageId' | 'agentToolCallId' | 'agentBatchCallId' | 'agentBatchItemId'>

export function createRunningTask(profile: ApiProfile, prepared: ReturnType<typeof prepareImageRequest>, input: TaskInput): TaskRecord {
  const params = prepared.params
  const transparent = input.sourceMode !== 'agent' && params.transparent_output && profile.transparentBackgroundMethod === 'local' && !isVectorOrAnimatedFormat(params.output_format)
    ? createTransparentOutputMeta(input.prompt) : null
  return {
    ...input, params,
    searchPreferences: prepared.searchPreferences,
    paramSupport: prepared.output.paramSupport,
    apiProvider: profile.provider,
    apiProfileId: profile.id,
    apiProfileName: profile.name,
    apiMode: profile.apiMode,
    apiModel: profile.model,
    transparentOutput: transparent?.transparentOutput,
    transparentPrompt: transparent?.effectivePrompt,
    outputImages: [],
    status: 'running',
    error: null,
    finishedAt: null,
    elapsed: null,
  }
}

type ActualParams = Partial<TaskParams>

export function getGeneratedImageCount(task: Pick<TaskRecord, 'outputImages' | 'remoteOutputs'>) {
  return task.outputImages.length + (task.remoteOutputs?.length ?? 0)
}

export function getTaskOutputSlots(task: TaskRecord) {
  const errors = new Map(task.outputErrors?.map((item) => [item.requestIndex, item.error]))
  const remote = new Map(task.remoteOutputs?.map((item) => [item.requestIndex, item]))
  const count = Math.max(getGeneratedImageCount(task) + errors.size, ...Array.from(errors.keys(), (index) => index + 1))
  let outputImageIndex = 0
  let generatedIndex = 0
  const orderedUrls = task.rawImageUrls?.length === getGeneratedImageCount(task) ? task.rawImageUrls : undefined
  return Array.from({ length: count }, (_, requestIndex) => {
    const error = errors.get(requestIndex) ?? ''
    const link = remote.get(requestIndex)
    const legacyUrl = error ? undefined : orderedUrls?.[generatedIndex++]
    if (error || link) return { remoteOutput: link, sourceUrl: link?.url, requestIndex, outputImageIndex: -1, imageId: '', error }
    const index = outputImageIndex++
    return { requestIndex, outputImageIndex: index, imageId: task.outputImages[index] ?? '', sourceUrl: task.downloadedImageUrls?.[index] ?? legacyUrl, error: '' }
  }).filter((slot) => slot.imageId || slot.error || slot.remoteOutput)
}

export const AGENT_STOPPED_MESSAGE = '已停止生成。'

export function getTaskAsyncJob(task: TaskRecord): TaskAsyncJob | null {
  if (!task.apiProvider) return null
  const isFal = task.apiProvider === 'fal'
  if (task.asyncJob) {
    const job = task.asyncJob
    if (job.kind !== (isFal ? 'fal' : 'custom') || typeof job.jobId !== 'string' || !job.jobId.trim()) return null
    const endpoint = typeof job.endpoint === 'string' && job.endpoint.trim() ? job.endpoint : undefined
    if (job.endpoint === endpoint) return job
    return { kind: job.kind, jobId: job.jobId, ...(endpoint && { endpoint }), recoverable: Boolean(job.recoverable && (!isFal || endpoint)) }
  }
  if (isFal) {
    if (typeof task.falRequestId !== 'string' || !task.falRequestId.trim()) return null
    const endpoint = typeof task.falEndpoint === 'string' && task.falEndpoint.trim() ? task.falEndpoint : undefined
    return { kind: 'fal', jobId: task.falRequestId, ...(endpoint && { endpoint }), recoverable: Boolean(task.falRecoverable && endpoint) }
  }
  if (typeof task.customTaskId !== 'string' || !task.customTaskId.trim()) return null
  return { kind: 'custom', jobId: task.customTaskId, recoverable: Boolean(task.customRecoverable) }
}

/** 仅在持久化加载/保存边界调用，将历史 fal* / custom* 字段归一到 asyncJob。 */
function normalizeTaskAsyncJob(task: TaskRecord): TaskRecord {
  const job = getTaskAsyncJob(task) ?? undefined
  const normalizedJob = job && (task.status === 'done' || task.error === AGENT_STOPPED_MESSAGE) && job.recoverable
    ? { ...job, recoverable: false }
    : job
  if (task.asyncJob === normalizedJob && !('falRequestId' in task || 'falEndpoint' in task || 'falRecoverable' in task ||
    'customTaskId' in task || 'customRecoverable' in task)) return task
  const { asyncJob, falRequestId, falEndpoint, falRecoverable, customTaskId, customRecoverable, ...record } = task
  return normalizedJob ? { ...record, asyncJob: normalizedJob } : record
}

function getTerminalJobPatch(task: TaskRecord) {
  const job = getTaskAsyncJob(task)
  return job ? { asyncJob: { ...job, recoverable: false } } : {}
}

export function createTaskDonePatch(task: TaskRecord, now: number) {
  return {
    ...getTerminalJobPatch(task),
    status: 'done' as const,
    error: null,
    finishedAt: now,
    elapsed: now - (task.startedAt ?? task.createdAt),
  }
}

export function createTaskErrorPatch(task: TaskRecord, error: string, now: number) {
  return {
    ...getTerminalJobPatch(task),
    status: 'error' as const,
    error,
    finishedAt: now,
    elapsed: now - (task.startedAt ?? task.createdAt),
  }
}

/** fal.ai 轮询同时需要请求 ID 和队列端点。 */
export function getRecoverableTaskJob(task: TaskRecord) {
  if (task.status === 'done' || task.error === AGENT_STOPPED_MESSAGE) return null
  const job = getTaskAsyncJob(task)
  if (!job || (job.kind === 'fal' && !job.endpoint)) return null
  return task.status === 'running' || (task.status === 'error' && job.recoverable) ? job : null
}

export function getTaskRecoveryKind(task: TaskRecord) {
  return getRecoverableTaskJob(task)?.kind ?? null
}

export function getTaskLifecycle(task: TaskRecord) {
  return task.status === 'error' && getTaskRecoveryKind(task) ? 'recovering' : task.status
}

export function isTaskActive(task: TaskRecord) {
  const phase = getTaskLifecycle(task)
  return phase === 'running' || phase === 'recovering'
}

export function markInterruptedRunningTasks(tasks: TaskRecord[], now: number) {
  const interruptedTasks: TaskRecord[] = []
  const updatedTasks = tasks.map((task) => {
    if (task.status !== 'running' || getTaskRecoveryKind(task)) return task

    const updated = normalizeTaskAsyncJob({
      ...task,
      ...createTaskErrorPatch(task, '请求中断', now),
      elapsed: Math.max(0, now - (task.startedAt ?? task.createdAt)),
    })
    interruptedTasks.push(updated)
    return updated
  })

  return { tasks: updatedTasks, interruptedTasks }
}

export function hasActualParams(params: ActualParams | undefined): params is ActualParams {
  return Boolean(params && Object.keys(params).length > 0)
}

export function firstActualParams(paramsList: Array<ActualParams | undefined> | undefined): ActualParams | undefined {
  return paramsList?.map(normalizeActualParams).find(hasActualParams)
}

export function mapActualParamsByImage(outputIds: string[], paramsList: Array<ActualParams | undefined> | undefined) {
  const mapped = paramsList?.reduce<Record<string, ActualParams>>((acc, params, index) => {
    const imgId = outputIds[index]
    const actual = normalizeActualParams(params)
    if (imgId && actual) acc[imgId] = actual
    return acc
  }, {})
  return mapped && Object.keys(mapped).length > 0 ? mapped : undefined
}

/** 尺寸类属性由图片宽高推算，响应参数只保留其他属性。 */
export function normalizeActualParams(params: ActualParams | undefined): ActualParams | undefined {
  if (!params) return undefined
  if (!('size' in params) && !('aspect_ratio' in params) && !('resolution' in params)) return hasActualParams(params) ? params : undefined
  const actual = { ...params }
  delete actual.size
  delete actual.aspect_ratio
  delete actual.resolution
  return hasActualParams(actual) ? actual : undefined
}

export function normalizeTaskImageMetadata(task: TaskRecord): TaskRecord {
  if (task.status === 'error' && task.rawImageUrls?.length && task.error && /^(?:图片已生成，但因服务商未允许跨域，图片链接下载失败。|图片链接下载失败（|图片 URL 下载失败：HTTP )/.test(task.error)) {
    const downloadError = task.error
    task = { ...task, status: 'done', error: null, remoteOutputs: task.rawImageUrls.map((url, requestIndex) => ({ url, requestIndex, downloadError })) }
  }
  task = normalizeTaskAsyncJob(task)
  const actualParams = normalizeActualParams(task.actualParams)
  const outputIds = new Set(task.outputImages)
  const entries = Object.entries(task.actualParamsByImage ?? {})
  const changed = entries.some(([id, params]) => !outputIds.has(id) || normalizeActualParams(params) !== params)
  const kept = entries.filter(([id]) => outputIds.has(id))
  const actualParamsByImage = changed
    ? mapActualParamsByImage(kept.map(([id]) => id), kept.map(([, params]) => params))
    : task.actualParamsByImage
  const prompts = Object.entries(task.revisedPromptByImage ?? {})
  const revisedPromptByImage = prompts.some(([id]) => !outputIds.has(id))
    ? mapRevisedPromptsByImage(task.outputImages, task.outputImages.map((id) => task.revisedPromptByImage?.[id]))
    : task.revisedPromptByImage
  if (actualParams === task.actualParams && actualParamsByImage === task.actualParamsByImage && revisedPromptByImage === task.revisedPromptByImage) return task
  return { ...task, actualParams, actualParamsByImage, revisedPromptByImage }
}

export function deriveAgentImageActualParams(params: ActualParams | undefined): ActualParams {
  return {
    ...normalizeActualParams(params),
    n: 1,
  }
}

export function deriveGalleryActualParams(
  provider: ApiProvider,
  isAsyncCustomTask: boolean,
  resultParams: ActualParams | undefined,
  paramsList: Array<ActualParams | undefined> | undefined,
  outputCount: number,
): ActualParams | undefined {
  if (provider === 'fal' || isAsyncCustomTask) return firstActualParams(paramsList)
  return {
    ...normalizeActualParams(resultParams),
    n: outputCount,
  }
}

export function mapRevisedPromptsByImage(outputIds: string[], revisedPrompts: Array<string | undefined> | undefined) {
  const mapped = revisedPrompts?.reduce<Record<string, string>>((acc, prompt, index) => {
    const imgId = outputIds[index]
    if (imgId && prompt?.trim()) acc[imgId] = prompt
    return acc
  }, {})
  return mapped && Object.keys(mapped).length > 0 ? mapped : undefined
}

export function getGalleryResultFields(task: TaskRecord, profile: ApiProfile, result: CallApiResult, outputImages: string[]) {
  const asyncCustom = getTaskAsyncJob(task)?.kind === 'custom' && profile.provider !== 'fal' && !usesCompatibleImageTaskProtocol(profile.provider)
  const requestPrompt = task.transparentOutput && task.transparentPrompt ? task.transparentPrompt : task.prompt
  const displayPrompt = (prompt: string | undefined) => prompt && profile.codexCli
    ? stripInjectedCodexCliSizePrompt(prompt, requestPrompt, task.params.size) : prompt
  const revisedPrompts = result.revisedPrompts?.map(displayPrompt)
  const remoteOutputs = result.remoteOutputs?.map((output) => ({
    ...output, revisedPrompt: displayPrompt(output.revisedPrompt),
  }))
  const paramsList = asyncCustom ? undefined : result.actualParamsList
  const actualParams = deriveGalleryActualParams(profile.provider, asyncCustom, result.actualParams, paramsList, outputImages.length + (remoteOutputs?.length ?? 0))
  const storePrompts = profile.provider !== 'fal' && !asyncCustom
  return {
    outputImages, remoteOutputs, actualParams,
    actualParamsByImage: mapActualParamsByImage(outputImages, paramsList),
    revisedPromptByImage: storePrompts ? mapRevisedPromptsByImage(outputImages, revisedPrompts) : undefined,
    downloadedImageUrls: result.downloadedImageUrls,
    outputErrors: result.failedRequests?.length ? result.failedRequests : undefined,
    searchGrounding: result.searchGrounding,
    streamPartialImageIds: undefined,
  }
}
