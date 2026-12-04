import { useEffect, useState } from 'react'
import type { TaskRecord, FavoriteCollection } from '../../types'
import { ensureImageThumbnailCached, subscribeImageThumbnail } from '../../lib/imageCache'
import { isMac } from '../../lib/platform'
import { useSwipeSelect } from '../../hooks/useSwipeSelect'
import { TooltipButton as FavoriteActionButton } from '../TooltipButton'
import { CheckIcon, CloseIcon, EditIcon, FavoriteIcon, FolderIcon, TrashIcon } from '../icons'
import type { CollectionCard } from './favoriteUtils'

function CoverThumbnail({ task }: { task?: TaskRecord }) {
  const [src, setSrc] = useState('')
  const imageId = task?.outputImages?.[0]

  useEffect(() => {
    setSrc('')
    if (!imageId) return
    let cancelled = false
    const unsubscribe = subscribeImageThumbnail(imageId, (thumbnail) => {
      if (!cancelled) setSrc(thumbnail.src)
    })
    ensureImageThumbnailCached(imageId).then((thumbnail) => {
      if (!cancelled && thumbnail) setSrc(thumbnail.src)
    }).catch(() => {})
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [imageId])

  if (src) return <img src={src} alt="" className="h-full w-full object-cover" />
  return (
    <div className="flex h-full w-full items-center justify-center bg-tint-yellow text-yellow-500 dark:text-yellow-500">
      <FavoriteIcon filled className="h-8 w-8 opacity-80" />
    </div>
  )
}


export function FavoriteCollectionOverviewCard({
  card,
  coverTask,
  isVirtualAll,
  isDefault,
  canDelete,
  isSelected,
  editingId,
  editingName,
  setEditingName,
  confirmRename,
  handleRenameKeyDown,
  startRename,
  handleSetDefault,
  handleDelete,
  onOpen,
  onToggleSelection,
  suppressClickUntilRef,
}: {
  card: CollectionCard
  coverTask?: TaskRecord
  isVirtualAll: boolean
  isDefault: boolean
  canDelete: boolean
  isSelected: boolean
  editingId: string | null
  editingName: string
  setEditingName: (value: string) => void
  confirmRename: () => void
  handleRenameKeyDown: (e: React.KeyboardEvent) => void
  startRename: (e: React.MouseEvent, collection: FavoriteCollection) => void
  handleSetDefault: (collection: FavoriteCollection) => void
  handleDelete: (collection: FavoriteCollection, collectionTasks: TaskRecord[]) => void
  onOpen: () => void
  onToggleSelection: () => void
  suppressClickUntilRef: { current: number }
}) {
  const swipe = useSwipeSelect<HTMLElement>({
    isSelected,
    shouldIgnoreTarget: (target) => target instanceof Element && Boolean(target.closest('button, a, input, textarea, select')),
    onToggle: onToggleSelection,
  })

  const showSwipeAction = swipe.swipeActionActive
  const swipeBgClass = showSwipeAction
    ? swipe.swipeStartedSelected
      ? 'bg-gray-500 dark:bg-gray-600'
      : 'bg-blue-500'
    : 'bg-gray-200 dark:bg-gray-700'

  return (
    <div className="relative rounded-xl">
      <div className={`absolute inset-0 rounded-xl flex items-center transition-opacity duration-200 pointer-events-none ${swipe.isSwiping || swipe.swipeDirection !== 0 || swipe.swipeActionActive ? 'opacity-100' : 'opacity-0'} ${swipeBgClass} ${swipe.swipeDirection > 0 ? 'justify-start pl-6' : 'justify-end pr-6'}`}>
        {swipe.swipeStartedSelected && showSwipeAction ? (
          <CloseIcon className={`w-8 h-8 transition-transform duration-150 ${showSwipeAction ? 'scale-110 text-white' : 'scale-90 text-white/60'}`} />
        ) : (
          <CheckIcon className={`w-8 h-8 transition-transform duration-150 ${showSwipeAction ? 'scale-110 text-white' : 'scale-90 text-white/60'}`} strokeWidth={3} />
        )}
      </div>
      <article
        ref={swipe.cardRef}
        className={`relative bg-card rounded-xl border overflow-hidden cursor-pointer touch-pan-y will-change-transform duration-200 hover:shadow-lg dark:hover:bg-gray-800/80 ${!swipe.isSwiping ? 'transition-[box-shadow,border-color,background-color,transform]' : 'transition-[box-shadow,border-color,background-color]'} ${isSelected ? 'border-blue-500 shadow-md ring-2 ring-blue-500/50' : 'border-line hover:border-gray-300 dark:hover:border-white/[0.18]'}`}
        onClick={(e) => {
          if (Date.now() < suppressClickUntilRef.current || swipe.shouldSuppressClick()) {
            e.preventDefault()
            e.stopPropagation()
            return
          }
          const isCtrl = isMac ? e.metaKey : e.ctrlKey
          if (isCtrl) {
            e.preventDefault()
            onToggleSelection()
            return
          }
          onOpen()
        }}
        {...swipe.handlers}
      >
        <div className="flex h-40">
          <div className="w-40 min-w-[10rem] h-full bg-sunken relative flex items-center justify-center overflow-hidden flex-shrink-0">
            <CoverThumbnail task={coverTask} />
          </div>
          <div className="flex-1 p-3 flex flex-col min-w-0">
            <div className="flex-1 min-h-0 mb-2 overflow-hidden">
              <div className="flex items-center gap-2 text-sm font-bold text-fg mb-2">
                {isVirtualAll ? <FavoriteIcon filled className="h-4 w-4 shrink-0 text-yellow-500" /> : <FolderIcon className="h-4 w-4 shrink-0 text-fg-faint" />}
                {editingId === card.id ? (
                  <input
                    type="text"
                    className="h-6 min-w-0 flex-1 input-inline text-sm leading-6"
                    value={editingName}
                    onChange={(e) => setEditingName(e.target.value)}
                    onKeyDown={handleRenameKeyDown}
                    onClick={(e) => e.stopPropagation()}
                    autoFocus
                    onBlur={confirmRename}
                  />
                ) : (
                  <span className="truncate">{card.name}</span>
                )}
              </div>
              <p className="text-xs text-fg-muted mt-2">{card.tasks.length} 条任务</p>
            </div>
            <div className="mt-auto flex items-center justify-end gap-1">
              {!isVirtualAll && card.collection && (
                <>
                  <FavoriteActionButton
                    tooltip={isDefault ? '取消默认收藏夹' : '设为默认收藏夹'}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleSetDefault(card.collection!)
                    }}
                    className={`p-1.5 rounded-md transition ${isDefault ? 'text-yellow-500 hover:bg-tint-yellow' : 'text-fg-faint hover:text-yellow-500 hover:bg-tint-yellow'}`}
                  >
                    <FavoriteIcon filled={isDefault} className="w-4 h-4" />
                  </FavoriteActionButton>
                  {editingId === card.id ? (
                    <FavoriteActionButton
                      tooltip="确认"
                      onMouseDown={(e) => {
                        e.preventDefault()
                        e.stopPropagation()
                        confirmRename()
                      }}
                      className="p-1.5 rounded-md hover:bg-tint-green text-green-500 hover:text-green-600 dark:text-green-400 dark:hover:text-green-300 transition"
                    >
                      <CheckIcon className="w-4 h-4" />
                    </FavoriteActionButton>
                  ) : (
                    <FavoriteActionButton
                      tooltip="编辑名称"
                      onClick={(e) => startRename(e, card.collection!)}
                      className="p-1.5 rounded-md hover:bg-tint-green text-fg-faint hover:text-green-500 transition"
                    >
                      <EditIcon className="w-4 h-4" />
                    </FavoriteActionButton>
                  )}
                  <FavoriteActionButton
                    tooltip={canDelete ? '删除收藏夹' : '至少保留一个收藏夹'}
                    disabled={!canDelete}
                    onClick={(e) => {
                      e.stopPropagation()
                      handleDelete(card.collection!, card.tasks)
                    }}
                    className={`p-1.5 rounded-md transition ${canDelete ? 'hover:bg-red-500/[0.1] dark:hover:bg-red-500/[0.16] text-fg-faint hover:text-red-600' : 'text-fg-disabled cursor-not-allowed'}`}
                  >
                    <TrashIcon className="w-4 h-4" />
                  </FavoriteActionButton>
                </>
              )}
            </div>
          </div>
        </div>
      </article>
    </div>
  )
}
