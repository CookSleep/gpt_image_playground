import type { ApiProfile } from '../types'
import { getApiProfileNameKey } from '../providers/profileConfig'
import { t } from './i18n'

export function getApiProfileDisplayName(profile: Pick<ApiProfile, 'id' | 'name'>) {
  const key = getApiProfileNameKey(profile)
  return key ? t(key) : profile.name
}
