import { useEffect, useMemo, useState } from 'react'
import { updateTasksFavoriteCollections, useStore } from '../../store'
import { FavoriteIcon } from '../icons'
import { FavoriteCollectionListModal } from './FavoriteCollectionListModal'
import { getInitialCheckedCollectionIds } from './favoriteUtils'
import { t, useLanguage } from '../../lib/i18n'

export function FavoriteCollectionPickerModal() {
  useLanguage()
  const taskIds = useStore((s) => s.favoritePickerTaskIds)
  const tasks = useStore((s) => s.tasks)
  const collections = useStore((s) => s.favoriteCollections)
  const defaultFavoriteCollectionId = useStore((s) => s.defaultFavoriteCollectionId)
  const closePicker = useStore((s) => s.closeFavoritePicker)
  const [checkedIds, setCheckedIds] = useState<string[]>([])
  const open = Boolean(taskIds?.length)

  const selectedTasks = useMemo(() => tasks.filter((task) => taskIds?.includes(task.id)), [tasks, taskIds])

  useEffect(() => {
    if (!open) return
    setCheckedIds(getInitialCheckedCollectionIds(selectedTasks, defaultFavoriteCollectionId))
  }, [defaultFavoriteCollectionId, open, selectedTasks])

  return (
    <FavoriteCollectionListModal
      open={open}
      onClose={closePicker}
      title={(
        <>
          <FavoriteIcon filled className="h-5 w-5 shrink-0 text-yellow-500" />
          {t('favoriteCollectionPickerModal.saveToCollections')}
        </>
      )}
      description={t('favoriteCollectionPickerModal.uncheckACollectionToRemoveTheTask')}
      selection={{
        checkedIds,
        onToggle: (id, checked) => {
          setCheckedIds((current) => checked ? Array.from(new Set([...current, id])) : current.filter((item) => item !== id))
        },
        onSelectAll: () => setCheckedIds(collections.map((collection) => collection.id)),
        onClear: () => setCheckedIds([]),
        onConfirm: () => {
          if (!taskIds) return
          void updateTasksFavoriteCollections(taskIds, checkedIds)
          closePicker()
        },
      }}
      onCreated={(collection) => {
        setCheckedIds((current) => Array.from(new Set([...current, collection.id])))
      }}
    />
  )
}
