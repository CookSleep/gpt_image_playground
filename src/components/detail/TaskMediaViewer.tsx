import { useEffect, useState } from 'react'
import type { TaskRecord } from '../../types'
import { removeTaskOutput, retryTask, useStore } from '../../store'
import { useTooltip } from '../../hooks/useTooltip'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { downloadImageEntriesAsZip, downloadImageIds, getDownloadErrorMessage, getImageZipEntries, withSaveLocation } from '../../lib/downloadImages'
import type { getTaskLifecycle, getTaskOutputSlots } from '../../lib/taskState'
import { dismissAllTooltips } from '../../lib/tooltipDismiss'
import { CodeIcon, CopyIcon, DownloadIcon, ExclamationIcon, LinkIcon, TrashIcon } from '../icons'
import ViewportTooltip from '../ViewportTooltip'

interface PaginationProps {
  imageIndex: number
  setImageIndex: (index: number) => void
}

interface TaskMediaViewerProps extends PaginationProps {
  task: TaskRecord
  phase: ReturnType<typeof getTaskLifecycle>
  outputSlots: ReturnType<typeof getTaskOutputSlots>
  previewSrc: string
  imageRatio: string
  imageSize: string
  duration: string | null
  rawImageUrls: string[]
  onShowUrls: () => void
  onShowResponse: () => void
}

function Pagination({ imageIndex, setImageIndex, count }: PaginationProps & { count: number }) {
  if (count < 2) return null
  return (
    <>
      <button
        onClick={() => setImageIndex((imageIndex - 1 + count) % count)}
        className="absolute left-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-black/30 text-white hover:bg-black/50 transition"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
      </button>
      <button
        onClick={() => setImageIndex((imageIndex + 1) % count)}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-black/30 text-white hover:bg-black/50 transition"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>
      <span className="absolute bottom-2 left-1/2 -translate-x-1/2 bg-black/50 text-white text-xs px-2 py-0.5 rounded-full">
        {imageIndex + 1} / {count}
      </span>
    </>
  )
}

export default function TaskMediaViewer({
  task, phase, outputSlots, imageIndex, setImageIndex, previewSrc, imageRatio,
  imageSize, duration, rawImageUrls, onShowUrls, onShowResponse,
}: TaskMediaViewerProps) {
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const zipDownloadRoutes = useStore((s) => s.settings.zipDownloadRoutes)
  const streamPreviewSrc = useStore((s) => s.streamPreviews[task.id])
  const streamPreviewSlots = useStore((s) => s.streamPreviewSlots[task.id])
  const [streamPreviewLoaded, setStreamPreviewLoaded] = useState(false)
  const copyErrorTooltip = useTooltip()
  const copyRawUrlsTooltip = useTooltip()
  const viewRawResponseTooltip = useTooltip()
  const downloadPartialImagesTooltip = useTooltip()
  const retryTooltip = useTooltip()
  const downloadImageTooltip = useTooltip()
  const deleteOutputTooltip = useTooltip()
  const downloadOriginalImageTooltip = useTooltip()
  const downloadAllTooltip = useTooltip()

  const currentOutputSlot = outputSlots[imageIndex]
  const currentOutputImageId = currentOutputSlot?.imageId || ''
  const originalIndex = currentOutputSlot?.outputImageIndex ?? -1
  const currentOriginalOutputImageId = originalIndex >= 0 ? task.transparentOriginalImages?.[originalIndex] : ''
  const remoteOutput = currentOutputSlot?.remoteOutput
  const remoteUrl = remoteOutput?.url
  const currentOutputError = currentOutputSlot?.error || ''
  const outputLen = outputSlots.length
  const streamPartialImageIds = task.streamPartialImageIds ?? []
  const streamPreviewLen = Math.max(
    task.status === 'running' ? task.params.n : 0,
    streamPreviewSrc ? 1 : 0,
    ...Object.entries(streamPreviewSlots ?? {}).filter(([, src]) => src).map(([index]) => Number(index) + 1),
  )
  const currentStreamPreviewSrc = streamPreviewSlots?.[imageIndex] || (imageIndex === 0 ? streamPreviewSrc : '')
  const count = task.status === 'running' ? streamPreviewLen : outputLen

  useEffect(() => {
    if (count > 0 && imageIndex >= count) setImageIndex(count - 1)
  }, [count, imageIndex, setImageIndex])

  useEffect(() => {
    setStreamPreviewLoaded(false)
  }, [currentStreamPreviewSrc, task.id, imageIndex])

  const copyImageUrl = async (url: string) => {
    try {
      await copyTextToClipboard(url)
      showToast('图片链接已复制', 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage('复制失败', err), 'error')
    }
  }

  const handleCopyError = async () => {
    const errorText = task.error || '生成失败'
    try {
      await copyTextToClipboard(errorText)
      showToast('完整报错已复制', 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage('复制报错失败', err), 'error')
    }
  }

  const downloadOutput = async (e: React.MouseEvent, original = false) => {
    e.stopPropagation()
    const id = original ? currentOriginalOutputImageId : currentOutputImageId
    if (!id) return
    try {
      const result = await downloadImageIds([id], `task-${task.id}${original ? '-orig' : ''}`)
      if (result.canceled) return
      if (result.successCount === 0) {
        showToast(getDownloadErrorMessage(result.error), 'error')
      } else {
        showToast(withSaveLocation(original ? '原图下载成功' : '下载成功', result.location), 'success')
      }
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const downloadBatch = async (route: 'task-detail-all' | 'task-detail-partial') => {
    const partial = route === 'task-detail-partial'
    const ids = partial ? streamPartialImageIds : task.outputImages
    if (!ids.length) return
    try {
      const fileNameBase = `task-${task.id}${partial ? '-partial' : ''}`
      const result = zipDownloadRoutes.includes(route)
        ? await downloadImageEntriesAsZip(getImageZipEntries(ids, fileNameBase), fileNameBase)
        : await downloadImageIds(ids, fileNameBase)
      if (result.canceled) return
      if (result.successCount === 0) {
        showToast(getDownloadErrorMessage(result.error), 'error')
      } else if (result.failCount > 0) {
        showToast(`部分下载失败：成功 ${result.successCount}，失败 ${result.failCount}`, 'error')
      } else {
        const message = partial ? `下载成功：${result.successCount} 张中间步骤图`
          : result.successCount > 1 ? `下载成功：${result.successCount} 张图片` : '下载成功'
        showToast(withSaveLocation(message, result.location), 'success')
      }
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  return (
    <div className="md:w-1/2 w-full h-64 md:h-auto bg-gray-100 dark:bg-black/20 relative flex items-center justify-center flex-shrink-0 min-h-[16rem]">
      {task.status === 'done' && outputLen > 0 && (
        <div className="absolute right-3 top-[15px] z-20 flex items-center gap-1.5">
          {currentOutputSlot && outputLen > 1 && (
            <div className="relative group flex">
              <button
                type="button"
                {...deleteOutputTooltip.handlers}
                onClick={() => {
                  deleteOutputTooltip.handlers.onClick()
                  setConfirmDialog({
                    title: '删除结果',
                    message: '确定要删除这个结果吗？',
                    awaitAction: true,
                    busyText: '删除中…',
                    action: () => removeTaskOutput(task.id, currentOutputSlot),
                  })
                }}
                className="flex items-center justify-center px-1.5 py-0.5 bg-black/50 text-white rounded backdrop-blur-sm hover:bg-black/70 hover:text-red-400 transition-colors focus:outline-none focus:ring-1 focus:ring-white/50"
                aria-label="删除结果"
              >
                <TrashIcon className="h-4 w-4" />
              </button>
              <ViewportTooltip visible={deleteOutputTooltip.visible} className="whitespace-nowrap">
                删除结果
              </ViewportTooltip>
            </div>
          )}
          {currentOutputImageId && (
            <div className="relative group flex">
              <button
                type="button"
                {...downloadImageTooltip.handlers}
                onClick={(e) => {
                  downloadImageTooltip.handlers.onClick()
                  void downloadOutput(e)
                }}
                className="flex items-center justify-center px-1.5 py-0.5 bg-black/50 text-white rounded backdrop-blur-sm hover:bg-black/70 transition focus:outline-none focus:ring-1 focus:ring-white/50"
                aria-label="下载图片"
              >
                <DownloadIcon className="h-4 w-4" />
              </button>
              <ViewportTooltip visible={downloadImageTooltip.visible} className="whitespace-nowrap">
                下载图片
              </ViewportTooltip>
            </div>
          )}
          {task.outputImages.length > 1 && (
            <div className="relative group flex">
              <button
                type="button"
                {...downloadAllTooltip.handlers}
                onClick={(e) => {
                  downloadAllTooltip.handlers.onClick()
                  e.stopPropagation()
                  void downloadBatch('task-detail-all')
                }}
                className="flex items-center justify-center pl-1.5 pr-2 py-0.5 gap-0.5 bg-black/50 text-white rounded backdrop-blur-sm hover:bg-black/70 transition focus:outline-none focus:ring-1 focus:ring-white/50"
                aria-label="下载全部"
              >
                <DownloadIcon className="h-4 w-4" />
                <span className="text-[9px] font-bold leading-none mt-[1px]">ALL</span>
              </button>
              <ViewportTooltip visible={downloadAllTooltip.visible} className="whitespace-nowrap">
                下载全部
              </ViewportTooltip>
            </div>
          )}
        </div>
      )}
      {task.status === 'done' && outputLen > 0 && previewSrc && (
        <>
          <img
            src={previewSrc}
            data-image-id={currentOutputImageId}
            className="saveable-image max-w-[calc(100%-2rem)] max-h-[calc(100%-2rem)] object-contain cursor-pointer"
            onClick={() =>
              setLightboxImageId(currentOutputImageId, task.outputImages)
            }
            alt=""
          />
          <div data-selectable-text className="absolute left-4 top-[15px] flex items-center gap-1.5">
            {imageRatio && imageSize ? (
              <>
                <span className="bg-black/50 text-white text-xs px-2 py-0.5 rounded backdrop-blur-sm font-mono">
                  {imageRatio}
                </span>
                <span className="bg-black/50 text-white/90 text-xs px-2 py-0.5 rounded backdrop-blur-sm font-medium">
                  {imageSize}
                </span>
              </>
            ) : (
              duration && (
                <span className="flex items-center gap-1 bg-black/50 text-white text-xs px-2 py-0.5 rounded backdrop-blur-sm font-mono">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  {duration}
                </span>
              )
            )}
          </div>
          <Pagination count={outputLen} imageIndex={imageIndex} setImageIndex={setImageIndex} />
          {currentOriginalOutputImageId && (
            <div className="absolute bottom-4 right-4 z-20 flex">
              <button
                type="button"
                {...downloadOriginalImageTooltip.handlers}
                onClick={(e) => {
                  downloadOriginalImageTooltip.handlers.onClick()
                  void downloadOutput(e, true)
                }}
                className="flex items-center justify-center gap-0.5 rounded bg-black/50 py-0.5 pl-1.5 pr-2 text-white backdrop-blur-sm transition hover:bg-black/70 focus:outline-none focus:ring-1 focus:ring-white/50"
                aria-label="下载原图"
              >
                <DownloadIcon className="h-4 w-4" />
                <span className="text-[9px] font-bold leading-none mt-[1px] uppercase">orig</span>
              </button>
              <ViewportTooltip visible={downloadOriginalImageTooltip.visible} className="whitespace-nowrap">
                下载原图
              </ViewportTooltip>
            </div>
          )}
        </>
      )}
      {task.status === 'done' && currentOutputSlot && (remoteUrl || currentOutputError) && (
        <div className={`w-full max-w-md px-4 text-center ${remoteUrl ? 'text-amber-600 dark:text-amber-400' : 'text-red-500'}`}>
          <ExclamationIcon className="w-10 h-10 mx-auto mb-2" />
          <p className="text-sm font-medium">{remoteUrl ? '图片已生成，未能下载' : `第 ${currentOutputSlot.requestIndex + 1} 张生成失败`}</p>
          {remoteOutput?.downloadError && <p className="mt-2 whitespace-pre-line break-words text-sm">{remoteOutput.downloadError}</p>}
          {remoteUrl ? (
            <button
              type="button"
              className="mt-2 inline-flex items-center gap-1 text-sm text-blue-600 hover:underline dark:text-blue-400"
              onClick={() => rawImageUrls.length > 1 ? onShowUrls() : copyImageUrl(remoteUrl)}
            >
              <LinkIcon className="h-4 w-4" />{rawImageUrls.length > 1 ? `查看图片链接（${rawImageUrls.length}）` : '复制图片链接'}
            </button>
          ) : (
            <p className="mt-2 line-clamp-[8] whitespace-pre-line text-sm leading-6 break-words">{currentOutputError}</p>
          )}
          <Pagination count={outputLen} imageIndex={imageIndex} setImageIndex={setImageIndex} />
        </div>
      )}
      {(phase === 'running' || phase === 'recovering') && (
        <>
          <div className="absolute left-4 top-4 flex items-center gap-1 bg-black/50 text-white text-xs px-2 py-0.5 rounded backdrop-blur-sm font-mono">
            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            {duration}
          </div>
          {task.status === 'running' && (
            <>
              {currentStreamPreviewSrc ? (
                <img
                  src={currentStreamPreviewSrc}
                  className={`max-w-[calc(100%-2rem)] max-h-[calc(100%-2rem)] object-contain ${streamPreviewLoaded ? '' : 'hidden'}`}
                  alt=""
                  onLoad={() => setStreamPreviewLoaded(true)}
                  onError={() => setStreamPreviewLoaded(false)}
                />
              ) : null}
              {(!currentStreamPreviewSrc || !streamPreviewLoaded) && (
                <svg className="w-10 h-10 text-blue-400 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                </svg>
              )}
              {streamPreviewLoaded && (
                <span className="absolute top-4 right-4 flex items-center gap-1 rounded bg-blue-500 px-2 py-0.5 text-xs font-medium text-white backdrop-blur-sm">
                  流式预览
                </span>
              )}
              <Pagination count={streamPreviewLen} imageIndex={imageIndex} setImageIndex={setImageIndex} />
            </>
          )}
        </>
      )}
      {phase === 'recovering' && (
        <div className="w-full max-w-md px-4 text-center">
          <svg className="w-10 h-10 text-yellow-400 mx-auto mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          <p className="text-sm font-medium text-yellow-500">重连中</p>
        </div>
      )}
      {phase === 'error' && (
        <div className="w-full max-w-md px-4 text-center">
          <svg className="w-10 h-10 text-red-400 mx-auto mb-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
          </svg>
          <p
            className="overflow-hidden whitespace-pre-line text-sm leading-6 text-red-500 break-words"
            style={{
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 10,
            }}
          >
            {task.error || '生成失败'}
          </p>
          <div className="mt-3 flex items-center justify-center gap-2">
            <div className="relative group">
              <button
                type="button"
                {...copyErrorTooltip.handlers}
                onClick={() => {
                  copyErrorTooltip.handlers.onClick()
                  handleCopyError()
                }}
                className="inline-flex items-center justify-center rounded-full border border-red-200/80 bg-white/80 px-3 py-1.5 text-red-500 transition hover:bg-red-500/[0.1] dark:border-red-400/20 dark:bg-white/[0.04] dark:hover:bg-red-500/[0.16]"
                aria-label="复制完整报错"
              >
                <CopyIcon className="h-4 w-4" />
              </button>
              <ViewportTooltip visible={copyErrorTooltip.visible} className="whitespace-nowrap">
                复制完整报错
              </ViewportTooltip>
            </div>
            {task.rawResponsePayload && (
              <div className="relative group">
                <button
                  type="button"
                  {...viewRawResponseTooltip.handlers}
                  onClick={() => {
                    dismissAllTooltips()
                    onShowResponse()
                  }}
                  className="inline-flex items-center justify-center rounded-full border border-purple-200/80 bg-purple-50 px-3 py-1.5 text-purple-600 transition hover:bg-purple-100 dark:border-purple-500/20 dark:bg-purple-500/10 dark:text-purple-400 dark:hover:bg-purple-500/20"
                  aria-label="查看原始响应"
                >
                  <CodeIcon className="h-4 w-4" />
                </button>
                <ViewportTooltip visible={viewRawResponseTooltip.visible} className="whitespace-nowrap">
                  查看原始响应
                </ViewportTooltip>
              </div>
            )}
            {rawImageUrls.length > 0 && (
              <div className="relative group">
                <button
                  type="button"
                  {...copyRawUrlsTooltip.handlers}
                  onClick={async () => {
                    if (rawImageUrls.length === 1) {
                      copyRawUrlsTooltip.handlers.onClick()
                      await copyImageUrl(rawImageUrls[0])
                    } else {
                      dismissAllTooltips()
                      onShowUrls()
                    }
                  }}
                  className="inline-flex items-center justify-center rounded-full border border-green-200/80 bg-green-50 px-3 py-1.5 text-green-600 transition hover:bg-green-100 dark:border-green-500/20 dark:bg-green-500/10 dark:text-green-400 dark:hover:bg-green-500/20"
                  aria-label="复制图片链接"
                >
                  <LinkIcon className="h-4 w-4" />
                </button>
                <ViewportTooltip visible={copyRawUrlsTooltip.visible} className="whitespace-nowrap">
                  复制图片链接
                </ViewportTooltip>
              </div>
            )}
            {streamPartialImageIds.length > 0 && (
              <div className="relative group">
                <button
                  type="button"
                  {...downloadPartialImagesTooltip.handlers}
                  onClick={() => {
                    downloadPartialImagesTooltip.handlers.onClick()
                    void downloadBatch('task-detail-partial')
                  }}
                  className="inline-flex items-center justify-center rounded-full border border-amber-200/80 bg-amber-50 px-3 py-1.5 text-amber-600 transition hover:bg-amber-100 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-400 dark:hover:bg-amber-500/20"
                  aria-label="下载中间步骤图"
                >
                  <DownloadIcon className="h-4 w-4" />
                </button>
                <ViewportTooltip visible={downloadPartialImagesTooltip.visible} className="whitespace-nowrap">
                  下载中间步骤图
                </ViewportTooltip>
              </div>
            )}
            <div className="relative group">
              <button
                type="button"
                {...retryTooltip.handlers}
                onClick={() => {
                  retryTooltip.handlers.onClick()
                  retryTask(task)
                  setDetailTaskId(null)
                }}
                className="inline-flex items-center justify-center rounded-full border border-blue-200/80 bg-white/80 px-3 py-1.5 text-blue-500 transition hover:bg-blue-50 dark:border-blue-400/20 dark:bg-white/[0.04] dark:hover:bg-blue-500/10"
                aria-label="重试任务"
              >
                <svg className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </button>
              <ViewportTooltip visible={retryTooltip.visible} className="whitespace-nowrap">
                重试任务
              </ViewportTooltip>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
