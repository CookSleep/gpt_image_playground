import React, { useEffect, useState, useRef } from 'react'
import { createPortal } from 'react-dom'
import { getAppLayer, getTopDialog } from '../lib/dialogLayers'
import { useStore, addImageFromUrl } from '../store'
import { canCopyImageToClipboard, copyImageSourceToClipboard, getClipboardFailureMessage } from '../lib/clipboard'
import { downloadImageEntriesAsZip, downloadImageIds, formatExportFileTime, getDownloadErrorMessage, getImageZipEntries, notifyDownloadResult } from '../lib/downloadImages'
import { suppressGlobalClicks } from '../lib/clickSuppression'
import { ensureImageCached } from '../lib/imageCache'
import { isIOS } from '../lib/platform'
import { CopyIcon, DownloadIcon, EditIcon } from './icons'
import { t, translateError, useLanguage } from '../lib/i18n'

export default function ImageContextMenu() {
  useLanguage()
  const [menuInfo, setMenuInfo] = useState<{ layer: Element; src: string; imageId?: string; outputImageIds: string[]; canCopyImage: boolean; x: number; y: number } | null>(null)
  const showToast = useStore((s) => s.showToast)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setLightboxImageId = useStore((s) => s.setLightboxImageId)
  const setMaskEditorImageId = useStore((s) => s.setMaskEditorImageId)
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (isEmbeddedPage()) return

    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement
      if (target && target.tagName === 'IMG') {
        const imgTarget = target as HTMLImageElement
        // 忽略没有 src 或空的 img
        if (!imgTarget.src) return

        // iOS 触控设备上，放行原生长按菜单（以支持原生保存图片）
        const isTouch = window.matchMedia('(pointer: coarse)').matches
        if (isIOS && isTouch) return

        const canCopyImage = canCopyImageToClipboard()
        // 非安全上下文没有图片剪贴板 API；原图区域放行原生菜单，缩略图仍保留下载/编辑能力。
        if (!canCopyImage && imgTarget.classList.contains('object-contain')) return

        e.preventDefault()
        setMenuInfo({
          layer: getTopDialog() ?? getAppLayer(),
          src: imgTarget.src,
          imageId: imgTarget.dataset.imageId,
          outputImageIds: imgTarget.dataset.outputImageIds?.split(',').filter(Boolean) ?? [],
          canCopyImage,
          x: e.clientX,
          y: e.clientY,
        })
      }
    }

    // 监听全局 contextmenu，兼容桌面端右键和大部分移动端长按
    window.addEventListener('contextmenu', onContextMenu)
    return () => {
      window.removeEventListener('contextmenu', onContextMenu)
    }
  }, [])

  // 点击其他地方、滚动或缩放时关闭菜单
  useEffect(() => {
    if (!menuInfo) return
    const close = (e: Event) => {
      if (menuRef.current && e.target instanceof Node && menuRef.current.contains(e.target)) {
        return
      }
      if (menuInfo.layer !== (getTopDialog() ?? getAppLayer())) {
        setMenuInfo(null)
        return
      }
      if (e.type === 'touchstart' && e.target instanceof Element && e.target.closest('[data-lightbox-root]')) {
        // 收起菜单的触摸不启动全屏手势，也不合成点击。
        e.stopPropagation()
        if (e.cancelable) e.preventDefault()
        else suppressGlobalClicks()
      } else if (e.type === 'mousedown' || e.type === 'touchstart') {
        suppressGlobalClicks()
      }
      setMenuInfo(null)
    }
    const unsubscribe = useStore.subscribe((state, prev) => {
      if (state.appMode !== prev.appMode || state.detailTaskId !== prev.detailTaskId
        || state.detailTaskImageIndex !== prev.detailTaskImageIndex || state.lightboxImageId !== prev.lightboxImageId) {
        setMenuInfo(null)
      }
    })
    window.addEventListener('mousedown', close, { capture: true })
    window.addEventListener('touchstart', close, { capture: true, passive: false })
    window.addEventListener('wheel', close, { capture: true })
    window.addEventListener('scroll', close, { capture: true })
    window.addEventListener('resize', close)
    return () => {
      unsubscribe()
      window.removeEventListener('mousedown', close, { capture: true })
      window.removeEventListener('touchstart', close, { capture: true })
      window.removeEventListener('wheel', close, { capture: true })
      window.removeEventListener('scroll', close, { capture: true })
      window.removeEventListener('resize', close)
    }
  }, [menuInfo])

  if (!menuInfo) return null

  const getOriginalImageSrc = async () => {
    if (!menuInfo.imageId) return menuInfo.src
    return await ensureImageCached(menuInfo.imageId) ?? menuInfo.src
  }

  const handleCopy = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setMenuInfo(null)
    try {
      await copyImageSourceToClipboard(getOriginalImageSrc())
      showToast(t('imageContextMenu.imageCopied'), 'success')
    } catch (err) {
      console.error(err)
      showToast(getClipboardFailureMessage(t('common.copyFailed'), err), 'error')
    }
  }

  const handleDownload = async (e: React.MouseEvent) => {
    e.stopPropagation()
    const imageId = menuInfo.imageId
    const src = menuInfo.src
    setMenuInfo(null)

    try {
      let fileNameBase = ''
      if (imageId) {
        const tasks = useStore.getState().tasks
        const matchedTask = tasks.find(t => t.outputImages?.includes(imageId))
        if (matchedTask) {
          fileNameBase = `task-${matchedTask.id}`
        } else {
          fileNameBase = `image-${imageId}`
        }
      } else {
        const timeStr = formatExportFileTime(new Date())
        fileNameBase = `image-${timeStr}`
      }

      const result = await downloadImageIds([imageId || src], fileNameBase)
      notifyDownloadResult(result, showToast, t('common.downloadComplete'))
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const handleDownloadAll = async (e: React.MouseEvent) => {
    e.stopPropagation()
    const outputImageIds = menuInfo.outputImageIds
    setMenuInfo(null)
    if (outputImageIds.length <= 1) return

    try {
      let fileNameBase = ''
      if (outputImageIds[0]) {
        const tasks = useStore.getState().tasks
        const matchedTask = tasks.find(t => t.outputImages?.includes(outputImageIds[0]))
        if (matchedTask) {
          fileNameBase = `task-${matchedTask.id}`
        }
      }
      if (!fileNameBase) {
        const timeStr = formatExportFileTime(new Date())
        fileNameBase = `batch-${timeStr}`
      }

      const settings = useStore.getState().settings
      const result = settings.zipDownloadRoutes.includes('image-context-menu-all')
        ? await downloadImageEntriesAsZip(getImageZipEntries(outputImageIds, fileNameBase), fileNameBase)
        : await downloadImageIds(outputImageIds, fileNameBase)
      notifyDownloadResult(result, showToast)
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
  }

  const handleEdit = async (e: React.MouseEvent) => {
    e.stopPropagation()
    setMenuInfo(null)

    try {
      const src = await getOriginalImageSrc()
      await addImageFromUrl(src)
      setDetailTaskId(null)
      setLightboxImageId(null)
      setMaskEditorImageId(null)
      showToast(t('imageContextMenu.addedToReferenceImages'), 'success')
    } catch (err) {
      console.error(err)
      showToast(t('imageContextMenu.couldNotAddReferenceImage', { detail: translateError(err) }), 'error')
    }
  }

  // 保证菜单在视口内
  let left = menuInfo.x
  let top = menuInfo.y
  const showDownloadAll = menuInfo.outputImageIds.length > 1
  const MENU_WIDTH = showDownloadAll ? 160 : 140
  const menuItemCount = (menuInfo.canCopyImage ? 1 : 0) + 1 + (showDownloadAll ? 1 : 0) + 1
  const MENU_HEIGHT = menuItemCount * 36 + 16

  if (left + MENU_WIDTH > window.innerWidth) {
    left = Math.max(8, left - MENU_WIDTH)
  }
  if (top + MENU_HEIGHT > window.innerHeight) {
    top = Math.max(8, top - MENU_HEIGHT)
  }

  return createPortal(
    <div
      ref={menuRef}
      className="fixed z-[9999] bg-popover rounded-lg shadow-xl border border-line py-1 min-w-[120px] w-max overflow-hidden animate-fade-in"
      style={{ left, top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menuInfo.canCopyImage && (
        <button
          onClick={handleCopy}
          className="w-full whitespace-nowrap px-4 py-2 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
        >
          <CopyIcon className="w-4 h-4 flex-shrink-0" />
          {t('common.copy')}
        </button>
      )}
      <button
        onClick={handleDownload}
        className="w-full whitespace-nowrap px-4 py-2 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
      >
        <DownloadIcon className="w-4 h-4 flex-shrink-0" />
        {t('common.download')}
      </button>
      {showDownloadAll && (
        <button
          onClick={handleDownloadAll}
          className="w-full whitespace-nowrap px-4 py-2 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
        >
          <DownloadIcon className="w-4 h-4 flex-shrink-0" />
          {t('common.downloadAll')}
        </button>
      )}
      <button
        onClick={handleEdit}
        className="w-full whitespace-nowrap px-4 py-2 text-left text-sm text-fg-body hover:bg-fill flex items-center gap-2 transition-colors"
      >
        <EditIcon className="w-4 h-4 flex-shrink-0" />
        {t('common.edit')}
      </button>
    </div>,
    menuInfo.layer,
  )
}

function isEmbeddedPage() {
  try {
    return window.self !== window.top
  } catch {
    return true
  }
}
