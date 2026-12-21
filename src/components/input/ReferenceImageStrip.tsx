import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { t, translateMessage, useLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import { getImageComments } from '../../lib/promptImageMentions'
import { createMaskPreviewDataUrl } from '../../lib/canvasImage'
import { getSafeBoundingClientRect } from '../../lib/domRect'
import { CommentBadge } from '../CommentMarks'
import { CloseIcon, EyeIcon, TrashIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import ViewportTooltip from '../ViewportTooltip'
import MarkupOverlay from './markupOverlay'

interface Props {
  imagesRef: RefObject<HTMLDivElement | null>
  isMobile: boolean
  mobileCollapsed: boolean
  inputImageLimit: number
  inputLimitHint: string
  maskDisabledReason?: string
  onInsertMention: (index: number) => void
}

export default function ReferenceImageStrip({
  imagesRef, isMobile, mobileCollapsed, inputImageLimit, inputLimitHint, maskDisabledReason, onInsertMention,
}: Props) {
  useLanguage()
  const prompt = useStore((s) => s.prompt)
  const inputImages = useStore((s) => s.inputImages)
  const removeInputImage = useStore((s) => s.removeInputImage)
  const clearInputImages = useStore((s) => s.clearInputImages)
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const maskDraft = useStore((s) => s.maskDraft)
  const moveInputImage = useStore((s) => s.moveInputImage)
  const [imageHintId, setImageHintId] = useState<string | null>(null)
  const [maskPreviewUrl, setMaskPreviewUrl] = useState('')
  const [imageDragIndex, setImageDragIndex] = useState<number | null>(null)
  const [imageDragOverIndex, setImageDragOverIndex] = useState<number | null>(null)
  const [touchDragPreview, setTouchDragPreview] = useState<{ src: string; x: number; y: number } | null>(null)
  const imageDragIndexRef = useRef<number | null>(null)
  const imageTouchDragRef = useRef({ index: null as number | null, startX: 0, startY: 0, moved: false })
  const imageDragOverIndexRef = useRef<number | null>(null)
  const imageDragPreviewRef = useRef<HTMLElement | null>(null)
  const touchSuppressedRef = useRef(false)
  const suppressImageClickUntilRef = useRef(0)
  const suppressImageClick = () => {
    suppressImageClickUntilRef.current = Date.now() + 450
  }
  const isImageClickSuppressed = () => Date.now() < suppressImageClickUntilRef.current
  const imageHintLockedRef = useRef(false)
  const imageHintReleaseRef = useRef<(() => void) | null>(null)
  const imageHintTimerRef = useRef<number | null>(null)
  const maskTargetImage = maskDraft
    ? inputImages.find((img) => img.id === maskDraft.targetImageId) ?? null
    : null
  const referenceImages = maskTargetImage
    ? inputImages.filter((img) => img.id !== maskTargetImage.id)
    : inputImages

  useEffect(() => () => {
    if (imageHintTimerRef.current != null) {
      window.clearTimeout(imageHintTimerRef.current)
    }
    imageHintReleaseRef.current?.()
    imageDragPreviewRef.current?.remove()
  }, [])

  useEffect(() => {
    let cancelled = false
    if (!maskDraft || !maskTargetImage) {
      setMaskPreviewUrl('')
      return
    }

    createMaskPreviewDataUrl(maskTargetImage.dataUrl, maskDraft.maskDataUrl)
      .then((url) => {
        if (!cancelled) setMaskPreviewUrl(url)
      })
      .catch(() => {
        if (!cancelled) setMaskPreviewUrl('')
      })

    return () => {
      cancelled = true
    }
  }, [maskDraft, maskTargetImage?.id, maskTargetImage?.dataUrl])

  const clearImageHintTimer = () => {
    if (imageHintTimerRef.current != null) {
      window.clearTimeout(imageHintTimerRef.current)
      imageHintTimerRef.current = null
    }
  }

  const showImageHint = (id: string) => setImageHintId(id)

  const hideImageHint = () => {
    imageHintLockedRef.current = false
    imageHintReleaseRef.current?.()
    imageHintReleaseRef.current = null
    setImageHintId(null)
    clearImageHintTimer()
  }

  const hideUnlockedImageHint = () => {
    if (!imageHintLockedRef.current) hideImageHint()
  }

  const showImageHintUntilRelease = (id: string) => {
    if (imageHintLockedRef.current) {
      setImageHintId(id)
      return
    }
    imageHintLockedRef.current = true
    setImageHintId(id)
    const release = () => {
      window.removeEventListener('mouseup', release)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('dragend', release)
      if (imageHintReleaseRef.current === release) {
        imageHintReleaseRef.current = null
        imageHintLockedRef.current = false
        setImageHintId(null)
        clearImageHintTimer()
      }
    }
    imageHintReleaseRef.current = release
    window.addEventListener('mouseup', release)
    window.addEventListener('pointerup', release)
    window.addEventListener('dragend', release)
  }
  const getTouchDropIndex = (touch: React.Touch) => {
    const target = document
      .elementFromPoint(touch.clientX, touch.clientY)
      ?.closest<HTMLElement>('[data-input-image-index]')
    if (!target) return null
    const idx = Number(target.dataset.inputImageIndex)
    if (!Number.isInteger(idx)) return null
    const rect = getSafeBoundingClientRect(target)
    if (!rect) return null
    return touch.clientX < rect.left + rect.width / 2 ? idx : idx + 1
  }

  const normalizeImageDropIndex = (idx: number) => {
    const minIdx = maskTargetImage ? 1 : 0
    return Math.max(minIdx, Math.min(inputImages.length, idx))
  }

  const isBeforeMaskDropArea = (clientX: number) => {
    if (!maskTargetImage) return false
    const maskEl = document.querySelector<HTMLElement>('[data-input-image-index="0"]')
    if (!maskEl) return false
    const rect = getSafeBoundingClientRect(maskEl)
    if (!rect) return false
    return clientX < rect.left + rect.width / 2
  }

  const resetImageDrag = () => {
    setImageDragIndex(null)
    setImageDragOverIndex(null)
    imageDragIndexRef.current = null
    imageDragOverIndexRef.current = null
    imageTouchDragRef.current = { index: null, startX: 0, startY: 0, moved: false }
    setTouchDragPreview(null)
    imageDragPreviewRef.current?.remove()
    imageDragPreviewRef.current = null
    hideUnlockedImageHint()
  }

  useEffect(() => {
    if (!touchDragPreview) return
    const previousOverflow = document.body.style.overflow
    const previousOverscroll = document.body.style.overscrollBehavior
    document.body.style.overflow = 'hidden'
    document.body.style.overscrollBehavior = 'none'
    return () => {
      document.body.style.overflow = previousOverflow
      document.body.style.overscrollBehavior = previousOverscroll
    }
  }, [touchDragPreview])

  const getDataTransferDragIndex = (e: React.DragEvent) => {
    const value = e.dataTransfer.getData('text/plain')
    const idx = Number(value)
    return Number.isInteger(idx) ? idx : null
  }

  const setImageDragTarget = (idx: number | null, clientX?: number) => {
    const fromIdx = imageDragIndexRef.current
    if (fromIdx !== null && maskTargetImage && (idx === 0 || (clientX != null && isBeforeMaskDropArea(clientX)))) {
      showImageHint(maskTargetImage.id)
      imageDragOverIndexRef.current = null
      setImageDragOverIndex(null)
      return
    }

    if (fromIdx !== null) hideUnlockedImageHint()
    const normalizedIdx = idx == null ? null : normalizeImageDropIndex(idx)
    const isNoopTarget = fromIdx !== null && normalizedIdx !== null && (normalizedIdx === fromIdx || normalizedIdx === fromIdx + 1)
    const nextIdx = isNoopTarget ? null : normalizedIdx
    imageDragOverIndexRef.current = nextIdx
    setImageDragOverIndex(nextIdx)
  }

  const renderImageThumb = (img: (typeof inputImages)[number], idx: number) => {
    const isMaskTarget = maskDraft?.targetImageId === img.id
    const commentCount = getImageComments(prompt, idx).length
    const overLimit = idx >= inputImageLimit
    const maskUnavailable = isMaskTarget && Boolean(maskDisabledReason)
    const imageHintText = maskUnavailable
      ? t('referenceImageStrip.openTheImagePreviewToRemoveThe', { value: translateMessage(maskDisabledReason ?? '') })
      : overLimit
      ? inputLimitHint
      : isMaskTarget ? t('referenceImageStrip.theMaskedImageMustComeFirst') : ''
    const displaySrc = isMaskTarget && maskPreviewUrl ? maskPreviewUrl : img.dataUrl
    const isImageDragging = imageDragIndex === idx
    const isLast = idx === inputImages.length - 1
    const showDropBefore = imageDragOverIndex === idx && imageDragIndex !== idx
    const showDropAfter = imageDragOverIndex === inputImages.length && isLast && imageDragIndex !== idx

    const handleDragStart = (e: React.DragEvent) => {
      if (isMaskTarget) {
        showImageHintUntilRelease(img.id)
        e.preventDefault()
        return
      }
      hideUnlockedImageHint()
      imageDragIndexRef.current = idx
      setImageDragIndex(idx)
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', String(idx))
      const preview = document.createElement('div')
      preview.style.cssText = 'position:fixed;left:-1000px;top:-1000px;width:52px;height:52px;border-radius:12px;overflow:hidden;box-shadow:0 4px 12px rgba(0,0,0,0.25);'
      const previewImg = document.createElement('img')
      previewImg.src = displaySrc
      previewImg.style.cssText = 'width:52px;height:52px;object-fit:cover;display:block;'
      preview.appendChild(previewImg)
      document.body.appendChild(preview)
      imageDragPreviewRef.current = preview
      e.dataTransfer.setDragImage(preview, 26, 26)
    }

    const handleDragOver = (e: React.DragEvent) => {
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      const fromIdx = imageDragIndexRef.current
      if (fromIdx === null || fromIdx === idx) return
      const rect = getSafeBoundingClientRect(e.currentTarget)
      if (!rect) return
      setImageDragTarget(e.clientX < rect.left + rect.width / 2 ? idx : idx + 1, e.clientX)
    }

    const handleDrop = (e: React.DragEvent) => {
      e.preventDefault()
      const fromIdx = imageDragIndexRef.current ?? getDataTransferDragIndex(e)
      const toIdx = imageDragOverIndexRef.current
      if (fromIdx !== null && toIdx !== null) {
        moveInputImage(fromIdx, toIdx)
      }
      resetImageDrag()
    }

    const handleTouchStart = (e: React.TouchEvent) => {
      clearImageHintTimer()
      touchSuppressedRef.current = false
      suppressImageClickUntilRef.current = 0
      if (imageHintText) {
        imageHintTimerRef.current = window.setTimeout(() => {
          showImageHint(img.id)
          touchSuppressedRef.current = true
        }, 500)
      }
      if (isMaskTarget) {
        const touch = e.touches[0]
        imageTouchDragRef.current = { index: idx, startX: touch.clientX, startY: touch.clientY, moved: false }
        return
      }
      const touch = e.touches[0]
      imageDragIndexRef.current = idx
      imageTouchDragRef.current = { index: idx, startX: touch.clientX, startY: touch.clientY, moved: false }
      setTouchDragPreview(null)
    }

    const handleTouchMove = (e: React.TouchEvent) => {
      const touch = e.touches[0]
      const touchDrag = imageTouchDragRef.current
      if (touchDrag.index === null) return
      const dx = Math.abs(touch.clientX - touchDrag.startX)
      const dy = Math.abs(touch.clientY - touchDrag.startY)
      if (dx <= 6 && dy <= 6) return
      clearImageHintTimer()
      // 纵向滑动交给参考图区滚动，横向起拖才调整图片顺序。
      if (!touchDrag.moved && dy >= dx) {
        resetImageDrag()
        return
      }

      if (isMaskTarget) {
        e.preventDefault()
        touchSuppressedRef.current = true
        showImageHintUntilRelease(img.id)
        return
      }

      touchDrag.moved = true
      setImageHintId(null)
      touchSuppressedRef.current = true
      e.preventDefault()
      setImageDragIndex(touchDrag.index)
      setTouchDragPreview({ src: displaySrc, x: touch.clientX, y: touch.clientY })
      const dropIndex = getTouchDropIndex(touch)
      setImageDragTarget(dropIndex, touch.clientX)
    }

    const handleTouchEnd = (e: React.TouchEvent) => {
      const touchDrag = imageTouchDragRef.current
      clearImageHintTimer()
      if (touchSuppressedRef.current) {
        touchSuppressedRef.current = false
        if (e.cancelable) e.preventDefault()
        suppressImageClick()
      }
      if (touchDrag.index !== null && imageDragOverIndexRef.current !== null) {
        if (e.cancelable) e.preventDefault()
        suppressImageClick()
        moveInputImage(touchDrag.index, imageDragOverIndexRef.current)
      }
      resetImageDrag()
      hideImageHint()
    }

    const handleTouchCancel = () => {
      touchSuppressedRef.current = false
      suppressImageClickUntilRef.current = 0
      hideImageHint()
      resetImageDrag()
    }

    return (
      <div
        key={img.id}
        data-input-image-index={idx}
        className={`relative group inline-block h-[52px] w-[52px] shrink-0 self-start transition-opacity ${isImageDragging ? 'opacity-40' : ''}`}
        style={{ touchAction: 'pan-y' }}
        draggable={!isMobile}
        onMouseEnter={() => { if (imageHintText) showImageHint(img.id) }}
        onMouseLeave={hideUnlockedImageHint}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onDragEnd={resetImageDrag}
        onPointerDown={() => {
          touchSuppressedRef.current = false
          suppressImageClickUntilRef.current = 0
        }}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchCancel}
        onContextMenu={(e) => {
          e.preventDefault()
          touchSuppressedRef.current = true
          suppressImageClick()
          if (isMobile && imageHintText) return
          onInsertMention(idx)
        }}
      >
        <ViewportTooltip
          visible={imageHintId === img.id && Boolean(imageHintText)}
          onDismiss={hideImageHint}
          className="w-max max-w-[calc(100vw-1rem)] break-words whitespace-normal"
        >
          <span className="block max-w-[min(20rem,calc(100vw-40px))]">{imageHintText}</span>
        </ViewportTooltip>
        {showDropBefore && (
          <div className="absolute -left-[5px] top-0 bottom-0 w-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
        )}
        {showDropAfter && (
          <div className="absolute -right-[5px] top-0 bottom-0 w-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
        )}
        <div
          className={`relative w-[52px] h-[52px] rounded-xl overflow-hidden shadow-sm cursor-grab active:cursor-grabbing select-none ${overLimit || maskUnavailable ? 'grayscale opacity-40' : ''} ${
            isMaskTarget || commentCount > 0 || img.markupImageId
              ? 'border-2 border-blue-500'
              : 'border border-line'
          }`}
          onClick={() => {
            if (isImageClickSuppressed()) {
              suppressImageClickUntilRef.current = 0
              return
            }
            setLightboxImageId(img.id, inputImages.map((i) => i.id), prompt, Object.fromEntries(inputImages.map((i) => [i.id, i.markupImageId])), { type: 'input' })
          }}
        >
          {displaySrc && (
            <div className="h-full w-full overflow-hidden">
              <img
                src={displaySrc}
                className="w-full h-full object-cover hover:opacity-90 transition-opacity pointer-events-none"
                alt=""
              />
            </div>
          )}
          {img.markupImageId && <MarkupOverlay key={img.markupImageId} imageId={img.markupImageId} />}
          {isMaskTarget && (
            <span className="img-tag-badge">
              {t('common.maskBadge')}
            </span>
          )}
          {commentCount > 0 && <CommentBadge count={commentCount} className={isMaskTarget ? 'left-1 top-[18px]' : 'left-1 top-1'} />}
          <span className="absolute bottom-1 left-1 flex h-4 w-4 items-center justify-center rounded-full bg-scrim text-[9px] font-semibold text-white backdrop-blur-sm z-10 pointer-events-none">
            {idx + 1}
          </span>
          <button
            className="absolute inset-0 w-full h-full bg-scrim opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center cursor-pointer z-20 focus:outline-none border-none"
            onClick={(e) => {
              e.stopPropagation()
              if (isImageClickSuppressed()) {
                suppressImageClickUntilRef.current = 0
                return
              }
              setLightboxImageId(img.id, inputImages.map((i) => i.id), prompt, Object.fromEntries(inputImages.map((i) => [i.id, i.markupImageId])), { type: 'input' })
            }}
            aria-label={t('referenceImageStrip.viewReferenceImage')}
          >
            <EyeIcon className="w-5 h-5 text-white" />
          </button>
        </div>
        {!isMaskTarget && (
          <span
            className="absolute right-0 top-0 flex h-5 w-5 translate-x-1/2 -translate-y-1/2 cursor-pointer items-center justify-center rounded-full btn-danger opacity-0 shadow-md transition-opacity group-hover:opacity-100 z-30"
            onClick={(e) => {
              e.stopPropagation()
              removeInputImage(idx)
            }}
          >
            <CloseIcon className="w-3 h-3" strokeWidth={2.5} />
          </span>
        )}
      </div>
    )
  }
  const clearAllButton = (
    <TooltipButton
      tooltip={maskTargetImage ? t('referenceImageStrip.clearTheMaskedImageReferenceImagesAnd') : t('referenceImageStrip.clearAllReferenceImages')}
      onClick={() =>
        setConfirmDialog({
          title: maskTargetImage ? t('referenceImageStrip.clearAllInputImages') : t('referenceImageStrip.clearReferenceImages'),
          message: maskTargetImage
            ? t('referenceImageStrip.clearTheMaskedImageReferenceImageS', { count: referenceImages.length })
            : t('referenceImageStrip.clearAllReferenceImages2', { inputImagesCount: inputImages.length }),
          tone: 'danger',
          action: () => clearInputImages(),
        })
      }
      className="w-[52px] h-[52px] rounded-xl border border-dashed border-gray-300 dark:border-white/[0.08] flex flex-col items-center justify-center gap-0.5 text-fg-faint hover:text-tone-red hover:border-red-300 hover:bg-danger-hover transition-all cursor-pointer flex-shrink-0"
    >
      <TrashIcon className="w-4 h-4" />
      <span className="text-[8px] leading-none">{maskTargetImage ? t('referenceImageStrip.clearAll') : t('referenceImageStrip.clear')}</span>
    </TooltipButton>
  )

  if (!inputImages.length) return null

  const thumbs = (
    <div ref={imagesRef} className="mb-3 min-h-0 shrink-0 sm:[contain:inline-size]">
      <div
        className="max-h-[min(140px,25dvh)] sm:max-h-[min(204px,30dvh)] overflow-y-auto overflow-x-hidden overscroll-y-contain custom-scrollbar [scrollbar-gutter:stable]"
        onScroll={hideUnlockedImageHint}
        role="region"
        aria-label={t('common.referenceImages')}
        tabIndex={0}
      >
        <div className="grid grid-cols-[repeat(auto-fill,52px)] justify-between gap-x-2 gap-y-3 p-2.5">
          {inputImages.map((img, idx) => renderImageThumb(img, idx))}
          {clearAllButton}
        </div>
      </div>
      {touchDragPreview?.src && createPortal(
        <div
          className="fixed z-[140] h-[52px] w-[52px] overflow-hidden rounded-xl shadow-xl pointer-events-none opacity-90"
          style={{ left: touchDragPreview.x, top: touchDragPreview.y, transform: 'translate(-50%, -50%)' }}
        >
          <img src={touchDragPreview.src} className="h-full w-full object-cover" alt="" />
        </div>,
        document.body,
      )}
    </div>
  )
  if (!isMobile) return thumbs

  return (
    <>
      <div className={`collapse-section shrink-0${mobileCollapsed ? ' collapsed' : ''}`}>
        <div className="collapse-inner">
          {thumbs}
        </div>
      </div>
      {mobileCollapsed && (
        <div className="text-xs text-fg-faint mb-2 ml-1">
          {maskDraft ? t('referenceImageStrip.maskedImageReferences', { referenceImagesCount: referenceImages.length }) : t('referenceImageStrip.referenceImages', { inputImagesCount: inputImages.length })}
        </div>
      )}
    </>
  )
}
