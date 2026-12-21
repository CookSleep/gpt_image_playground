import { useEffect, useMemo, useRef, useState, type ReactNode, type TouchEvent as ReactTouchEvent } from 'react'
import { createPortal } from 'react-dom'
import type { ImageEditNode, ImageEditTree } from '../../lib/imageEditTree'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { useTooltip } from '../../hooks/useTooltip'
import { getImageEditAncestorIds } from '../../lib/imageEditTree'
import { ensureImageCached, ensureImageDimensionsCached, ensureImageThumbnailCached, getCachedImage, subscribeImageThumbnail } from '../../lib/imageCache'
import { getTaskPromptText } from '../../lib/promptImageMentions'
import { formatImageRatio } from '../../lib/size'
import { getTaskOutputSlots } from '../../lib/taskState'
import { useStore } from '../../store'
import { ChevronRightIcon, CloseIcon, GitBranchIcon } from '../icons'
import ViewportTooltip from '../ViewportTooltip'
import { TaskImageStage } from './TaskMediaViewer'
import { t, useLanguage } from '../../lib/i18n'

function useThumbnailSrc(imageId: string) {
  const [thumb, setThumb] = useState({ id: '', src: '' })

  useEffect(() => {
    let cancelled = false
    const unsubscribe = subscribeImageThumbnail(imageId, (thumbnail) => {
      if (!cancelled) setThumb({ id: imageId, src: thumbnail.src })
    })
    ensureImageThumbnailCached(imageId).then((thumbnail) => {
      if (!cancelled && thumbnail) setThumb({ id: imageId, src: thumbnail.src })
    }).catch(() => {})
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [imageId])

  return thumb.id === imageId ? thumb.src : getCachedImage(imageId) ?? ''
}

function Thumb({ imageId, className }: { imageId: string; className: string }) {
  const src = useThumbnailSrc(imageId)
  if (src) return <img src={src} data-image-id={imageId} alt="" draggable={false} className={`${className} object-cover`} />
  return <span className={`${className} block bg-fill`} />
}

/** 仅在文本发生横向或纵向截断时展示气泡，避免未截断内容弹出多余提示 */
function TruncatedText({ text, as = 'span', className }: { text: string; as?: 'p' | 'span'; className: string }) {
  const ref = useRef<HTMLParagraphElement & HTMLSpanElement>(null)
  const lastTouchAtRef = useRef(0)
  const tooltip = useTooltip()

  useEffect(() => {
    tooltip.dismiss()
  }, [text, tooltip.dismiss])

  const isTruncated = () => {
    const el = ref.current
    return Boolean(el && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1))
  }

  const showIfTruncated = () => {
    if (isTruncated()) tooltip.show()
  }

  const handlers = {
    ...tooltip.handlers,
    onMouseEnter: () => {
      // 忽略触屏轻点后浏览器补发的兼容 mouseenter，移动端仅靠长按展开气泡
      if (Date.now() - lastTouchAtRef.current < 800) return
      showIfTruncated()
    },
    onFocus: showIfTruncated,
    onTouchStart: (e: ReactTouchEvent) => {
      lastTouchAtRef.current = Date.now()
      if (!isTruncated()) return
      tooltip.handlers.onTouchStart(e)
    },
  }

  const Tag = as
  return (
    <Tag ref={ref} className={className} {...handlers}>
      {text}
      <ViewportTooltip {...tooltip.tooltipProps} className="max-w-[min(24rem,calc(100vw-1.5rem))] whitespace-pre-wrap break-words">
        {text}
      </ViewportTooltip>
    </Tag>
  )
}

function formatTreeStats(tree: ImageEditTree) {
  const versions = t('imageEditTree.versionCount', { count: tree.totalNodes })
  return tree.branchCount > 1 ? `${versions} · ${t('imageEditTree.branchCount', { count: tree.branchCount })}` : versions
}

function getNodePrompt(node: ImageEditNode) {
  if (!node.task) return t('imageEditTree.sourceImage')
  return getTaskPromptText(node.task.prompt, node.task.inputImageIds.length).trim() || t('imageEditTree.editResult')
}

function formatShortTime(ts: number, language: string) {
  const date = new Date(ts)
  const sameDay = date.toDateString() === new Date().toDateString()
  return date.toLocaleString(language, sameDay
    ? { hour: '2-digit', minute: '2-digit' }
    : { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

const lineClass = (active: boolean) => active
  ? 'z-[1] border-blue-500/70 dark:border-blue-400/70'
  : 'border-line'

export function ImageEditTreeEntry({ tree, onOpen }: { tree: ImageEditTree; onOpen: () => void }) {
  useLanguage()
  return (
    <div className="mb-4">
      <h3 className="text-xs font-medium text-fg-faint uppercase tracking-wider mb-2">{t('imageEditTree.title')}</h3>
      <button
        type="button"
        aria-label={t('imageEditTree.title')}
        onClick={onOpen}
        className="w-full flex items-center justify-between gap-2.5 rounded-lg bg-fill-subtle px-3 py-2 text-left text-xs transition hover:bg-fill"
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <span className="flex shrink-0 -space-x-1.5">
            {tree.previewThumbImageIds.slice(0, 3).map((id) => (
              <Thumb key={id} imageId={id} className="h-6 w-6 rounded-md ring-2 ring-[var(--card)]" />
            ))}
          </span>
          <TruncatedText text={formatTreeStats(tree)} className="min-w-0 truncate font-medium text-fg-body" />
        </span>
        <ChevronRightIcon className="h-4 w-4 shrink-0 text-fg-faint" />
      </button>
    </div>
  )
}

interface ImageEditTreeModalProps {
  tree: ImageEditTree
  onClose: () => void
}

export default function ImageEditTreeModal({ tree, onClose }: ImageEditTreeModalProps) {
  const language = useLanguage()
  const detailTaskSource = useStore((s) => s.detailTaskSource)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(onClose, 'app-dialogs', hasDialogRoot)
  const backdropPointerDown = useRef(false)
  const treeScrollRef = useRef<HTMLDivElement>(null)
  const initialCardRef = useRef<HTMLDivElement>(null)
  const [selection, setSelection] = useState({ nodeId: tree.currentNode.id, imageId: tree.currentImageId })
  const [full, setFull] = useState({ id: '', src: '' })
  const [dims, setDims] = useState({ id: '', ratio: '', size: '' })

  // 任务列表变化后按 id 重新定位选中节点，节点已不存在时回到当前详情
  const selectedNode = useMemo(() => {
    const stack = [tree.root]
    while (stack.length) {
      const node = stack.pop()!
      if (node.id === selection.nodeId) return node
      stack.push(...node.children)
    }
    return tree.currentNode
  }, [tree, selection.nodeId])
  const getDefaultImageId = (node: ImageEditNode) => node.id === tree.currentNode.id ? tree.currentImageId : node.imageIds[0]
  const selectedImageId = selectedNode.imageIds.includes(selection.imageId) ? selection.imageId : getDefaultImageId(selectedNode)
  const selectedImageIndex = selectedNode.imageIds.indexOf(selectedImageId)
  const ancestors = useMemo(() => getImageEditAncestorIds(tree.root, selectedNode.id), [tree.root, selectedNode.id])
  const thumbSrc = useThumbnailSrc(selectedImageId)
  const stageSrc = full.id === selectedImageId ? full.src : thumbSrc
  const selectedTask = selectedNode.task
  const isCurrentSelection = selectedNode.id === tree.currentNode.id && selectedImageId === tree.currentImageId
  const references = selectedNode.referenceImageIds

  useEffect(() => {
    let cancelled = false
    ensureImageCached(selectedImageId).then((src) => {
      if (!cancelled && src) setFull({ id: selectedImageId, src })
    }).catch((err) => console.warn('读取原图失败', selectedImageId, err))
    ensureImageDimensionsCached(selectedImageId).then((size) => {
      if (cancelled || !size) return
      setDims({ id: selectedImageId, ratio: formatImageRatio(size.width, size.height), size: `${size.width}×${size.height}` })
    })
    return () => {
      cancelled = true
    }
  }, [selectedImageId])

  useEffect(() => {
    const container = treeScrollRef.current
    const card = initialCardRef.current
    if (!container || !card) return
    const box = container.getBoundingClientRect()
    const rect = card.getBoundingClientRect()
    container.scrollTop += rect.top - box.top - (box.height - rect.height) / 2
  }, [])

  const select = (node: ImageEditNode, imageId: string) => setSelection({ nodeId: node.id, imageId })

  const openTaskDetail = () => {
    if (!selectedTask) return
    const index = getTaskOutputSlots(selectedTask).findIndex((slot) => slot.imageId === selectedImageId)
    setDetailTaskId(selectedTask.id, detailTaskSource, Math.max(0, index))
    onClose()
  }

  const badgeClass = 'shrink-0 rounded px-1.5 text-[10px] font-medium leading-4'

  const renderCard = (node: ImageEditNode) => {
    const isSelected = node.id === selectedNode.id
    const isCurrent = node.id === tree.currentNode.id
    const batch = node.imageIds.length > 1
    const stateClass = isSelected
      ? 'border-blue-500/60 bg-tint-blue dark:border-blue-400/60'
      : ancestors.has(node.id)
        ? 'border-transparent bg-fill-subtle hover:bg-fill'
        : 'border-transparent hover:bg-fill-subtle'
    const badges = (
      <>
        {!node.parentId && node.task && <span className={`${badgeClass} bg-fill text-fg-muted`}>{t('imageEditTree.sourceImage')}</span>}
        {batch && <span className={`${badgeClass} bg-fill text-fg-muted`}>{t('imageEditTree.imageCount', { count: node.imageIds.length })}</span>}
        {isCurrent && <span className={`${badgeClass} bg-fill-hover text-fg-secondary`}>{t('imageEditTree.currentDetail')}</span>}
        {isSelected && <span className={`${badgeClass} bg-tint-blue-strong text-tone-blue`}>{t('imageEditTree.previewing')}</span>}
      </>
    )
    const subline = node.task
      ? [formatShortTime(node.task.createdAt, language), node.referenceImageIds.length ? t('imageEditTree.extraReferences', { count: node.referenceImageIds.length }) : ''].filter(Boolean).join(' · ')
      : t('imageEditTree.externalSourceHint')

    return (
      <div
        ref={node.id === tree.currentNode.id ? initialCardRef : undefined}
        role="button"
        tabIndex={0}
        aria-current={isSelected || undefined}
        onClick={() => select(node, getDefaultImageId(node))}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
          e.preventDefault()
          select(node, getDefaultImageId(node))
        }}
        className={`cursor-pointer rounded-xl border p-2 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-focus-line ${stateClass}`}
      >
        {batch ? (
          <>
            <div className="flex min-w-0 items-center gap-1.5">
              <TruncatedText text={getNodePrompt(node)} className="min-w-0 truncate text-sm leading-5 text-fg" />
              {badges}
            </div>
            <div className="mt-0.5 truncate text-xs leading-4 text-fg-faint tabular-nums">{subline}</div>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {node.imageIds.map((id, idx) => {
                const active = isSelected && id === selectedImageId
                return (
                  <button
                    key={id}
                    type="button"
                    aria-label={t('imageEditTree.selectOutputImage', { index: idx + 1 })}
                    aria-pressed={active}
                    onClick={(e) => {
                      e.stopPropagation()
                      select(node, id)
                    }}
                    className={`overflow-hidden rounded-lg transition ${active ? 'ring-2 ring-blue-500 ring-offset-1 ring-offset-[var(--surface)]' : 'hover:opacity-80'}`}
                  >
                    <Thumb imageId={id} className="h-9 w-9 rounded-lg md:h-10 md:w-10" />
                  </button>
                )
              })}
            </div>
          </>
        ) : (
          <div className="flex items-start gap-2.5">
            <Thumb imageId={node.imageIds[0]} className="h-9 w-9 shrink-0 rounded-lg md:h-10 md:w-10" />
            <div className="min-w-0 flex-1">
              <div className="flex min-w-0 items-center gap-1.5">
                <TruncatedText text={getNodePrompt(node)} className="min-w-0 truncate text-sm leading-5 text-fg" />
                {badges}
              </div>
              <div className="mt-0.5 truncate text-xs leading-4 text-fg-faint tabular-nums">{subline}</div>
            </div>
          </div>
        )}
      </div>
    )
  }

  // 每个 li 左侧留出缩进槽道，连线只画在槽道内，肘线终点停在子卡片左边缘、对齐缩略图（批量节点为标题行）的垂直中线；
  // 缩进超过上限（桌面第 4 层、移动端第 3 层）后子节点与父节点对齐，改用卡片间的短竖线连接
  const renderChildren = (node: ImageEditNode, depth: number): ReactNode => {
    if (!node.children.length) return null
    const mobileIndent = depth <= 3
    const desktopIndent = depth <= 4
    const pathIndex = node.children.findIndex((child) => ancestors.has(child.id))
    return (
      <ul>
        {node.children.map((child, idx) => (
          <li key={child.id} className={`relative ${mobileIndent ? 'pl-4 pt-1.5' : 'pl-0 pt-2.5'} ${desktopIndent ? 'md:pl-5 md:pt-1.5' : 'md:pl-0 md:pt-2.5'}`}>
            {desktopIndent && (
              <>
                <span
                  aria-hidden
                  className={`${mobileIndent ? '' : 'hidden md:block'} pointer-events-none absolute left-1.5 top-0 w-2.5 rounded-bl-lg border-b border-l md:left-2 md:w-3 ${child.imageIds.length > 1 ? 'h-6' : 'h-8 md:h-[34px]'} ${lineClass(idx === pathIndex)}`}
                />
                {idx < node.children.length - 1 && (
                  <span
                    aria-hidden
                    className={`${mobileIndent ? '' : 'hidden md:block'} pointer-events-none absolute bottom-0 left-1.5 top-0 border-l md:left-2 ${lineClass(idx < pathIndex)}`}
                  />
                )}
              </>
            )}
            {!mobileIndent && (
              <span
                aria-hidden
                className={`${desktopIndent ? 'md:hidden' : ''} pointer-events-none absolute left-6 top-0 h-2.5 border-l ${lineClass(idx === pathIndex)}`}
              />
            )}
            {renderCard(child)}
            {renderChildren(child, depth + 1)}
          </li>
        ))}
      </ul>
    )
  }

  const actionClass = 'col-start-2 row-start-2 flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-3 py-1.5 text-[13px] font-medium transition'

  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-[60] sm:p-6"
      onClick={(e) => {
        e.stopPropagation()
        backdropPointerDown.current = false
      }}
    >
      <div
        className="modal-backdrop"
        onPointerDown={() => {
          backdropPointerDown.current = true
        }}
        onClick={(e) => {
          e.stopPropagation()
          if (backdropPointerDown.current) onClose()
          backdropPointerDown.current = false
        }}
      />
      <div
        className="relative z-10 flex h-[90dvh] max-h-[90dvh] w-full max-w-5xl flex-col overflow-hidden modal-panel animate-modal-in md:h-[min(85vh,680px)]"
        onPointerDown={() => {
          backdropPointerDown.current = false
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-3 md:px-5 md:py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <GitBranchIcon className="h-5 w-5 shrink-0 text-tone-blue" />
            <h3 className="shrink-0 text-base font-bold text-fg">{t('imageEditTree.title')}</h3>
            <TruncatedText text={formatTreeStats(tree)} className="min-w-0 truncate rounded-full bg-fill px-2 py-0.5 text-xs text-fg-muted" />
          </div>
          <button type="button" onClick={onClose} className="modal-close" aria-label={t('common.close')}>
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* 预览：移动端固定在树上方，桌面端位于左栏 */}
          <div className="flex shrink-0 flex-col border-b border-line md:w-[54%] md:border-b-0 md:border-r">
            <TaskImageStage
              className="h-48 sm:h-56 md:h-auto md:min-h-0 md:flex-1"
              src={stageSrc}
              imageId={selectedImageId}
              ratio={dims.id === selectedImageId ? dims.ratio : ''}
              size={dims.id === selectedImageId ? dims.size : ''}
              count={selectedNode.imageIds.length}
              imageIndex={selectedImageIndex}
              setImageIndex={(idx) => select(selectedNode, selectedNode.imageIds[idx])}
              onOpen={() => setLightboxImageId(selectedImageId, selectedNode.imageIds)}
              downloadImageId={selectedImageId}
              downloadAllImageIds={selectedNode.imageIds}
              downloadFileNameBase={selectedTask ? `task-${selectedTask.id}` : `image-${selectedImageId}`}
            />

            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-2 border-t border-line px-3 py-2.5 md:px-4 md:py-3.5">
              <TruncatedText as="p" text={getNodePrompt(selectedNode)} className="col-span-2 line-clamp-2 text-sm leading-5 text-fg-body" />
              <div className="flex min-w-0 items-center gap-1.5 text-xs text-fg-faint">
                {selectedTask ? (
                  <>
                    <span className="shrink-0 tabular-nums">{formatShortTime(selectedTask.createdAt, language)}</span>
                    {selectedTask.apiModel && (
                      <>
                        <span aria-hidden>·</span>
                        <TruncatedText text={selectedTask.apiModel} className="min-w-0 truncate" />
                      </>
                    )}
                    {references.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setLightboxImageId(references[0], references)}
                        className="ml-0.5 flex shrink-0 items-center gap-1 rounded-md bg-fill py-0.5 pl-0.5 pr-1.5 text-fg-muted transition hover:bg-fill-hover"
                      >
                        <Thumb imageId={references[0]} className="h-4 w-4 rounded-sm" />
                        {t('imageEditTree.extraReferences', { count: references.length })}
                      </button>
                    )}
                  </>
                ) : (
                  <TruncatedText text={t('imageEditTree.externalSourceHint')} className="truncate" />
                )}
              </div>
              {selectedTask && (isCurrentSelection ? (
                <button type="button" disabled className={`${actionClass} cursor-default bg-fill text-fg-faint`}>
                  <span className="hidden md:inline">{t('imageEditTree.currentTaskDetail')}</span>
                  <span className="md:hidden">{t('imageEditTree.currentDetail')}</span>
                </button>
              ) : (
                <button type="button" onClick={openTaskDetail} className={`${actionClass} bg-tint-blue text-tone-blue hover:bg-tint-blue-strong`}>
                  <span className="hidden md:inline">{t('imageEditTree.openTaskDetail')}</span>
                  <span className="md:hidden">{t('imageEditTree.openDetailShort')}</span>
                  <ChevronRightIcon className="h-3.5 w-3.5" />
                </button>
              ))}
            </div>
          </div>

          <div ref={treeScrollRef} className="min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden overscroll-contain scroll-smooth p-3 md:w-[46%] md:p-4">
            {renderCard(tree.root)}
            {renderChildren(tree.root, 1)}
          </div>
        </div>
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
