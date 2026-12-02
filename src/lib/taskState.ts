import type { ApiProfile, ApiProvider, TaskParams, TaskRecord } from '../types'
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

type TaskLifecyclePatch = Pick<TaskRecord, 'status' | 'error' | 'finishedAt' | 'elapsed'>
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

export function createTaskDonePatch(task: Pick<TaskRecord, 'createdAt' | 'startedAt'>, now: number): TaskLifecyclePatch & Pick<TaskRecord, 'falRecoverable' | 'customRecoverable'> {
  return {
    falRecoverable: false,
    customRecoverable: false,
    status: 'done',
    error: null,
    finishedAt: now,
    elapsed: now - (task.startedAt ?? task.createdAt),
  }
}

export function createTaskErrorPatch(task: Pick<TaskRecord, 'createdAt' | 'startedAt'>, error: string, now: number): TaskLifecyclePatch {
  return {
    status: 'error',
    error,
    finishedAt: now,
    elapsed: now - (task.startedAt ?? task.createdAt),
  }
}

/** 只有对应服务商的查询回执完整，任务才可在重启后继续。 */
export function getTaskRecoveryKind(task: TaskRecord) {
  const fal = task.apiProvider === 'fal'
  const disconnected = task.status === 'error' && (fal ? task.falRecoverable : task.customRecoverable) === true
  if (task.status !== 'running' && !disconnected) return null

  if (fal && (typeof task.falEndpoint !== 'string' || !task.falEndpoint.trim())) return null
  const id = fal ? task.falRequestId : task.customTaskId
  if (typeof id !== 'string' || !id.trim()) return null
  return fal ? 'fal' : 'custom'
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

    const updated: TaskRecord = {
      ...task,
      ...createTaskErrorPatch(task, '请求中断', now),
      falRecoverable: false,
      customRecoverable: false,
      elapsed: Math.max(0, now - (task.startedAt ?? task.createdAt)),
    }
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
  const asyncCustom = Boolean(task.customTaskId) && profile.provider !== 'fal' && !usesCompatibleImageTaskProtocol(profile.provider)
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
