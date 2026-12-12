import type { ApiProvider } from '../types'
import { getLanguage, t } from '../i18n'
import { translateAppMessage } from './appMessages'
import { translateImageMessage } from './imageMessages'

export { getLanguage, setLanguage, t, useLanguage, type Language } from '../i18n'

export function localizeApiProviderLabel(provider: ApiProvider, label: string, language = getLanguage()) {
  if (language === 'zh-CN') return label
  if (provider === 'bytedance') return t('providers.byteDance', { lng: language })
  if (provider === 'sb2api-async') return t('providers.sub2apiAsync', { lng: language })
  return label
}

export function translateMessage(message: string) {
  return getLanguage() === 'zh-CN' ? message : translateImageMessage(translateAppMessage(message))
}
