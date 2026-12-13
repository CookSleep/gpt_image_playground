import { t, useLanguage } from '../../lib/i18n'
import { CloseIcon, DownloadIcon, FavoriteIcon, TrashIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { useGalleryBatchSelection } from './useGalleryBatchSelection'

export default function InputBatchBars() {
  useLanguage()
  const {
    showFavoriteCollectionBatchBar,
    showTaskBatchBar,
    selectedTaskIds,
    tasks,
    clearFavoriteCollectionSelection,
    onSelectAllVisibleFavoriteCollections,
    onInvertVisibleFavoriteCollections,
    onDownloadSelectedFavoriteCollections,
    onDeleteSelectedFavoriteCollections,
    clearSelection,
    onSelectAllVisibleTasks,
    onInvertVisibleTasks,
    onToggleFavorite,
    onDownloadSelected,
    onDeleteSelected,
  } = useGalleryBatchSelection()

  if (showFavoriteCollectionBatchBar) {
    return (
      <div className="flex justify-center mb-3">
        <div className="bg-popover backdrop-blur shadow-float rounded-full flex items-center p-1 border border-line pointer-events-auto">
          <TooltipButton
            onClick={clearFavoriteCollectionSelection}
            className="p-2 text-fg-secondary hover:text-fg transition-colors"
            tooltip={t('common.clearSelection')}
          >
            <CloseIcon className="w-5 h-5" />
          </TooltipButton>
          <div className="w-px h-5 bg-line mx-1"></div>
          <TooltipButton
            onClick={onSelectAllVisibleFavoriteCollections}
            className="p-2 text-tone-blue hover:text-tone-blue-strong transition-colors"
            tooltip={t('common.selectAllCollections')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <path d="M9 12l2 2 4-4" />
            </svg>
          </TooltipButton>
          <TooltipButton
            onClick={onInvertVisibleFavoriteCollections}
            className="p-2 text-tone-purple hover:text-tone-purple-strong transition-colors"
            tooltip={t('common.invertCollectionSelection')}
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <path strokeDasharray="4 4" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z" />
              <path d="M8 12h8M13 9l3 3-3 3" />
            </svg>
          </TooltipButton>
          <div className="w-px h-5 bg-line mx-1"></div>
          <TooltipButton
            onClick={onDownloadSelectedFavoriteCollections}
            className="p-2 text-tone-green hover:text-tone-green-strong transition-colors"
            tooltip={t('common.downloadSelected')}
          >
            <DownloadIcon className="w-5 h-5" />
          </TooltipButton>
          <div className="w-px h-5 bg-line mx-1"></div>
          <TooltipButton
            onClick={onDeleteSelectedFavoriteCollections}
            className="p-2 text-tone-red hover:text-tone-red-strong transition-colors"
            tooltip={t('common.deleteSelected')}
          >
            <TrashIcon className="w-5 h-5" />
          </TooltipButton>
        </div>
      </div>
    )
  }

  if (!showTaskBatchBar) return null

  const allSelectedFavorited = selectedTaskIds.length > 0 && selectedTaskIds.every((id) => tasks.find((t) => t.id === id)?.isFavorite)

  return (
    <div className="flex justify-center mb-3">
      <div className="bg-popover backdrop-blur shadow-float rounded-full flex items-center p-1 border border-line pointer-events-auto">
        <TooltipButton
          onClick={clearSelection}
          className="p-2 text-fg-secondary hover:text-fg transition-colors"
          tooltip={t('common.clearSelection')}
        >
          <CloseIcon className="w-5 h-5" />
        </TooltipButton>
        <div className="w-px h-5 bg-line mx-1"></div>
        <TooltipButton
          onClick={onSelectAllVisibleTasks}
          className="p-2 text-tone-blue hover:text-tone-blue-strong transition-colors"
          tooltip={t('common.selectAllTasks')}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <path d="M9 12l2 2 4-4" />
          </svg>
        </TooltipButton>
        <TooltipButton
          onClick={onInvertVisibleTasks}
          className="p-2 text-tone-purple hover:text-tone-purple-strong transition-colors"
          tooltip={t('common.invertTaskSelection')}
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
            <path strokeDasharray="4 4" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z" />
            <path d="M8 12h8M13 9l3 3-3 3" />
          </svg>
        </TooltipButton>
        <div className="w-px h-5 bg-line mx-1"></div>
        {onToggleFavorite && (
          <>
            <TooltipButton
              onClick={onToggleFavorite}
              className="p-2 text-tone-yellow hover:text-tone-yellow-strong transition-colors"
              tooltip={t('common.editCollections')}
            >
              <FavoriteIcon filled={allSelectedFavorited} className="w-5 h-5" />
            </TooltipButton>
            <div className="w-px h-5 bg-line mx-1"></div>
          </>
        )}
        <TooltipButton
          onClick={onDownloadSelected}
          className="p-2 text-tone-green hover:text-tone-green-strong transition-colors"
          tooltip={t('common.downloadSelected')}
        >
          <DownloadIcon className="w-5 h-5" />
        </TooltipButton>
        <div className="w-px h-5 bg-line mx-1"></div>
        <TooltipButton
          onClick={onDeleteSelected}
          className="p-2 text-tone-red hover:text-tone-red-strong transition-colors"
          tooltip={t('common.deleteSelected')}
        >
          <TrashIcon className="w-5 h-5" />
        </TooltipButton>
      </div>
    </div>
  )
}
