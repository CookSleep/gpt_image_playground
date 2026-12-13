import { useCallback, useMemo, useRef } from 'react'
import { useStore } from '../../store'
import { ALL_FAVORITES_COLLECTION_ID, getFavoriteCollectionDisplayName } from '../../lib/favoriteState'
import { getPageScrollTop } from '../../lib/pageScroll'
import { useDragSelect } from '../../hooks/useDragSelect'
import { FavoriteIcon } from '../icons'
import { FavoriteCollectionOverviewCard } from './FavoriteCollectionOverviewCard'
import { getCollectionTasks, getLatestCoverTask, type CollectionCard } from './favoriteUtils'
import { useFavoriteCollectionActions } from './useFavoriteCollectionActions'
import { t, useLanguage } from '../../lib/i18n'

export function FavoriteCollectionsView() {
  const language = useLanguage()
  const tasks = useStore((s) => s.tasks)
  const collections = useStore((s) => s.favoriteCollections)
  const defaultFavoriteCollectionId = useStore((s) => s.defaultFavoriteCollectionId)
  const searchQuery = useStore((s) => s.searchQuery)
  const setActiveFavoriteCollectionId = useStore((s) => s.setActiveFavoriteCollectionId)
  const selectedFavoriteCollectionIds = useStore((s) => s.selectedFavoriteCollectionIds)
  const setSelectedFavoriteCollectionIds = useStore((s) => s.setSelectedFavoriteCollectionIds)
  const toggleFavoriteCollectionSelection = useStore((s) => s.toggleFavoriteCollectionSelection)
  const suppressClickUntilRef = useRef(0)

  const {
    editingId,
    editingName,
    setEditingName,
    startRename,
    confirmRename,
    handleRenameKeyDown,
    handleDelete,
    handleSetDefault,
  } = useFavoriteCollectionActions()

  const allCollections = t('common.all')
  const cards = useMemo<CollectionCard[]>(() => {
    const allTasks = getCollectionTasks(ALL_FAVORITES_COLLECTION_ID, tasks, defaultFavoriteCollectionId)
    return [
      { id: ALL_FAVORITES_COLLECTION_ID, name: allCollections, tasks: allTasks },
      ...collections.map((collection) => ({
        id: collection.id,
        name: getFavoriteCollectionDisplayName(collection),
        collection,
        tasks: getCollectionTasks(collection.id, tasks, defaultFavoriteCollectionId),
      })),
    ]
  }, [allCollections, collections, defaultFavoriteCollectionId, language, tasks])

  const filteredCards = useMemo(() => {
    if (!searchQuery.trim()) return cards
    const lowerQuery = searchQuery.toLowerCase()
    return cards.filter((c) => c.name.toLowerCase().includes(lowerQuery) || c.collection?.name.toLowerCase().includes(lowerQuery))
  }, [cards, searchQuery])

  const handleCollectionSelectionChange = useCallback((ids: string[]) => {
    setSelectedFavoriteCollectionIds(ids)
  }, [setSelectedFavoriteCollectionIds])

  const { selectionBox } = useDragSelect({
    containerSelector: '[data-drag-select-surface]',
    itemSelector: '.favorite-collection-card-wrapper',
    getItemId: (element) => element.getAttribute('data-favorite-collection-id'),
    onSelectionChange: handleCollectionSelectionChange,
    initialSelectedIds: selectedFavoriteCollectionIds,
    onSuppressClick: () => {
      suppressClickUntilRef.current = Date.now() + 250
    },
  })

  return (
    <div data-favorite-collections-root className="relative min-h-[50vh]">
      {filteredCards.length === 0 ? (
        <div className="py-32 text-center text-fg-faint">
          <FavoriteIcon className="mx-auto mb-4 h-12 w-12 text-fg-disabled" />
          <p className="text-sm">{cards.length === 0 ? t('favoriteCollectionsView.noFavoriteImagesYet') : t('favoriteCollectionsView.noMatchingCollections')}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 pb-10">
          {filteredCards.map((card) => {
            const coverTask = getLatestCoverTask(card.tasks)
            const isVirtualAll = card.id === ALL_FAVORITES_COLLECTION_ID
            const isDefault = card.id === defaultFavoriteCollectionId
            const canDelete = collections.length > 1
            return (
              <div
                key={card.id}
                className="favorite-collection-card-wrapper"
                data-favorite-collection-id={card.id}
              >
                <FavoriteCollectionOverviewCard
                  card={card}
                  coverTask={coverTask}
                  isVirtualAll={isVirtualAll}
                  isDefault={isDefault}
                  canDelete={canDelete}
                  isSelected={selectedFavoriteCollectionIds.includes(card.id)}
                  editingId={editingId}
                  editingName={editingName}
                  setEditingName={setEditingName}
                  confirmRename={confirmRename}
                  handleRenameKeyDown={handleRenameKeyDown}
                  startRename={startRename}
                  handleSetDefault={handleSetDefault}
                  handleDelete={handleDelete}
                  onOpen={() => setActiveFavoriteCollectionId(card.id)}
                  onToggleSelection={() => toggleFavoriteCollectionSelection(card.id)}
                  suppressClickUntilRef={suppressClickUntilRef}
                />
              </div>
            )
          })}
        </div>
      )}
      {selectionBox && (
        <div
          className="fixed bg-blue-500/20 border border-blue-500/50 pointer-events-none z-[30]"
          style={{
            left: Math.min(selectionBox.startPageX, selectionBox.currentPageX) - window.scrollX,
            top: Math.min(selectionBox.startPageY, selectionBox.currentPageY) - getPageScrollTop(),
            width: Math.abs(selectionBox.currentPageX - selectionBox.startPageX),
            height: Math.abs(selectionBox.currentPageY - selectionBox.startPageY),
          }}
        />
      )}
    </div>
  )
}
