import { useCallback, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import type { FavoriteCollection, TaskRecord } from '../../types'
import {
  deleteFavoriteCollection,
  renameFavoriteCollection,
  useStore,
} from '../../store'
import { getFavoriteCollectionDisplayName, getTaskFavoriteCollectionIds } from '../../lib/favoriteState'
import { t, useLanguage } from '../../lib/i18n'

export function useFavoriteCollectionActions() {
  useLanguage()
  const tasks = useStore((s) => s.tasks)
  const collections = useStore((s) => s.favoriteCollections)
  const defaultFavoriteCollectionId = useStore((s) => s.defaultFavoriteCollectionId)
  const setDefaultFavoriteCollectionId = useStore((s) => s.setDefaultFavoriteCollectionId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)

  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingName, setEditingName] = useState('')

  const cancelRename = useCallback(() => {
    setEditingId(null)
    setEditingName('')
  }, [])

  const startRename = (e: ReactMouseEvent, collection: FavoriteCollection) => {
    e.preventDefault()
    e.stopPropagation()
    setEditingId(collection.id)
    setEditingName(getFavoriteCollectionDisplayName(collection))
  }

  const confirmRename = () => {
    const trimmed = editingName.trim()
    if (editingId && trimmed) {
      const current = collections.find((item) => item.id === editingId)
      if (!current || trimmed !== getFavoriteCollectionDisplayName(current)) {
        renameFavoriteCollection(editingId, trimmed)
      }
    }
    cancelRename()
  }

  const handleRenameKeyDown = (e: ReactKeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      confirmRename()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      cancelRename()
    }
  }

  const handleDelete = (collection: FavoriteCollection, collectionTasks?: TaskRecord[]) => {
    if (collections.length <= 1) return
    const targetTasks = collectionTasks ?? tasks.filter(
      (task) => getTaskFavoriteCollectionIds(task, defaultFavoriteCollectionId).includes(collection.id),
    )
    const imageCount = new Set(targetTasks.flatMap((task) => task.outputImages || [])).size
    setConfirmDialog({
      title: t('common.deleteCollection'),
      message: t('favoriteCollectionActions.deleteTheCollection', { name: getFavoriteCollectionDisplayName(collection) }),
      tone: 'danger',
      checkbox: imageCount > 0
        ? {
            label: t('favoriteCollectionActions.alsoDeleteImagesInThisCollection', { imageCount }),
            tone: 'danger',
          }
        : undefined,
      action: (deleteImages = false) => {
        void deleteFavoriteCollection(collection.id, deleteImages)
      },
    })
  }

  const handleSetDefault = (collection: FavoriteCollection) => {
    if (collection.id === defaultFavoriteCollectionId) {
      setDefaultFavoriteCollectionId(null)
      return
    }
    const current = collections.find((item) => item.id === defaultFavoriteCollectionId)
    if (!current) {
      setDefaultFavoriteCollectionId(collection.id)
      return
    }
    setConfirmDialog({
      title: t('favoriteCollectionActions.changeDefaultCollection'),
      message: t('favoriteCollectionActions.changeTheDefaultCollectionFromTo', {
        name: getFavoriteCollectionDisplayName(current), name2: getFavoriteCollectionDisplayName(collection),
      }),
      action: () => setDefaultFavoriteCollectionId(collection.id),
    })
  }

  return {
    editingId,
    editingName,
    setEditingName,
    startRename,
    confirmRename,
    cancelRename,
    handleRenameKeyDown,
    handleDelete,
    handleSetDefault,
  }
}
