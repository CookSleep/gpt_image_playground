import { useEffect, useState, useMemo, useRef } from 'react'
import { createPortal } from 'react-dom'
import { usesResponsesApi } from '../domain/image/modelCatalog'
import { useStore, reuseConfig, editOutputs, removeTask, showCodexCliPrompt, getCodexCliPromptKey } from '../store'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { useImageNavigationKeys } from '../hooks/useImageNavigationKeys'
import { useTaskNavigation } from '../hooks/useTaskNavigation'
import { useTooltip } from '../hooks/useTooltip'
import { ActualValueBadge } from '../lib/paramDisplay'
import { copyImageSourceToClipboard, copyTextToClipboard, getClipboardFailureMessage } from '../lib/clipboard'
import { isAgentTaskPromptPending } from '../lib/taskPromptDisplay'
import { getTaskLifecycle, getTaskOutputSlots } from '../lib/taskState'
import { getImageComments, getTaskPromptText, replaceImageMentionsForApi } from '../lib/promptImageMentions'
import { getImageEditTree } from '../lib/imageEditTree'
import { isPrivacyHiddenTask } from '../lib/privacyMode'
import { isTauri } from '../lib/platform'
import { dismissAllTooltips } from '../lib/tooltipDismiss'
import { CloseIcon, CopyIcon, EditIcon, FavoriteIcon, InfoCircleIcon, TrashIcon } from './icons'
import { TooltipButton } from './TooltipButton'
import ViewportTooltip from './ViewportTooltip'
import { CommentBadge } from './CommentMarks'
import MarkupOverlay from './input/markupOverlay'
import ImageSearchSources from './ImageSearchSources'
import TaskNavigationBar from './TaskNavigationBar'
import TaskMediaViewer from './detail/TaskMediaViewer'
import ImageEditTreeModal, { ImageEditTreeEntry } from './detail/ImageEditTreeModal'
import TaskParamSummary from './detail/TaskParamSummary'
import TaskRawModals from './detail/TaskRawModals'
import { useTaskImages } from './detail/useTaskImages'
import { t, useLanguage } from '../lib/i18n'

export default function DetailModal() {
  const language = useLanguage()
  const tasks = useStore((s) => s.tasks)
  const detailTaskId = useStore((s) => s.detailTaskId)
  const selectedImageIndex = useStore((s) => s.detailTaskImageIndex)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setDetailTaskImageIndex = useStore((s) => s.setDetailTaskImageIndex)
  const streamPreviewSrc = useStore((s) => (detailTaskId ? s.streamPreviews[detailTaskId] : undefined))
  const streamPreviewSlots = useStore((s) => (detailTaskId ? s.streamPreviewSlots[detailTaskId] : undefined))
  const lightboxOpen = useStore((s) => Boolean(s.lightboxImageId))
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const openFavoritePicker = useStore((s) => s.openFavoritePicker)
  const privacyMode = useStore((s) => s.privacyMode)
  const settings = useStore((s) => s.settings)
  const dismissedCodexCliPrompts = useStore((s) => s.dismissedCodexCliPrompts)

  const [now, setNow] = useState(Date.now())
  const [showRawUrlsModal, setShowRawUrlsModal] = useState(false)
  const [showRawResponseModal, setShowRawResponseModal] = useState(false)
  const [showEditTreeModal, setShowEditTreeModal] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const infoScrollRef = useRef<HTMLDivElement>(null)
  const retriedAtTooltip = useTooltip()
  const copyTaskIdTooltip = useTooltip()
  const copyImageIdTooltip = useTooltip()

  const task = useMemo(
    () => tasks.find((t) => t.id === detailTaskId) ?? null,
    [tasks, detailTaskId],
  )
  const phase = task && getTaskLifecycle(task)
  const active = phase === 'running' || phase === 'recovering'
  const outputSlots = useMemo(() => task ? getTaskOutputSlots(task) : [], [task])
  const streamPreviewLen = task?.status === 'running'
    ? Math.max(
        task.params.n,
        streamPreviewSrc ? 1 : 0,
        ...Object.entries(streamPreviewSlots ?? {}).filter(([, src]) => src).map(([index]) => Number(index) + 1),
      )
    : 0
  const localCount = task?.status === 'running'
    ? streamPreviewLen
    : task?.status === 'done'
      ? outputSlots.length
      : 0
  const imageIndex = Math.min(selectedImageIndex, Math.max(0, localCount - 1))
  const currentOutputSlot = outputSlots[imageIndex]
  const currentOutputImageId = currentOutputSlot?.imageId || ''
  const images = useTaskImages(task, currentOutputImageId)
  const editTree = useMemo(() => {
    if (task?.status !== 'done' || !currentOutputImageId) return null
    const visibleTasks = privacyMode ? tasks.filter((item) => !isPrivacyHiddenTask(privacyMode, item)) : tasks
    return getImageEditTree(visibleTasks, task.id, currentOutputImageId)
  }, [tasks, task, currentOutputImageId, privacyMode])

  const editTreeModalOpen = showEditTreeModal && Boolean(editTree)

  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(() => setDetailTaskId(null), 'app-dialogs', Boolean(task) && hasDialogRoot)
  const nav = useTaskNavigation({
    active: Boolean(task) && !lightboxOpen,
    currentTaskId: detailTaskId,
  })
  useImageNavigationKeys(
    Boolean(task) && !lightboxOpen && !editTreeModalOpen && nav.enabled,
    nav.navigate,
    { layer: hasDialogRoot ? layer : null, mode: 'plain-horizontal' },
  )

  useEffect(() => {
    setShowRawUrlsModal(false)
    setShowRawResponseModal(false)
    setShowEditTreeModal(false)
    if (panelRef.current) panelRef.current.scrollTop = 0
    if (infoScrollRef.current) infoScrollRef.current.scrollTop = 0
  }, [detailTaskId])

  useEffect(() => {
    if (!editTree) setShowEditTreeModal(false)
  }, [editTree])

  useEffect(() => {
    if (localCount > 0 && selectedImageIndex >= localCount) {
      setDetailTaskImageIndex(localCount - 1)
    }
  }, [localCount, selectedImageIndex, setDetailTaskImageIndex])

  useEffect(() => {
    if (!active) return
    const id = window.setInterval(() => setNow(Date.now()), 1000)
    setNow(Date.now())
    return () => window.clearInterval(id)
  }, [active])

  if (!task || phase === null) return null

  const isAgentTask = task.sourceMode === 'agent' || Boolean(task.agentConversationId || task.agentRoundId)
  const showPendingPrompt = isAgentTaskPromptPending(task)
  const isAgentEditTool = task.status === 'done' && String(task.agentToolAction ?? '').toLowerCase() === 'edit'
  const allInputImageIds = task.inputImageIds ?? []
  const showReferenceSection = allInputImageIds.length > 0 || isAgentEditTool
  const inputMarkupIds: Record<string, string | undefined> = task.markupImageId && allInputImageIds.length ? { [allInputImageIds[0]]: task.markupImageId } : {}
  const remoteOutput = currentOutputSlot?.remoteOutput
  const currentRevisedPrompt = currentOutputImageId ? task.revisedPromptByImage?.[currentOutputImageId]?.trim() : remoteOutput?.revisedPrompt?.trim()
  // 将 @图N 等 mention 标记和透明背景追加提示词都按实际请求内容比较，
  // 避免仅由本地请求预处理导致的不一致被当作“API 改写”。
  const requestPrompt = task.transparentOutput && task.transparentPrompt
    ? task.transparentPrompt
    : task.prompt
  const originalPrompt = replaceImageMentionsForApi(requestPrompt, task.inputImageIds.length).trim()
  const promptSentToApi = [task.promptHints?.prefix, originalPrompt, task.promptHints?.suffix].filter(Boolean).join('\n').trim()
  const displayedPrompt = [task.promptHints?.prefix, getTaskPromptText(task.prompt, task.inputImageIds.length), task.promptHints?.suffix].filter(Boolean).join('\n')
  const showRevisedPrompt = Boolean(currentRevisedPrompt && currentRevisedPrompt !== originalPrompt && currentRevisedPrompt !== promptSentToApi)
  const codexCliPromptKey = getCodexCliPromptKey(settings)
  const hasHandledPromptWarning = settings.codexCli || dismissedCodexCliPrompts.includes(codexCliPromptKey)
  const responsesTask = usesResponsesApi({ provider: task.apiProvider ?? 'openai', model: task.apiModel ?? '', apiMode: task.apiMode ?? 'images' })
  const showPromptWarning = Boolean(responsesTask && (currentOutputImageId || remoteOutput?.url) && (!currentRevisedPrompt || showRevisedPrompt) && !hasHandledPromptWarning)
  const rawImageUrls = task.rawImageUrls ?? outputSlots.flatMap((slot) => slot.sourceUrl ? [slot.sourceUrl] : [])

  const formatTime = (ts: number | null) => {
    if (!ts) return ''
    return new Date(ts).toLocaleString(language)
  }

  const elapsed = active ? Math.max(0, now - (task.startedAt ?? task.createdAt)) : task.elapsed
  const seconds = Math.floor((elapsed ?? 0) / 1000)
  const duration = elapsed == null ? null : `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`

  const handleReuse = () => {
    reuseConfig(task)
    setDetailTaskId(null)
  }

  const handleEdit = () => {
    editOutputs(task)
    setDetailTaskId(null)
  }

  const handleDelete = () => {
    setDetailTaskId(null)
    setConfirmDialog({
      title: t('common.deleteTask'),
      message: t('common.deleteThisTaskImagesUsedOnlyBy'),
      tone: 'danger',
      action: () => removeTask(task),
    })
  }

  const handleToggleFavorite = () => {
    openFavoritePicker([task.id])
  }

  const handleCopyPrompt = async () => {
    if (!task.prompt) return
    try {
      await copyTextToClipboard(displayedPrompt)
      showToast(t('common.promptCopied'), 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(t('common.couldNotCopyThePrompt'), err), 'error')
    }
  }

  const handleShowPromptWarning = () => {
    showCodexCliPrompt(
      true,
      currentRevisedPrompt ? t('detailModal.theApiReturnedARevisedPrompt') : t('common.theProviderOmittedSomeResponseDetailsNormally'),
    )
  }

  const handleCopyInputImage = async () => {
    const imgId = allInputImageIds[0]
    const src = imgId ? images.imageSrcs[imgId] : ''
    if (!src) return
    try {
      await copyImageSourceToClipboard(src)
      showToast(t('detailModal.referenceImageCopied'), 'success')
    } catch (err) {
      console.error(err)
      showToast(getClipboardFailureMessage(t('detailModal.couldNotCopyTheReferenceImage'), err), 'error')
    }
  }

  const openOutputImage = () => {
    if (!currentOutputImageId) return
    setLightboxImageId(currentOutputImageId, task.outputImages, null, {}, {
      type: 'task-output',
      taskId: task.id,
    })
  }

  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-50"
      onClick={() => setDetailTaskId(null)}
    >
      <div className="modal-backdrop" />
      <div
        className={`relative z-10 pointer-events-none flex w-full max-w-4xl max-h-full flex-col items-center${nav.enabled ? ' gap-3 pb-[var(--safe-area-bottom)]' : ''}`}
      >
        <div
          ref={panelRef}
          className={`relative modal-panel pointer-events-auto w-full ${nav.enabled ? 'min-h-0 max-h-[calc(100dvh-5.5rem-var(--safe-area-bottom))] md:max-h-[calc(90vh-3.75rem)]' : 'max-h-[90vh]'} overflow-y-auto overscroll-contain md:overflow-hidden flex flex-col md:flex-row animate-modal-in`}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex h-14 shrink-0 items-center justify-end px-4 md:hidden">
            <button
              onClick={() => setDetailTaskId(null)}
              className="modal-close"
              aria-label={t('common.close')}
            >
              <CloseIcon className="w-6 h-6" />
            </button>
          </div>

          <TaskMediaViewer
            task={task}
            phase={phase}
            outputSlots={outputSlots}
            imageIndex={imageIndex}
            setImageIndex={setDetailTaskImageIndex}
            previewSrc={images.previewSrc}
            imageRatio={images.imageRatio}
            imageSize={images.imageSize}
            duration={duration}
            rawImageUrls={rawImageUrls}
            onOpenOutput={openOutputImage}
            onShowUrls={() => setShowRawUrlsModal(true)}
            onShowResponse={() => setShowRawResponseModal(true)}
          />

          {/* 右侧：信息 */}
          <div ref={infoScrollRef} className="md:w-1/2 w-full md:min-h-0 md:flex-1 p-5 md:overflow-y-auto md:overscroll-contain flex flex-col">
            <button
              onClick={() => setDetailTaskId(null)}
              className="modal-close absolute top-3 right-3 hidden z-10 md:block"
              aria-label={t('common.close')}
            >
              <CloseIcon className="w-5 h-5" />
            </button>

            <div data-selectable-text className="flex-1">
              <div className="flex items-center gap-1.5 mb-2">
                <h3 className="text-xs font-medium text-fg-faint uppercase tracking-wider">
                  {t('detailModal.input')}
                </h3>
                {task.prompt && !showPendingPrompt && (
                  <TooltipButton
                    tooltip={t('common.copyPrompt')}
                    onClick={handleCopyPrompt}
                    className="p-1 rounded text-fg-faint hover:bg-fill transition"
                  >
                    <CopyIcon className="h-4 w-4" />
                  </TooltipButton>
                )}
                {showPromptWarning && (
                  <span className="relative inline-flex">
                    <button
                      type="button"
                      className="p-1 rounded text-amber-500 hover:bg-tint-amber dark:text-yellow-300 transition"
                      onClick={handleShowPromptWarning}
                      aria-label={t('detailModal.promptRevised')}
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
                      </svg>
                    </button>
                  </span>
                )}
              </div>
              {showPendingPrompt ? (
                <div className="mb-4 leading-relaxed">
                  <p className="text-sm text-fg-body">{t('common.generating')}</p>
                  <p className="mt-1 text-xs text-fg-muted">{t('common.theInputWillBeAvailableWhenThe')}</p>
                </div>
              ) : (
                <p className="text-sm text-fg-body leading-relaxed whitespace-pre-wrap mb-4">
                  {displayedPrompt || t('common.noPrompt')}
                </p>
              )}
              {showRevisedPrompt && currentRevisedPrompt && (
                <div className="mb-4">
                  <ActualValueBadge
                    value={currentRevisedPrompt}
                    className="max-w-full rounded px-2 py-1 text-left text-xs leading-relaxed whitespace-pre-wrap"
                  />
                </div>
              )}

              {/* 参考图 */}
              {showReferenceSection && (
                <div className="mb-4">
                  <div className="flex items-center gap-1.5 mb-2">
                    <h3 className="text-xs font-medium text-fg-faint uppercase tracking-wider">
                      {t('common.referenceImages')}
                    </h3>
                    {allInputImageIds.length > 0 && (
                      <TooltipButton
                        tooltip={t('detailModal.copyReferenceImage')}
                        onClick={handleCopyInputImage}
                        className="p-1 rounded text-fg-faint hover:bg-fill transition"
                      >
                        <CopyIcon className="h-4 w-4" />
                      </TooltipButton>
                    )}
                  </div>
                  {allInputImageIds.length > 0 && (
                    <div className="flex gap-2 flex-wrap">
                      {allInputImageIds.map((imgId, idx) => {
                        const isMaskTarget = imgId === images.maskTargetId
                        const markupImageId = inputMarkupIds[imgId]
                        const commentCount = getImageComments(task.prompt, idx).length
                        const displaySrc = (isMaskTarget && images.maskPreviewSrc) ? images.maskPreviewSrc : (images.imageSrcs[imgId] || '')
                        return (
                          <div key={imgId} className="relative group inline-block">
                            <div
                              className={`relative w-16 h-16 rounded-lg overflow-hidden border cursor-pointer hover:opacity-80 transition ${
                                isMaskTarget || commentCount > 0 || markupImageId ? 'border-blue-500 border-2 shadow-sm' : 'border-line'
                              }`}
                              onClick={() => setLightboxImageId(imgId, allInputImageIds, task.prompt, inputMarkupIds, { type: 'history', maskTargetImageId: images.maskTargetId, maskImageId: task.maskImageId })}
                            >
                              {displaySrc && (
                                <img
                                  src={displaySrc}
                                  data-image-id={imgId}
                                  className="w-full h-full object-cover"
                                  alt=""
                                />
                              )}
                              {markupImageId && <MarkupOverlay key={markupImageId} imageId={markupImageId} />}
                              {isMaskTarget && (
                                <span className="img-tag-badge">
                                  {t('common.maskBadge')}
                                </span>
                              )}
                              {commentCount > 0 && <CommentBadge count={commentCount} className={isMaskTarget ? 'left-1 top-[18px]' : 'left-1 top-1'} />}
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                  {isAgentTask && (
                    <div className={`${allInputImageIds.length > 0 ? 'mt-2 ' : ''}text-xs text-fg-muted`}>
                      {allInputImageIds.length > 0 ? t('detailModal.theModelChoseTheReferenceImagesAnd') : t('detailModal.chosenByTheModel')}
                    </div>
                  )}
                </div>
              )}

              {editTree && <ImageEditTreeEntry tree={editTree} onOpen={() => { dismissAllTooltips(); setShowEditTreeModal(true) }} />}

              <TaskParamSummary task={task} slot={currentOutputSlot} imageSize={images.imageSize} isAgentTask={isAgentTask} />

              <ImageSearchSources grounding={task.searchGrounding} />

              {/* 时间 */}
              <div className={`text-xs text-fg-faint ${isTauri ? 'mb-2' : 'mb-4'}`}>
                <span>{t('detailModal.created')}{formatTime(task.createdAt)}</span>
                {task.startedAt != null && task.startedAt > task.createdAt && (
                  <span className="relative ml-1 inline-flex align-middle">
                    <button
                      type="button"
                      {...retriedAtTooltip.handlers}
                      className="inline-flex text-fg-faint transition hover:text-fg-secondary"
                      aria-label={t('detailModal.showRetryTime')}
                    >
                      <InfoCircleIcon className="h-3.5 w-3.5" />
                    </button>
                    <ViewportTooltip {...retriedAtTooltip.tooltipProps} className="whitespace-nowrap">
                      {t('detailModal.retried')} {formatTime(task.startedAt)}
                    </ViewportTooltip>
                  </span>
                )}
                {duration && <span>{t('detailModal.duration')}{duration}</span>}
              </div>

              {/* 仅客户端：任务 ID 和图片 ID，可复制给使用命令行的 AI 工具，让它直接引用图片而不必重新上传 */}
              {isTauri && (
                <div className="mb-2 space-y-0.5 text-xs leading-5 text-fg-faint">
                  {[
                    { label: t('detailModal.taskId'), id: task.id, tooltip: copyTaskIdTooltip },
                    { label: t('detailModal.imageId'), id: currentOutputImageId, tooltip: copyImageIdTooltip },
                  ].filter((item) => item.id).map(({ label, id, tooltip }) => (
                    <div key={label} className="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)_1.5rem] items-center gap-2">
                      <span className="whitespace-nowrap">{label}</span>
                      <span data-selectable-text className="min-w-0 truncate font-mono">{id}</span>
                      <div className="relative">
                        <button
                          type="button"
                          {...tooltip.handlers}
                          onClick={() => {
                            tooltip.handlers.onClick()
                            copyTextToClipboard(id).then(
                              () => showToast(t('detailModal.copied', { label }), 'success'),
                              (err) => showToast(getClipboardFailureMessage(t('detailModal.couldNotCopy', { label }), err), 'error'),
                            )
                          }}
                          aria-label={t('detailModal.copy', { label })}
                          className="flex h-5 w-6 items-center justify-center rounded hover:bg-fill hover:text-fg-secondary transition-colors"
                        >
                          <CopyIcon className="h-3.5 w-3.5" />
                        </button>
                        <ViewportTooltip {...tooltip.tooltipProps} className="whitespace-nowrap">
                          {t('detailModal.copy', { label })}
                        </ViewportTooltip>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 操作按钮：md 窄双栏保持 2×2 网格，lg 满宽时切回单行 */}
            <div className="grid grid-cols-4 sm:flex md:grid lg:flex gap-2 lg:gap-1.5 pt-4 border-t border-line">
              <button
                onClick={handleReuse}
                className="col-span-2 sm:flex-auto md:col-span-2 lg:flex-auto flex items-center justify-center gap-1.5 lg:gap-1 px-3 lg:px-2.5 py-2 rounded-xl bg-tint-blue text-tone-blue hover:bg-tint-blue-strong transition text-sm lg:text-[13px] font-medium whitespace-nowrap"
              >
                <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
                </svg>
                {t('common.reuseSettings')}
              </button>
              <button
                onClick={handleEdit}
                disabled={!task.outputImages.length}
                className="col-span-2 sm:flex-auto md:col-span-2 lg:flex-auto flex items-center justify-center gap-1.5 lg:gap-1 px-3 lg:px-2.5 py-2 rounded-xl bg-tint-green text-tone-green hover:bg-tint-green-strong disabled:opacity-40 disabled:cursor-not-allowed transition text-sm lg:text-[13px] font-medium whitespace-nowrap"
              >
                <EditIcon className="w-4 h-4 flex-shrink-0" />
                {t('common.editOutput')}
              </button>
              <button
                onClick={handleDelete}
                className={`${privacyMode ? 'col-span-4 md:col-span-4' : 'col-span-3 md:col-span-3'} sm:flex-auto lg:flex-auto flex items-center justify-center gap-1.5 lg:gap-1 px-3 lg:px-2.5 py-2 rounded-xl bg-tint-red text-tone-red hover:bg-tint-red-strong transition text-sm lg:text-[13px] font-medium whitespace-nowrap`}
              >
                <TrashIcon className="w-4 h-4 flex-shrink-0" />
                {t('common.deleteTask')}
              </button>
              {!privacyMode && (
                <TooltipButton
                  tooltip={task.isFavorite ? t('common.editCollections') : t('common.addToCollection')}
                  onClick={handleToggleFavorite}
                  wrapperClassName="relative col-span-1 sm:flex-none sm:w-11 md:col-span-1 md:w-full lg:flex-none lg:w-10 w-full flex"
                  className={`w-full flex items-center justify-center rounded-xl transition ${
                    task.isFavorite
                      ? 'bg-tint-yellow text-yellow-500 hover:bg-tint-yellow-strong'
                      : 'bg-fill-subtle text-fg-faint hover:bg-tint-yellow hover:text-yellow-500'
                  }`}
                >
                  <FavoriteIcon filled={task.isFavorite} className="w-5 h-5" />
                </TooltipButton>
              )}
            </div>
          </div>
        </div>
        {nav.enabled && (
          <TaskNavigationBar
            currentIndex={nav.currentIndex}
            total={nav.tasks.length}
            onPrev={() => nav.navigate(-1)}
            onNext={() => nav.navigate(1)}
            className="shrink-0"
          />
        )}
      </div>

      <TaskRawModals
        rawImageUrls={rawImageUrls}
        rawResponsePayload={task.rawResponsePayload}
        showUrls={showRawUrlsModal}
        showResponse={showRawResponseModal}
        onCloseUrls={() => setShowRawUrlsModal(false)}
        onCloseResponse={() => setShowRawResponseModal(false)}
      />
      {editTreeModalOpen && editTree && (
        <ImageEditTreeModal tree={editTree} onClose={() => setShowEditTreeModal(false)} />
      )}
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
