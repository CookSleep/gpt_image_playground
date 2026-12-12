import { useEffect, useRef, useState } from 'react'
import { t } from '../../lib/i18n'
import { addImageFromFile, useStore } from '../../store'
import { getTopDialog } from '../../lib/dialogLayers'
import { ensureImageCached } from '../../lib/imageCache'
import { toReferenceImage } from '../../lib/inputImages'

async function handleFiles(files: FileList | File[]) {
  try {
    for (const file of Array.from(files).filter((file) => file.type.startsWith('image/'))) {
      await addImageFromFile(file)
    }
  } catch (err) {
    useStore.getState().showToast(t('imageUpload.couldNotAddImage', { detail: err instanceof Error ? err.message : String(err) }), 'error')
  }
}

export function useImageUpload() {
  const addInputImage = useStore((s) => s.addInputImage)
  const showToast = useStore((s) => s.showToast)
  const [isDragging, setIsDragging] = useState(false)
  const dragCounter = useRef(0)
  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    await handleFiles(e.target.files || [])
    e.target.value = ''
  }
  // 粘贴图片
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      if (getTopDialog()) return
      const items = e.clipboardData?.items
      if (!items) return
      const imageFiles: File[] = []
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile()
          if (file) imageFiles.push(file)
        }
      }
      if (imageFiles.length > 0) {
        e.preventDefault()
        handleFiles(imageFiles)
      }
    }
    document.addEventListener('paste', handlePaste)
    return () => document.removeEventListener('paste', handlePaste)
  }, [])

  // 拖拽图片 - 监听整个页面
  useEffect(() => {
    const handleDragEnter = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounter.current++
      if (e.dataTransfer?.types.includes('Files')) {
        setIsDragging(true)
      }
    }

    const handleDragOver = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
    }

    const handleDragLeave = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounter.current--
      if (dragCounter.current === 0) {
        setIsDragging(false)
      }
    }

    const handleDrop = (e: DragEvent) => {
      e.preventDefault()
      e.stopPropagation()
      dragCounter.current = 0
      setIsDragging(false)
      const files = e.dataTransfer?.files
      if (files && files.length > 0) {
        handleFiles(files)
        return
      }

      const transferredText = e.dataTransfer?.getData('text/plain')

      const imageIds = transferredText?.startsWith('agent-images:')
        ? transferredText.slice('agent-images:'.length).split(',')
        : transferredText?.startsWith('agent-image:')
        ? [transferredText.slice('agent-image:'.length)]
        : []

      if (imageIds.length > 0) {
        Promise.all(imageIds.map(async (imageId) => {
          const dataUrl = await ensureImageCached(imageId)
          if (!dataUrl) {
            showToast(t('imageUpload.someImagesAreNoLongerAvailable'), 'error')
            return
          }
          addInputImage(await toReferenceImage(imageId, dataUrl))
        })).then(() => {
          showToast(t('imageUpload.imagesUploaded'), 'success')
        }).catch((err) => showToast(t('imageUpload.couldNotUploadImages', { detail: err instanceof Error ? err.message : String(err) }), 'error'))
      }
    }

    document.addEventListener('dragenter', handleDragEnter)
    document.addEventListener('dragover', handleDragOver)
    document.addEventListener('dragleave', handleDragLeave)
    document.addEventListener('drop', handleDrop)

    return () => {
      document.removeEventListener('dragenter', handleDragEnter)
      document.removeEventListener('dragover', handleDragOver)
      document.removeEventListener('dragleave', handleDragLeave)
      document.removeEventListener('drop', handleDrop)
    }
  }, [addInputImage, showToast])

  return { isDragging, handleFileUpload }
}
