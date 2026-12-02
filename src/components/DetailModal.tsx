import { useEffect, useState, useMemo, useRef } from 'react'
import { usesResponsesApi } from '../domain/image/modelCatalog'
import { useStore, reuseConfig, editOutputs, removeTask, showCodexCliPrompt, getCodexCliPromptKey } from '../store'
import { useCloseOnEscape } from '../hooks/useCloseOnEscape'
import { usePreventBackgroundScroll } from '../hooks/usePreventBackgroundScroll'
import { useTooltip } from '../hooks/useTooltip'
import { ActualValueBadge } from '../lib/paramDisplay'
import { copyImageSourceToClipboard, copyTextToClipboard, getClipboardFailureMessage } from '../lib/clipboard'
import { isAgentTaskPromptPending } from '../lib/taskPromptDisplay'
import { getTaskLifecycle, getTaskOutputSlots } from '../lib/taskState'
import { getImageComments, getTaskPromptText, replaceImageMentionsForApi } from '../lib/promptImageMentions'
import { isTauri } from '../lib/platform'
import { CloseIcon, CopyIcon, EditIcon, TrashIcon } from './icons'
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
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const openFavoritePicker = useStore((s) => s.openFavoritePicker)
  const privacyMode = useStore((s) => Boolean(s.privacyMode))
  const settings = useStore((s) => s.settings)
  const dismissedCodexCliPrompts = useStore((s) => s.dismissedCodexCliPrompts)

  const [imageIndex, setImageIndex] = useState(0)
  const [now, setNow] = useState(Date.now())
  const [showRawUrlsModal, setShowRawUrlsModal] = useState(false)
  const [showRawResponseModal, setShowRawResponseModal] = useState(false)
  const modalRef = useRef<HTMLDivElement>(null)
  const rawUrlsModalRef = useRef<HTMLDivElement>(null)
  const rawResponseModalRef = useRef<HTMLDivElement>(null)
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
  const currentOutputSlot = outputSlots[imageIndex]
  const currentOutputImageId = currentOutputSlot?.imageId || ''
  const images = useTaskImages(task, currentOutputImageId)

  useCloseOnEscape(Boolean(task), () => setDetailTaskId(null))
  usePreventBackgroundScroll(Boolean(task), [modalRef, rawUrlsModalRef, rawResponseModalRef])

  useEffect(() => {
    setImageIndex(0)
  }, [detailTaskId])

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

  return (
    <div
      data-no-drag-select
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      onClick={() => setDetailTaskId(null)}
    >
      <div className="absolute inset-0 bg-black/20 dark:bg-black/40 backdrop-blur-md animate-overlay-in" />
      <div
        ref={modalRef}
        className="relative bg-white/90 dark:bg-gray-900/90 backdrop-blur-xl border border-white/50 dark:border-white/[0.08] rounded-3xl shadow-[0_8px_40px_rgb(0,0,0,0.12)] dark:shadow-[0_8px_40px_rgb(0,0,0,0.4)] max-w-4xl w-full max-h-[90vh] overflow-hidden flex flex-col md:flex-row z-10 ring-1 ring-black/5 dark:ring-white/10 animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex h-14 items-center justify-end px-4 md:hidden">
          <button
            onClick={() => setDetailTaskId(null)}
            className="p-1 rounded-full hover:bg-gray-100 dark:hover:bg-white/[0.06] transition text-gray-400"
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
          setImageIndex={setImageIndex}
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
            className="absolute top-3 right-3 hidden p-1 rounded-full hover:bg-gray-100 dark:hover:bg-white/[0.06] transition text-gray-400 z-10 md:block"
            aria-label="关闭"
          >
            <CloseIcon className="w-5 h-5" />
          </button>

          <div data-selectable-text className="flex-1">
            <div className="flex items-center gap-1.5 mb-2">
              <h3 className="text-xs font-medium text-gray-400 dark:text-gray-500 uppercase tracking-wider">
                输入内容
              </h3>
              {task.prompt && !showPendingPrompt && (
                <button
                  onClick={handleCopyPrompt}
                  className="p-1 rounded text-gray-400 hover:bg-gray-100 dark:text-gray-500 dark:hover:bg-white/[0.06] transition"
                  title="复制提示词"
                >
                  <CopyIcon className="h-4 w-4" />
                </button>
              )}
              {showPromptWarning && (
                <span className="relative inline-flex">
                  <button
                    type="button"
                    className="p-1 rounded text-amber-500 hover:bg-amber-50 dark:text-yellow-300 dark:hover:bg-yellow-500/10 transition"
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
                <p className="text-sm text-gray-700 dark:text-gray-300">正在生成……</p>
                <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">输入内容将在响应完成时接收</p>
              </div>
            ) : (
              <p className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed whitespace-pre-wrap mb-4">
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
                  <h3 className="text-xs font-medium text-gray-400 dark:text-gray-500 uppercase tracking-wider">
                    参考图
                  </h3>
                  {allInputImageIds.length > 0 && (
                    <button
                      onClick={handleCopyInputImage}
                      className="p-1 rounded text-gray-400 hover:bg-gray-100 dark:text-gray-500 dark:hover:bg-white/[0.06] transition"
                      title="复制参考图"
                    >
                      <CopyIcon className="h-4 w-4" />
                    </button>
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
                              isMaskTarget || commentCount > 0 || markupImageId ? 'border-blue-500 border-2 shadow-sm' : 'border-gray-200 dark:border-white/[0.08]'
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
                              <span className="absolute left-1 top-1 rounded bg-blue-500/90 px-1.5 py-0.5 text-[8px] leading-none text-white font-bold tracking-wider backdrop-blur-sm z-10 pointer-events-none">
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
                  <div className={`${allInputImageIds.length > 0 ? 'mt-2 ' : ''}text-xs text-gray-500 dark:text-gray-400`}>
                    {allInputImageIds.length > 0 ? '由模型自主选择，可能包含其他图片' : '由模型自主选择'}
                  </div>
                )}
              </div>
            )}

            <TaskParamSummary task={task} slot={currentOutputSlot} imageSize={images.imageSize} isAgentTask={isAgentTask} />

            <ImageSearchSources grounding={task.searchGrounding} />

            {/* 时间 */}
            <div className={`text-xs text-gray-400 dark:text-gray-500 ${isTauri ? 'mb-2' : 'mb-4'}`}>
              <span>创建于 {formatTime(task.createdAt)}</span>
              {task.startedAt != null && task.startedAt > task.createdAt && (
                <span className="relative ml-1 inline-flex align-middle">
                  <button
                    type="button"
                    {...retriedAtTooltip.handlers}
                    className="inline-flex text-gray-400 transition hover:text-gray-600 dark:text-gray-500 dark:hover:text-gray-300"
                    aria-label="查看重试时间"
                  >
                    <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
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
              <div className="mb-2 space-y-0.5 text-xs leading-5 text-gray-400 dark:text-gray-500">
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
                        className="flex h-5 w-6 items-center justify-center rounded hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.06] dark:hover:text-gray-300 transition-colors"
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
          <div className="grid grid-cols-4 sm:flex gap-2 pt-4 border-t border-gray-100 dark:border-white/[0.08]">
            <button
              onClick={handleReuse}
              className="col-span-2 sm:flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-500/10 text-blue-600 dark:text-blue-400 hover:bg-blue-100 dark:hover:bg-blue-500/20 transition text-sm font-medium whitespace-nowrap"
            >
              <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
              </svg>
              复用配置
            </button>
            <button
              onClick={handleEdit}
              disabled={!task.outputImages.length}
              className="col-span-2 sm:flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-green-50 dark:bg-green-500/10 text-green-600 dark:text-green-400 hover:bg-green-100 dark:hover:bg-green-500/20 disabled:opacity-40 disabled:cursor-not-allowed transition text-sm font-medium whitespace-nowrap"
            >
              <EditIcon className="w-4 h-4 flex-shrink-0" />
              编辑输出
            </button>
            <button
              onClick={handleDelete}
              className={`${privacyMode ? 'col-span-4' : 'col-span-3'} sm:flex-1 flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-red-50 dark:bg-red-500/10 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-500/20 transition text-sm font-medium whitespace-nowrap`}
            >
              <TrashIcon className="w-4 h-4 flex-shrink-0" />
              删除任务
            </button>
            {!privacyMode && (
              <button
                onClick={handleToggleFavorite}
                className={`col-span-1 sm:flex-none sm:w-11 w-full flex items-center justify-center rounded-xl transition ${
                  task.isFavorite
                    ? 'bg-yellow-50 text-yellow-500 hover:bg-yellow-100 dark:bg-yellow-500/10 dark:hover:bg-yellow-500/20'
                    : 'bg-gray-50 text-gray-400 hover:bg-yellow-50 hover:text-yellow-500 dark:bg-white/[0.04] dark:hover:bg-yellow-500/10'
                }`}
                title={task.isFavorite ? '编辑收藏夹' : '收藏任务'}
              >
                <svg className="w-5 h-5" fill={task.isFavorite ? 'currentColor' : 'none'} stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11.049 2.927c.3-.921 1.603-.921 1.902 0l1.519 4.674a1 1 0 00.95.69h4.915c.969 0 1.371 1.24.588 1.81l-3.976 2.888a1 1 0 00-.363 1.118l1.518 4.674c.3.922-.755 1.688-1.538 1.118l-3.976-2.888a1 1 0 00-1.176 0l-3.976 2.888c-.783.57-1.838-.197-1.538-1.118l1.518-4.674a1 1 0 00-.363-1.118l-3.976-2.888c-.784-.57-.38-1.81.588-1.81h4.914a1 1 0 00.951-.69l1.519-4.674z" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>

      <TaskRawModals
        rawImageUrls={rawImageUrls}
        rawResponsePayload={task.rawResponsePayload}
        showUrls={showRawUrlsModal}
        showResponse={showRawResponseModal}
        urlsRef={rawUrlsModalRef}
        responseRef={rawResponseModalRef}
        onCloseUrls={() => setShowRawUrlsModal(false)}
        onCloseResponse={() => setShowRawResponseModal(false)}
      />
    </div>
  )
}
