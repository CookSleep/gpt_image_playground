import type { AgentMessage, AgentRound, ApiProfile, AppSettings, ResponsesOutputItem, TaskParams, TaskRecord } from '../types'
import { useStore, genId, getAgentProfileValidationError, translateAgentProfileValidationError, createAgentConversationTitle } from '../store/state'
import { putTask } from '../store/persistence'
import {
  getTaskApiProfile, updateTaskInStore, deleteUnreferencedImageIds, storeAgentImageResult, persistTaskStreamPartialImage,
  getRawErrorPayload, getApiRequestNetworkErrorHint, isConversationHiddenByPrivacyMode, showTaskCompletionNotification,
} from '../store/helpers'
import { getTaskQueueCallbacks, pauseTaskForRecovery, taskRequestControllers } from './asyncRecovery'
import { createSettingsForApiProfile, getAgentImageApiProfile, getAgentTextApiProfile, normalizeAgentMaxToolRounds, normalizeSettings } from '../store/settingsSchema'
import { getImageSearchPreferences, prepareAgentImageRequest, usesNativeGeminiTextApi, type prepareImageRequest } from '../domain/image'
import { getProfileById, splitModelList } from '../providers/profileConfig'
import { callImageApi } from '../providers/registry'
import { IMAGE_FETCH_CORS_HINT } from '../providers/imagePipeline'
import { callAgentResponsesApi, callBatchImageSingle, getHybridAgentImage, parseBatchImageCallArguments, parseSingleImageCallArguments, type AgentApiResult, type AgentApiResultImage } from '../lib/agentApi'
import { callGeminiAgentApi } from '../lib/geminiAgentApi'
import { createAgentRound, getActiveAgentRounds, getAgentAssistantMessage, getAgentInputHistory, selectAgentBranch, uniqueIds } from '../lib/agentConversationState'
import { extractAgentReferenceIds, setAgentRoundOutputTaskIds } from '../lib/agentImageReferences'
import { buildAgentApiInput, buildAgentContinuationInput } from '../lib/agentInputBuilder'
import { canonicalizeBatchFunctionCallArguments, countResponseToolCalls, createReadyAgentRecoveredToolState, getAgentRecoveredFailureError, getAgentRecoveredToolCallCount, mergeResponseOutputItems, scrubResponseOutputForDeletedAgentTasks } from '../lib/agentResponseState'
import { validateMaskMatchesImage } from '../lib/canvasImage'
import { storeImage } from '../lib/db'
import { t } from '../lib/i18n'
import { cacheImage, ensureImageCached } from '../lib/imageCache'
import { agentDraftKey, clearInputDraftState, isAgentEditComposerCurrent, syncActiveInputDraft } from '../lib/inputDraftState'
import { persistTaskInputImages } from '../lib/inputImages'
import { orderInputImagesForMask } from '../lib/mask'
import { replaceImageMentionsForApi, stripImageMentionMarkers } from '../lib/promptImageMentions'
import { AGENT_STOPPED_MESSAGE, createRunningTask, createTaskDonePatch, createTaskErrorPatch, getGeneratedImageCount, getTaskRecoveryKind } from '../lib/taskState'
import {
  agentRuntime, persistTaskDeletionCleanup, scrubAgentOutputPayloadsForDeletedTasks, appendAgentAssistantMessageContent, setAgentAssistantMessageContent, appendAgentRecoveredToolOutputs,
  createAgentAbortError, createAgentRecoveryPauseError, generateAgentConversationTitle, getActiveAgentConversation,
  getAgentRoundControllerKey, getDeletedActiveAgentTasks, hasActiveAgentRoundController, isAgentRecoveryPauseError,
  isConversationPreparing, markAgentRoundStopped, markAgentRoundTasksFailed,
  resolveAgentReferenceImages, updateAgentConversation,
} from './agentHelpers'

type PreparedImageRequest = ReturnType<typeof prepareImageRequest>
type ResumeState = { responseOutput: ResponsesOutputItem[]; recoveredTaskIds: string[]; toolCallsUsed: number }
interface RoundRequest {
  conversationId: string
  roundId: string
  params: TaskParams
  requestSettings: AppSettings
  activeProfile: ApiProfile
  imageProfile: ApiProfile
  roundRequest: PreparedImageRequest
  controller: AbortController
  startedAt: number
}
type RoundContext = NonNullable<Awaited<ReturnType<typeof prepareAgentRound>>>
type TaskManager = ReturnType<typeof createAgentRoundTaskManager>
type ImageItem = { id: string; prompt: string }
type PreparedToolCall = Awaited<ReturnType<typeof prepareImageToolCall>>

export function stopAgentResponse(conversationId = useStore.getState().activeAgentConversationId) {
  if (!conversationId) return
  const conversation = useStore.getState().agentConversations.find((item) => item.id === conversationId)
  if (!conversation) return
  const activeRunningRound = [...getActiveAgentRounds(conversation)].reverse().find((round) => round.status === 'running')
  const runningRound = activeRunningRound ?? conversation.rounds.find((round) => round.status === 'running')
  if (!runningRound) return

  const controller = agentRuntime.agentRoundControllers.get(getAgentRoundControllerKey(conversationId, runningRound.id))
  if (controller) {
    controller.abort()
    if (markAgentRoundStopped(conversationId, runningRound.id)) {
      useStore.getState().showToast(t('agentOrchestrator.generationStopped'), 'info')
    }
    return
  }

  markAgentRoundStopped(conversationId, runningRound.id)
  useStore.getState().showToast(t('agentOrchestrator.generationStopped'), 'info')
}

export async function continueRecoveredAgentRound(taskId: string) {
  const state = useStore.getState()
  const task = state.tasks.find((item) => item.id === taskId)
  if (!task?.agentConversationId || !task.agentRoundId) return

  const key = getAgentRoundControllerKey(task.agentConversationId, task.agentRoundId)
  if (agentRuntime.agentRoundControllers.has(key) || agentRuntime.agentRecoveryContinuations.has(key)) return

  agentRuntime.agentRecoveryContinuations.add(key)
  try {
    const latestState = useStore.getState()
    const conversation = latestState.agentConversations.find((item) => item.id === task.agentConversationId)
    const round = conversation?.rounds.find((item) => item.id === task.agentRoundId)
    if (!conversation || !round || round.status === 'done' || round.error === AGENT_STOPPED_MESSAGE) return

    const failRound = (error: string) => {
      updateAgentConversation(conversation.id, (current) => ({
        ...current,
        updatedAt: Date.now(),
        rounds: current.rounds.map((currentRound) =>
          currentRound.id === round.id
            ? { ...currentRound, status: 'error', error, finishedAt: Date.now() }
            : currentRound,
        ),
      }))
      if (!isConversationHiddenByPrivacyMode(conversation.id)) showTaskCompletionNotification(t('agentOrchestrator.agentReplyFailed'), t('common.openTheAppForDetails'), 'task-failure')
    }

    const roundTasks = latestState.tasks.filter((item) => item.agentRoundId === round.id && item.agentConversationId === conversation.id)
    const recovered = createReadyAgentRecoveredToolState(round, roundTasks)
    if (!recovered) {
      if (round.status === 'running' && !roundTasks.some(getTaskRecoveryKind)) {
        failRound('无法恢复此轮的工具调用记录')
      }
      return
    }
    if (conversation.rounds.some((item) => hasActiveAgentRoundController(conversation.id, item.id))) {
      const queued = agentRuntime.queuedAgentRecoveries.get(conversation.id) ?? new Set()
      queued.add(taskId)
      agentRuntime.queuedAgentRecoveries.set(conversation.id, queued)
      return
    }

    appendAgentRecoveredToolOutputs(conversation.id, round.id, recovered.additions)
    const updatedState = useStore.getState()
    const updatedConversation = updatedState.agentConversations.find((item) => item.id === conversation.id)
    const updatedRound = updatedConversation?.rounds.find((item) => item.id === round.id)
    if (!updatedConversation || !updatedRound) return

    if (!recovered.allSuccessful) {
      failRound(getAgentRecoveredFailureError(updatedRound, updatedState.tasks))
      return
    }

    const settings = normalizeSettings(updatedState.settings)
    const activeProfile = round.textProfile ? getProfileById(settings, round.textProfile.id, round.textProfile.model) : getAgentTextApiProfile(settings)
    const imageProfile = getTaskApiProfile(settings, task)
    if (!activeProfile || round.textProfile && activeProfile.model !== round.textProfile.model) {
      failRound('无法继续恢复任务：此轮使用的文本配置或模型已不存在。')
      return
    }
    const recordedModels = splitModelList(task.apiModel ?? '')
    if (!imageProfile || imageProfile.provider !== task.apiProvider || (task.apiMode && imageProfile.apiMode !== task.apiMode)
      || (recordedModels.length && !recordedModels.includes(imageProfile.model))) {
      failRound('无法继续恢复任务：此轮使用的图像配置或模型已不存在。')
      return
    }
    // 异步图像任务由混合 Agent 创建，继续同一回合时沿用原工具和模型，从当前配置读取凭据。
    const normalizedSettings: AppSettings = { ...settings, agentApiConfigMode: 'hybrid', agentTextProfileId: activeProfile.id, agentImageProfileId: imageProfile.id }
    const agentValidationError = getAgentProfileValidationError(normalizedSettings, activeProfile, imageProfile)
    if (agentValidationError) {
      failRound(`无法继续恢复任务：${agentValidationError.message}`)
      return
    }
    const resumeParams = round.requestedParams ?? {
      ...(roundTasks.find((item) => item.params)?.params ?? updatedState.params),
      ...(round.searchPreferences ?? getImageSearchPreferences(updatedState.params)),
    }
    const toolCallsUsed = getAgentRecoveredToolCallCount(updatedRound.responseOutput ?? [], roundTasks)

    updateAgentConversation(conversation.id, (current) => ({
      ...current,
      updatedAt: Date.now(),
      rounds: current.rounds.map((currentRound) =>
        currentRound.id === round.id
          ? { ...currentRound, status: 'running', error: null, finishedAt: null }
          : currentRound,
      ),
    }))

    void executeAgentRound(
      conversation.id,
      round.id,
      resumeParams,
      createSettingsForApiProfile(normalizedSettings, activeProfile),
      activeProfile,
      imageProfile,
      prepareAgentImageRequest(normalizedSettings, imageProfile, resumeParams, round.inputImageIds.length, Boolean(round.maskImageId)),
      {
        responseOutput: updatedRound.responseOutput ?? [],
        recoveredTaskIds: recovered.recoveredTaskIds,
        toolCallsUsed,
      },
    )
  } finally {
    agentRuntime.agentRecoveryContinuations.delete(key)
  }
}

let pendingAgentEdit: { initial: ReturnType<typeof useStore.getState> } | null = null

export async function editAgentRoundMessage(conversationId: string, round: AgentRound, content: string) {
  const initial = useStore.getState()
  if (initial.appMode !== 'agent' || initial.activeAgentConversationId !== conversationId) return
  const request = { initial }
  pendingAgentEdit = request
  const key = agentDraftKey(conversationId, 'edit', round.id)
  try {
    if (initial.agentInputDrafts[key]) {
      initial.setAgentEditingRoundId(round.id)
      return
    }
    const images = await Promise.all(round.inputImageIds.map(async (id, index) => {
      const dataUrl = await ensureImageCached(id)
      if (!dataUrl) throw new Error(`第 ${index + 1} 张参考图已不存在，无法编辑此消息`)
      return { id, dataUrl }
    }))
    const target = round.maskTargetImageId ?? round.inputImageIds[0]
    const mask = round.maskImageId ? await ensureImageCached(round.maskImageId) : null
    if (round.maskImageId && (!mask || !target || !round.inputImageIds.includes(target))) throw new Error('遮罩或底图已不存在，无法编辑此消息')
    const latest = useStore.getState()
    if (pendingAgentEdit !== request || !isAgentEditComposerCurrent(initial, latest)) return
    const current = latest.agentConversations.find((item) => item.id === conversationId)
    if (!current?.rounds.some((item) => item.id === round.id)) return
    const userMessage = current.messages.find((item) => item.id === round.userMessageId && item.roundId === round.id)
    latest.setAgentEditingRoundId(round.id)
    useStore.setState(syncActiveInputDraft(useStore.getState(), {
      prompt: userMessage?.content ?? content, inputImages: images,
      maskDraft: mask && target ? { targetImageId: target, maskDataUrl: mask, updatedAt: Date.now() } : null,
    }))
  } catch (err) {
    console.warn('读取待编辑消息的附件失败', err)
    const latest = useStore.getState()
    if (pendingAgentEdit === request && isAgentEditComposerCurrent(initial, latest)) {
      latest.showToast(err instanceof Error ? err.message : t('agentOrchestrator.couldNotLoadImagesForThisMessage'), 'error')
    }
  } finally {
    if (pendingAgentEdit === request) pendingAgentEdit = null
  }
}

function getAgentRequestProfiles(state: ReturnType<typeof useStore.getState>) {
  if (state.batchProgress) {
    state.showToast(t('agentOrchestrator.waitForTheGalleryBatchToFinish'), 'error')
    return
  }
  const normalizedSettings = normalizeSettings(state.settings)
  const error = getAgentProfileValidationError(normalizedSettings)
  if (error) {
    state.showToast(t('agentOrchestrator.completeTheAgentApiConfigurationFirst', { message: translateAgentProfileValidationError(error) }), 'error')
    state.setShowSettings(true, normalizedSettings.agentApiConfigMode === 'off' ? 'api' : 'agent')
    return
  }
  return {
    normalizedSettings,
    activeProfile: getAgentTextApiProfile(normalizedSettings)!,
    imageProfile: getAgentImageApiProfile(normalizedSettings)!,
  }
}

export async function submitAgentMessage() {
  const state = useStore.getState()
  const { prompt, inputImages, maskDraft, params, showToast } = state
  if (pendingAgentEdit && isAgentEditComposerCurrent(pendingAgentEdit.initial, state)) {
    showToast(t('agentOrchestrator.loadingImagesForThisMessage'), 'info')
    return
  }
  const profiles = getAgentRequestProfiles(state)
  if (!profiles) return
  const { normalizedSettings, activeProfile, imageProfile } = profiles
  const imageRequest = prepareAgentImageRequest(normalizedSettings, imageProfile, params, inputImages.length, Boolean(maskDraft))
  if (imageRequest.error) {
    showToast(imageRequest.error, 'error')
    return
  }

  const trimmedPrompt = prompt.trim()
  if (!trimmedPrompt) {
    showToast(t('agentOrchestrator.enterAMessage'), 'error')
    return
  }

  const conversation = getActiveAgentConversation()
  if (isConversationPreparing(conversation.id) || conversation.rounds.some((round) => round.status === 'running')) {
    showToast(t('agentOrchestrator.waitForGenerationToFinishOrStop'), 'info')
    return
  }

  let orderedInputImages = inputImages
  let maskImageId: string | null = null
  let maskTargetImageId: string | null = null

  const editingRound = state.agentEditingRoundId ? conversation.rounds.find((item) => item.id === state.agentEditingRoundId) : null
  if (state.agentEditingRoundId && !editingRound) return
  const parentPath = getAgentInputHistory(conversation, state.agentEditingRoundId)
  const preparingPath = new Set(parentPath.map((item) => item.id))
  if (editingRound) preparingPath.add(editingRound.id)
  agentRuntime.preparingAgentConversations.set(conversation.id, preparingPath)
  try {
    if (maskDraft) {
      orderedInputImages = orderInputImagesForMask(inputImages, maskDraft.targetImageId)
      await validateMaskMatchesImage(maskDraft.maskDataUrl, orderedInputImages[0].dataUrl)
      maskImageId = await storeImage(maskDraft.maskDataUrl, 'mask')
      cacheImage(maskImageId, maskDraft.maskDataUrl)
      maskTargetImageId = maskDraft.targetImageId
    }
    // Agent 通过 Responses 发送图片，标注直接合成进图片
    orderedInputImages = await persistTaskInputImages(orderedInputImages, false)
    if (maskTargetImageId) maskTargetImageId = orderedInputImages[0].id
    if (agentRuntime.preparingAgentConversations.get(conversation.id) !== preparingPath) {
      await deleteUnreferencedImageIds([...orderedInputImages.map((image) => image.id), ...(maskImageId ? [maskImageId] : [])])
      return
    }
  } catch (err) {
    if (agentRuntime.preparingAgentConversations.get(conversation.id) !== preparingPath) return
    showToast(err instanceof Error ? err.message : String(err), 'error')
    return
  } finally {
    if (agentRuntime.preparingAgentConversations.get(conversation.id) === preparingPath) agentRuntime.preparingAgentConversations.delete(conversation.id)
  }
  const inputImageIds = uniqueIds(orderedInputImages.map((image) => image.id))

  const requestSettings = createSettingsForApiProfile(normalizedSettings, activeProfile)
  const parentRoundId = parentPath[parentPath.length - 1]?.id ?? null
  const activeLeafId = conversation.activeRoundId ?? null
  const { round, userMessage } = createAgentRound({
    id: genId(),
    index: parentPath.length + 1,
    parentRoundId,
    userMessageId: genId(),
    prompt: trimmedPrompt,
    inputImageIds,
    maskTargetImageId,
    maskImageId,
  }, normalizedSettings.agentApiConfigMode, activeProfile, params)

  const latest = useStore.getState()
  const current = latest.agentConversations.find((item) => item.id === conversation.id)
  if (!current || (parentRoundId && !current.rounds.some((item) => item.id === parentRoundId)) ||
    (editingRound && !current.rounds.some((item) => item.id === editingRound.id))) return

  const sameBranch = current.activeRoundId === conversation.activeRoundId
  const privacy = !state.privacyMode && latest.privacyMode
  const composer = privacy ? privacy.inputSnapshot : latest
  const ownsDrafts = !state.privacyMode || (latest.privacyMode && latest.privacyModeEpoch === state.privacyModeEpoch)
  const visible = ownsDrafts && composer.appMode === 'agent' && composer.activeAgentConversationId === conversation.id
  const sameComposer = visible && sameBranch && composer.agentEditingRoundId === state.agentEditingRoundId
  const key = editingRound ? agentDraftKey(conversation.id, 'edit', editingRound.id)
    : sameBranch ? conversation.id : agentDraftKey(conversation.id, 'branch', activeLeafId)
  const draft = sameComposer ? composer : composer.agentInputDrafts[key]
  const unchanged = draft && draft.prompt === prompt && draft.maskDraft?.maskDataUrl === maskDraft?.maskDataUrl &&
    draft.maskDraft?.targetImageId === maskDraft?.targetImageId &&
    draft.inputImages.length === inputImages.length && draft.inputImages.every((img, index) =>
      img.id === inputImages[index].id && img.markupImageId === inputImages[index].markupImageId)
  const drafts = { ...composer.agentInputDrafts }
  if (unchanged) delete drafts[key]
  const select = sameBranch && (!editingRound || !visible || (sameComposer && unchanged))
  if (select && editingRound && drafts[conversation.id]) {
    drafts[agentDraftKey(conversation.id, 'branch', activeLeafId)] = drafts[conversation.id]
    delete drafts[conversation.id]
  }
  const fallbackTitle = current.rounds.length === 0 ? createAgentConversationTitle(stripImageMentionMarkers(trimmedPrompt), current.title) : null
  const draftPatch = {
    agentInputDrafts: drafts,
    ...(sameComposer && unchanged ? { ...clearInputDraftState(), agentEditingRoundId: null } : {}),
  }
  useStore.setState({
    ...(ownsDrafts && (privacy ? { privacyMode: { ...privacy, inputSnapshot: { ...privacy.inputSnapshot, ...draftPatch } } } : draftPatch)),
    agentConversations: latest.agentConversations.map((item) => item === current ? {
      ...current,
      title: fallbackTitle ?? current.title,
      ...(select ? selectAgentBranch(current, round.id) : {}),
      updatedAt: round.createdAt,
      rounds: [...current.rounds, round],
      messages: [...current.messages, userMessage],
    } : item),
  })

  if (fallbackTitle) {
    void generateAgentConversationTitle(conversation.id, stripImageMentionMarkers(trimmedPrompt), inputImageIds, requestSettings, activeProfile, fallbackTitle)
  }

  void executeAgentRound(conversation.id, round.id, params, requestSettings, activeProfile, imageProfile, imageRequest)
}

export async function retryAgentMessage(conversationId: string, roundId: string, role: AgentMessage['role']) {
  const state = useStore.getState()
  const { params, showToast } = state
  const profiles = getAgentRequestProfiles(state)
  if (!profiles) return
  const { normalizedSettings, activeProfile, imageProfile } = profiles

  const conversation = state.agentConversations.find((item) => item.id === conversationId)
  const sourceRound = conversation?.rounds.find((item) => item.id === roundId) ?? null
  const sourceUserMessage = sourceRound
    ? conversation?.messages.find((message) => message.id === sourceRound.userMessageId) ?? null
    : null
  if (!conversation || !sourceRound || !sourceUserMessage) {
    showToast(t('agentOrchestrator.couldNotFindTheAgentMessageTo'), 'error')
    return
  }

  if (isConversationPreparing(conversation.id) || conversation.rounds.some((round) => round.status === 'running')) {
    showToast(t('agentOrchestrator.waitForGenerationToFinishOrStop'), 'info')
    return
  }

  const inputImageIds = uniqueIds(sourceRound.inputImageIds)
  const imageRequest = prepareAgentImageRequest(normalizedSettings, imageProfile, params, inputImageIds.length, Boolean(sourceRound.maskImageId ?? sourceUserMessage.maskImageId))
  if (imageRequest.error) {
    showToast(imageRequest.error, 'error')
    return
  }

  const requestSettings = createSettingsForApiProfile(normalizedSettings, activeProfile)
  const { round, userMessage } = createAgentRound({
    id: genId(),
    index: sourceRound.index,
    parentRoundId: sourceRound.parentRoundId ?? null,
    userMessageId: genId(),
    userBranchId: role === 'assistant' ? sourceRound.userBranchId ?? sourceRound.userMessageId : undefined,
    prompt: sourceRound.prompt || sourceUserMessage.content.trim(),
    inputImageIds,
    maskTargetImageId: sourceRound.maskTargetImageId ?? sourceUserMessage.maskTargetImageId ?? null,
    maskImageId: sourceRound.maskImageId ?? sourceUserMessage.maskImageId ?? null,
  }, normalizedSettings.agentApiConfigMode, activeProfile, params, sourceUserMessage.content)

  updateAgentConversation(conversationId, (current) => ({
    ...current,
    updatedAt: round.createdAt,
    rounds: [...current.rounds, round],
    messages: [...current.messages, userMessage],
  }))
  state.setActiveAgentRoundId(conversationId, round.id)
  void executeAgentRound(conversationId, round.id, params, requestSettings, activeProfile, imageProfile, imageRequest)
}

function getLatestRound(req: RoundRequest) {
  return useStore.getState().agentConversations.find((item) => item.id === req.conversationId)
    ?.rounds.find((item) => item.id === req.roundId)
}

async function prepareAgentRound(req: RoundRequest, resume?: ResumeState) {
  const { conversationId, roundId, requestSettings, activeProfile, imageProfile, controller } = req
  const latestState = useStore.getState()
  const conversation = latestState.agentConversations.find((item) => item.id === conversationId)
  if (!conversation) return
  const round = conversation.rounds.find((item) => item.id === roundId)
  const userMessage = round ? conversation.messages.find((message) => message.id === round.userMessageId) : null
  if (!round || !userMessage) return
  const maskDataUrl = round.maskImageId ? await ensureImageCached(round.maskImageId) : undefined
  if (round.maskImageId && !maskDataUrl) throw new Error('遮罩图片已不存在')

  const maskTarget = maskDataUrl ? round.maskTargetImageId ?? round.inputImageIds[0] : undefined
  if (maskDataUrl && (!maskTarget || !round.inputImageIds.includes(maskTarget))) throw new Error('遮罩底图已不存在')
  const apiInput = await buildAgentApiInput({
    conversation,
    currentRound: round,
    maskTargetImageId: requestSettings.agentApiConfigMode === 'hybrid' ? undefined : maskTarget,
    tasks: latestState.tasks,
    loadImage: ensureImageCached,
  })
  if (controller.signal.aborted) throw createAgentAbortError()
  const existingAssistantMessage = getAgentAssistantMessage(conversation, round)
  const assistantMessageId = existingAssistantMessage?.id ?? genId()
  const resumedAssistantContent = resume ? existingAssistantMessage?.content.trim() ?? '' : ''
  const shouldStreamAssistantMessage = activeProfile.streamImages === true
  const imageRequestSettings = createSettingsForApiProfile(requestSettings, imageProfile)
  const taskInputIds = maskTarget ? uniqueIds([maskTarget, ...round.inputImageIds]) : round.inputImageIds
  if (shouldStreamAssistantMessage) {
    updateAgentConversation(conversationId, (current) => ({
      ...current,
      updatedAt: Date.now(),
      rounds: current.rounds.map((item) =>
        item.id === roundId ? { ...item, assistantMessageId } : item,
      ),
      messages: current.messages.some((message) => message.id === assistantMessageId)
        ? current.messages.map((message) => message.id === assistantMessageId
          ? resume
            ? { ...message, outputTaskIds: [...new Set([...(message.outputTaskIds ?? []), ...round.outputTaskIds])] }
            : { ...message, content: '', outputTaskIds: [] }
          : message)
        : [
            ...current.messages,
            {
              id: assistantMessageId,
              role: 'assistant',
              content: '',
              roundId,
              createdAt: Date.now(),
            },
          ],
    }))
  }
  const maxToolCalls = normalizeAgentMaxToolRounds(requestSettings.agentMaxToolRounds)
  const accumulatedOutputItems: ResponsesOutputItem[] = resume?.responseOutput ?? []
  const textSegments: string[] = resumedAssistantContent ? [resumedAssistantContent] : []
  const toolCallsUsed = resume?.toolCallsUsed ?? 0
  let apiInputForTurn = apiInput
  if (resume) {
    const resumeState = useStore.getState()
    apiInputForTurn = await buildAgentContinuationInput({
      baseInput: apiInput,
      currentRound: round,
      tasks: resumeState.tasks,
      currentRoundOutput: accumulatedOutputItems,
      batchTaskIds: resume.recoveredTaskIds,
      toolCallsUsed,
      maxToolCalls,
      loadImage: ensureImageCached,
    })
  }
  return {
    ...req, round, userMessage, maskTarget, maskDataUrl, apiInput, taskInputIds, assistantMessageId,
    shouldStreamAssistantMessage, imageRequestSettings, maxToolCalls, textSegments,
    accumulatedText: resumedAssistantContent, accumulatedOutputItems, apiInputForTurn, toolCallsUsed,
    lastResponseId: round.responseId, reachedToolLimit: Boolean(resume && toolCallsUsed >= maxToolCalls),
    pendingToolTextSeparator: false,
  }
}

function createAgentRoundTaskManager(ctx: RoundContext, resume?: ResumeState) {
  const { conversationId, roundId, controller, round, assistantMessageId, taskInputIds, roundRequest, maskTarget, imageProfile, requestSettings } = ctx
  const streamingTaskIds = resume ? [...round.outputTaskIds] : []
  const tasksByCall = new Map<string, TaskRecord>()

  const getDeletedAgentTasks = () => {
    const deleted = getDeletedActiveAgentTasks(conversationId, roundId, controller)
    const knownIds = new Set([...deleted, ...useStore.getState().tasks].map((task) => task.id))
    for (const task of tasksByCall.values()) {
      if (!knownIds.has(task.id)) deleted.push(task)
    }
    return deleted
  }

  const attachTaskToAgentRound = (taskId: string) => {
    if (streamingTaskIds.includes(taskId)) return
    streamingTaskIds.push(taskId)
    updateAgentConversation(conversationId, (current) => ({
      ...current,
      updatedAt: Date.now(),
      rounds: current.rounds.map((item) =>
        item.id === roundId
          ? { ...item, outputTaskIds: item.outputTaskIds.includes(taskId) ? item.outputTaskIds : [...item.outputTaskIds, taskId] }
          : item,
      ),
      messages: current.messages.map((message) =>
        message.id === assistantMessageId
          ? { ...message, outputTaskIds: [...new Set([...(message.outputTaskIds ?? []), taskId])] }
          : message,
      ),
    }))
  }

  const ensureStreamingAgentTask = async (
    toolCallId: string,
    taskPrompt = '',
    inputImageIds = taskInputIds,
    options: { createdAt?: number; agentBatchCallId?: string; agentBatchItemId?: string; maskTargetImageId?: string | null; maskImageId?: string | null; prepared?: PreparedImageRequest } = {},
  ) => {
    if (controller.signal.aborted || getLatestRound(ctx)?.status !== 'running') throw createAgentAbortError()
    const existingTaskId = tasksByCall.get(toolCallId)?.id
    if (existingTaskId) return existingTaskId

    const existingTask = useStore.getState().tasks.find((task) => task.agentConversationId === conversationId && task.agentRoundId === roundId && task.agentToolCallId === toolCallId)
    if (existingTask) {
      tasksByCall.set(toolCallId, existingTask)
      attachTaskToAgentRound(existingTask.id)
      return existingTask.id
    }

    const prepared = options.prepared ?? roundRequest
    const maskImageId = options.maskImageId !== undefined ? options.maskImageId : round.maskImageId ?? null
    const task = createRunningTask(imageProfile, prepared, {
      id: genId(),
      prompt: taskPrompt,
      inputImageIds,
      maskTargetImageId: options.maskTargetImageId !== undefined ? options.maskTargetImageId : maskTarget ?? null,
      maskImageId,
      createdAt: options.createdAt ?? Date.now(),
      sourceMode: 'agent',
      agentConversationId: conversationId,
      agentRoundId: roundId,
      agentMessageId: assistantMessageId,
      agentToolCallId: toolCallId,
      ...(options.agentBatchCallId ? { agentBatchCallId: options.agentBatchCallId } : {}),
      ...(options.agentBatchItemId ? { agentBatchItemId: options.agentBatchItemId } : {}),
    })

    tasksByCall.set(toolCallId, task)
    useStore.getState().setTasks([task, ...useStore.getState().tasks])
    attachTaskToAgentRound(task.id)
    await putTask(task)
    return task.id
  }

  const completeAgentImageTask = async (image: AgentApiResultImage, rawResponsePayload?: string) => {
    const toolCallId = image.toolCallId ?? genId()
    const taskId = await ensureStreamingAgentTask(toolCallId)
    const latestTask = useStore.getState().tasks.find((task) => task.id === taskId)
    if (latestTask?.status === 'done' && getGeneratedImageCount(latestTask) > 0) return { taskId, committed: true }

    const output = await storeAgentImageResult(image)
    const latestBeforeUpdate = useStore.getState().tasks.find((task) => task.id === taskId)
    if (controller.signal.aborted || getLatestRound(ctx)?.status !== 'running' || !latestBeforeUpdate) {
      await deleteUnreferencedImageIds(output.outputImages)
      return { taskId, committed: false }
    }
    updateTaskInStore(taskId, {
      ...output,
      prompt: requestSettings.agentApiConfigMode === 'hybrid' ? latestBeforeUpdate.prompt : image.revisedPrompt ?? latestBeforeUpdate.prompt,
      rawResponsePayload,
      ...createTaskDonePatch(latestBeforeUpdate, Date.now()),
      agentToolAction: image.action,
    })
    useStore.getState().setTaskStreamPreview(taskId)
    return { taskId, committed: true }
  }

  const failAgentImageTask = (toolCallId: string, error: string, rawResponsePayload?: string) => {
    const taskId = tasksByCall.get(toolCallId)?.id
    if (!taskId) return
    const latestTask = useStore.getState().tasks.find((task) => task.id === taskId)
    if (!latestTask || latestTask.status !== 'running') return

    useStore.getState().setTaskStreamPreview(taskId)
    updateTaskInStore(taskId, {
      ...createTaskErrorPatch(latestTask, error, Date.now()),
      rawResponsePayload,
    })
  }

  const pauseAgentImageTaskForRecovery = (toolCallId: string, err: unknown) => {
    const taskId = tasksByCall.get(toolCallId)?.id
    const task = useStore.getState().tasks.find((item) => item.id === taskId)
    return task ? pauseTaskForRecovery(task, err) : false
  }
  return {
    tasksByCall, streamingTaskIds, getDeletedAgentTasks, attachTaskToAgentRound,
    ensureStreamingAgentTask, completeAgentImageTask, failAgentImageTask, pauseAgentImageTaskForRecovery,
  }
}

function readReferences(ctx: RoundContext, refIds: string[], forRequest = true) {
  return resolveAgentReferenceImages(useStore.getState(), ctx.conversationId, ctx.round, ctx.maskTarget,
    refIds, ensureImageCached, forRequest)
}

async function prepareImageToolCall(ctx: RoundContext, tasks: TaskManager, item: ImageItem, callId: string, batch: boolean) {
  const references = await readReferences(ctx, extractAgentReferenceIds(item.prompt))
  const toolCallId = !batch && callId ? callId : genId()
  const prepared = prepareAgentImageRequest(ctx.imageRequestSettings, ctx.imageProfile, ctx.params,
    references.dataUrls.length, Boolean(ctx.maskDataUrl), references.sourceUrls)
  const taskId = await tasks.ensureStreamingAgentTask(toolCallId, item.prompt, references.imageIds, {
    createdAt: Date.now(), prepared,
    maskTargetImageId: ctx.maskDataUrl ? references.imageIds[0] : null,
    ...(batch ? { agentBatchItemId: item.id } : {}),
    ...(batch && callId ? { agentBatchCallId: callId } : {}),
  })
  return { item, taskId, toolCallId, references, prepared }
}

function showPartialImage(ctx: RoundContext, taskId: string, image: string, index?: number) {
  if (ctx.controller.signal.aborted) return
  useStore.getState().setTaskStreamPreview(taskId, image, index)
  if (index === 0 || index == null) void persistTaskStreamPartialImage(taskId, image)
}

async function requestHybridImage(ctx: RoundContext, call: PreparedToolCall) {
  const signal = ctx.controller.signal
  if (signal.aborted || !useStore.getState().tasks.some((task) => task.id === call.taskId)) throw createAgentAbortError()
  const request = new AbortController()
  const abort = () => request.abort(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  taskRequestControllers.set(call.taskId, request)
  try {
    const result = await callImageApi({
      settings: ctx.imageRequestSettings,
      signal: request.signal,
      prompt: replaceImageMentionsForApi(call.item.prompt, call.references.dataUrls.length),
      params: call.prepared.params,
      prepared: call.prepared,
      inputImageDataUrls: call.references.dataUrls,
      inputImageUrls: call.references.sourceUrls,
      maskDataUrl: ctx.maskDataUrl,
      agent: true,
      onPromptHintsPrepared: (promptHints) => updateTaskInStore(call.taskId, { promptHints }),
      onPartialImage: (partial) => showPartialImage(ctx, call.taskId, partial.image, partial.partialImageIndex ?? partial.requestIndex),
      ...getTaskQueueCallbacks(call.taskId, request),
    })
    if (signal.aborted) throw createAgentAbortError()
    const image = getHybridAgentImage(result)
    return {
      image,
      error: result.failedRequests?.[0]?.error ?? (image ? null : '接口未返回图片数据'),
      rawResponsePayload: JSON.stringify({
        imageCount: result.images.length + (result.remoteOutputs?.length ?? 0),
        actualParams: result.actualParams,
        actualParamsList: result.actualParamsList,
        revisedPrompts: result.revisedPrompts,
        rawImageUrls: result.rawImageUrls,
        failedRequests: result.failedRequests,
      }, null, 2),
    }
  } finally {
    signal.removeEventListener('abort', abort)
    if (taskRequestControllers.get(call.taskId) === request) taskRequestControllers.delete(call.taskId)
  }
}

async function executeHybridSingleImageCall(ctx: RoundContext, tasks: TaskManager, fc: ResponsesOutputItem) {
  const item = parseSingleImageCallArguments(fc.arguments ?? '')
  if (!item) return JSON.stringify({ error: 'Invalid or empty image arguments' })
  const call = await prepareImageToolCall(ctx, tasks, item, fc.call_id ?? '', false)
  try {
    const result = await requestHybridImage(ctx, call)
    if (ctx.controller.signal.aborted) throw createAgentAbortError()
    if (result.image) {
      const completed = await tasks.completeAgentImageTask({ ...result.image, toolCallId: call.toolCallId }, result.rawResponsePayload)
      if (!completed.committed) return null
      ctx.toolCallsUsed++
      return JSON.stringify({ id: item.id, status: 'done' })
    }
    tasks.failAgentImageTask(call.toolCallId, result.error!, result.rawResponsePayload)
    return JSON.stringify({ id: item.id, status: 'error', error: result.error })
  } catch (err) {
    if (ctx.controller.signal.aborted) throw createAgentAbortError()
    if (tasks.pauseAgentImageTaskForRecovery(call.toolCallId, err)) throw createAgentRecoveryPauseError()
    const error = err instanceof Error ? err.message : String(err)
    tasks.failAgentImageTask(call.toolCallId, error)
    return JSON.stringify({ id: item.id, status: 'error', error })
  }
}

async function executeBatchItem(ctx: RoundContext, tasks: TaskManager, call: PreparedToolCall) {
  const hybrid = ctx.requestSettings.agentApiConfigMode === 'hybrid' || usesNativeGeminiTextApi(ctx.activeProfile)
  const signal = ctx.controller.signal
  let committed = false
  const result = hybrid ? { batchItemId: call.item.id, ...await requestHybridImage(ctx, call) } : await callBatchImageSingle({
    settings: ctx.imageRequestSettings,
    profile: ctx.imageProfile,
    params: call.prepared.params,
    prepared: call.prepared,
    batchItemId: call.item.id,
    prompt: call.item.prompt,
    referenceImageDataUrls: call.references.dataUrls,
    referenceIds: call.references.referenceIds,
    maskDataUrl: ctx.maskDataUrl,
    allowPromptRewrite: ctx.requestSettings.allowPromptRewrite,
    signal,
    onPartialImage: ctx.shouldStreamAssistantMessage
      ? ({ image, partialImageIndex }) => showPartialImage(ctx, call.taskId, image, partialImageIndex)
      : undefined,
    onImageToolCompleted: ctx.shouldStreamAssistantMessage
      ? async (image) => {
          if (signal.aborted) return
          committed = (await tasks.completeAgentImageTask({ ...image, toolCallId: call.toolCallId })).committed
        }
      : undefined,
  })
  if (signal.aborted) throw createAgentAbortError()
  if (result.image && (hybrid || !ctx.shouldStreamAssistantMessage)) {
    committed = (await tasks.completeAgentImageTask({ ...result.image, toolCallId: call.toolCallId }, result.rawResponsePayload)).committed
  }
  const latest = useStore.getState().tasks.find((task) => task.id === call.taskId)
  return { ...result, committed: committed || Boolean(latest?.status === 'done' && getGeneratedImageCount(latest) > 0) }
}

async function executeBatchImageCall(ctx: RoundContext, tasks: TaskManager, fc: ResponsesOutputItem) {
  const items = parseBatchImageCallArguments(fc.arguments ?? '')
  if (!items?.length) return JSON.stringify({ error: 'Invalid or empty batch arguments' })

  // 按模型给出的顺序创建任务卡，再并发请求，以保持图像引用的编号稳定。
  const calls: PreparedToolCall[] = []
  for (const item of items) calls.push(await prepareImageToolCall(ctx, tasks, item, fc.call_id ?? '', true))
  const results = await Promise.allSettled(calls.map((call) => executeBatchItem(ctx, tasks, call)))
  if (ctx.controller.signal.aborted) throw createAgentAbortError()

  const images: Array<{ id: string; status: string; error?: string }> = []
  let paused = false
  for (const [index, call] of calls.entries()) {
    if (!useStore.getState().tasks.some((task) => task.id === call.taskId)) continue
    const settled = results[index]
    if (settled.status === 'rejected') {
      if (isAgentRecoveryPauseError(settled.reason) || tasks.pauseAgentImageTaskForRecovery(call.toolCallId, settled.reason)) {
        paused = true
        continue
      }
      const error = settled.reason instanceof Error ? settled.reason.message : String(settled.reason)
      tasks.failAgentImageTask(call.toolCallId, error)
      images.push({ id: call.item.id, status: 'error', error })
      continue
    }

    const result = settled.value
    if (result.image && !result.committed) continue
    if (!result.image) tasks.failAgentImageTask(call.toolCallId, result.error!, result.rawResponsePayload)
    images.push({ id: result.batchItemId, status: result.image ? 'done' : 'error', ...(result.error ? { error: result.error } : {}) })
  }
  if (paused) throw createAgentRecoveryPauseError()
  ctx.toolCallsUsed += images.filter((item) => item.status === 'done').length
  return JSON.stringify({ images })
}

const KNOWN_HYBRID_TOOLS = ['generate_image', 'generate_image_batch', 'continue_generation'] as const

async function executeHybridToolCalls(ctx: RoundContext, tasks: TaskManager, items: ResponsesOutputItem[]) {
  const calls = items.filter((item) => item.type === 'function_call')
  const outputs: ResponsesOutputItem[] = []
  for (const name of KNOWN_HYBRID_TOOLS) {
    for (const fc of calls.filter((item) => item.name === name)) {
      const output = name === 'generate_image' ? await executeHybridSingleImageCall(ctx, tasks, fc)
        : name === 'generate_image_batch' ? await executeBatchImageCall(ctx, tasks, fc)
        : JSON.stringify({ status: 'continued' })
      if (output != null) outputs.push({ type: 'function_call_output', call_id: fc.call_id, output })
    }
  }
  // 本步存在已知工具续写时，为同行未声明的函数调用补齐错误输出，避免续写请求出现调用与响应数量不匹配
  if (outputs.length > 0) {
    for (const fc of calls) {
      if (!fc.call_id || KNOWN_HYBRID_TOOLS.includes(fc.name as typeof KNOWN_HYBRID_TOOLS[number])) continue
      outputs.push({
        type: 'function_call_output',
        call_id: fc.call_id,
        output: JSON.stringify({ error: `Unsupported tool: ${fc.name || 'unknown'}` }),
      })
    }
  }
  return outputs
}

function saveRoundOutput(ctx: RoundContext, output: ResponsesOutputItem[]) {
  updateAgentConversation(ctx.conversationId, (current) => ({
    ...current,
    updatedAt: Date.now(),
    rounds: current.rounds.map((item) => item.id === ctx.roundId
      ? { ...item, responseId: ctx.lastResponseId, responseOutput: output } : item),
  }))
}

function scrubDeletedOutputs(ctx: RoundContext, tasks: TaskManager, output: ResponsesOutputItem[]) {
  const round = getLatestRound(ctx)
  if (!round) return output
  const deleted = tasks.getDeletedAgentTasks()
  return scrubResponseOutputForDeletedAgentTasks(round, output, deleted, [...useStore.getState().tasks, ...deleted])
}

async function requestAgentTurn(ctx: RoundContext, tasks: TaskManager) {
  const signal = ctx.controller.signal
  const textBefore = ctx.accumulatedText
  let streamedOutput: ResponsesOutputItem[] = []
  const streamCallbacks = ctx.shouldStreamAssistantMessage ? {
    onTextDelta: (delta: string) => {
      if (signal.aborted) return
      if (ctx.pendingToolTextSeparator && delta && ctx.accumulatedText.trim()) {
        ctx.accumulatedText += '\n\n'
        appendAgentAssistantMessageContent(ctx.conversationId, ctx.assistantMessageId, '\n\n')
      }
      ctx.pendingToolTextSeparator = false
      ctx.accumulatedText += delta
      appendAgentAssistantMessageContent(ctx.conversationId, ctx.assistantMessageId, delta)
    },
    onOutputItems: (items: ResponsesOutputItem[]) => {
      if (signal.aborted) return
      streamedOutput = canonicalizeBatchFunctionCallArguments(items)
      const responseOutput = mergeResponseOutputItems(ctx.accumulatedOutputItems, streamedOutput)
      updateAgentConversation(ctx.conversationId, (current) => ({
        ...current,
        rounds: current.rounds.map((round) => round.id === ctx.roundId ? { ...round, responseOutput } : round),
      }))
    },
  } : {}
  const result = usesNativeGeminiTextApi(ctx.activeProfile)
    ? await callGeminiAgentApi({
        settings: ctx.requestSettings,
        profile: ctx.activeProfile,
        input: ctx.apiInputForTurn,
        signal,
        ...streamCallbacks,
      })
    : await callAgentResponsesApi({
        referenceCount: ctx.round.inputImageIds.length,
        settings: ctx.requestSettings,
        profile: ctx.activeProfile,
        params: ctx.roundRequest.params,
        prepared: ctx.roundRequest,
        input: ctx.apiInputForTurn,
        maskDataUrl: ctx.maskDataUrl,
        signal,
        ...streamCallbacks,
        ...(ctx.shouldStreamAssistantMessage && {
          onImageToolStarted: async ({ toolCallId }) => {
            if (!signal.aborted) await tasks.ensureStreamingAgentTask(toolCallId)
          },
          onImagePartialImage: async ({ toolCallId, image, partialImageIndex }) => {
            if (signal.aborted) return
            const taskId = await tasks.ensureStreamingAgentTask(toolCallId)
            showPartialImage(ctx, taskId, image, partialImageIndex)
          },
          onImageToolCompleted: async (image) => {
            if (!signal.aborted) await tasks.completeAgentImageTask(image)
          },
          onImageToolFailed: async ({ toolCallId, error }) => {
            if (signal.aborted) return
            await tasks.ensureStreamingAgentTask(toolCallId)
            if (!signal.aborted) tasks.failAgentImageTask(toolCallId, error)
          },
        }),
      })
  if (signal.aborted) throw createAgentAbortError()

  ctx.lastResponseId = result.responseId ?? ctx.lastResponseId
  const output = scrubDeletedOutputs(ctx, tasks, canonicalizeBatchFunctionCallArguments(
    streamedOutput.length ? streamedOutput : result.outputItems ?? [],
  ))
  ctx.accumulatedOutputItems = mergeResponseOutputItems(ctx.accumulatedOutputItems, output)
  saveRoundOutput(ctx, ctx.accumulatedOutputItems)
  const text = result.text.trim()
  const streamedSegment = ctx.accumulatedText.slice(textBefore.length).trim()
  if (text && ctx.accumulatedText === textBefore) {
    const delta = ctx.accumulatedText ? `\n\n${text}` : text
    ctx.accumulatedText += delta
    if (ctx.shouldStreamAssistantMessage) appendAgentAssistantMessageContent(ctx.conversationId, ctx.assistantMessageId, delta)
  } else if (ctx.shouldStreamAssistantMessage && text && text !== streamedSegment) {
    const prefix = textBefore.trimEnd()
    ctx.accumulatedText = prefix ? `${prefix}\n\n${text}` : text
    setAgentAssistantMessageContent(ctx.conversationId, ctx.assistantMessageId, ctx.accumulatedText)
  }
  const segment = text || streamedSegment
  if (segment) ctx.textSegments.push(segment)
  return { result, output }
}

async function storeNativeImages(ctx: RoundContext, tasks: TaskManager, result: AgentApiResult) {
  for (const image of result.images) {
    const refs = extractAgentReferenceIds(image.revisedPrompt ?? '')
    if (image.toolCallId && tasks.tasksByCall.has(image.toolCallId)) {
      const completed = await tasks.completeAgentImageTask(image, result.rawResponsePayload)
      if (!completed.committed || !refs.length) continue
      const references = await readReferences(ctx, refs, false)
      const task = useStore.getState().tasks.find((item) => item.id === completed.taskId)
      if (task && references.imageIds.length) {
        const ids = uniqueIds([...task.inputImageIds, ...references.imageIds])
        if (ids.length !== task.inputImageIds.length) updateTaskInStore(task.id, { inputImageIds: ids })
      }
      continue
    }

    const references = await readReferences(ctx, refs, false)
    const output = await storeAgentImageResult(image)
    if (ctx.controller.signal.aborted || getLatestRound(ctx)?.status !== 'running') {
      await deleteUnreferencedImageIds(output.outputImages)
      throw createAgentAbortError()
    }
    const base = createRunningTask(ctx.imageProfile, ctx.roundRequest, {
      id: genId(),
      prompt: image.revisedPrompt ?? ctx.round.prompt ?? ctx.userMessage.content,
      createdAt: ctx.startedAt,
      inputImageIds: uniqueIds([...ctx.taskInputIds, ...references.imageIds]),
      maskTargetImageId: ctx.maskTarget ?? null,
      maskImageId: ctx.round.maskImageId ?? null,
      sourceMode: 'agent',
      agentConversationId: ctx.conversationId,
      agentRoundId: ctx.roundId,
      agentMessageId: ctx.assistantMessageId,
      agentToolCallId: image.toolCallId,
    })
    const task = {
      ...base, ...output, ...createTaskDonePatch(base, Date.now()),
      rawResponsePayload: result.rawResponsePayload,
      agentToolAction: image.action,
    }
    useStore.getState().setTasks([task, ...useStore.getState().tasks])
    tasks.attachTaskToAgentRound(task.id)
    await putTask(task)
  }
  if (result.rawResponsePayload && ctx.requestSettings.agentApiConfigMode !== 'hybrid') {
    for (const id of tasks.streamingTaskIds) {
      const task = useStore.getState().tasks.find((item) => item.id === id)
      if (task && !task.rawResponsePayload) updateTaskInStore(id, { rawResponsePayload: result.rawResponsePayload })
    }
  }
}

async function runAgentTurns(ctx: RoundContext, tasks: TaskManager) {
  while (true) {
    if (ctx.controller.signal.aborted) throw createAgentAbortError()
    if (ctx.reachedToolLimit) return
    const { result, output } = await requestAgentTurn(ctx, tasks)
    await storeNativeImages(ctx, tasks, result)
    ctx.toolCallsUsed += countResponseToolCalls(output)
    const replies = await executeHybridToolCalls(ctx, tasks, output)
    const previous = getLatestRound(ctx)?.responseOutput ?? ctx.accumulatedOutputItems
    const merged = scrubDeletedOutputs(ctx, tasks, mergeResponseOutputItems(previous, replies))
    const ids = new Set(replies.map((item) => item.call_id))
    const effective = merged.filter((item) => item.type === 'function_call_output' && item.call_id && ids.has(item.call_id))
    saveRoundOutput(ctx, merged)
    ctx.accumulatedOutputItems = merged
    if (!effective.length) {
      return
    }
    if (ctx.toolCallsUsed >= ctx.maxToolCalls) {
      ctx.reachedToolLimit = true
      return
    }
    const round = getLatestRound(ctx)
    if (!round) return
    ctx.apiInputForTurn = await buildAgentContinuationInput({
      baseInput: ctx.apiInput,
      currentRound: round,
      tasks: useStore.getState().tasks,
      currentRoundOutput: merged,
      functionCallOutputs: effective,
      batchTaskIds: tasks.streamingTaskIds,
      toolCallsUsed: ctx.toolCallsUsed,
      maxToolCalls: ctx.maxToolCalls,
      loadImage: ensureImageCached,
    })
    ctx.pendingToolTextSeparator = true
  }
}

function finishAgentRound(ctx: RoundContext, tasks: TaskManager) {
  const { conversationId, roundId, assistantMessageId, controller, requestSettings, maxToolCalls, reachedToolLimit, textSegments, lastResponseId } = ctx
  const streamingTaskIds = tasks.streamingTaskIds
  if (controller.signal.aborted || getLatestRound(ctx)?.status !== 'running') return
  markAgentRoundTasksFailed(
    conversationId,
    roundId,
    requestSettings.agentApiConfigMode === 'hybrid' ? '自定义图像生成工具未返回图片' : '内置 image_generation 工具未返回图片',
    undefined,
    (task) => Boolean(task.agentToolCallId && !task.agentBatchCallId),
  )

  const latestTasks = useStore.getState().tasks
  const existingTaskIds = new Set(latestTasks.map((task) => task.id))
  const taskIds = streamingTaskIds.filter((taskId) => existingTaskIds.has(taskId))
  const roundTasks = latestTasks.filter((task) => taskIds.includes(task.id))
  const generated = roundTasks.reduce((count, task) => count + getGeneratedImageCount(task), 0)
  const missingDownloads = roundTasks.some((task) => task.remoteOutputs?.length)
  const hasGenerationError = roundTasks.some((task) => task.status === 'error' || task.outputErrors?.length)
  const responseOutput = scrubDeletedOutputs(ctx, tasks, ctx.accumulatedOutputItems)
  const limitNotice = reachedToolLimit ? t('agentOrchestrator.maxToolCallsReached', { count: maxToolCalls }) : ''
  const joinedText = textSegments.join('\n\n').trim()
  const finalContent = [joinedText, limitNotice]
    .filter(Boolean)
    .join(joinedText ? '\n\n' : '')
    || (generated > 0 ? '图像已生成。' : '')

  const assistantMessage: AgentMessage = {
    id: assistantMessageId,
    role: 'assistant',
    content: finalContent,
    roundId,
    outputTaskIds: taskIds,
    createdAt: Date.now(),
  }

  updateAgentConversation(conversationId, (current) => ({
    ...current,
    updatedAt: Date.now(),
    rounds: current.rounds.map((round) =>
      round.id === roundId
        ? {
            ...setAgentRoundOutputTaskIds(round, streamingTaskIds.filter((id) => existingTaskIds.has(id) ||
              (round.outputTaskIds.includes(id) && (round.deletedOutputTaskWidths?.[id] ?? 1) > 0))),
            assistantMessageId,
            responseId: lastResponseId,
            responseOutput,
            status: 'done',
            error: null,
            finishedAt: Date.now(),
          }
        : round,
    ),
    messages: current.messages.some((message) => message.id === assistantMessageId)
      ? current.messages.map((message) => message.id === assistantMessageId ? assistantMessage : message)
      : [...current.messages, assistantMessage],
  }))

  if (!isConversationHiddenByPrivacyMode(conversationId)) {
    const failed = !generated && hasGenerationError
    const title = failed
      ? t('agentOrchestrator.agentImageGenerationFailed')
      : generated ? t('agentOrchestrator.agentGeneratedImages') : t('agentOrchestrator.agentReplied')
    const message = generated && hasGenerationError
      ? t('agentOrchestrator.someImagesFailed')
      : missingDownloads ? t('agentOrchestrator.someImagesCouldNotBeDownloaded') : ''
    useStore.getState().showToast(message ? t('agentOrchestrator.titleMessage', { title, message }) : title, failed ? 'error' : message ? 'warning' : 'success')
    const count = t('agentOrchestrator.generatedImages', { count: generated })
    const body = message ? t('agentOrchestrator.valueMessage', { value: count, message }) : t('agentOrchestrator.value', { value: count })
    showTaskCompletionNotification(title, generated ? body : t('agentOrchestrator.agentReplyComplete'))
  }
}

function handleRoundError(req: RoundRequest, err: unknown) {
  const { conversationId, roundId, controller, activeProfile, requestSettings, startedAt } = req
  if (controller.signal.aborted) {
    if (markAgentRoundStopped(conversationId, roundId)) {
      useStore.getState().showToast(t('agentOrchestrator.generationStopped'), 'info')
    }
    return
  }

  if (isAgentRecoveryPauseError(err)) return

  let message = err instanceof Error ? err.message : String(err)
  const usesApiProxy = activeProfile.apiProxy ?? requestSettings.apiProxy
  const networkErrorHint = getApiRequestNetworkErrorHint(err, startedAt, usesApiProxy, activeProfile)
  if (networkErrorHint && !message.includes(IMAGE_FETCH_CORS_HINT)) {
    message += `\n${networkErrorHint}`
  }

  markAgentRoundTasksFailed(conversationId, roundId, message, getRawErrorPayload(err).rawResponsePayload)

  updateAgentConversation(conversationId, (current) => {
    const failedRound = current.rounds.find((round) => round.id === roundId)
    if (!failedRound) return current
    const existingAssistantMessage = getAgentAssistantMessage(current, failedRound)
    const assistantMessageId = existingAssistantMessage?.id ?? genId()
    const errorContent = `请求失败：${message}`

    return {
      ...current,
      title: current.rounds.length === 1 && current.rounds[0].id === roundId ? '新对话' : current.title,
      updatedAt: Date.now(),
      rounds: current.rounds.map((round) =>
        round.id === roundId
          ? {
              ...round,
              assistantMessageId,
              status: 'error',
              error: message,
              finishedAt: Date.now(),
            }
          : round,
      ),
      messages: existingAssistantMessage
        ? current.messages.map((item) => item.id === existingAssistantMessage.id ? { ...item, content: errorContent } : item)
        : [
            ...current.messages,
            {
              id: assistantMessageId,
              role: 'assistant',
              content: errorContent,
              roundId,
              createdAt: Date.now(),
            },
          ],
    }
  })
  if (!isConversationHiddenByPrivacyMode(conversationId)) {
    useStore.getState().showToast(t('agentOrchestrator.agentRequestFailed'), 'error')
    showTaskCompletionNotification(t('agentOrchestrator.agentReplyFailed'), t('common.openTheAppForDetails'), 'task-failure')
  }
}

async function releaseAgentRound(req: RoundRequest, controllerKey: string) {
  const { conversationId, roundId, controller } = req
  if (agentRuntime.agentRoundControllers.get(controllerKey) === controller) {
    agentRuntime.agentRoundControllers.delete(controllerKey)
  }
  const queued = agentRuntime.queuedAgentRecoveries.get(conversationId)
  if (queued) {
    agentRuntime.queuedAgentRecoveries.delete(conversationId)
    for (const taskId of queued) void continueRecoveredAgentRound(taskId)
  }
  const deletedTasks = getDeletedActiveAgentTasks(conversationId, roundId, controller)
  try {
    const cleanup = scrubAgentOutputPayloadsForDeletedTasks(deletedTasks)
    if (cleanup.updatedTasks.length > 0 || cleanup.updatedConversations.length > 0) {
      await persistTaskDeletionCleanup([], cleanup)
    }
  } catch (err) {
    console.warn('清理已删除 Agent 任务的响应失败', err)
  } finally {
    for (const task of deletedTasks) {
      if (agentRuntime.deletedActiveAgentTasks.get(task.id)?.controller === controller) agentRuntime.deletedActiveAgentTasks.delete(task.id)
    }
  }
}

async function executeAgentRound(
  conversationId: string,
  roundId: string,
  params: TaskParams,
  requestSettings: AppSettings,
  activeProfile: ApiProfile,
  imageProfile: ApiProfile,
  roundRequest: PreparedImageRequest,
  resume?: ResumeState,
) {
  const startedAt = Date.now()
  const controller = new AbortController()
  const controllerKey = getAgentRoundControllerKey(conversationId, roundId)
  agentRuntime.agentRoundControllers.set(controllerKey, controller)
  const req = { conversationId, roundId, params, requestSettings, activeProfile, imageProfile, roundRequest, controller, startedAt }
  try {
    const ctx = await prepareAgentRound(req, resume)
    if (!ctx) return
    const tasks = createAgentRoundTaskManager(ctx, resume)
    await runAgentTurns(ctx, tasks)
    finishAgentRound(ctx, tasks)
  } catch (err) {
    handleRoundError(req, err)
  } finally {
    await releaseAgentRound(req, controllerKey)
  }
}
