import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { TaskRecord } from '../types'
import { getFilteredGalleryTasks, useStore } from '../store'

const EMPTY_TASKS: TaskRecord[] = []

export function useFilteredGalleryTasks(active = true): TaskRecord[] {
  const filterState = useStore(useShallow((s) => (active ? {
    tasks: s.tasks,
    privacyMode: s.privacyMode,
    searchQuery: s.searchQuery,
    filterStatus: s.filterStatus,
    filterFavorite: s.filterFavorite,
    activeFavoriteCollectionId: s.activeFavoriteCollectionId,
    defaultFavoriteCollectionId: s.defaultFavoriteCollectionId,
  } : null)))

  return useMemo(
    () => (filterState ? getFilteredGalleryTasks(filterState) : EMPTY_TASKS),
    [filterState],
  )
}
