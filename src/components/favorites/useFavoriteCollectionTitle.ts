import { useStore } from '../../store'
import { ALL_FAVORITES_COLLECTION_ID, getFavoriteCollectionDisplayName } from '../../lib/favoriteState'
import { t, useLanguage } from '../../lib/i18n'

export function useFavoriteCollectionTitle() {
  useLanguage()
  const activeFavoriteCollectionId = useStore((s) => s.activeFavoriteCollectionId)
  const collections = useStore((s) => s.favoriteCollections)
  if (!activeFavoriteCollectionId) return ''
  if (activeFavoriteCollectionId === ALL_FAVORITES_COLLECTION_ID) return t('common.all')
  const collection = collections.find((item) => item.id === activeFavoriteCollectionId)
  return collection ? getFavoriteCollectionDisplayName(collection) : t('common.default')
}
