import { CloseIcon, DownloadIcon, FavoriteIcon, TrashIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { useGalleryBatchSelection } from './useGalleryBatchSelection'

export default function InputBatchBars() {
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
        <div className="bg-white/90 dark:bg-gray-800/90 backdrop-blur shadow-[0_8px_30px_rgb(0,0,0,0.12)] dark:shadow-lg rounded-full flex items-center p-1 border border-gray-200/50 dark:border-white/10 pointer-events-auto">
          <TooltipButton
            onClick={clearFavoriteCollectionSelection}
            className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors"
            tooltip="取消选择"
          >
            <CloseIcon className="w-5 h-5" />
          </TooltipButton>
          <div className="w-px h-5 bg-gray-200 dark:bg-white/20 mx-1"></div>
          <TooltipButton
            onClick={onSelectAllVisibleFavoriteCollections}
            className="p-2 text-blue-500 dark:text-blue-400 hover:text-blue-600 dark:hover:text-blue-300 transition-colors"
            tooltip="全选收藏夹"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <path d="M9 12l2 2 4-4" />
            </svg>
          </TooltipButton>
          <TooltipButton
            onClick={onInvertVisibleFavoriteCollections}
            className="p-2 text-purple-500 dark:text-purple-400 hover:text-purple-600 dark:hover:text-purple-300 transition-colors"
            tooltip="反选收藏夹"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
              <path strokeDasharray="4 4" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z" />
              <path d="M8 12h8M13 9l3 3-3 3" />
            </svg>
          </TooltipButton>
          <div className="w-px h-5 bg-gray-200 dark:bg-white/20 mx-1"></div>
          <TooltipButton
            onClick={onDownloadSelectedFavoriteCollections}
            className="p-2 text-green-500 dark:text-green-400 hover:text-green-600 dark:hover:text-green-300 transition-colors"
            tooltip="下载选中"
          >
            <DownloadIcon className="w-5 h-5" />
          </TooltipButton>
          <div className="w-px h-5 bg-gray-200 dark:bg-white/20 mx-1"></div>
          <TooltipButton
            onClick={onDeleteSelectedFavoriteCollections}
            className="p-2 text-red-500 dark:text-red-400 hover:text-red-600 dark:hover:text-red-300 transition-colors"
            tooltip="删除选中"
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
      <div className="bg-white/90 dark:bg-gray-800/90 backdrop-blur shadow-[0_8px_30px_rgb(0,0,0,0.12)] dark:shadow-lg rounded-full flex items-center p-1 border border-gray-200/50 dark:border-white/10 pointer-events-auto">
        <TooltipButton
          onClick={clearSelection}
          className="p-2 text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white transition-colors"
          tooltip="取消选择"
        >
          <CloseIcon className="w-5 h-5" />
        </TooltipButton>
        <div className="w-px h-5 bg-gray-200 dark:bg-white/20 mx-1"></div>
        <TooltipButton
          onClick={onSelectAllVisibleTasks}
          className="p-2 text-blue-500 dark:text-blue-400 hover:text-blue-600 dark:hover:text-blue-300 transition-colors"
          tooltip="全选任务"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <path d="M9 12l2 2 4-4" />
          </svg>
        </TooltipButton>
        <TooltipButton
          onClick={onInvertVisibleTasks}
          className="p-2 text-purple-500 dark:text-purple-400 hover:text-purple-600 dark:hover:text-purple-300 transition-colors"
          tooltip="反选任务"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
            <path strokeDasharray="4 4" d="M19 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2z" />
            <path d="M8 12h8M13 9l3 3-3 3" />
          </svg>
        </TooltipButton>
        <div className="w-px h-5 bg-gray-200 dark:bg-white/20 mx-1"></div>
        {onToggleFavorite && (
          <>
            <TooltipButton
              onClick={onToggleFavorite}
              className="p-2 text-yellow-500 dark:text-yellow-400 hover:text-yellow-600 dark:hover:text-yellow-300 transition-colors"
              tooltip="编辑收藏夹"
            >
              <FavoriteIcon filled={allSelectedFavorited} className="w-5 h-5" />
            </TooltipButton>
            <div className="w-px h-5 bg-gray-200 dark:bg-white/20 mx-1"></div>
          </>
        )}
        <TooltipButton
          onClick={onDownloadSelected}
          className="p-2 text-green-500 dark:text-green-400 hover:text-green-600 dark:hover:text-green-300 transition-colors"
          tooltip="下载选中"
        >
          <DownloadIcon className="w-5 h-5" />
        </TooltipButton>
        <div className="w-px h-5 bg-gray-200 dark:bg-white/20 mx-1"></div>
        <TooltipButton
          onClick={onDeleteSelected}
          className="p-2 text-red-500 dark:text-red-400 hover:text-red-600 dark:hover:text-red-300 transition-colors"
          tooltip="删除选中"
        >
          <TrashIcon className="w-5 h-5" />
        </TooltipButton>
      </div>
    </div>
  )
}
