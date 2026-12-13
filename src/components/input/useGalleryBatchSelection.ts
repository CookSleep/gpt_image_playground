import { useCallback, useMemo } from 'react'
import { t, useLanguage } from '../../lib/i18n'
import { deleteFavoriteCollection, removeMultipleTasks, taskMatchesFilterStatus, taskMatchesSearchQuery, useStore } from '../../store'
import { ALL_FAVORITES_COLLECTION_ID, getFavoriteCollectionDisplayName, getTaskFavoriteCollectionIds } from '../../lib/favoriteState'
import { useVisibleTasks } from '../../hooks/usePrivacyMode'
import { downloadImageEntriesAsZip, downloadImageIds, formatExportFileTime, getDownloadErrorMessage, getTaskOutputImageZipEntries, notifyDownloadResult } from '../../lib/downloadImages'
import { pickSaveDir } from '../../lib/saveFile'
import { isTauri } from '../../lib/platform'
import { getCollectionTasks, type CollectionCard } from '../favorites/favoriteUtils'

export function useGalleryBatchSelection() {
  const language = useLanguage()
  const zipDownloadRoutes = useStore((s) => s.settings.zipDownloadRoutes)
  const showToast = useStore((s) => s.showToast)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const selectedTaskIds = useStore((s) => s.selectedTaskIds)
  const setSelectedTaskIds = useStore((s) => s.setSelectedTaskIds)
  const clearSelection = useStore((s) => s.clearSelection)
  const selectedFavoriteCollectionIds = useStore((s) => s.selectedFavoriteCollectionIds)
  const setSelectedFavoriteCollectionIds = useStore((s) => s.setSelectedFavoriteCollectionIds)
  const clearFavoriteCollectionSelection = useStore((s) => s.clearFavoriteCollectionSelection)
  const tasks = useVisibleTasks()
  const favoriteCollections = useStore((s) => s.favoriteCollections)
  const defaultFavoriteCollectionId = useStore((s) => s.defaultFavoriteCollectionId)
  const filterStatus = useStore((s) => s.filterStatus)
  const filterFavorite = useStore((s) => s.filterFavorite)
  const activeFavoriteCollectionId = useStore((s) => s.activeFavoriteCollectionId)
  const openFavoritePicker = useStore((s) => s.openFavoritePicker)
  const privacyMode = useStore((s) => Boolean(s.privacyMode))
  const searchQuery = useStore((s) => s.searchQuery)

  const filteredTasks = useMemo(() => {
    const sorted = [...tasks].sort((a, b) => b.createdAt - a.createdAt)
    const q = searchQuery.trim().toLowerCase()

    return sorted.filter((t) => {
      if (filterFavorite) {
        if (!t.isFavorite) return false
        if (activeFavoriteCollectionId && activeFavoriteCollectionId !== ALL_FAVORITES_COLLECTION_ID && !getTaskFavoriteCollectionIds(t, defaultFavoriteCollectionId).includes(activeFavoriteCollectionId)) return false
      }
      if (!taskMatchesFilterStatus(t, filterStatus)) return false
      return taskMatchesSearchQuery(t, q)
    })
  }, [tasks, searchQuery, filterStatus, filterFavorite, activeFavoriteCollectionId, defaultFavoriteCollectionId])

  const inCollectionOverview = filterFavorite && !activeFavoriteCollectionId

  const allFavoritesName = t('common.all')
  const favoriteCollectionCards = useMemo<CollectionCard[]>(() => {
    return [
      {
        id: ALL_FAVORITES_COLLECTION_ID,
        name: allFavoritesName,
        tasks: getCollectionTasks(ALL_FAVORITES_COLLECTION_ID, tasks, defaultFavoriteCollectionId),
      },
      ...favoriteCollections.map((collection) => ({
        id: collection.id,
        name: getFavoriteCollectionDisplayName(collection),
        collection,
        tasks: getCollectionTasks(collection.id, tasks, defaultFavoriteCollectionId),
      })),
    ]
  }, [allFavoritesName, defaultFavoriteCollectionId, favoriteCollections, language, tasks])

  const filteredFavoriteCollectionCards = useMemo(() => {
    if (!searchQuery.trim()) return favoriteCollectionCards
    const lowerQuery = searchQuery.toLowerCase()
    return favoriteCollectionCards.filter((c) => c.name.toLowerCase().includes(lowerQuery) || c.collection?.name.toLowerCase().includes(lowerQuery))
  }, [favoriteCollectionCards, searchQuery])

  const handleSelectAllVisibleTasks = useCallback(() => {
    setSelectedTaskIds(filteredTasks.map((task) => task.id))
  }, [filteredTasks, setSelectedTaskIds])

  const handleInvertVisibleTasks = useCallback(() => {
    const visibleIds = new Set(filteredTasks.map((task) => task.id))
    setSelectedTaskIds((current) => {
      const currentSet = new Set(current)
      const next = current.filter((id) => !visibleIds.has(id))
      filteredTasks.forEach((task) => {
        if (!currentSet.has(task.id)) next.push(task.id)
      })
      return next
    })
  }, [filteredTasks, setSelectedTaskIds])

  const handleSelectAllVisibleFavoriteCollections = useCallback(() => {
    setSelectedFavoriteCollectionIds(filteredFavoriteCollectionCards.map((collection) => collection.id))
  }, [filteredFavoriteCollectionCards, setSelectedFavoriteCollectionIds])

  const handleInvertVisibleFavoriteCollections = useCallback(() => {
    const visibleIds = new Set(filteredFavoriteCollectionCards.map((collection) => collection.id))
    setSelectedFavoriteCollectionIds((current) => {
      const currentSet = new Set(current)
      const next = current.filter((id) => !visibleIds.has(id))
      filteredFavoriteCollectionCards.forEach((collection) => {
        if (!currentSet.has(collection.id)) next.push(collection.id)
      })
      return next
    })
  }, [filteredFavoriteCollectionCards, setSelectedFavoriteCollectionIds])

  const handleToggleFavorite = useCallback(() => {
    openFavoritePicker(selectedTaskIds)
  }, [openFavoritePicker, selectedTaskIds])

  const handleDeleteSelected = useCallback(() => {
    setConfirmDialog({
      title: t('galleryBatchSelection.deleteTasks'),
      message: t('galleryBatchSelection.deleteTheSelectedTasks', { selectedTaskIdsCount: selectedTaskIds.length }),
      tone: 'danger',
      action: () => {
        removeMultipleTasks(selectedTaskIds)
      },
    })
  }, [selectedTaskIds, setConfirmDialog])

  const handleDownloadSelected = useCallback(async () => {
    const selectedTasks = tasks.filter((t) => selectedTaskIds.includes(t.id))
    const imageIds = selectedTasks.flatMap((t) => t.outputImages || [])
    if (imageIds.length === 0) {
      showToast(t('galleryBatchSelection.theSelectedTasksHaveNoImages'), 'info')
      return
    }

    try {
      const timeStr = formatExportFileTime(new Date())
      const fileNameBase = `batch-${timeStr}`
      const result = zipDownloadRoutes.includes('task-selection')
        ? await downloadImageEntriesAsZip(getTaskOutputImageZipEntries(selectedTasks), fileNameBase)
        : await downloadImageIds(imageIds, fileNameBase)
      if (result.canceled) return
      notifyDownloadResult(result, showToast)
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
    clearSelection()
  }, [tasks, selectedTaskIds, zipDownloadRoutes, showToast, clearSelection])

  const handleDownloadSelectedFavoriteCollections = useCallback(async () => {
    const selectedIdSet = new Set(selectedFavoriteCollectionIds)
    const selectedCollections = favoriteCollectionCards.filter((collection) => selectedIdSet.has(collection.id))
    if (selectedCollections.length === 0) return

    let successCount = 0
    let failCount = 0
    let downloadedCollectionCount = 0
    let location: string | undefined
    let error: string | undefined
    const useZipDownload = zipDownloadRoutes.includes('favorite-collection-selection')
    const timeStr = formatExportFileTime(new Date())

    try {
      // 客户端选中多个收藏夹时只选择一次目录，避免每个收藏夹各弹一次对话框
      const dir = isTauri && selectedCollections.length > 1 ? await pickSaveDir() : null
      if (isTauri && selectedCollections.length > 1 && !dir) return
      for (const collection of selectedCollections) {
        const entries = getTaskOutputImageZipEntries(collection.tasks)
        if (entries.length === 0) continue
        const zipName = collection.id === ALL_FAVORITES_COLLECTION_ID
          ? `favorites-all-${timeStr}`
          : `favorites-${collection.collection?.name ?? collection.name}-${timeStr}`
        const result = useZipDownload
          ? await downloadImageEntriesAsZip(entries, zipName, dir)
          : await downloadImageIds(entries.map((entry) => entry.imageId), zipName, dir)
        if (result.canceled) return
        successCount += result.successCount
        failCount += result.failCount
        location = dir?.path ?? result.location ?? location
        error = result.error ?? error
        if (result.successCount > 0) downloadedCollectionCount++
        if (selectedCollections.length > 1 && !dir) await new Promise((resolve) => window.setTimeout(resolve, 100))
      }

      if (successCount === 0 && failCount === 0) {
        showToast(t('galleryBatchSelection.theSelectedCollectionsHaveNoImages'), 'info')
      } else {
        notifyDownloadResult(
          { successCount, failCount, location, error },
          showToast,
          useZipDownload && downloadedCollectionCount > 1
            ? t('galleryBatchSelection.downloadedZipFilesWithImages', {
                zips: t('galleryBatchSelection.zipFileCount', { count: downloadedCollectionCount }),
                images: t('galleryBatchSelection.imageCount', { count: successCount }),
              })
            : t('galleryBatchSelection.downloadedImages', { successCount }),
        )
      }
    } catch (err) {
      console.error(err)
      showToast(getDownloadErrorMessage(err), 'error')
    }
    clearFavoriteCollectionSelection()
  }, [clearFavoriteCollectionSelection, favoriteCollectionCards, selectedFavoriteCollectionIds, zipDownloadRoutes, showToast])

  const handleDeleteSelectedFavoriteCollections = useCallback(() => {
    const selectedIdSet = new Set(selectedFavoriteCollectionIds)
    const selectedCollections = favoriteCollections.filter((collection) => selectedIdSet.has(collection.id))
    if (selectedCollections.length === 0) {
      showToast(t('galleryBatchSelection.noCollectionsCanBeDeleted'), 'info')
      return
    }
    if (favoriteCollections.length - selectedCollections.length < 1) {
      showToast(t('common.keepAtLeastOneCollection'), 'error')
      return
    }

    const selectedCollectionIds = new Set(selectedCollections.map((collection) => collection.id))
    const imageCount = new Set(
      tasks
        .filter((task) => getTaskFavoriteCollectionIds(task, defaultFavoriteCollectionId).some((id) => selectedCollectionIds.has(id)))
        .flatMap((task) => task.outputImages || []),
    ).size
    setConfirmDialog({
      title: t('galleryBatchSelection.deleteCollections'),
      message: t('galleryBatchSelection.deleteTheSelectedCollections', { selectedCollectionsCount: selectedCollections.length }),
      tone: 'danger',
      checkbox: imageCount > 0
        ? {
            label: t('galleryBatchSelection.alsoDeleteTheImagesInTheseCollections', { imageCount }),
            tone: 'danger',
          }
        : undefined,
      action: async (deleteImages = false) => {
        for (const collection of selectedCollections) {
          await deleteFavoriteCollection(collection.id, deleteImages)
        }
        clearFavoriteCollectionSelection()
      },
    })
  }, [clearFavoriteCollectionSelection, defaultFavoriteCollectionId, favoriteCollections, selectedFavoriteCollectionIds, setConfirmDialog, showToast, tasks])

  const showFavoriteCollectionBatchBar = inCollectionOverview && selectedFavoriteCollectionIds.length > 0
  const showTaskBatchBar = !showFavoriteCollectionBatchBar && selectedTaskIds.length > 0

  return {
    showFavoriteCollectionBatchBar,
    showTaskBatchBar,
    selectedTaskIds,
    tasks,
    clearFavoriteCollectionSelection,
    onSelectAllVisibleFavoriteCollections: handleSelectAllVisibleFavoriteCollections,
    onInvertVisibleFavoriteCollections: handleInvertVisibleFavoriteCollections,
    onDownloadSelectedFavoriteCollections: handleDownloadSelectedFavoriteCollections,
    onDeleteSelectedFavoriteCollections: handleDeleteSelectedFavoriteCollections,
    clearSelection,
    onSelectAllVisibleTasks: handleSelectAllVisibleTasks,
    onInvertVisibleTasks: handleInvertVisibleTasks,
    onToggleFavorite: privacyMode ? undefined : handleToggleFavorite,
    onDownloadSelected: handleDownloadSelected,
    onDeleteSelected: handleDeleteSelected,
  }
}
