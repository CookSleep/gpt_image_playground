import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { getFilteredGalleryTasks, useStore } from '../store'

export function useFilteredGalleryTasks(active = true) {
  const filters = useStore(useShallow((s) => active ? {
    tasks: s.tasks,
    privacyMode: s.privacyMode,
    searchQuery: s.searchQuery,
    filterStatus: s.filterStatus,
    filterFavorite: s.filterFavorite,
    activeFavoriteCollectionId: s.activeFavoriteCollectionId,
    defaultFavoriteCollectionId: s.defaultFavoriteCollectionId,
  } : null))

  return useMemo(() => filters ? getFilteredGalleryTasks(filters) : [], [filters])
}
