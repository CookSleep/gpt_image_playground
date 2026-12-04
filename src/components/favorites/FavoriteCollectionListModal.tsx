import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { FavoriteCollection } from '../../types'
import { createFavoriteCollection, useStore } from '../../store'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { reorderById, useVerticalDragReorder } from '../../hooks/useVerticalDragReorder'
import { Checkbox } from '../Checkbox'
import { TooltipButton as FavoriteActionButton } from '../TooltipButton'
import { CheckIcon, CloseIcon, DragHandleIcon, EditIcon, FavoriteIcon, TrashIcon } from '../icons'
import { useFavoriteCollectionActions } from './useFavoriteCollectionActions'

interface FavoriteCollectionSelection {
  checkedIds: string[]
  onToggle: (id: string, checked: boolean) => void
  onSelectAll: () => void
  onClear: () => void
  onConfirm: () => void
}

interface FavoriteCollectionListModalProps {
  open: boolean
  onClose: () => void
  title: ReactNode
  description: string
  selection?: FavoriteCollectionSelection
  onCreated?: (collection: FavoriteCollection) => void
}

const BULK_BUTTON_CLASS = 'rounded-md px-2 py-1.5 text-xs font-medium text-gray-600 transition-colors hover:bg-gray-200/70 dark:text-gray-300 dark:hover:bg-white/10'

export function FavoriteCollectionListModal({
  open,
  onClose,
  title,
  description,
  selection,
  onCreated,
}: FavoriteCollectionListModalProps) {
  const collections = useStore((s) => s.favoriteCollections)
  const defaultFavoriteCollectionId = useStore((s) => s.defaultFavoriteCollectionId)
  const setFavoriteCollections = useStore((s) => s.setFavoriteCollections)
  const [draft, setDraft] = useState('')

  const {
    editingId,
    editingName,
    setEditingName,
    startRename,
    confirmRename,
    cancelRename,
    handleRenameKeyDown,
    handleDelete,
    handleSetDefault,
  } = useFavoriteCollectionActions()

  const reorder = useVerticalDragReorder({
    disabled: !open,
    onReorder: (sourceId, targetId, position) => {
      const next = reorderById(collections, (c) => c.id, sourceId, targetId, position)
      if (next) setFavoriteCollections(next)
    },
  })

  useEffect(() => {
    if (!open) return
    setDraft('')
    cancelRename()
  }, [cancelRename, open])

  const layer = useDialogLayer(onClose, 'app-dialogs', open)

  if (!open) return null

  const handleCreate = () => {
    const collection = createFavoriteCollection(draft)
    if (!collection) return
    onCreated?.(collection)
    setDraft('')
  }

  return createPortal(
    <div data-no-drag-select className="fixed inset-0 flex items-center justify-center p-4 sm:p-0" onClick={onClose}>
      <div className="absolute inset-0 bg-black/40 backdrop-blur-sm animate-overlay-in" />
      <div className="relative z-10 flex max-h-[85vh] w-full max-w-[400px] flex-col overflow-hidden rounded-3xl bg-white/90 dark:bg-gray-900/90 backdrop-blur-xl border border-white/50 dark:border-white/[0.08] shadow-[0_8px_40px_rgb(0,0,0,0.12)] dark:shadow-[0_8px_40px_rgb(0,0,0,0.4)] ring-1 ring-black/5 dark:ring-white/10 animate-modal-in" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 pt-6 pb-4 shrink-0 relative border-b border-gray-100 dark:border-[#333]">
          <FavoriteActionButton tooltip="关闭" onClick={onClose} wrapperClassName="absolute right-5 top-5 inline-flex" className="shrink-0 rounded-full p-1.5 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.06] dark:hover:text-gray-200">
            <CloseIcon className="h-5 w-5" />
          </FavoriteActionButton>
          <h2 className="mb-2 pr-8 flex items-center gap-2.5 text-lg font-semibold text-gray-800 dark:text-gray-100 leading-snug">
            {title}
          </h2>
          <p className="text-[13px] text-gray-500 dark:text-gray-400 leading-relaxed">
            {description}
          </p>
        </div>
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden pt-3 pb-1">
          {selection && (
            <div className="flex items-center justify-between mb-1.5 px-6 shrink-0">
              <span className="text-[13px] font-medium text-gray-500 dark:text-gray-400">选择要保存的收藏夹</span>
              <div className="flex gap-0.5">
                <button type="button" onClick={selection.onSelectAll} className={BULK_BUTTON_CLASS}>全选</button>
                <button type="button" onClick={selection.onClear} className={BULK_BUTTON_CLASS}>清除</button>
              </div>
            </div>
          )}
          <div className="flex-1 overflow-y-auto custom-scrollbar relative">
            {collections.length === 0 ? (
              <div className="py-8 text-center text-sm text-gray-400 dark:text-gray-500">暂无收藏夹</div>
            ) : collections.map((collection) => {
              const isDefault = collection.id === defaultFavoriteCollectionId
              const canDelete = collections.length > 1
              const isEditing = editingId === collection.id
              const isChecked = selection?.checkedIds.includes(collection.id) ?? false
              return (
                <div
                  key={collection.id}
                  data-collection-id={collection.id}
                  {...reorder.getItemProps(collection.id)}
                  onClick={selection ? (e) => {
                    const target = e.target as HTMLElement
                    if (isEditing || target.closest('button,input,[data-drag-handle]')) return
                    selection.onToggle(collection.id, !isChecked)
                  } : undefined}
                  className={`group relative flex items-center justify-between transition-colors ${
                    reorder.draggedId === collection.id ? 'opacity-40 bg-gray-100 dark:bg-white/[0.04]' : 'hover:bg-gray-50 dark:hover:bg-white/[0.04]'
                  }`}
                >
                  {reorder.overId === collection.id && reorder.dropPosition === 'before' && reorder.draggedId !== collection.id && (
                    <div className="absolute top-0 left-0 right-0 h-[2px] bg-blue-500 z-40 pointer-events-none" />
                  )}
                  {reorder.overId === collection.id && reorder.dropPosition === 'after' && reorder.draggedId !== collection.id && (
                    <div className="absolute bottom-0 left-0 right-0 h-[2px] bg-blue-500 z-40 pointer-events-none" />
                  )}
                  <div className={`flex h-12 items-center flex-1 min-w-0 gap-3 pl-4 pr-3 ${selection ? 'cursor-pointer' : ''}`}>
                    <div
                      {...reorder.getHandleProps(collection.id, isEditing)}
                      aria-label="拖拽排序"
                      className="flex cursor-grab active:cursor-grabbing items-center justify-center text-gray-400 opacity-60 transition-opacity hover:opacity-100 dark:text-gray-500 shrink-0 touch-none select-none"
                    >
                      <DragHandleIcon className="h-3.5 w-3.5" />
                    </div>
                    {selection && (
                      <div onClick={(e) => e.stopPropagation()}>
                        <Checkbox
                          checked={isChecked}
                          onChange={(checked) => selection.onToggle(collection.id, checked)}
                          className="shrink-0 scale-110"
                        />
                      </div>
                    )}
                    {isEditing ? (
                      <input
                        type="text"
                        className="h-6 min-w-0 flex-1 rounded border border-blue-400/50 bg-white px-1.5 py-0 text-[15px] leading-6 text-gray-900 shadow-sm outline-none focus:border-blue-500 dark:border-white/20 dark:bg-black/20 dark:text-white dark:focus:border-white/40"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={handleRenameKeyDown}
                        onClick={(e) => e.stopPropagation()}
                        autoFocus
                        onBlur={confirmRename}
                      />
                    ) : (
                      <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-gray-700 dark:text-gray-200">{collection.name}</span>
                    )}
                  </div>
                  <div className={`flex shrink-0 items-center justify-end gap-2 overflow-hidden pr-4 transition-all duration-150 ${isEditing ? 'w-12' : 'w-28'}`}>
                    {isEditing ? (
                      <FavoriteActionButton
                        tooltip="确认"
                        onMouseDown={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          confirmRename()
                        }}
                        className="p-1.5 hover:bg-gray-200 dark:hover:bg-white/10 rounded-md text-green-500 dark:text-green-400 hover:text-green-600 dark:hover:text-green-300 transition-colors"
                      >
                        <CheckIcon className="w-3.5 h-3.5" />
                      </FavoriteActionButton>
                    ) : (
                      <>
                        <FavoriteActionButton
                          tooltip={isDefault ? '取消默认收藏夹' : '设为默认收藏夹'}
                          stopPropagation
                          onClick={(e) => {
                            e.preventDefault()
                            handleSetDefault(collection)
                          }}
                          className={`p-1.5 hover:bg-gray-200 dark:hover:bg-white/10 rounded-md transition-colors ${isDefault ? 'text-yellow-500 dark:text-yellow-400' : 'text-gray-400 hover:text-yellow-500 dark:hover:text-yellow-400'}`}
                        >
                          <FavoriteIcon filled={isDefault} className="w-3.5 h-3.5" />
                        </FavoriteActionButton>
                        <FavoriteActionButton
                          tooltip="重命名"
                          onClick={(e) => startRename(e, collection)}
                          className="p-1.5 hover:bg-gray-200 dark:hover:bg-white/10 rounded-md text-gray-400 hover:text-gray-700 dark:hover:text-white transition-colors"
                        >
                          <EditIcon className="w-3.5 h-3.5" />
                        </FavoriteActionButton>
                        <FavoriteActionButton
                          tooltip={canDelete ? '删除' : '至少保留一个收藏夹'}
                          disabled={!canDelete}
                          stopPropagation
                          onClick={(e) => {
                            e.preventDefault()
                            handleDelete(collection)
                          }}
                          className={`p-1.5 hover:bg-gray-200 dark:hover:bg-white/10 rounded-md transition-colors ${canDelete ? 'text-gray-400 hover:text-red-500 dark:hover:text-red-400' : 'text-gray-300 dark:text-gray-600 cursor-not-allowed'}`}
                        >
                          <TrashIcon className="w-3.5 h-3.5" />
                        </FavoriteActionButton>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
        <div className="border-t border-gray-200 p-6 dark:border-[#333] shrink-0">
          <div className="flex gap-3">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') handleCreate()
              }}
              type="text"
              placeholder="新建收藏夹..."
              className="min-w-0 flex-1 rounded-xl border border-transparent bg-black/[0.04] px-4 py-2 text-sm outline-none transition focus:border-blue-500 focus:ring-1 focus:ring-blue-500 dark:bg-white/[0.06] dark:text-white dark:focus:border-white/30 dark:focus:ring-white/30"
            />
            <button
              type="button"
              onClick={handleCreate}
              disabled={!draft.trim()}
              className="inline-flex items-center justify-center rounded-xl bg-gray-200 px-5 py-2 text-sm font-medium text-gray-800 transition hover:bg-gray-300 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-white/10 dark:text-gray-300 dark:hover:bg-white/20"
            >
              新建
            </button>
          </div>
          {selection && (
            <div className="mt-5 flex gap-4">
              <button type="button" onClick={onClose} className="flex-1 rounded-xl border border-transparent bg-black/[0.04] px-4 py-2.5 text-sm font-medium text-gray-700 hover:bg-black/[0.07] transition-colors dark:bg-white/[0.06] dark:text-gray-200 dark:hover:bg-white/[0.1]">取消</button>
              <button type="button" onClick={selection.onConfirm} className="flex-1 rounded-xl bg-blue-500 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-600 transition-colors shadow-sm border border-transparent">确认</button>
            </div>
          )}
        </div>
      </div>
    </div>,
    layer,
  )
}
