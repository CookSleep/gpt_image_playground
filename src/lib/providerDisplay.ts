import type { ApiProvider, AppSettings } from '../types'
import { getApiProviderLabel } from '../providers/profileConfig'
import { localizeApiProviderLabel } from './i18n'

export function getApiProviderDisplayLabel(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider) {
  return localizeApiProviderLabel(provider, getApiProviderLabel(settings, provider))
}
