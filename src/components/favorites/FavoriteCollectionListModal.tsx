import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import type { FavoriteCollection } from '../../types'
import { createFavoriteCollection, useStore } from '../../store'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { reorderById, useVerticalDragReorder } from '../../hooks/useVerticalDragReorder'
import { getFavoriteCollectionDisplayName } from '../../lib/favoriteState'
import { Checkbox } from '../Checkbox'
import { TooltipButton as FavoriteActionButton } from '../TooltipButton'
import { CheckIcon, CloseIcon, DragHandleIcon, EditIcon, FavoriteIcon, TrashIcon } from '../icons'
import { useFavoriteCollectionActions } from './useFavoriteCollectionActions'
import { t, useLanguage } from '../../lib/i18n'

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

const BULK_BUTTON_CLASS = 'rounded-md px-2 py-1.5 text-xs font-medium text-fg-secondary transition-colors hover:bg-fill-hover'

export function FavoriteCollectionListModal({
  open,
  onClose,
  title,
  description,
  selection,
  onCreated,
}: FavoriteCollectionListModalProps) {
  useLanguage()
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
    <div data-no-drag-select className="modal-shell sm:p-0" onClick={onClose}>
      <div className="modal-backdrop" />
      <div className="relative z-10 flex max-h-[85vh] w-full max-w-[400px] flex-col overflow-hidden modal-panel animate-modal-in" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 pt-6 pb-4 shrink-0 relative border-b border-line">
          <FavoriteActionButton tooltip={t('common.close')} onClick={onClose} wrapperClassName="absolute right-5 top-5 inline-flex" className="modal-close shrink-0 p-1.5">
            <CloseIcon className="h-5 w-5" />
          </FavoriteActionButton>
          <h2 className="mb-2 pr-8 flex items-center gap-2.5 text-base font-bold text-fg leading-snug">
            {title}
          </h2>
          <p className="text-sm text-fg-muted leading-relaxed">
            {description}
          </p>
        </div>
        <div className="flex-1 flex flex-col min-h-0 overflow-hidden pt-3 pb-1">
          {selection && (
            <div className="flex items-center justify-between mb-1.5 px-6 shrink-0">
              <span className="text-xs font-medium text-fg-muted">{t('favoriteCollectionListModal.chooseCollections')}</span>
              <div className="flex gap-0.5">
                <button type="button" onClick={selection.onSelectAll} className={BULK_BUTTON_CLASS}>{t('common.selectAll')}</button>
                <button type="button" onClick={selection.onClear} className={BULK_BUTTON_CLASS}>{t('common.clear')}</button>
              </div>
            </div>
          )}
          <div className="flex-1 overflow-y-auto custom-scrollbar relative">
            {collections.length === 0 ? (
              <div className="py-8 text-center text-sm text-fg-faint">{t('favoriteCollectionListModal.noCollections')}</div>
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
                    reorder.draggedId === collection.id ? 'opacity-40 bg-fill' : 'hover:bg-fill-subtle'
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
                      aria-label={t('common.dragToReorder')}
                      className="flex cursor-grab active:cursor-grabbing items-center justify-center text-fg-faint opacity-60 transition-opacity hover:opacity-100 shrink-0 touch-none select-none"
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
                        className="h-6 min-w-0 flex-1 input-inline text-sm leading-6"
                        value={editingName}
                        onChange={(e) => setEditingName(e.target.value)}
                        onKeyDown={handleRenameKeyDown}
                        onClick={(e) => e.stopPropagation()}
                        autoFocus
                        onBlur={confirmRename}
                      />
                    ) : (
                      <span className="min-w-0 flex-1 truncate text-sm font-medium text-fg-body">{getFavoriteCollectionDisplayName(collection)}</span>
                    )}
                  </div>
                  <div className={`flex shrink-0 items-center justify-end gap-2 overflow-hidden pr-4 transition-all duration-150 ${isEditing ? 'w-12' : 'w-28'}`}>
                    {isEditing ? (
                      <FavoriteActionButton
                        tooltip={t('common.confirm')}
                        onMouseDown={(e) => {
                          e.preventDefault()
                          e.stopPropagation()
                          confirmRename()
                        }}
                        className="p-1.5 hover:bg-fill-hover rounded-md text-tone-green hover:text-tone-green-strong transition-colors"
                      >
                        <CheckIcon className="w-3.5 h-3.5" />
                      </FavoriteActionButton>
                    ) : (
                      <>
                        <FavoriteActionButton
                          tooltip={isDefault ? t('common.clearDefaultCollection') : t('common.setAsDefaultCollection')}
                          stopPropagation
                          onClick={(e) => {
                            e.preventDefault()
                            handleSetDefault(collection)
                          }}
                          className={`p-1.5 hover:bg-fill-hover rounded-md transition-colors ${isDefault ? 'text-tone-yellow' : 'text-fg-faint hover:text-tone-yellow'}`}
                        >
                          <FavoriteIcon filled={isDefault} className="w-3.5 h-3.5" />
                        </FavoriteActionButton>
                        <FavoriteActionButton
                          tooltip={t('common.rename')}
                          onClick={(e) => startRename(e, collection)}
                          className="p-1.5 hover:bg-fill-hover rounded-md text-fg-faint hover:text-fg-body transition-colors"
                        >
                          <EditIcon className="w-3.5 h-3.5" />
                        </FavoriteActionButton>
                        <FavoriteActionButton
                          tooltip={canDelete ? t('common.delete') : t('common.keepAtLeastOneCollection')}
                          disabled={!canDelete}
                          showOnClick={!canDelete}
                          stopPropagation
                          onClick={(e) => {
                            e.preventDefault()
                            handleDelete(collection)
                          }}
                          className={`p-1.5 hover:bg-fill-hover rounded-md transition-colors ${canDelete ? 'text-fg-faint hover:text-tone-red' : 'text-fg-disabled cursor-not-allowed'}`}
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
        <div className="border-t border-line p-6 shrink-0">
          <div className="flex gap-3">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') handleCreate()
              }}
              type="text"
              placeholder={t('favoriteCollectionListModal.newCollection')}
              className="input-field min-w-0 flex-1 px-4 py-2 text-sm text-fg"
            />
            <button
              type="button"
              onClick={handleCreate}
              disabled={!draft.trim()}
              className="inline-flex items-center justify-center rounded-xl bg-fill-hover px-5 py-2 text-sm font-medium text-fg transition hover:bg-gray-300 disabled:opacity-50 disabled:cursor-not-allowed dark:hover:bg-white/20"
            >
              {t('favoriteCollectionListModal.create')}
            </button>
          </div>
          {selection && (
            <div className="mt-5 flex gap-4">
              <button type="button" onClick={onClose} className="btn-secondary flex-1 rounded-xl px-4 py-2.5 text-sm font-medium text-fg-body">{t('common.cancel')}</button>
              <button type="button" onClick={selection.onConfirm} className="flex-1 rounded-xl btn-primary px-4 py-2.5 text-sm font-medium transition-colors shadow-sm border border-transparent">{t('common.confirm')}</button>
            </div>
          )}
        </div>
      </div>
    </div>,
    layer,
  )
}
