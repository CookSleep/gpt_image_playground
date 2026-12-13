import { useCallback, useEffect, useState, useMemo } from 'react'
import { createPortal } from 'react-dom'
import { usesResponsesApi } from '../domain/image/modelCatalog'
import { useStore, reuseConfig, editOutputs, removeTask, showCodexCliPrompt, getCodexCliPromptKey } from '../store'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { useFilteredGalleryTasks } from '../hooks/useFilteredGalleryTasks'
import { useImageNavigationKeys } from '../hooks/useImageNavigationKeys'
import { useTooltip } from '../hooks/useTooltip'
import { ActualValueBadge } from '../lib/paramDisplay'
import { copyImageSourceToClipboard, copyTextToClipboard, getClipboardFailureMessage } from '../lib/clipboard'
import { isAgentTaskPromptPending } from '../lib/taskPromptDisplay'
import { getTaskLifecycle, getTaskOutputSlots } from '../lib/taskState'
import { getImageComments, getTaskPromptText, replaceImageMentionsForApi } from '../lib/promptImageMentions'
import { isTauri } from '../lib/platform'
import { ChevronLeftIcon, ChevronRightIcon, CloseIcon, CopyIcon, EditIcon, FavoriteIcon, InfoCircleIcon, TrashIcon } from './icons'
import { TooltipButton } from './TooltipButton'
import ViewportTooltip from './ViewportTooltip'
import { CommentBadge } from './CommentMarks'
import MarkupOverlay from './input/markupOverlay'
import ImageSearchSources from './ImageSearchSources'
import TaskMediaViewer from './detail/TaskMediaViewer'
import TaskParamSummary from './detail/TaskParamSummary'
import TaskRawModals from './detail/TaskRawModals'
import { useTaskImages } from './detail/useTaskImages'

export default function DetailModal() {
  const tasks = useStore((s) => s.tasks)
  const detailTaskId = useStore((s) => s.detailTaskId)
  const detailTaskSource = useStore((s) => s.detailTaskSource)
  const selectedImageIndex = useStore((s) => s.detailTaskImageIndex)
  const streamPreviewSrc = useStore((s) => detailTaskId ? s.streamPreviews[detailTaskId] : undefined)
  const streamPreviewSlots = useStore((s) => detailTaskId ? s.streamPreviewSlots[detailTaskId] : undefined)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const lightboxOpen = useStore((s) => Boolean(s.lightboxImageId))
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const openFavoritePicker = useStore((s) => s.openFavoritePicker)
  const privacyMode = useStore((s) => Boolean(s.privacyMode))
  const settings = useStore((s) => s.settings)
  const dismissedCodexCliPrompts = useStore((s) => s.dismissedCodexCliPrompts)

  const [now, setNow] = useState(Date.now())
  const [showRawUrlsModal, setShowRawUrlsModal] = useState(false)
  const [showRawResponseModal, setShowRawResponseModal] = useState(false)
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
  const localCount = task?.status === 'running' ? Math.max(
    task.params.n,
    streamPreviewSrc ? 1 : 0,
    ...Object.entries(streamPreviewSlots ?? {}).filter(([, src]) => src).map(([index]) => Number(index) + 1),
  ) : task?.status === 'done' ? outputSlots.length : 0
  const imageIndex = Math.min(selectedImageIndex, Math.max(0, localCount - 1))
  const galleryTasks = useFilteredGalleryTasks(detailTaskSource === 'gallery' && task?.status === 'done')
  const gallerySlots = useMemo(() => galleryTasks.flatMap((entry) => entry.status === 'done'
    ? getTaskOutputSlots(entry).map((slot, index) => ({
      taskId: entry.id, index, imageId: slot.imageId, outputImageIndex: slot.outputImageIndex,
    }))
    : []), [galleryTasks])
  const galleryIndex = gallerySlots.findIndex((slot) => slot.taskId === detailTaskId && slot.index === imageIndex)
  const navIndex = galleryIndex >= 0 ? galleryIndex : imageIndex
  const navCount = galleryIndex >= 0 ? gallerySlots.length : localCount
  const currentOutputSlot = outputSlots[imageIndex]
  const currentOutputImageId = currentOutputSlot?.imageId || ''
  const images = useTaskImages(task, currentOutputImageId)

  // 大图灯箱在 #app-layer 内，打开灯箱时暂退弹窗层避免遮挡和 inert 锁定
  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(() => setDetailTaskId(null), 'app-dialogs', Boolean(task) && !lightboxOpen && hasDialogRoot)

  const navigate = useCallback((step: -1 | 1) => {
    if (!detailTaskId || navCount < 2) return
    const next = (navIndex + step + navCount) % navCount
    const slot = galleryIndex >= 0 ? gallerySlots[next] : null
    setDetailTaskId(slot?.taskId ?? detailTaskId, detailTaskSource, slot?.index ?? next)
  }, [detailTaskId, detailTaskSource, galleryIndex, gallerySlots, navCount, navIndex, setDetailTaskId])

  useImageNavigationKeys(
    Boolean(task) && !lightboxOpen && navCount > 1,
    navigate,
    hasDialogRoot ? layer : null,
  )

  useEffect(() => {
    if (imageIndex !== selectedImageIndex) setDetailTaskId(detailTaskId, detailTaskSource, imageIndex)
  }, [detailTaskId, detailTaskSource, imageIndex, selectedImageIndex, setDetailTaskId])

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
    return new Date(ts).toLocaleString('zh-CN')
  }

  const elapsed = active ? Math.max(0, now - (task.startedAt ?? task.createdAt)) : task.elapsed
  const seconds = Math.floor((elapsed ?? 0) / 1000)
  const duration = elapsed == null ? null : `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`

  const openOutputImage = () => {
    if (useStore.getState().detailTaskId !== task.id) return
    if (galleryIndex >= 0) {
      const galleryImageSlots = gallerySlots.filter((slot) => slot.imageId)
      const index = galleryImageSlots.indexOf(gallerySlots[galleryIndex])
      if (index >= 0) {
        setLightboxImageId(currentOutputImageId, galleryImageSlots.map((slot) => slot.imageId), null, {}, {
          type: 'gallery',
          originTaskId: task.id,
          index,
          outputs: galleryImageSlots.map(({ taskId, outputImageIndex }) => ({ taskId, outputImageIndex })),
        })
        return
      }
    }
    setLightboxImageId(currentOutputImageId, task.outputImages, null, {}, {
      type: 'output',
      originTaskId: task.id,
      index: currentOutputSlot.outputImageIndex,
      outputs: task.outputImages.map((_, outputImageIndex) => ({ taskId: task.id, outputImageIndex })),
    })
  }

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
      title: '删除任务',
      message: '确定要删除这个任务吗？关联的图片资源也会被清理（如果没有其他任务引用）。',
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
      showToast('提示词已复制', 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage('复制提示词失败', err), 'error')
    }
  }

  const handleShowPromptWarning = () => {
    showCodexCliPrompt(
      true,
      currentRevisedPrompt ? '接口返回的提示词已被改写' : '接口没有返回官方 API 会返回的部分信息',
    )
  }

  const handleCopyInputImage = async () => {
    const imgId = allInputImageIds[0]
    const src = imgId ? images.imageSrcs[imgId] : ''
    if (!src) return
    try {
      await copyImageSourceToClipboard(src)
      showToast('参考图已复制', 'success')
    } catch (err) {
      console.error(err)
      showToast(getClipboardFailureMessage('复制参考图失败', err), 'error')
    }
  }

  const content = (
    <div
      data-no-drag-select
      className={`modal-shell z-50${navCount > 1 ? ' px-12 sm:px-20' : ''}`}
      onClick={() => setDetailTaskId(null)}
    >
      <div className="modal-backdrop" />
      {navCount > 1 && (
        <button
          type="button"
          aria-label="上一项结果"
          aria-keyshortcuts="ArrowLeft"
          className="image-nav-button left-1 h-10 w-10 sm:left-5 sm:h-12 sm:w-12"
          onClick={(e) => {
            e.stopPropagation()
            navigate(-1)
          }}
        >
          <ChevronLeftIcon strokeWidth={3} aria-hidden="true" />
        </button>
      )}
      <div
        className="relative modal-panel max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col md:flex-row z-10 animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex h-14 items-center justify-end px-4 md:hidden">
          <button
            onClick={() => setDetailTaskId(null)}
            className="modal-close"
            aria-label="关闭"
          >
            <CloseIcon className="w-6 h-6" />
          </button>
        </div>

        <TaskMediaViewer
          task={task}
          phase={phase}
          outputSlots={outputSlots}
          imageIndex={imageIndex}
          navIndex={navIndex}
          navCount={navCount}
          onOpenOutput={openOutputImage}
          streamPreviewSrc={streamPreviewSlots?.[imageIndex] || (imageIndex === 0 ? streamPreviewSrc ?? '' : '')}
          previewSrc={images.previewSrc}
          imageRatio={images.imageRatio}
          imageSize={images.imageSize}
          duration={duration}
          rawImageUrls={rawImageUrls}
          onShowUrls={() => setShowRawUrlsModal(true)}
          onShowResponse={() => setShowRawResponseModal(true)}
        />

        {/* 右侧：信息 */}
        <div className="md:w-1/2 w-full p-5 overflow-y-auto overscroll-contain flex flex-col">
          <button
            onClick={() => setDetailTaskId(null)}
            className="modal-close absolute top-3 right-3 hidden z-10 md:block"
            aria-label="关闭"
          >
            <CloseIcon className="w-5 h-5" />
          </button>

          <div data-selectable-text className="flex-1">
            <div className="flex items-center gap-1.5 mb-2">
              <h3 className="text-xs font-medium text-fg-faint uppercase tracking-wider">
                输入内容
              </h3>
              {task.prompt && !showPendingPrompt && (
                <TooltipButton
                  tooltip="复制提示词"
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
                    aria-label="提示词已被改写"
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
                <p className="text-sm text-fg-body">正在生成……</p>
                <p className="mt-1 text-xs text-fg-muted">输入内容将在响应完成时接收</p>
              </div>
            ) : (
              <p className="text-sm text-fg-body leading-relaxed whitespace-pre-wrap mb-4">
                {displayedPrompt || '(无提示词)'}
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
                    参考图
                  </h3>
                  {allInputImageIds.length > 0 && (
                    <TooltipButton
                      tooltip="复制参考图"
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
                                MASK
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
                    {allInputImageIds.length > 0 ? '由模型自主选择，可能包含其他图片' : '由模型自主选择'}
                  </div>
                )}
              </div>
            )}

            <TaskParamSummary task={task} slot={currentOutputSlot} imageSize={images.imageSize} isAgentTask={isAgentTask} />

            <ImageSearchSources grounding={task.searchGrounding} />

            {/* 时间 */}
            <div className={`text-xs text-fg-faint ${isTauri ? 'mb-2' : 'mb-4'}`}>
              <span>创建于 {formatTime(task.createdAt)}</span>
              {task.startedAt != null && task.startedAt > task.createdAt && (
                <span className="relative ml-1 inline-flex align-middle">
                  <button
                    type="button"
                    {...retriedAtTooltip.handlers}
                    className="inline-flex text-fg-faint transition hover:text-fg-secondary"
                    aria-label="查看重试时间"
                  >
                    <InfoCircleIcon className="h-3.5 w-3.5" />
                  </button>
                  <ViewportTooltip visible={retriedAtTooltip.visible} className="whitespace-nowrap">
                    重试于 {formatTime(task.startedAt)}
                  </ViewportTooltip>
                </span>
              )}
              {duration && <span> · 耗时 {duration}</span>}
            </div>

            {/* 仅客户端：任务 ID 和图片 ID，可复制给使用命令行的 AI 工具，让它直接引用图片而不必重新上传 */}
            {isTauri && (
              <div className="mb-2 space-y-0.5 text-xs leading-5 text-fg-faint">
                {[
                  { label: '任务 ID', id: task.id, tooltip: copyTaskIdTooltip },
                  { label: '图片 ID', id: currentOutputImageId, tooltip: copyImageIdTooltip },
                ].filter((item) => item.id).map(({ label, id, tooltip }) => (
                  <div key={label} className="grid min-w-0 grid-cols-[3rem_minmax(0,1fr)_1.5rem] items-center gap-2">
                    <span>{label}</span>
                    <span data-selectable-text className="min-w-0 truncate font-mono">{id}</span>
                    <div className="relative">
                      <button
                        type="button"
                        {...tooltip.handlers}
                        onClick={() => {
                          tooltip.handlers.onClick()
                          copyTextToClipboard(id).then(
                            () => showToast(`${label}已复制`, 'success'),
                            (err) => showToast(getClipboardFailureMessage(`复制${label}失败`, err), 'error'),
                          )
                        }}
                        aria-label={`复制${label}`}
                        className="flex h-5 w-6 items-center justify-center rounded hover:bg-fill hover:text-fg-secondary transition-colors"
                      >
                        <CopyIcon className="h-3.5 w-3.5" />
                      </button>
                      <ViewportTooltip visible={tooltip.visible} className="whitespace-nowrap">
                        复制{label}
                      </ViewportTooltip>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 操作按钮 */}
          <div className="grid grid-cols-4 lg:flex gap-2 pt-4 border-t border-line">
            <button
              onClick={handleReuse}
              className="col-span-2 lg:flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-tint-blue text-tone-blue hover:bg-tint-blue-strong transition text-sm font-medium whitespace-nowrap"
            >
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
              </svg>
              复用配置
            </button>
            <button
              onClick={handleEdit}
              disabled={!task.outputImages.length}
              className="col-span-2 lg:flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-tint-green text-tone-green hover:bg-tint-green-strong disabled:opacity-40 disabled:cursor-not-allowed transition text-sm font-medium whitespace-nowrap"
            >
              <EditIcon className="w-4 h-4 flex-shrink-0" />
              编辑输出
            </button>
            <button
              onClick={handleDelete}
              className={`${privacyMode ? 'col-span-4' : 'col-span-3'} lg:flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-tint-red text-tone-red hover:bg-tint-red-strong transition text-sm font-medium whitespace-nowrap`}
            >
              <TrashIcon className="w-4 h-4 flex-shrink-0" />
              删除任务
            </button>
            {!privacyMode && (
              <TooltipButton
                tooltip={task.isFavorite ? '编辑收藏夹' : '收藏任务'}
                onClick={handleToggleFavorite}
                wrapperClassName="relative col-span-1 lg:flex-none lg:w-11 w-full flex"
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

      {navCount > 1 && (
        <button
          type="button"
          aria-label="下一项结果"
          aria-keyshortcuts="ArrowRight"
          className="image-nav-button right-1 h-10 w-10 sm:right-5 sm:h-12 sm:w-12"
          onClick={(e) => {
            e.stopPropagation()
            navigate(1)
          }}
        >
          <ChevronRightIcon strokeWidth={3} aria-hidden="true" />
        </button>
      )}

      <TaskRawModals
        rawImageUrls={rawImageUrls}
        rawResponsePayload={task.rawResponsePayload}
        showUrls={showRawUrlsModal}
        showResponse={showRawResponseModal}
        onCloseUrls={() => setShowRawUrlsModal(false)}
        onCloseResponse={() => setShowRawResponseModal(false)}
      />
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
