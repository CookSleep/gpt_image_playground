import { useEffect, useState } from 'react'
import type { TaskRecord } from '../../types'
import { ensureImageCached, ensureImageDimensionsCached, getCachedImage } from '../../lib/imageCache'
import { createMaskPreviewDataUrl } from '../../lib/canvasImage'
import { formatImageRatio } from '../../lib/size'

export function useTaskImages(task: TaskRecord | null, currentOutputImageId: string) {
  const [imageSrcs, setImageSrcs] = useState<Record<string, string>>({})
  const [outputPreviewSrcs, setOutputPreviewSrcs] = useState<Record<string, string>>({})
  const [imageRatios, setImageRatios] = useState<Record<string, string>>({})
  const [imageSizes, setImageSizes] = useState<Record<string, string>>({})
  const [maskPreviewSrc, setMaskPreviewSrc] = useState('')

  useEffect(() => {
    if (!task) {
      setImageSrcs({})
      setOutputPreviewSrcs({})
      setImageRatios({})
      setImageSizes({})
      return
    }

    let cancelled = false
    const ids = [...new Set([
      ...(task.inputImageIds || []),
      ...(task.maskImageId ? [task.maskImageId] : []),
    ])]
    const initial: Record<string, string> = {}
    for (const id of ids) {
      const cached = getCachedImage(id)
      if (cached) initial[id] = cached
    }
    setImageSrcs(initial)
    for (const id of ids) {
      if (initial[id]) continue
      ensureImageCached(id).then((url) => {
        if (!cancelled && url) setImageSrcs((prev) => ({ ...prev, [id]: url }))
      })
    }

    return () => {
      cancelled = true
    }
  }, [task])

  const maskTargetId = task?.maskTargetImageId || null
  const maskTargetSrc = maskTargetId ? imageSrcs[maskTargetId] || '' : ''
  const maskSrc = task?.maskImageId ? imageSrcs[task.maskImageId] || '' : ''

  useEffect(() => {
    if (!currentOutputImageId) return
    let cancelled = false
    ensureImageDimensionsCached(currentOutputImageId).then((size) => {
      if (cancelled || !size) return
      setImageRatios((prev) => ({ ...prev, [currentOutputImageId]: formatImageRatio(size.width, size.height) }))
      setImageSizes((prev) => ({ ...prev, [currentOutputImageId]: `${size.width}×${size.height}` }))
    })
    return () => { cancelled = true }
  }, [currentOutputImageId])

  useEffect(() => {
    const outputImageIds = [...new Set(task?.outputImages ?? [])]
    if (outputImageIds.length === 0) {
      setOutputPreviewSrcs({})
      return
    }

    let cancelled = false
    const initial: Record<string, string> = {}
    for (const imageId of outputImageIds) {
      const cached = getCachedImage(imageId)
      if (cached) initial[imageId] = cached
    }
    setOutputPreviewSrcs(initial)

    for (const imageId of outputImageIds) {
      if (initial[imageId]) continue
      ensureImageCached(imageId)
        .then((dataUrl) => {
          if (!cancelled && dataUrl) setOutputPreviewSrcs((prev) => ({ ...prev, [imageId]: dataUrl }))
        })
        .catch(() => {})
    }

    return () => {
      cancelled = true
    }
  }, [task?.outputImages])

  useEffect(() => {
    let cancelled = false
    setMaskPreviewSrc('')
    if (!maskTargetSrc || !maskSrc) return

    createMaskPreviewDataUrl(maskTargetSrc, maskSrc)
      .then((url) => {
        if (!cancelled) setMaskPreviewSrc(url)
      })
      .catch(() => {
        if (!cancelled) setMaskPreviewSrc('')
      })

    return () => {
      cancelled = true
    }
  }, [maskTargetSrc, maskSrc])

  return {
    imageSrcs,
    maskTargetId,
    maskPreviewSrc,
    previewSrc: outputPreviewSrcs[currentOutputImageId] || (currentOutputImageId ? getCachedImage(currentOutputImageId) || '' : ''),
    imageRatio: imageRatios[currentOutputImageId] || '',
    imageSize: imageSizes[currentOutputImageId] || '',
  }
}
