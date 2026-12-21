import { useEffect, useState, type ReactNode } from 'react'
import type { TaskRecord } from '../../types'
import { removeTaskOutput, retryTask, useStore } from '../../store'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { downloadImageEntriesAsZip, downloadImageIds, getDownloadErrorMessage, getImageZipEntries, notifyDownloadResult } from '../../lib/downloadImages'
import type { getTaskLifecycle, getTaskOutputSlots } from '../../lib/taskState'
import { dismissAllTooltips } from '../../lib/tooltipDismiss'
import { CodeIcon, CopyIcon, DownloadIcon, ExclamationIcon, HistoryIcon, ImageIcon, LinkIcon, RefreshIcon, SpinnerIcon, TrashIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { t, translateMessage, useLanguage } from '../../lib/i18n'

interface PaginationProps {
  imageIndex: number
  setImageIndex: (index: number) => void
}

interface TaskImageStageProps extends PaginationProps {
  className: string
  src: string
  imageId: string
  ratio: string
  size: string
  fallbackChip?: ReactNode
  count: number
  onOpen: () => void
  topRightBefore?: ReactNode
  downloadImageId?: string
  downloadAllImageIds?: string[]
  downloadFileNameBase?: string
  children?: ReactNode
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
  onOpenOutput: () => void
  onShowUrls: () => void
  onShowResponse: () => void
}

function Pagination({ imageIndex, setImageIndex, count }: PaginationProps & { count: number }) {
  if (count < 2) return null
  return (
    <>
      <button
        onClick={() => setImageIndex((imageIndex - 1 + count) % count)}
        className="absolute left-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-scrim text-white hover:bg-scrim-strong transition"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
        </svg>
      </button>
      <button
        onClick={() => setImageIndex((imageIndex + 1) % count)}
        className="absolute right-2 top-1/2 -translate-y-1/2 p-1.5 rounded-full bg-scrim text-white hover:bg-scrim-strong transition"
      >
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
        </svg>
      </button>
      <span className="absolute bottom-2 left-1/2 -translate-x-1/2 bg-scrim text-white text-xs px-2 py-0.5 rounded-full">
        {imageIndex + 1} / {count}
      </span>
    </>
  )
}

// 详情与编辑历史共用的图片预览舞台；有 imageId 但原图尚未读取时显示占位图标
export function TaskImageStage({
  className, src, imageId, ratio, size, fallbackChip, count, imageIndex, setImageIndex, onOpen,
  topRightBefore, downloadImageId, downloadAllImageIds, downloadFileNameBase, children,
}: TaskImageStageProps) {
  useLanguage()
  const showToast = useStore((s) => s.showToast)
  const zipDownloadRoutes = useStore((s) => s.settings.zipDownloadRoutes)
  const batchIds = downloadAllImageIds && downloadAllImageIds.length > 1 ? downloadAllImageIds : undefined
  const showTopRight = Boolean(topRightBefore || downloadImageId || batchIds)

  const handleDownloadSingle = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!downloadImageId) return
    try {
      const result = await downloadImageIds([downloadImageId], downloadFileNameBase || `image-${downloadImageId}`)
      notifyDownloadResult(result, showToast, t('common.downloadComplete'))
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const handleDownloadAll = async () => {
    if (!batchIds) return
    try {
      const fileNameBase = downloadFileNameBase || `image-${batchIds[0]}`
      const result = zipDownloadRoutes.includes('task-detail-all')
        ? await downloadImageEntriesAsZip(getImageZipEntries(batchIds, fileNameBase), fileNameBase)
        : await downloadImageIds(batchIds, fileNameBase)
      notifyDownloadResult(result, showToast)
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  return (
    <div className={`relative flex items-center justify-center bg-sunken ${className}`}>
      {showTopRight && (
        <div className="absolute right-3 top-[15px] z-20 flex items-center gap-1.5">
          {topRightBefore}
          {downloadImageId && (
            <TooltipButton
              tooltip={t('common.downloadImage')}
              wrapperClassName="relative group flex"
              onClick={(e) => void handleDownloadSingle(e)}
              className="scrim-btn px-1.5 py-0.5"
            >
              <DownloadIcon className="h-4 w-4" />
            </TooltipButton>
          )}
          {batchIds && (
            <TooltipButton
              tooltip={t('common.downloadAll')}
              wrapperClassName="relative group flex"
              stopPropagation
              onClick={() => void handleDownloadAll()}
              className="scrim-btn pl-1.5 pr-2 py-0.5 gap-0.5"
            >
              <DownloadIcon className="h-4 w-4" />
              <span className="text-[9px] font-bold leading-none mt-[1px]">{t('taskMediaViewer.allOutputsBadge')}</span>
            </TooltipButton>
          )}
        </div>
      )}
      {src ? (
        <>
          <img
            src={src}
            data-image-id={imageId}
            data-output-image-ids={batchIds ? batchIds.join(',') : undefined}
            className="saveable-image max-w-[calc(100%-2rem)] max-h-[calc(100%-2rem)] object-contain cursor-pointer"
            onClick={onOpen}
            alt=""
          />
          <div data-selectable-text className="absolute left-4 top-[15px] flex items-center gap-1.5">
            {ratio && size ? (
              <>
                <span className="scrim-chip text-xs px-2 py-0.5 font-mono">
                  {ratio}
                </span>
                <span className="scrim-chip text-white/90 text-xs px-2 py-0.5 font-medium">
                  {size}
                </span>
              </>
            ) : fallbackChip}
          </div>
        </>
      ) : imageId && <ImageIcon className="w-10 h-10 text-fg-faint" />}
      <Pagination count={count} imageIndex={imageIndex} setImageIndex={setImageIndex} />
      {children}
    </div>
  )
}

export default function TaskMediaViewer({
  task, phase, outputSlots, imageIndex, setImageIndex, previewSrc, imageRatio,
  imageSize, duration, rawImageUrls, onOpenOutput, onShowUrls, onShowResponse,
}: TaskMediaViewerProps) {
  useLanguage()
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const zipDownloadRoutes = useStore((s) => s.settings.zipDownloadRoutes)
  const streamPreviewSrc = useStore((s) => s.streamPreviews[task.id])
  const streamPreviewSlots = useStore((s) => s.streamPreviewSlots[task.id])
  const [streamPreviewLoaded, setStreamPreviewLoaded] = useState(false)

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
      showToast(t('taskMediaViewer.imageLinkCopied'), 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(t('common.copyFailed'), err), 'error')
    }
  }

  const handleCopyError = async () => {
    const errorText = task.error ? translateMessage(task.error) : t('taskMediaViewer.generationFailed')
    try {
      await copyTextToClipboard(errorText)
      showToast(t('common.errorDetailsCopied'), 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(t('taskMediaViewer.couldNotCopyTheErrorDetails'), err), 'error')
    }
  }

  const downloadOriginalOutput = async (e: React.MouseEvent) => {
    e.stopPropagation()
    if (!currentOriginalOutputImageId) return
    try {
      const result = await downloadImageIds([currentOriginalOutputImageId], `task-${task.id}-orig`)
      notifyDownloadResult(result, showToast, t('taskMediaViewer.originalImageDownloaded'))
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const downloadPartialOutputs = async () => {
    if (!streamPartialImageIds.length) return
    try {
      const fileNameBase = `task-${task.id}-partial`
      const result = zipDownloadRoutes.includes('task-detail-partial')
        ? await downloadImageEntriesAsZip(getImageZipEntries(streamPartialImageIds, fileNameBase), fileNameBase)
        : await downloadImageIds(streamPartialImageIds, fileNameBase)
      notifyDownloadResult(result, showToast, (n) => t('taskMediaViewer.downloadedIntermediateImages', { count: n }))
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  return (
    <TaskImageStage
      className="md:w-1/2 w-full h-64 md:h-auto flex-shrink-0 min-h-[16rem]"
      src={task.status === 'done' ? previewSrc : ''}
      imageId={task.status === 'done' ? currentOutputImageId : ''}
      ratio={imageRatio}
      size={imageSize}
      fallbackChip={duration && (
        <span className="scrim-chip flex items-center gap-1 text-xs px-2 py-0.5 font-mono">
          <HistoryIcon className="w-3 h-3" />
          {duration}
        </span>
      )}
      count={task.status === 'done' || task.status === 'running' ? count : 0}
      imageIndex={imageIndex}
      setImageIndex={setImageIndex}
      onOpen={onOpenOutput}
      topRightBefore={task.status === 'done' && currentOutputSlot && outputLen > 1 && (
        <TooltipButton
          tooltip={t('taskMediaViewer.deleteResult')}
          wrapperClassName="relative group flex"
          onClick={() => {
            setConfirmDialog({
              title: t('taskMediaViewer.deleteResult'),
              message: t('taskMediaViewer.deleteThisResult'),
              tone: 'danger',
              awaitAction: true,
              busyText: t('taskMediaViewer.deleting'),
              action: () => removeTaskOutput(task.id, currentOutputSlot),
            })
          }}
          className="scrim-btn px-1.5 py-0.5 hover:text-red-400 transition-colors"
        >
          <TrashIcon className="h-4 w-4" />
        </TooltipButton>
      )}
      downloadImageId={task.status === 'done' && outputLen > 0 ? currentOutputImageId : ''}
      downloadAllImageIds={task.status === 'done' && outputLen > 0 ? task.outputImages : undefined}
      downloadFileNameBase={`task-${task.id}`}
    >
      {task.status === 'done' && previewSrc && currentOriginalOutputImageId && (
        <TooltipButton
          tooltip={t('taskMediaViewer.downloadOriginal')}
          wrapperClassName="absolute bottom-4 right-4 z-20 flex"
          onClick={(e) => void downloadOriginalOutput(e)}
          className="scrim-btn gap-0.5 py-0.5 pl-1.5 pr-2"
        >
          <DownloadIcon className="h-4 w-4" />
          <span className="text-[9px] font-bold leading-none mt-[1px] uppercase">{t('taskMediaViewer.originalBadge')}</span>
        </TooltipButton>
      )}
      {task.status === 'done' && currentOutputSlot && (remoteUrl || currentOutputError) && (
        <div className={`w-full max-w-md px-4 text-center ${remoteUrl ? 'text-tone-amber' : 'text-red-500'}`}>
          <ExclamationIcon className="w-10 h-10 mx-auto mb-2" />
          <p className="text-sm font-medium">{remoteUrl ? t('taskMediaViewer.imageGeneratedButCouldNotBeDownloaded') : t('taskMediaViewer.imageFailed', { value: currentOutputSlot.requestIndex + 1 })}</p>
          {remoteOutput?.downloadError && <p className="mt-2 whitespace-pre-line break-words text-sm">{translateMessage(remoteOutput.downloadError)}</p>}
          {remoteUrl ? (
            <button
              type="button"
              className="mt-2 inline-flex items-center gap-1 text-sm text-tone-blue hover:underline"
              onClick={() => rawImageUrls.length > 1 ? onShowUrls() : copyImageUrl(remoteUrl)}
            >
              <LinkIcon className="h-4 w-4" />{rawImageUrls.length > 1 ? t('taskMediaViewer.viewImageLinks', { rawImageUrlsCount: rawImageUrls.length }) : t('taskMediaViewer.copyImageLink')}
            </button>
          ) : (
            <p className="mt-2 line-clamp-[8] whitespace-pre-line text-sm leading-relaxed break-words">{currentOutputError && translateMessage(currentOutputError)}</p>
          )}
        </div>
      )}
      {(phase === 'running' || phase === 'recovering') && (
        <>
          <div className="scrim-chip absolute left-4 top-4 flex items-center gap-1 text-xs px-2 py-0.5 font-mono">
            <HistoryIcon className="w-3 h-3" />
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
                <SpinnerIcon className="w-10 h-10 text-blue-400 animate-spin" />
              )}
              {streamPreviewLoaded && (
                <span className="absolute top-4 right-4 flex items-center gap-1 rounded bg-blue-500 px-2 py-0.5 text-xs font-medium text-white backdrop-blur-sm">
                  {t('taskMediaViewer.streamingPreview')}
                </span>
              )}
            </>
          )}
        </>
      )}
      {phase === 'recovering' && (
        <div className="w-full max-w-md px-4 text-center">
          <RefreshIcon className="w-10 h-10 text-yellow-400 mx-auto mb-2" />
          <p className="text-sm font-medium text-yellow-500">{t('common.reconnecting')}</p>
        </div>
      )}
      {phase === 'error' && (
        <div className="w-full max-w-md px-4 text-center">
          <ExclamationIcon className="w-10 h-10 text-red-400 mx-auto mb-2" />
          <p
            className="overflow-hidden whitespace-pre-line text-sm leading-relaxed text-red-500 break-words"
            style={{
              display: '-webkit-box',
              WebkitBoxOrient: 'vertical',
              WebkitLineClamp: 10,
            }}
          >
            {task.error ? translateMessage(task.error) : t('taskMediaViewer.generationFailed')}
          </p>
          <div className="mt-3 flex items-center justify-center gap-2">
            <TooltipButton
              tooltip={t('taskMediaViewer.copyErrorDetails')}
              wrapperClassName="relative group"
              onClick={handleCopyError}
              className="inline-flex items-center justify-center rounded-full border border-red-200/80 bg-white/80 px-3 py-1.5 text-red-500 transition hover:bg-danger-hover dark:border-red-400/20 dark:bg-white/[0.04]"
            >
              <CopyIcon className="h-4 w-4" />
            </TooltipButton>
            {task.rawResponsePayload && (
              <TooltipButton
                tooltip={t('taskMediaViewer.viewRawResponse')}
                wrapperClassName="relative group"
                onClick={() => {
                  dismissAllTooltips()
                  onShowResponse()
                }}
                className="inline-flex items-center justify-center rounded-full border border-purple-200/80 bg-tint-purple px-3 py-1.5 text-tone-purple transition hover:bg-tint-purple-strong dark:border-purple-500/20"
              >
                <CodeIcon className="h-4 w-4" />
              </TooltipButton>
            )}
            {rawImageUrls.length > 0 && (
              <TooltipButton
                tooltip={t('taskMediaViewer.copyImageLink')}
                wrapperClassName="relative group"
                onClick={async () => {
                  if (rawImageUrls.length === 1) {
                    await copyImageUrl(rawImageUrls[0])
                  } else {
                    dismissAllTooltips()
                    onShowUrls()
                  }
                }}
                className="inline-flex items-center justify-center rounded-full border border-green-200/80 bg-tint-green px-3 py-1.5 text-tone-green transition hover:bg-tint-green-strong dark:border-green-500/20"
              >
                <LinkIcon className="h-4 w-4" />
              </TooltipButton>
            )}
            {streamPartialImageIds.length > 0 && (
              <TooltipButton
                tooltip={t('taskMediaViewer.downloadIntermediateImages')}
                wrapperClassName="relative group"
                onClick={() => void downloadPartialOutputs()}
                className="inline-flex items-center justify-center rounded-full border border-amber-200/80 bg-tint-amber px-3 py-1.5 text-tone-amber transition hover:bg-tint-amber-strong dark:border-amber-500/20"
              >
                <DownloadIcon className="h-4 w-4" />
              </TooltipButton>
            )}
            <TooltipButton
              tooltip={t('common.retryTask')}
              wrapperClassName="relative group"
              onClick={() => {
                retryTask(task)
                setDetailTaskId(null)
              }}
              className="inline-flex items-center justify-center rounded-full border border-blue-200/80 bg-white/80 px-3 py-1.5 text-blue-500 transition hover:bg-tint-blue dark:border-blue-400/20 dark:bg-white/[0.04] dark:hover:bg-tint-blue"
            >
              <RefreshIcon className="h-4 w-4" />
            </TooltipButton>
          </div>
        </div>
      )}
    </TaskImageStage>
  )
}
