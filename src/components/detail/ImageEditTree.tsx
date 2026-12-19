import { useEffect, useMemo, useRef, useState } from 'react'
import type { TaskRecord } from '../../types'
import { useNearViewport } from '../../hooks/useNearViewport'
import { ensureImageThumbnailCached, subscribeImageThumbnail } from '../../lib/imageCache'
import { getImageEditTree, type ImageEditNode } from '../../lib/imageEditTree'
import { t } from '../../lib/i18n'
import { getTaskPromptText } from '../../lib/promptImageMentions'
import { useStore } from '../../store'
import { ImageIcon } from '../icons'

function TreeThumbnail({ imageId, className }: { imageId: string; className: string }) {
  const [src, setSrc] = useState('')
  const ref = useRef<HTMLSpanElement>(null)
  const nearViewport = useNearViewport(ref)

  useEffect(() => {
    if (!nearViewport) return
    let cancelled = false
    const apply = (thumbnail: { src: string }) => {
      if (!cancelled) setSrc(thumbnail.src)
    }
    const unsubscribe = subscribeImageThumbnail(imageId, apply)
    ensureImageThumbnailCached(imageId).then((thumbnail) => {
      if (thumbnail) apply(thumbnail)
    }).catch(() => {})
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [imageId, nearViewport])

  return (
    <span ref={ref} className={`flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-sunken ${className}`}>
      {src ? <img src={src} alt="" loading="lazy" className="h-full w-full object-cover" />
        : <ImageIcon aria-hidden="true" className="h-4 w-4 text-fg-muted" />}
    </span>
  )
}

interface BranchProps {
  node: ImageEditNode
  current: ImageEditNode
  onOpen: (imageId: string) => void
}

function ImageEditBranch({ node, current, onOpen }: BranchProps) {
  const selected = node === current
  const inputCount = node.task?.inputImageIds.length ?? 0
  const label = node.task && inputCount ? getTaskPromptText(node.task.prompt, inputCount).trim() : ''

  return (
    <li className="min-w-[10rem]">
      <button
        type="button"
        aria-current={selected ? 'true' : undefined}
        onClick={() => onOpen(node.imageId)}
        className={`flex w-full min-h-12 items-center gap-2 rounded-lg border px-2 py-1 text-start text-sm transition ${
          selected ? 'border-blue-400 bg-tint-blue' : 'border-transparent hover:bg-fill'
        }`}
      >
        <TreeThumbnail imageId={node.imageId} className="h-10 w-10" />
        <span className="min-w-0 break-words text-fg-body">
          <span className="line-clamp-2">{label || t(inputCount ? 'imageEditTree.editResult' : 'imageEditTree.sourceImage')}</span>
          {selected && <span className="block text-xs text-tone-blue">{t('imageEditTree.currentImage')}</span>}
        </span>
      </button>
      {node.referenceImageIds.length > 0 && (
        <div className="mb-1 ms-2 flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-fg-muted">{t('imageEditTree.additionalReferences')}</span>
          {node.referenceImageIds.map((id, index) => (
            <button key={id} type="button" onClick={() => onOpen(id)} aria-label={t('imageEditTree.referenceImage', { index: index + 1 })}
              className="rounded-md p-1 hover:bg-fill"
            >
              <TreeThumbnail imageId={id} className="h-8 w-8" />
            </button>
          ))}
        </div>
      )}
      {node.children.length > 0 && (
        <ul className="ms-5 space-y-1 border-s border-line ps-3">
          {node.children.map((child) => (
            <ImageEditBranch key={`${child.task?.id}:${child.imageId}`} node={child} current={current} onOpen={onOpen} />
          ))}
        </ul>
      )}
    </li>
  )
}

export default function ImageEditTree({ tasks, taskId, imageId }: {
  tasks: readonly TaskRecord[]
  taskId: string
  imageId: string
}) {
  const [open, setOpen] = useState(false)
  const setLightboxImageId = useStore((state) => state.setLightboxImageId)
  const tree = useMemo(() => open ? getImageEditTree(tasks, taskId, imageId) : null, [open, tasks, taskId, imageId])

  return (
    <details className="mb-4 rounded-xl border border-line px-3" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer py-2.5 text-sm font-medium text-fg-body">{t('imageEditTree.title')}</summary>
      {tree && (
        <div className="overflow-x-auto pb-2">
          <ul>
            <ImageEditBranch node={tree.root} current={tree.current} onOpen={(id) => setLightboxImageId(id)} />
          </ul>
        </div>
      )}
    </details>
  )
}
