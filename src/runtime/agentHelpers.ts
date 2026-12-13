import type { AgentConversation, AgentRound, ApiProfile, AppSettings, ResponsesOutputItem, TaskRecord } from '../types'
import { useStore, genId, preparingAgentConversations } from '../store/state'
import { getPersistableTask, putTask } from '../store/persistence'
import { updateTaskInStore } from '../store/helpers'
import { stopTaskRequest } from './asyncRecovery'
import { usesNativeGeminiTextApi } from '../domain/image'
import { commitTaskDeletion, deleteTask, putAgentConversation } from '../lib/db'
import { callAgentConversationTitleApi } from '../lib/agentApi'
import { callGeminiAgentTitleApi } from '../lib/geminiAgentApi'
import { getAgentRoundPath, uniqueIds } from '../lib/agentConversationState'
import { getAgentTaskImageSlots, collectAgentRoundOutputImageSlots, getAgentCurrentReferenceId } from '../lib/agentImageReferences'
import { getPersistableAgentConversations, scrubResponseOutputForDeletedAgentTasks, scrubTaskRawResponsePayloadForDeletedTasks, getAgentFunctionOutputCallIds } from '../lib/agentResponseState'
import { ensureImageCached } from '../lib/imageCache'
import { t } from '../lib/i18n'
import { syncActiveInputDraft } from '../lib/inputDraftState'
import { stripImageMentionMarkers } from '../lib/promptImageMentions'
import { AGENT_STOPPED_MESSAGE, getTaskRecoveryKind, createTaskErrorPatch, isTaskActive } from '../lib/taskState'

export const agentRuntime = {
  agentRoundControllers: new Map<string, AbortController>(),
  agentRecoveryContinuations: new Set<string>(),
  queuedAgentRecoveries: new Map<string, Set<string>>(),
  deletedActiveAgentTasks: new Map<string, { task: TaskRecord; controller: AbortController }>(),
  preparingAgentConversations,
}

const AGENT_RECOVERY_PAUSE_ERROR = 'AgentRecoveryPauseError'

export function hasActiveAgentRoundController(conversationId: string, roundId: string) {
  return agentRuntime.agentRoundControllers.has(getAgentRoundControllerKey(conversationId, roundId))
}

export function isConversationPreparing(conversationId: string) {
  return agentRuntime.preparingAgentConversations.has(conversationId)
}

export function markAgentTaskDeletedWhileRunning(task: TaskRecord) {
  if (!task.agentConversationId || !task.agentRoundId) return
  const key = getAgentRoundControllerKey(task.agentConversationId, task.agentRoundId)
  const controller = agentRuntime.agentRoundControllers.get(key)
  if (controller) agentRuntime.deletedActiveAgentTasks.set(task.id, { task, controller })
}

export function getActiveAgentConversation(): AgentConversation {
  const state = useStore.getState()
  const existing = state.agentConversations.find((conversation) => conversation.id === state.activeAgentConversationId)
  if (existing) return existing

  const id = state.createAgentConversation()
  useStore.setState((current) => syncActiveInputDraft(current, {
    prompt: state.prompt, inputImages: state.inputImages, maskDraft: state.maskDraft, maskEditorImageId: state.maskEditorImageId,
  }))
  return useStore.getState().agentConversations.find((conversation) => conversation.id === id)!
}

export function updateAgentConversation(conversationId: string, updater: (conversation: AgentConversation) => AgentConversation) {
  useStore.setState((state) => ({
    agentConversations: state.agentConversations.map((conversation) =>
      conversation.id === conversationId ? updater(conversation) : conversation,
    ),
  }))
}

export function getAgentRoundControllerKey(conversationId: string, roundId: string) {
  return JSON.stringify([conversationId, roundId])
}

export function getDeletedActiveAgentTasks(conversationId: string, roundId: string, controller: AbortController) {
  return Array.from(agentRuntime.deletedActiveAgentTasks.values())
    .filter((entry) => entry.controller === controller && entry.task.agentConversationId === conversationId && entry.task.agentRoundId === roundId)
    .map((entry) => entry.task)
}

export function createAgentAbortError() {
  return new DOMException(t('runtimeErrors.agentRequestStopped'), 'AbortError')
}

export function createAgentRecoveryPauseError() {
  const err = new Error('Agent recovery paused')
  err.name = AGENT_RECOVERY_PAUSE_ERROR
  return err
}

export function isAgentRecoveryPauseError(err: unknown) {
  return err instanceof Error && err.name === AGENT_RECOVERY_PAUSE_ERROR
}

function appendAgentStoppedMessage(content: string) {
  const trimmed = content.trimEnd()
  if (!trimmed) return AGENT_STOPPED_MESSAGE
  if (trimmed.endsWith(AGENT_STOPPED_MESSAGE)) return trimmed
  return `${trimmed}\n\n${AGENT_STOPPED_MESSAGE}`
}

export function stopAgentImageTasks(tasks: TaskRecord[], now = Date.now()) {
  const runningTasks = tasks.filter(isTaskActive)
  for (const task of runningTasks) {
    stopTaskRequest(task.id)
    updateTaskInStore(task.id, {
      ...createTaskErrorPatch(task, AGENT_STOPPED_MESSAGE, now),
      elapsed: Math.max(0, now - (task.startedAt ?? task.createdAt)),
    })
  }
  return runningTasks.length > 0
}

export function markAgentRoundTasksFailed(
  conversationId: string,
  roundId: string,
  error: string,
  rawResponsePayload?: string,
  shouldFailTask: (task: TaskRecord) => boolean = () => true,
  now = Date.now(),
) {
  const runningTasks = useStore.getState().tasks.filter((task) =>
    task.status === 'running' &&
    task.agentConversationId === conversationId &&
    task.agentRoundId === roundId &&
    shouldFailTask(task),
  )

  for (const task of runningTasks) {
    useStore.getState().setTaskStreamPreview(task.id)
    updateTaskInStore(task.id, {
      ...createTaskErrorPatch(task, error, now),
      ...(rawResponsePayload ? { rawResponsePayload } : {}),
      elapsed: Math.max(0, now - (task.startedAt ?? task.createdAt)),
    })
  }
  return runningTasks.length > 0
}

export function markAgentRoundStopped(conversationId: string, roundId: string) {
  const now = Date.now()
  const stoppedTasks = stopAgentImageTasks(useStore.getState().tasks.filter((task) =>
    task.agentConversationId === conversationId && task.agentRoundId === roundId), now)
  let stoppedRound = false
  updateAgentConversation(conversationId, (current) => {
    const round = current.rounds.find((item) => item.id === roundId)
    if (!round || round.status !== 'running') return current

    stoppedRound = true
    const existingAssistantMessage = current.messages.find((message) => message.roundId === roundId && message.role === 'assistant')
    const assistantMessageId = existingAssistantMessage?.id ?? genId()
    return {
      ...current,
      updatedAt: now,
      rounds: current.rounds.map((item) =>
        item.id === roundId
          ? {
              ...item,
              ...(assistantMessageId ? { assistantMessageId } : {}),
              status: 'error',
              error: AGENT_STOPPED_MESSAGE,
              finishedAt: now,
            }
          : item,
      ),
      messages: existingAssistantMessage
        ? current.messages.map((message) =>
            message.id === existingAssistantMessage.id
              ? { ...message, content: appendAgentStoppedMessage(message.content) }
              : message,
          )
        : [
            ...current.messages,
            {
              id: assistantMessageId,
              role: 'assistant',
              content: AGENT_STOPPED_MESSAGE,
              roundId,
              createdAt: now,
            },
          ],
    }
  })
  return stoppedRound || stoppedTasks
}

export function appendAgentAssistantMessageContent(conversationId: string, messageId: string, delta: string) {
  if (!delta) return
  updateAgentConversation(conversationId, (current) => ({
    ...current,
    updatedAt: Date.now(),
    messages: current.messages.map((message) =>
      message.id === messageId
        ? { ...message, content: `${message.content}${delta}` }
        : message,
    ),
  }))
}

export function setAgentAssistantMessageContent(conversationId: string, messageId: string, content: string) {
  updateAgentConversation(conversationId, (current) => ({
    ...current,
    updatedAt: Date.now(),
    messages: current.messages.map((message) =>
      message.id === messageId && message.content !== content
        ? { ...message, content }
        : message,
    ),
  }))
}

export async function generateAgentConversationTitle(
  conversationId: string,
  prompt: string,
  inputImageIds: string[],
  requestSettings: AppSettings,
  activeProfile: ApiProfile,
  fallbackTitle: string,
) {
  useStore.setState((state) => {
    const next = { ...state.agentGeneratingTitleIds, [conversationId]: true as const }
    return { agentGeneratingTitleIds: next }
  })
  try {
    const imageDataUrls = await readAgentImageDataUrls(inputImageIds)
    const title = usesNativeGeminiTextApi(activeProfile)
      ? await callGeminiAgentTitleApi({ profile: activeProfile, prompt, imageDataUrls })
      : await callAgentConversationTitleApi({
          settings: requestSettings,
          profile: activeProfile,
          prompt,
          imageDataUrls,
        })
    if (!title || title === fallbackTitle) return

    updateAgentConversation(conversationId, (current) => {
      const firstRound = current.rounds[0]
      if (!firstRound || stripImageMentionMarkers(firstRound.prompt) !== prompt || current.title !== fallbackTitle) return current
      return { ...current, title, updatedAt: Date.now() }
    })
  } catch {
    // 标题请求失败时保留本地标题。
  } finally {
    useStore.setState((state) => {
      const next = { ...state.agentGeneratingTitleIds }
      delete next[conversationId]
      return { agentGeneratingTitleIds: next }
    })
  }
}

async function readAgentImageDataUrls(ids: string[]) {
  const dataUrls: string[] = []
  for (const id of ids) {
    const dataUrl = await ensureImageCached(id)
    if (dataUrl) dataUrls.push(dataUrl)
  }
  return dataUrls
}

export function appendAgentRecoveredToolOutputs(conversationId: string, roundId: string, additions: ResponsesOutputItem[]) {
  updateAgentConversation(conversationId, (current) => ({
    ...current,
    updatedAt: Date.now(),
    rounds: current.rounds.map((round) => {
      if (round.id !== roundId) return round
      const output = round.responseOutput ?? []
      const existingOutputCallIds = getAgentFunctionOutputCallIds(output)
      const nextAdditions = additions.filter((item) => item.call_id && !existingOutputCallIds.has(item.call_id))
      return nextAdditions.length > 0
        ? { ...round, responseOutput: [...output, ...nextAdditions] }
        : round
    }),
  }))
}

export async function resolveAgentReferenceImages(
  state: Pick<ReturnType<typeof useStore.getState>, 'agentConversations' | 'tasks' | 'imageSourceUrls'>,
  conversationId: string,
  round: AgentRound,
  maskTarget: string | undefined,
  refIds: string[],
  loadImage: (id: string) => Promise<string | undefined>,
  forRequest = true,
) {
  const latest = state.agentConversations.find((item) => item.id === conversationId)
  if (!latest) throw createAgentAbortError()
  const path = getAgentRoundPath(latest, round.id)
  const referenceIds = uniqueIds(maskTarget && forRequest
    ? [getAgentCurrentReferenceId(round, round.inputImageIds.indexOf(maskTarget)), ...refIds]
    : refIds)
  const imageIds: string[] = []
  const dataUrls: string[] = []
  const sourceUrls: (string | null)[] = []
  for (const refId of referenceIds) {
    const [, number, type, slot] = refId.split('-')
    const source = path.find((item) => item.index === Number(number))
    const ids = source && (type === 'reference' ? source.inputImageIds : collectAgentRoundOutputImageSlots(source, state.tasks))
    const id = ids?.[Number(slot) - 1]
    const dataUrl = id && await loadImage(id)
    if (!id || !dataUrl) {
      if (forRequest) throw new Error(t('runtimeErrors.referenceImageMissing', { refId }))
      continue
    }
    imageIds.push(id)
    dataUrls.push(dataUrl)
    sourceUrls.push(state.imageSourceUrls[id] ?? null)
  }
  return { imageIds, dataUrls, sourceUrls, referenceIds }
}

export function scrubAgentOutputPayloadsForDeletedTasks(deletedTasks: TaskRecord[]) {
  const deletedByRound = new Map<string, TaskRecord[]>()
  const deletedWidths = new Map(deletedTasks.map((task) => [task.id, getAgentTaskImageSlots(task).length]))
  for (const task of deletedTasks) {
    if (!task.agentConversationId || !task.agentRoundId) continue
    const key = getAgentRoundControllerKey(task.agentConversationId, task.agentRoundId)
    deletedByRound.set(key, [...(deletedByRound.get(key) ?? []), task])
  }
  if (!deletedWidths.size) return { updatedTasks: [], updatedConversations: [] }

  const updatedTasks: TaskRecord[] = []
  const updatedConversations: AgentConversation[] = []
  useStore.setState((state) => {
    const tasksByRound = new Map<string, TaskRecord[]>()
    for (const task of [...state.tasks, ...deletedTasks]) {
      if (!task.agentConversationId || !task.agentRoundId) continue
      const key = getAgentRoundControllerKey(task.agentConversationId, task.agentRoundId)
      if (!deletedByRound.has(key)) continue
      tasksByRound.set(key, [...(tasksByRound.get(key) ?? []), task])
    }
    const roundsByKey = new Map<string, AgentRound>()
    let conversationsChanged = false
    const agentConversations = state.agentConversations.map((conversation) => {
      let changed = false
      const rounds = conversation.rounds.map((round) => {
        const key = getAgentRoundControllerKey(conversation.id, round.id)
        const roundDeletedTasks = deletedByRound.get(key)
        const widths = round.outputTaskIds.filter((id) => deletedWidths.has(id) &&
          (round.deletedOutputTaskWidths?.[id] ?? 1) !== deletedWidths.get(id))
        if (widths.length) {
          round = { ...round, deletedOutputTaskWidths: {
            ...round.deletedOutputTaskWidths,
            ...Object.fromEntries(widths.map((id) => [id, deletedWidths.get(id)!])),
          } }
          changed = true
        }
        if (!roundDeletedTasks) return round
        roundsByKey.set(key, round)
        const responseOutput = round.responseOutput?.length
          ? scrubResponseOutputForDeletedAgentTasks(round, round.responseOutput, roundDeletedTasks, tasksByRound.get(key) ?? roundDeletedTasks)
          : round.responseOutput
        const lostRecovery = round.status === 'running' && !agentRuntime.agentRoundControllers.has(key) &&
          !state.tasks.some((task) => task.agentConversationId === conversation.id && task.agentRoundId === round.id &&
            getTaskRecoveryKind(task)) &&
          roundDeletedTasks.some((task) => getTaskRecoveryKind(task) || agentRuntime.queuedAgentRecoveries.get(conversation.id)?.has(task.id))
        if (responseOutput === round.responseOutput && !lostRecovery) return round
        changed = true
        return {
          ...round,
          responseOutput,
          ...(lostRecovery ? { status: 'error' as const, error: '待恢复的图片任务已删除', finishedAt: Date.now() } : {}),
        }
      })
      if (!changed) return conversation
      conversationsChanged = true
      const updated = { ...conversation, rounds }
      updatedConversations.push(updated)
      return updated
    })
    const tasks = state.tasks.map((task) => {
      if (!task.agentConversationId || !task.agentRoundId) return task
      const key = getAgentRoundControllerKey(task.agentConversationId, task.agentRoundId)
      const roundDeletedTasks = deletedByRound.get(key)
      if (!roundDeletedTasks) return task
      const round = roundsByKey.get(key)
      if (!round) return task
      const scrubbed = scrubTaskRawResponsePayloadForDeletedTasks(task, round, roundDeletedTasks, tasksByRound.get(key) ?? roundDeletedTasks)
      if (scrubbed.rawResponsePayload === task.rawResponsePayload) return task
      updatedTasks.push(scrubbed)
      return scrubbed
    })
    if (!conversationsChanged && updatedTasks.length === 0) return state
    return {
      ...(conversationsChanged ? { agentConversations } : {}),
      ...(updatedTasks.length > 0 ? { tasks } : {}),
    }
  })
  return { updatedTasks, updatedConversations }
}

export async function persistTaskDeletionCleanup(deletedTaskIds: string[], cleanup: ReturnType<typeof scrubAgentOutputPayloadsForDeletedTasks>) {
  const tasks = cleanup.updatedTasks.map(getPersistableTask)
  const conversations = getPersistableAgentConversations(cleanup.updatedConversations)
  try {
    await commitTaskDeletion(deletedTaskIds, tasks, conversations)
  } catch (err) {
    console.warn('原子清理任务关联数据失败，改用逐项持久化', err)
    // 等待事务期间状态可能已更新或删除，回退只保存仍存在的最新记录。
    const state = useStore.getState()
    const taskIds = new Set(tasks.map((task) => task.id))
    const conversationIds = new Set(conversations.map((conversation) => conversation.id))
    await Promise.all([
      ...deletedTaskIds.map((taskId) => deleteTask(taskId)),
      ...state.tasks.filter((task) => taskIds.has(task.id)).map((task) => putTask(task)),
      ...getPersistableAgentConversations(state.agentConversations.filter((conversation) => conversationIds.has(conversation.id)))
        .map((conversation) => putAgentConversation(conversation)),
    ])
  }
}
