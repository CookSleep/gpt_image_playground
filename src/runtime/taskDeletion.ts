import type { AgentConversation, TaskRecord, RemoteImageOutput } from '../types'
import { getAgentTaskImageSlots, setAgentRoundOutputTaskIds } from '../lib/agentImageReferences'
import {
  deleteAgentRoundFromConversation, getAgentConversationTaskIds, getAgentRoundDeletionTaskIds, getAgentRoundSubtreeIds,
  getAgentSharedTaskIds, getActiveAgentRounds, getAgentBranchLeafId, getAgentSiblingRounds,
  isEmptyAgentConversation, remapAgentRoundMentionsForPathChange, remapAgentTaskReferencesAfterDeletion,
} from '../lib/agentConversationState'
import { agentDraftKey, clearInputDraftState, reconcileAgentDraftsAfterDeletion, removeConversationInputDrafts, restoreAgentInputDraftState } from '../lib/inputDraftState'
import { AGENT_STOPPED_MESSAGE, getGeneratedImageCount, getTaskOutputSlots } from '../lib/taskState'
import { addTaskReferencedImageIds } from '../lib/imageReferences'
import { recordSyncDeletion } from '../lib/syncStateStorage'
import { useStore, type AppState } from '../store/state'
import { putTask } from '../store/persistence'
import { deleteUnreferencedImageIds, taskMatchesFilterStatus, taskHasOutputErrors } from '../store/helpers'
import { agentRuntime, getAgentRoundControllerKey, markAgentTaskDeletedWhileRunning, scrubAgentOutputPayloadsForDeletedTasks, persistTaskDeletionCleanup, stopAgentImageTasks } from './agentHelpers'
import { clearTaskExecution } from './taskRunner'
import { t } from '../lib/i18n'

export type AgentDeletionResult = 'deleted' | 'deleted-with-warning' | 'running' | 'not-found'

function hasRunningAgentDeletionWork(conversation: AgentConversation, roundIds: Set<string>, taskIds: Set<string>, state: AppState) {
  const preparing = agentRuntime.preparingAgentConversations.get(conversation.id)
  if (preparing && [...roundIds].some((id) => preparing.has(id))) return true
  const affected = getAgentRoundSubtreeIds(conversation, roundIds)
  if (conversation.rounds.some((round) => affected.has(round.id) && round.status === 'running')) return true
  if (state.tasks.some((task) => task.status === 'running' && (taskIds.has(task.id) ||
    (task.agentConversationId === conversation.id && task.agentRoundId && affected.has(task.agentRoundId))))) return true
  for (const roundId of affected) {
    const key = getAgentRoundControllerKey(conversation.id, roundId)
    const round = conversation.rounds.find((item) => item.id === roundId)
    const controller = agentRuntime.agentRoundControllers.get(key)
    if (controller && !controller.signal.aborted) return true
    if (agentRuntime.agentRecoveryContinuations.has(key) && round?.status !== 'done' && round?.error !== AGENT_STOPPED_MESSAGE) return true
  }
  return false
}

function cleanDeletedAgentReferences(conversation: AgentConversation, taskIds: Set<string>, assistantMessageIds: Set<string> | null, now: number) {
  let changed = false
  const rounds = conversation.rounds.map((round) => {
    const outputTaskIds = round.outputTaskIds.filter((taskId) => !taskIds.has(taskId))
    const clearAssistantMessage = Boolean(round.assistantMessageId && assistantMessageIds?.has(round.assistantMessageId))
    if (outputTaskIds.length === round.outputTaskIds.length && !clearAssistantMessage) return round
    changed = true
    return {
      ...setAgentRoundOutputTaskIds(round, outputTaskIds),
      ...(clearAssistantMessage ? { assistantMessageId: undefined } : {}),
    }
  })
  const messages = conversation.messages.map((message) => {
    if (!message.outputTaskIds?.some((taskId) => taskIds.has(taskId))) return message
    changed = true
    return { ...message, outputTaskIds: message.outputTaskIds.filter((taskId) => !taskIds.has(taskId)) }
  })
  return changed ? { ...conversation, rounds, messages, updatedAt: now } : conversation
}

export async function deleteAgentRoundAndTasks(conversationId: string, roundId: string): Promise<AgentDeletionResult> {
  const state = useStore.getState()
  const conversation = state.agentConversations.find((item) => item.id === conversationId)
  const round = conversation?.rounds.find((item) => item.id === roundId)
  if (!conversation || !round) return 'not-found'

  const replies = getAgentSiblingRounds(conversation, round, 'assistant')
  const roundIds = new Set(replies.map((item) => item.id))
  const taskIds = getAgentRoundDeletionTaskIds(conversation, roundIds, state.tasks, state.agentConversations)
  if (hasRunningAgentDeletionWork(conversation, roundIds, taskIds, state)) return 'running'

  let deleted = false
  let becameEmpty = false
  try {
    await removeTasks([...taskIds], (latest, deletedTaskIds) => {
      const latestConversation = latest.agentConversations.find((item) => item.id === conversationId)
      const latestRound = latestConversation?.rounds.find((item) => item.id === roundId)
      if (!latestConversation || !latestRound) return null

      const oldActivePath = getActiveAgentRounds(latestConversation)
      const sharedTaskIds = getAgentSharedTaskIds(latestConversation, latest.agentConversations)
      const nextConversation = deleteAgentRoundFromConversation(latestConversation, roundId, Date.now(), latest.tasks, sharedTaskIds)
      becameEmpty = isEmptyAgentConversation(nextConversation)
      const newActivePath = getActiveAgentRounds(nextConversation)
      const removedAssistantMessageIds = new Set(latestConversation.messages
        .filter((message) => message.role === 'assistant' && roundIds.has(message.roundId))
        .map((message) => message.id))
      const now = Date.now()
      const agentConversations = latest.agentConversations.map((item) => {
        const candidate = item.id === conversationId ? nextConversation : item
        return cleanDeletedAgentReferences(candidate, deletedTaskIds, item.id === conversationId ? removedAssistantMessageIds : null, now)
      })
      const agentInputDrafts = reconcileAgentDraftsAfterDeletion(latest.agentInputDrafts, latestConversation, nextConversation)
      const editId = latest.agentEditingRoundId
      const editKey = editId ? agentDraftKey(conversationId, 'edit', editId) : null
      const nextEditId = latest.activeAgentConversationId === conversationId && editId && roundIds.has(editId) ? null : editId
      const restore = (editKey && latest.agentInputDrafts[editKey]) || latestConversation.activeRoundId !== nextConversation.activeRoundId
      const visibleDraft = restore
        ? restoreAgentInputDraftState(agentInputDrafts, nextEditId ? editKey : conversationId)
        : { prompt: remapAgentRoundMentionsForPathChange(latest.prompt, oldActivePath, newActivePath) }
      deleted = true
      return {
        tasks: latest.tasks.map((task) => sharedTaskIds.has(task.id) ? task : remapAgentTaskReferencesAfterDeletion(task, latestConversation, nextConversation)),
        agentConversations,
        agentInputDrafts,
        ...(latest.activeAgentConversationId === conversationId && latest.appMode === 'agent' ? visibleDraft : {}),
        agentEditingRoundId: nextEditId,
      }
    })
    if (deleted && becameEmpty) void recordSyncDeletion('agentConversations', [conversationId])
  } catch (err) {
    if (!deleted) throw err
    if (becameEmpty) void recordSyncDeletion('agentConversations', [conversationId])
    console.warn('Agent 轮次已删除，但持久化或图片清理失败', err)
    return 'deleted-with-warning'
  }
  return deleted ? 'deleted' : 'not-found'
}

export async function deleteAgentAssistantMessageAndTasks(conversationId: string, messageId: string): Promise<AgentDeletionResult> {
  const state = useStore.getState()
  const conversation = state.agentConversations.find((item) => item.id === conversationId)
  const message = conversation?.messages.find((item) => item.id === messageId && item.role === 'assistant')
  if (!conversation || !message) return 'not-found'

  const taskIds = getAgentRoundDeletionTaskIds(conversation, new Set([message.roundId]), state.tasks, state.agentConversations)
  const referencedRoundIds = new Set([
    message.roundId,
    ...conversation.rounds.filter((item) => item.assistantMessageId === messageId).map((item) => item.id),
  ])
  if (hasRunningAgentDeletionWork(conversation, referencedRoundIds, taskIds, state)) return 'running'

  let deleted = false
  try {
    await removeTasks([...taskIds], (latest, deletedTaskIds) => {
      const latestConversation = latest.agentConversations.find((item) => item.id === conversationId)
      const latestMessage = latestConversation?.messages.find((item) => item.id === messageId && item.role === 'assistant')
      if (!latestConversation || !latestMessage) return null

      const now = Date.now()
      const assistantMessageIds = new Set([messageId])
      const owner = latestConversation.rounds.find((item) => item.id === latestMessage.roundId)
      const replies = owner ? getAgentSiblingRounds(latestConversation, owner, 'assistant') : []
      const removeLeaf = owner && replies.length > 1 && !latestConversation.rounds.some((item) => item.parentRoundId === owner.id)
      let nextConversation = {
        ...latestConversation,
        messages: latestConversation.messages.filter((item) => item.id !== messageId),
        updatedAt: now,
      }
      if (owner && removeLeaf) {
        const index = replies.findIndex((item) => item.id === owner.id)
        const nextReply = replies[index - 1] ?? replies[index + 1]
        nextConversation = {
          ...nextConversation,
          rounds: nextConversation.rounds.filter((item) => item.id !== owner.id),
          messages: nextConversation.messages.filter((item) => item.roundId !== owner.id),
          ...(nextConversation.visitedRoundIds ? { visitedRoundIds: nextConversation.visitedRoundIds.filter((id) => id !== owner.id) } : {}),
          activeRoundId: latestConversation.activeRoundId === owner.id
            ? getAgentBranchLeafId(nextConversation, nextReply.id)
            : latestConversation.activeRoundId,
        }
      } else if (owner) {
        nextConversation.rounds = nextConversation.rounds.map((item) => item.id === owner.id
          ? { ...setAgentRoundOutputTaskIds(item, []), assistantMessageId: undefined, responseId: undefined, responseOutput: undefined, status: 'done', error: null }
          : item)
      }
      const agentConversations = latest.agentConversations.map((item) =>
        cleanDeletedAgentReferences(item.id === conversationId ? nextConversation : item, deletedTaskIds, item.id === conversationId ? assistantMessageIds : null, now),
      )
      const agentInputDrafts = reconcileAgentDraftsAfterDeletion(latest.agentInputDrafts, latestConversation, nextConversation)
      const editRemoved = latest.activeAgentConversationId === conversationId && removeLeaf && latest.agentEditingRoundId === owner.id
      deleted = true
      return {
        agentConversations,
        agentInputDrafts,
        ...(latest.activeAgentConversationId === conversationId && latest.appMode === 'agent' &&
          (editRemoved || (!latest.agentEditingRoundId && nextConversation.activeRoundId !== latestConversation.activeRoundId))
          ? restoreAgentInputDraftState(agentInputDrafts, conversationId) : {}),
        agentEditingRoundId: editRemoved ? null : latest.agentEditingRoundId,
      }
    })
  } catch (err) {
    if (!deleted) throw err
    console.warn('Agent 消息已删除，但持久化或图片清理失败', err)
    return 'deleted-with-warning'
  }
  return deleted ? 'deleted' : 'not-found'
}

type TaskDeletionStateUpdater = (state: AppState, taskIds: Set<string>) => Partial<AppState> | null

export async function removeTaskOutput(taskId: string, output: { imageId: string; requestIndex: number; error: string; remoteOutput?: RemoteImageOutput }) {
  const task = useStore.getState().tasks.find((item) => item.id === taskId)
  if (!task || task.status !== 'done') return
  const outputs = getTaskOutputSlots(task)
  if (outputs.length <= 1) return
  const removed = outputs.find((slot) => slot.requestIndex === output.requestIndex && slot.imageId === output.imageId && slot.error === output.error && slot.remoteOutput?.url === output.remoteOutput?.url)
  if (!removed) return
  const imageId = removed.imageId
  const index = removed.outputImageIndex

  const slots = outputs.filter((slot) => slot !== removed)
  const outputImages = task.outputImages.filter((_, idx) => idx !== index)
  const onlyFailures = slots.every((slot) => slot.error)
  const linkedSlots = outputs.filter((slot) => slot.sourceUrl)
  const removedUrlIndex = linkedSlots.length === task.rawImageUrls?.length
    ? linkedSlots.indexOf(removed)
    : removed.sourceUrl ? task.rawImageUrls?.indexOf(removed.sourceUrl) : -1
  const rawImageUrls = task.rawImageUrls?.filter((_, idx) => idx !== removedUrlIndex)
  const actualParamsByImage = task.actualParamsByImage ? { ...task.actualParamsByImage } : undefined
  const revisedPromptByImage = task.revisedPromptByImage ? { ...task.revisedPromptByImage } : undefined
  if (!outputImages.includes(imageId)) {
    if (actualParamsByImage) delete actualParamsByImage[imageId]
    if (revisedPromptByImage) delete revisedPromptByImage[imageId]
  }
  // 失败槽位没有生成图片，不占历史图号
  const agentOutput = task.agentConversationId || useStore.getState().agentConversations.some((conversation) =>
    conversation.rounds.some((round) => round.outputTaskIds.includes(taskId)))
  const historySlots = agentOutput && index >= 0 ? getAgentTaskImageSlots(task) : []
  let liveIndex = 0
  const removedIndex = historySlots.findIndex((id) => id !== null && liveIndex++ === index)
  const updated: TaskRecord = {
    ...task,
    ...(onlyFailures ? { status: 'error', error: [...new Set(slots.map((slot) => slot.error))].join('\n') } : {}),
    ...(removedIndex >= 0 ? { removedOutputImageIndices: historySlots.flatMap((id, i) => id === null || i === removedIndex ? [i] : []) } : {}),
    outputImages,
    transparentOriginalImages: task.transparentOriginalImages?.filter((_, idx) => idx !== index),
    actualParamsByImage,
    revisedPromptByImage,
    rawImageUrls,
    downloadedImageUrls: task.downloadedImageUrls?.filter((_, idx) => idx !== index),
    remoteOutputs: task.remoteOutputs && slots.flatMap((slot, requestIndex) => slot.remoteOutput ? [{ ...slot.remoteOutput, requestIndex }] : []),
    outputErrors: task.outputErrors ? slots.flatMap((slot, requestIndex) => slot.error ? [{ requestIndex, error: slot.error }] : []) : undefined,
  }
  useStore.setState((state) => ({ tasks: state.tasks.map((item) => item.id === taskId ? updated : item) }))
  try {
    await putTask(updated)
  } catch (err) {
    console.error('保存结果删除失败', err)
    useStore.setState((state) => ({ tasks: state.tasks.map((item) => item === updated ? task : item) }))
    useStore.getState().showToast(t('taskDeletion.couldNotDeleteTryAgain'), 'error')
    return false
  }
  try {
    await deleteUnreferencedImageIds([imageId, task.transparentOriginalImages?.[index] ?? ''])
  } catch (err) {
    console.warn('清理已删除的结果图片失败', err)
  }
  useStore.getState().showToast(t('taskDeletion.resultDeleted'), 'success')
  return true
}

async function removeTasks(taskIds: string[], updateState?: TaskDeletionStateUpdater) {
  const toDelete = new Set(taskIds)
  let deletedTasks: TaskRecord[] = []
  useStore.setState((state) => {
    deletedTasks = state.tasks.filter((task) => toDelete.has(task.id))
    const streamPreviews = { ...state.streamPreviews }
    const streamPreviewSlots = { ...state.streamPreviewSlots }
    for (const taskId of toDelete) {
      delete streamPreviews[taskId]
      delete streamPreviewSlots[taskId]
    }
    return {
      tasks: state.tasks.filter((task) => !toDelete.has(task.id)),
      selectedTaskIds: state.selectedTaskIds.filter((id) => !toDelete.has(id)),
      streamPreviews,
      streamPreviewSlots,
    }
  })
  if (deletedTasks.length === 0 && !updateState) return 0

  const deletedImageIds = new Set<string>()
  for (const task of deletedTasks) {
    addTaskReferencedImageIds(deletedImageIds, task)
    markAgentTaskDeletedWhileRunning(task)
    clearTaskExecution(task.id)
  }

  const cleanup = scrubAgentOutputPayloadsForDeletedTasks(deletedTasks)
  const updatedTasks = new Map(cleanup.updatedTasks.map((task) => [task.id, task]))
  const updatedConversations = new Map(cleanup.updatedConversations.map((conversation) => [conversation.id, conversation]))
  if (updateState) {
    useStore.setState((state) => {
      const patch = updateState(state, toDelete)
      if (!patch) return state
      patch.tasks?.forEach((task, index) => {
        if (task !== state.tasks[index]) updatedTasks.set(task.id, task)
      })
      if (patch.agentConversations) {
        const previousById = new Map(state.agentConversations.map((conversation) => [conversation.id, conversation]))
        for (const conversation of patch.agentConversations) {
          if (conversation !== previousById.get(conversation.id)) updatedConversations.set(conversation.id, conversation)
        }
      }
      return patch
    })
  }
  await persistTaskDeletionCleanup(deletedTasks.map((task) => task.id), {
    updatedTasks: [...updatedTasks.values()],
    updatedConversations: [...updatedConversations.values()],
  })
  if (deletedTasks.length) void recordSyncDeletion('tasks', deletedTasks.map((task) => task.id))
  await deleteUnreferencedImageIds(deletedImageIds)
  return deletedTasks.length
}

export async function removeMultipleTasks(taskIds: string[]) {
  if (!taskIds.length) return

  const deletedCount = await removeTasks(taskIds)
  if (deletedCount === 0) return
  useStore.getState().showToast(t('taskDeletion.deletedTaskS', { count: deletedCount }), 'success')
}

export async function clearFailedTasks(taskIds?: string[]) {
  const targetTaskIds = taskIds ? new Set(taskIds) : null
  const failedTasks = useStore.getState().tasks
    .filter((task) => taskMatchesFilterStatus(task, 'error') && (!targetTaskIds || targetTaskIds.has(task.id)))
  const failedTaskIds = failedTasks
    .filter((task) => task.status === 'error' || getGeneratedImageCount(task) === 0)
    .map((task) => task.id)
  const partialFailedTaskIds = new Set(
    failedTasks
      .filter((task) => task.status !== 'error' && getGeneratedImageCount(task) > 0 && taskHasOutputErrors(task))
      .map((task) => task.id),
  )

  if (failedTaskIds.length) await removeMultipleTasks(failedTaskIds)
  if (partialFailedTaskIds.size) {
    const { tasks, setTasks, selectedTaskIds, setSelectedTaskIds, showToast } = useStore.getState()
    const updated = tasks.map((task) => {
      if (!partialFailedTaskIds.has(task.id)) return task
      const remaining = getTaskOutputSlots(task).filter((slot) => !slot.error)
      return { ...task, outputErrors: undefined, remoteOutputs: task.remoteOutputs && remaining.flatMap((slot, requestIndex) => slot.remoteOutput ? [{ ...slot.remoteOutput, requestIndex }] : []) }
    })
    setTasks(updated)
    const nextSelectedTaskIds = selectedTaskIds.filter((id) => !partialFailedTaskIds.has(id))
    if (nextSelectedTaskIds.length !== selectedTaskIds.length) setSelectedTaskIds(nextSelectedTaskIds)
    await Promise.all(updated.filter((task) => partialFailedTaskIds.has(task.id)).map((task) => putTask(task)))
    showToast(t('taskDeletion.clearedFailuresFromTaskS', { count: partialFailedTaskIds.size }), 'success')
  }
}

export async function removeTask(task: TaskRecord) {
  const deletedCount = await removeTasks([task.id])
  if (deletedCount === 0) return
  useStore.getState().showToast(t('taskDeletion.taskDeleted'), 'success')
}

export async function deleteAgentConversation(id: string, deleteRelatedTasks = false) {
  const state = useStore.getState()
  const conversation = state.agentConversations.find((item) => item.id === id)
  if (!conversation) return
  const taskIds = new Set(getAgentConversationTaskIds(conversation, state.tasks, state.agentConversations))
  agentRuntime.preparingAgentConversations.delete(conversation.id)
  agentRuntime.queuedAgentRecoveries.delete(conversation.id)
  for (const round of conversation.rounds) {
    agentRuntime.agentRoundControllers.get(getAgentRoundControllerKey(conversation.id, round.id))?.abort()
  }
  stopAgentImageTasks(state.tasks.filter((task) => taskIds.has(task.id)))
  useStore.setState((latest) => {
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
  if (deleteRelatedTasks) await removeMultipleTasks([...taskIds])
  void recordSyncDeletion('agentConversations', [id])
}
