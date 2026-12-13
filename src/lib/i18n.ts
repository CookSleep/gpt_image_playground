import type { ApiProvider } from '../types'
import { getLanguage, t } from '../i18n'
import { translateAppMessage } from './appMessages'
import { translateImageMessage } from './imageMessages'

export {
  detectBrowserLanguage,
  getLanguage,
  getLanguageMode,
  i18n,
  readSavedLanguageMode,
  resolveLanguage,
  setLanguage,
  setLanguageMode,
  syncAutoLanguage,
  t,
  useLanguage,
  type Language,
  type LanguageMode,
} from '../i18n'

export function localizeApiProviderLabel(provider: ApiProvider, label: string, language = getLanguage()) {
  if (language === 'zh-CN') return label
  if (provider === 'openai' && label === 'OpenAI 兼容接口') return t('providers.openAICompatibleApi', { lng: language })
  if (provider === 'bytedance') return t('providers.byteDance', { lng: language })
  if (provider === 'sb2api-async') return t('providers.sub2apiAsync', { lng: language })
  return label
}

export function translateMessage(message: string) {
  return getLanguage() === 'zh-CN' ? message : translateImageMessage(translateAppMessage(message))
}

export function translateError(err: unknown) {
  return translateMessage(err instanceof Error ? err.message : String(err))
}
