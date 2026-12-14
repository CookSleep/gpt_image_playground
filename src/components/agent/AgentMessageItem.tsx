import { Fragment, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import type { AgentConversation, AgentMessage, AgentRound, TaskRecord } from '../../types'
import {
  deleteAgentAssistantMessage, deleteAgentRound,
  editAgentRoundMessage, editOutputs, removeTask, retryAgentMessage, reuseConfig, useStore,
} from '../../store'
import { getAgentRoundPath, getAgentSiblingRounds } from '../../lib/agentConversationState'
import { ensureImageCached, getCachedImage } from '../../lib/imageCache'
import { formatMentionDisplayLabel, getImageComments, getPromptMentionParts } from '../../lib/promptImageMentions'
import { replaceAgentPromptImageReferencesForApi } from '../../lib/agentImageReferences'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import type { AgentWebSearchStatus } from '../../lib/agentWebSearch'
import { getAgentAssistantBlocks, getAgentAssistantCopyContent, getRoundTaskSlots } from '../../lib/agentAssistantBlocks'
import { AGENT_STOPPED_MESSAGE } from '../../lib/taskState'
import { createMaskPreviewDataUrl } from '../../lib/canvasImage'
import { downloadImageEntriesAsZip, downloadImageIds, getDownloadErrorMessage, getImageZipEntries, notifyDownloadResult } from '../../lib/downloadImages'
import { useTooltip } from '../../hooks/useTooltip'
import TaskCard from '../TaskCard'
import { CommentBadge } from '../CommentMarks'
import MarkdownRenderer from '../MarkdownRenderer'
import ViewportTooltip from '../ViewportTooltip'
import { TooltipButton as AgentActionButton } from '../TooltipButton'
import { CloseIcon, CopyIcon, DownloadIcon, EditIcon, FavoriteIcon, RefreshIcon, TrashIcon } from '../icons'
import { t, translateMessage, useLanguage } from '../../lib/i18n'

function ChatImageThumb({ imageId, imageIndex, maskImageId, round }: { imageId: string; imageIndex: number; maskImageId?: string | null; round: AgentRound }) {
  const [src, setSrc] = useState<string>(() => getCachedImage(imageId) || '')
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const commentCount = getImageComments(round.prompt, imageIndex).length

  useEffect(() => {
    let cancelled = false

    if (maskImageId) {
      Promise.all([ensureImageCached(imageId), ensureImageCached(maskImageId)])
        .then(async ([baseUrl, maskUrl]) => {
          if (!baseUrl || !maskUrl) return baseUrl || ''
          return createMaskPreviewDataUrl(baseUrl, maskUrl)
        })
        .then((url) => {
          if (!cancelled && url) setSrc(url)
        })
        .catch(() => {
          if (!cancelled) setSrc(getCachedImage(imageId) || '')
        })
      return () => { cancelled = true }
    }

    const cached = getCachedImage(imageId)
    if (cached) {
      setSrc(cached)
      return () => { cancelled = true }
    }
    ensureImageCached(imageId).then((url) => {
      if (!cancelled && url) setSrc(url)
    })
    return () => { cancelled = true }
  }, [imageId, maskImageId])

  return (
    <div
      className={`relative h-16 w-16 shrink-0 overflow-hidden rounded-lg shadow-sm cursor-pointer transition-opacity hover:opacity-90 ${
        maskImageId || commentCount > 0 ? 'border-2 border-blue-500' : 'border border-line'
      }`}
      onClick={() => setLightboxImageId(imageId, round.inputImageIds, round.prompt, {}, { type: 'history', maskTargetImageId: round.maskTargetImageId ?? round.inputImageIds[0], maskImageId: round.maskImageId })}
    >
      {src ? <img src={src} className="h-full w-full object-cover" alt="" /> : <div className="h-full w-full bg-fill" />}
      {maskImageId && (
        <span className="img-tag-badge">
          {t('common.maskBadge')}
        </span>
      )}
      {commentCount > 0 && <CommentBadge count={commentCount} className={maskImageId ? 'left-1 top-[18px]' : 'left-1 top-1'} />}
      <span className="absolute bottom-1 left-1 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-scrim text-[9px] font-semibold text-white backdrop-blur-sm pointer-events-none">
        {imageIndex + 1}
      </span>
    </div>
  )
}

function AgentStreamingCursor() {
  return (
    <span
      aria-label={t('agentMessageItem.generating')}
      className="ml-1 inline-block h-2 w-2 animate-pulse rounded-full bg-blue-500 align-baseline dark:bg-blue-400"
    />
  )
}

function AgentWebSearchInlineStatus({ status }: { status: AgentWebSearchStatus }) {
  return (
    <span className="inline-flex text-sm font-medium text-fg-muted">
      <span className={status.completed ? undefined : 'agent-web-search-running-text'}>{translateMessage(status.text)}</span>
    </span>
  )
}

function AgentWebSearchStatusLines({ statuses }: { statuses: AgentWebSearchStatus[] }) {
  if (statuses.length === 0) return null
  return (
    <div className="mb-2 space-y-1">
      {statuses.map((status, index) => (
        <div key={`${status.text}-${index}`}>
          <AgentWebSearchInlineStatus status={status} />
        </div>
      ))}
    </div>
  )
}

interface AgentMessageItemProps {
  conversation: AgentConversation
  message: AgentMessage
  round: AgentRound | undefined
  hasNextSameRound: boolean
  tasks: TaskRecord[]
  renderBranchControls: (round: AgentRound, role: AgentMessage['role'], siblings: AgentRound[]) => ReactNode
}

export function AgentMessageItem({
  conversation,
  message,
  round,
  hasNextSameRound,
  tasks,
  renderBranchControls,
}: AgentMessageItemProps) {
  const language = useLanguage()
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setAppMode = useStore((s) => s.setAppMode)
  const agentEditingRoundId = useStore((s) => s.agentEditingRoundId)
  const setAgentEditingRoundId = useStore((s) => s.setAgentEditingRoundId)
  const showToast = useStore((s) => s.showToast)
  const openFavoritePicker = useStore((s) => s.openFavoritePicker)
  const privacyMode = useStore((s) => Boolean(s.privacyMode))

  const errorCopyPointerDownRef = useRef<{ x: number; y: number } | null>(null)
  const errorTooltip = useTooltip()

  const isAssistant = message.role === 'assistant'
  const isStreamingAssistant = isAssistant && round?.status === 'running'
  const isEditing = !isAssistant && round?.id === agentEditingRoundId
  const siblingRounds = round ? getAgentSiblingRounds(conversation, round, message.role) : []
  const hasBranches = siblingRounds.length > 1
  const taskSlotsForRound = isAssistant ? getRoundTaskSlots(round ?? null, tasks) : []
  const tasksForRound = taskSlotsForRound.map((slot) => slot.task).filter(Boolean) as TaskRecord[]
  const hasRoundTasks = tasksForRound.length > 0
  const favoriteTasksForRound = tasksForRound.filter((task) => (task.outputImages?.length ?? 0) > 0)
  const hasRoundFavoriteTasks = favoriteTasksForRound.length > 0
  const allRoundTasksFavorited = hasRoundFavoriteTasks && favoriteTasksForRound.every((task) => task.isFavorite)
  const assistantBlocks = isAssistant ? getAgentAssistantBlocks(round ?? null, taskSlotsForRound, tasks, Boolean(message.content.trim())) : []
  const hasImageOnlyFallback = isAssistant && round?.status === 'done' && round.responseOutput?.length
    && message.content === '图像已生成。'
    && assistantBlocks.some((block) => block.type === 'image-task' || block.type === 'deleted-image-task')
  const isStoppedAssistant = isAssistant && round?.status === 'error' && round.error === AGENT_STOPPED_MESSAGE
  const localizeStoppedContent = (content: string) => {
    if (!isStoppedAssistant) return content
    if (content === AGENT_STOPPED_MESSAGE) return t('appMessages.generationStopped')
    const suffix = `\n\n${AGENT_STOPPED_MESSAGE}`
    if (content.endsWith(suffix)) return `${content.slice(0, -suffix.length)}\n\n${t('appMessages.generationStopped')}`
    return content
  }
  const assistantFallbackContent = hasImageOnlyFallback
    ? t('agentMessageItem.imageGenerated')
    : localizeStoppedContent(message.content)
  const requestError = round?.status === 'error' && isAssistant && message.content.startsWith('请求失败：')
    ? (() => {
        const [rawMainErr, ...rawHints] = message.content.replace(/^请求失败：/, '').split('\n提示：')
        const mainErr = translateMessage(rawMainErr)
        const hints = rawHints.map((hint) => translateMessage(`提示：${hint}`))
        return { mainErr, hints, copyText: [mainErr, ...hints].join('\n') }
      })()
    : null
  const inputImagesForRound = (round?.inputImageIds || []).map((id) => ({ id, dataUrl: '' }))
  const parts = getPromptMentionParts(message.content, inputImagesForRound)

  const handleCopyMessage = async (content: string, successMessage = t('common.promptCopied'), failureMessage = t('common.couldNotCopyThePrompt')) => {
    try {
      await copyTextToClipboard(content)
      showToast(successMessage, 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(failureMessage, err), 'error')
    }
  }

  const handleErrorCopyPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    errorCopyPointerDownRef.current = { x: e.clientX, y: e.clientY }
  }

  const handleErrorCopyClick = (e: ReactMouseEvent<HTMLDivElement>, content: string) => {
    e.stopPropagation()
    errorTooltip.dismiss()

    const pointerDown = errorCopyPointerDownRef.current
    errorCopyPointerDownRef.current = null
    if (pointerDown && Math.hypot(e.clientX - pointerDown.x, e.clientY - pointerDown.y) > 4) return

    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && selection.toString().trim()) {
      const target = e.currentTarget
      if ((selection.anchorNode && target.contains(selection.anchorNode)) || (selection.focusNode && target.contains(selection.focusNode))) return
    }

    void handleCopyMessage(content, t('common.errorDetailsCopied'), t('agentMessageItem.couldNotCopyTheFullError'))
  }

  const handleDeleteMessage = (targetRound: AgentRound) => {
    const isUserMessage = message.role === 'user'
    setConfirmDialog({
      title: isUserMessage ? t('agentMessageItem.deleteTurn') : t('agentMessageItem.deleteMessage'),
      message: isUserMessage
        ? t('agentMessageItem.deleteThisMessageAllItsRepliesAnd')
        : t('agentMessageItem.deleteThisReplyAndAllImagesIt'),
      tone: 'danger',
      awaitAction: true,
      action: async () => {
        try {
          const result = isUserMessage
            ? await deleteAgentRound(conversation.id, targetRound.id)
            : await deleteAgentAssistantMessage(conversation.id, message.id)
          if (result === 'running') {
            showToast(t('agentMessageItem.waitForGenerationToFinishOrStop'), 'info')
            return true
          }
          if (result === 'not-found') {
            showToast(isUserMessage ? t('agentMessageItem.thisTurnIsGone') : t('agentMessageItem.thisMessageIsGone'), 'info')
            return true
          }
          if (result === 'deleted-with-warning') {
            showToast(t('agentMessageItem.deletedTheAppCouldNotFinishUpdating'), 'error')
            return true
          }
          showToast(isUserMessage ? t('agentMessageItem.turnDeleted') : t('agentMessageItem.messageDeleted'), 'success')
          return true
        } catch (err) {
          console.error(err)
          showToast(isUserMessage ? t('agentMessageItem.couldNotDeleteTheTurn') : t('agentMessageItem.couldNotDeleteTheMessage'), 'error')
          return false
        }
      },
    })
  }

  const handleReuse = (task: TaskRecord) => {
    setConfirmDialog({
      title: t('agentMessageItem.switchToGallery'),
      message: t('agentMessageItem.reuseTheseParametersInGalleryYourAgent'),
      confirmText: t('agentMessageItem.switchAndReuse'),
      cancelText: t('common.cancel'),
      action: () => {
        setAppMode('gallery')
        void reuseConfig(task)
      },
    })
  }

  const handleDownloadRoundImages = async () => {
    const imageIds = tasksForRound.flatMap((t) => t.outputImages || [])
    if (imageIds.length === 0) return
    try {
      const fileNameBase = `agent-round-${round?.index ?? 0}`
      const settings = useStore.getState().settings
      const result = settings.zipDownloadRoutes.includes('agent-round-all')
        ? await downloadImageEntriesAsZip(getImageZipEntries(imageIds, fileNameBase), fileNameBase)
        : await downloadImageIds(imageIds, fileNameBase)
      notifyDownloadResult(result, useStore.getState().showToast)
    } catch (err) {
      console.error(err)
      useStore.getState().showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const card = (
    <div className={`flex w-full mb-6 ${isAssistant ? 'justify-start' : 'justify-end'}`}>
      <div
        className={`group flex max-w-[95%] flex-col md:max-w-[85%] lg:max-w-[75%] ${isAssistant ? 'items-start' : 'items-end'}`}
      >
        <article
          className={`relative flex min-w-[16rem] max-w-full flex-col rounded-2xl p-4 transition-all duration-200 ${
            isAssistant
              ? 'bg-fill border border-transparent rounded-tl-sm hover:bg-fill-hover'
              : `bg-gray-100 dark:bg-gray-800 rounded-tr-sm ${isEditing ? 'ring-2 ring-blue-500/50 dark:ring-blue-400/50' : ''}`
          }`}
        >
          <div className="mb-2 flex items-center justify-between gap-4 text-sm text-fg-muted">
            <span className="font-medium">
              <span className={isAssistant ? 'text-tone-blue font-semibold' : 'text-fg-body font-semibold'}>{isAssistant ? 'Agent' : t('agentMessageItem.you')}</span> <span className="opacity-60 font-normal ml-1">{t('agentMessageItem.turn', { value: round?.index ?? '?' })}</span>
            </span>
          </div>

          {message.role === 'user' && round && round.inputImageIds.length > 0 && (
            <div className="flex gap-2 mb-3 overflow-x-auto pb-1" onClick={(e) => e.stopPropagation()}>
              {round.inputImageIds.map((imgId, imageIndex) => (
                <ChatImageThumb
                  key={imgId}
                  imageId={imgId}
                  imageIndex={imageIndex}
                  maskImageId={imgId === (round.maskTargetImageId ?? round.inputImageIds[0]) ? round.maskImageId : null}
                  round={round}
                />
              ))}
            </div>
          )}

          {requestError ? (
            <div
              data-selectable-text
              className="relative -m-2 flex cursor-copy select-text flex-col rounded-xl p-2 transition-colors hover:bg-danger-hover"
              {...errorTooltip.handlers}
              onPointerDown={handleErrorCopyPointerDown}
              onClick={(e) => handleErrorCopyClick(e, requestError.copyText)}
            >
              <div className="flex items-start gap-2 text-tone-red">
                <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor" className="w-[18px] h-[18px] mt-[1.5px] flex-shrink-0">
                  <path fillRule="evenodd" d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z" clipRule="evenodd" />
                </svg>
                <div className="whitespace-pre-wrap text-sm leading-relaxed break-words font-medium">
                  {requestError.mainErr}
                </div>
              </div>
              {requestError.hints.length > 0 && (
                <div className="pl-[26px] mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-fg-muted break-words opacity-90">
                  {requestError.hints.map((hint, index) => <div key={index}>{hint}</div>)}
                </div>
              )}
              <ViewportTooltip {...errorTooltip.tooltipProps} className="whitespace-nowrap">
                {t('agentMessageItem.clickToCopyTheFullError')}
              </ViewportTooltip>
            </div>
          ) : (
            <div data-selectable-text className={`text-[15px] leading-relaxed text-fg ${!isAssistant ? 'select-text' : ''}`}>
              {isAssistant ? (
                <>
                  {assistantBlocks.length > 0 ? assistantBlocks.map((block, blockIndex) => {
                    if (block.type === 'web-search') return <AgentWebSearchStatusLines key={block.key} statuses={[block.status]} />
                    if (block.type === 'text') return <div key={block.key} className={blockIndex > 0 ? 'mt-3' : undefined}><MarkdownRenderer content={localizeStoppedContent(block.content ?? assistantFallbackContent)} streaming={isStreamingAssistant} /></div>
                    if (block.type === 'batch-params') {
                      return (
                        <div key={block.key} className={blockIndex > 0 ? 'mt-3' : undefined}>
                          <AgentWebSearchInlineStatus status={block.status} />
                        </div>
                      )
                    }
                    if (block.type === 'deleted-image-task') {
                      return (
                        <div key={block.key} className="mt-4 w-full min-w-[16rem] max-w-sm rounded-xl bg-fill-subtle border border-dashed border-line p-4 flex min-h-[120px] flex-col items-center justify-center text-fg-faint" onClick={(e) => e.stopPropagation()}>
                          <TrashIcon className="w-6 h-6 mb-2 opacity-50" />
                          <span className="text-xs">{t('agentMessageItem.imageRemoved')}</span>
                        </div>
                      )
                    }
                    return (
                      <div key={block.key} className="mt-4 max-w-sm" onClick={(e) => e.stopPropagation()}>
                        <TaskCard
                          task={block.task}
                          disableSwipe={true}
                          onClick={() => setDetailTaskId(block.task.id, round ? { type: 'agent-round', conversationId: conversation.id, roundId: round.id } : null)}
                          onReuse={() => handleReuse(block.task)}
                          onEditOutputs={() => editOutputs(block.task)}
                          onDelete={() => setConfirmDialog({ title: t('common.deleteTask'), message: t('agentMessageItem.deleteThisTask'), tone: 'danger', action: () => removeTask(block.task) })}
                        />
                      </div>
                    )
                  }) : isStreamingAssistant ? <AgentStreamingCursor /> : null}
                </>
              ) : parts.some((part) => part.type === 'mention') ? (
                <div className="whitespace-pre-wrap break-words">
                  {parts.map((part, i) =>
                    part.type === 'text' ? <span key={i}>{part.text}</span> : <span key={i} className="inline-flex items-center px-1.5 py-0.5 rounded-md bg-tint-blue-strong text-tone-blue-strong text-xs font-medium mx-0.5 align-baseline">{formatMentionDisplayLabel(part.text, language)}</span>,
                  )}
                </div>
              ) : (
                <MarkdownRenderer content={parts[0]?.text ?? ''} />
              )}
            </div>
          )}
        </article>

        {(!isStreamingAssistant || hasBranches) && (
          <div className={`mt-2 flex w-full min-w-fit items-center justify-between gap-3 px-1 transition-opacity duration-200 ${isEditing || hasBranches ? 'opacity-100' : 'opacity-100 lg:opacity-0 lg:group-hover:opacity-100'}`} onClick={(e) => e.stopPropagation()}>
            <div className="flex min-w-0 items-center gap-2">
              {isEditing && (
                <div className="inline-flex items-center rounded-md bg-tint-blue-strong px-2 py-1 text-xs text-tone-blue-strong">
                  <span className="truncate">{t('agentMessageItem.editing')}</span>
                  <AgentActionButton
                    tooltip={t('agentMessageItem.cancelEditing')}
                    className="ml-1 -mr-1 p-0.5 rounded-full hover:bg-blue-200 dark:hover:bg-blue-500/40 transition-colors"
                    onClick={(e) => {
                      e.stopPropagation()
                      setAgentEditingRoundId(null)
                    }}
                  >
                    <CloseIcon className="w-3 h-3" />
                  </AgentActionButton>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 ml-auto text-fg-faint">
              {round && renderBranchControls(round, message.role, siblingRounds)}
              {isStreamingAssistant ? null : isAssistant ? (
                <>
                  <AgentActionButton
                    tooltip={t('agentMessageItem.copyResponseText')}
                    className={`p-1.5 rounded-md transition-colors ${message.content.trim() ? 'text-fg-faint hover:text-fg-body hover:bg-fill' : 'text-fg-disabled opacity-50 cursor-not-allowed'}`}
                    disabled={!message.content.trim()}
                    onClick={() => {
                      const copyFallback = requestError ? requestError.copyText : assistantFallbackContent
                      void handleCopyMessage(localizeStoppedContent(getAgentAssistantCopyContent(copyFallback, assistantBlocks)), t('agentMessageItem.responseTextCopied'), t('agentMessageItem.couldNotCopyTheResponseText'))
                    }}
                  >
                    <CopyIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('agentMessageItem.regenerate')}
                    className="p-1.5 rounded-md text-fg-faint hover:text-blue-500 hover:bg-tint-blue transition-colors"
                    onClick={() => {
                      if (round) void retryAgentMessage(conversation.id, round.id, 'assistant')
                    }}
                  >
                    <RefreshIcon className="w-4 h-4" />
                  </AgentActionButton>
                  {!privacyMode && (
                    <AgentActionButton
                      tooltip={allRoundTasksFavorited ? t('common.editCollections') : t('agentMessageItem.addAllImagesToCollections')}
                      className={`p-1.5 rounded-md transition-colors ${hasRoundFavoriteTasks ? (allRoundTasksFavorited ? 'text-yellow-500 hover:bg-tint-yellow' : 'text-fg-faint hover:text-yellow-500 hover:bg-tint-yellow') : 'text-fg-disabled opacity-50 cursor-not-allowed'}`}
                      disabled={!hasRoundFavoriteTasks}
                      onClick={() => {
                        if (!hasRoundFavoriteTasks) return
                        openFavoritePicker(favoriteTasksForRound.map((task) => task.id))
                      }}
                    >
                      <FavoriteIcon className="w-4 h-4" filled={allRoundTasksFavorited} />
                    </AgentActionButton>
                  )}
                  <AgentActionButton
                    tooltip={t('agentMessageItem.downloadAllImages')}
                    className={`p-1.5 rounded-md transition-colors ${hasRoundTasks ? 'text-fg-faint hover:text-green-500 hover:bg-tint-green' : 'text-fg-disabled opacity-50 cursor-not-allowed'}`}
                    disabled={!hasRoundTasks}
                    onClick={handleDownloadRoundImages}
                  >
                    <DownloadIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('agentMessageItem.deleteMessage')}
                    className="p-1.5 hover:text-tone-red hover:bg-danger-hover rounded-md transition-colors"
                    onClick={() => {
                      if (round) handleDeleteMessage(round)
                    }}
                  >
                    <TrashIcon className="w-4 h-4" />
                  </AgentActionButton>
                </>
              ) : (
                <>
                  <AgentActionButton
                    tooltip={t('common.copyPrompt')}
                    className="p-1.5 rounded-md hover:text-fg-body hover:bg-fill transition-colors"
                    onClick={() => {
                      // 与画廊一致，复制实际发送给接口的文字
                      void handleCopyMessage(round ? replaceAgentPromptImageReferencesForApi(message.content, round, getAgentRoundPath(conversation, round.id), tasks) : message.content)
                    }}
                  >
                    <CopyIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('agentMessageItem.resend')}
                    className="p-1.5 rounded-md hover:text-blue-500 hover:bg-tint-blue transition-colors"
                    onClick={() => {
                      if (round) void retryAgentMessage(conversation.id, round.id, 'user')
                    }}
                  >
                    <RefreshIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('common.edit')}
                    className="p-1.5 rounded-md hover:text-fg-body hover:bg-fill transition-colors"
                    onClick={() => {
                      if (round) void editAgentRoundMessage(conversation.id, round, message.content)
                    }}
                  >
                    <EditIcon className="w-4 h-4" />
                  </AgentActionButton>
                  <AgentActionButton
                    tooltip={t('common.delete')}
                    className="p-1.5 hover:text-tone-red hover:bg-danger-hover rounded-md transition-colors"
                    onClick={() => {
                      if (round) handleDeleteMessage(round)
                    }}
                  >
                    <TrashIcon className="w-4 h-4" />
                  </AgentActionButton>
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  )

  if (!round || isAssistant || hasNextSameRound) return card

  const controls = renderBranchControls(round, 'assistant', getAgentSiblingRounds(conversation, round, 'assistant'))
  if (round.status !== 'running' && !controls) return card

  return (
    <Fragment>
      {card}
      {round.status === 'running' ? (
        <div className="mb-6 flex w-full flex-col items-start gap-2">
          <article className="flex min-w-[16rem] max-w-[95%] flex-col rounded-2xl rounded-tl-sm border border-transparent bg-fill p-4 md:max-w-[85%] lg:max-w-[75%]">
            <div className="mb-2 text-sm text-fg-muted">
              <span className="text-tone-blue font-semibold">{t('common.agent')}</span> <span className="ml-1 font-normal opacity-60">{t('agentMessageItem.turn2', { index: round.index })}</span>
            </div>
            <div className="inline-flex items-center gap-1.5 text-sm text-fg-muted">
              {t('agentMessageItem.generatingAReply')}
              <span className="flex gap-1">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current [animation-delay:150ms]" />
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current [animation-delay:300ms]" />
              </span>
            </div>
          </article>
          {controls}
        </div>
      ) : (
        <div className="mb-6 flex items-center gap-2 px-1 text-sm text-fg-muted">
          {t('agentMessageItem.noReplyInThisBranchYet')}
          {controls}
        </div>
      )}
    </Fragment>
  )
}
