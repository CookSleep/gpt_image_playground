import { useStore } from '../../store'
import { FavoriteCollectionListModal } from './FavoriteCollectionListModal'
import { t, useLanguage } from '../../lib/i18n'

export function ManageCollectionsModal() {
  useLanguage()
  const open = useStore((s) => s.isManageCollectionsModalOpen)
  const closeManage = useStore((s) => s.closeManageCollectionsModal)

  return (
    <FavoriteCollectionListModal
      open={open}
      onClose={closeManage}
      title={t('common.manageCollections')}
      description={t('manageCollectionsModal.manageAndReorderYourCollections')}
    />
  )
}
