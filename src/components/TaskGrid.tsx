import { useMemo, useRef } from 'react'
import { Trans } from 'react-i18next'
import { useStore, reuseConfig, editOutputs, removeTask, taskMatchesFilterStatus, taskMatchesSearchQuery } from '../store'
import { ALL_FAVORITES_COLLECTION_ID, getTaskFavoriteCollectionIds } from '../lib/favoriteState'
import { getPageScrollTop } from '../lib/pageScroll'
import { isMac, isTauri } from '../lib/platform'
import { getIndexesInRect } from '../lib/virtualGrid'
import { useDragSelect } from '../hooks/useDragSelect'
import { useVirtualGrid } from '../hooks/useVirtualGrid'
import { useVisibleTasks } from '../hooks/usePrivacyMode'
import { ImageIcon } from './icons'
import TaskCard from './TaskCard'
import { i18n, t, useLanguage } from '../lib/i18n'

export default function TaskGrid() {
  useLanguage()
  const tasks = useVisibleTasks()
  const searchQuery = useStore((s) => s.searchQuery)
  const filterStatus = useStore((s) => s.filterStatus)
  const filterFavorite = useStore((s) => s.filterFavorite)
  const activeFavoriteCollectionId = useStore((s) => s.activeFavoriteCollectionId)
  const defaultFavoriteCollectionId = useStore((s) => s.defaultFavoriteCollectionId)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const setShowSettings = useStore((s) => s.setShowSettings)
  const selectedTaskIds = useStore((s) => s.selectedTaskIds)
  const setSelectedTaskIds = useStore((s) => s.setSelectedTaskIds)
  const rootRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const lastToastTimeRef = useRef(0)
  const suppressClickUntil = useRef(0)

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
  // 框选回调经由 ref 读取最新列表
  const filteredTasksRef = useRef(filteredTasks)
  filteredTasksRef.current = filteredTasks
  const { startIndex, endIndex, paddingTop, paddingBottom, metricsRef } = useVirtualGrid(gridRef, filteredTasks.length)

  const { selectionBox } = useDragSelect({
    containerSelector: '[data-drag-select-surface]',
    itemSelector: '.task-card-wrapper',
    ignoreDraggable: false,
    initialSelectedIds: selectedTaskIds,
    onSelectionChange: setSelectedTaskIds,
    onSuppressClick: () => {
      suppressClickUntil.current = Date.now() + 250
    },
    onCtrlWheel: () => {
      const now = Date.now()
      if (now - lastToastTimeRef.current <= 3000) return
      lastToastTimeRef.current = now
      const keyName = isMac ? '⌘' : 'Ctrl'
      useStore.getState().showToast(t('taskGrid.releaseToUseTheScrollWheelOr', { keyName }), 'info')
    },
    getHitIds: (rect) => {
      if (!gridRef.current) return []
      // 虚拟列表只渲染了部分卡片，按布局计算框选范围内的全部卡片
      const list = filteredTasksRef.current
      const gridRect = gridRef.current.getBoundingClientRect()
      const gridLeft = gridRect.left + window.scrollX
      const gridTop = gridRect.top + getPageScrollTop()
      return getIndexesInRect(list.length, metricsRef.current, {
        left: rect.left - gridLeft,
        right: rect.right - gridLeft,
        top: rect.top - gridTop,
        bottom: rect.bottom - gridTop,
      }).map((idx) => list[idx].id)
    },
  })

  const handleDelete = (task: typeof tasks[0]) => {
    setConfirmDialog({
      title: t('common.deleteTask'),
      message: t('common.deleteThisTaskImagesUsedOnlyBy'),
      tone: 'danger',
      action: () => removeTask(task),
    })
  }

  if (!filteredTasks.length) {
    return (
      <div className="text-center py-20 text-fg-faint">
        {searchQuery || filterFavorite ? (
          <p className="text-sm">{t('taskGrid.noMatchingTasks')}</p>
        ) : (
          <>
            <ImageIcon className="w-16 h-16 mx-auto mb-4 text-fg-disabled" strokeWidth={1} />
            <p className="text-sm">{t('taskGrid.enterAPromptToGenerateAnImage')}</p>
            {isTauri && !tasks.length && (
              <p className="mt-3 text-xs">
                <Trans
                  i18n={i18n}
                  i18nKey="taskGrid.webMigrationHint"
                  components={{
                    strong: <strong className="font-semibold" />,
                    importBtn: (
                      <button
                        type="button"
                        onClick={() => setShowSettings(true, 'data')}
                        className="mx-0.5 text-tone-blue hover:text-tone-blue-strong hover:underline"
                      />
                    ),
                  }}
                />
              </p>
            )}
          </>
        )}
      </div>
    )
  }

  return (
    <div
      ref={rootRef}
      data-task-grid-root
      className="relative min-h-[50vh] pb-10"
    >
      <div ref={gridRef} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4" style={{ paddingTop, paddingBottom }}>
        {filteredTasks.slice(startIndex, endIndex).map((task) => (
          <div key={task.id} className="task-card-wrapper" data-task-id={task.id}>
            <TaskCard
              task={task}
              onClick={(e) => {
                if (Date.now() < suppressClickUntil.current) {
                  e.preventDefault()
                  return
                }
                suppressClickUntil.current = 0
                const isCtrl = isMac ? e.metaKey : e.ctrlKey
                if (isCtrl) {
                  useStore.getState().toggleTaskSelection(task.id)
                  return
                }

                setDetailTaskId(task.id)
              }}
              onReuse={() => reuseConfig(task)}
              onEditOutputs={() => editOutputs(task)}
              onDelete={() => handleDelete(task)}
              isSelected={selectedTaskIds.includes(task.id)}
            />
          </div>
        ))}
      </div>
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
