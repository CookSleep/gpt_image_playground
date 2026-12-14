import { invoke } from '@tauri-apps/api/core'
import { createInstance } from 'i18next'
import { initReactI18next, useTranslation } from 'react-i18next'
import type { Language, LanguageMode } from './types'
import { isEnglishEntry } from './lib/appBase'
import { readLocal, writeLocal } from './lib/localRecord'
import { isTauri } from './lib/platform'
import { getTauriStorageLoadError } from './lib/tauriStorage'
import zhCN from './locales/zh-CN/translation.json'
import en from './locales/en/translation.json'

export type { Language, LanguageMode } from './types'

const LANGUAGE_KEY = 'playground-language'

export function readSavedLanguageMode(): LanguageMode | null {
  const value = readLocal(LANGUAGE_KEY)
  return value === 'auto' || value === 'zh-CN' || value === 'en' ? value : null
}

export function detectBrowserLanguage(
  languages?: readonly string[],
  fallbackLanguage?: string,
): Language {
  const useNavigator = languages === undefined && fallbackLanguage === undefined
  const nav = useNavigator && typeof navigator !== 'undefined' ? navigator : undefined
  const candidates = [
    ...(languages ?? nav?.languages ?? []),
    ...(fallbackLanguage ? [fallbackLanguage] : nav?.language ? [nav.language] : []),
  ]
  for (const raw of candidates) {
    const code = raw.trim().toLowerCase()
    if (code.startsWith('zh')) return 'zh-CN'
    if (code.startsWith('en')) return 'en'
  }
  return 'en'
}

export function resolveLanguage(mode: LanguageMode): Language {
  if (mode !== 'auto') return mode
  return isEnglishEntry() ? 'en' : detectBrowserLanguage()
}

function applyDocumentLanguage(language: Language) {
  if (typeof document !== 'undefined') document.documentElement.lang = language
}

function syncNativeLanguage(mode: LanguageMode, language: Language) {
  if (!isTauri) return
  void invoke('set_language', { mode, language, persist: !getTauriStorageLoadError() }).catch((err) => {
    console.warn('同步客户端语言设置失败：', err)
  })
}

let currentLanguageMode: LanguageMode = readSavedLanguageMode() ?? 'auto'
const initialLanguage = resolveLanguage(currentLanguageMode)

export const i18n = createInstance()

// 主程序在客户端读取本地设置后加载；同步初始化也供组件外的任务文案使用。
void i18n.use(initReactI18next).init({
  lng: initialLanguage,
  fallbackLng: 'zh-CN',
  supportedLngs: ['zh-CN', 'en'],
  resources: {
    'zh-CN': { translation: zhCN },
    en: { translation: en },
  },
  initAsync: false,
  interpolation: { escapeValue: false },
})

applyDocumentLanguage(initialLanguage)

// 测试环境在不提前导入本模块的前提下，通过全局复位回调清理已加载实例的语言状态
const registerTestReset = (globalThis as { __registerI18nTestReset?: (fn: () => void) => void }).__registerI18nTestReset
registerTestReset?.(() => {
  currentLanguageMode = 'auto'
  const nextLanguage = resolveLanguage('auto')
  applyDocumentLanguage(nextLanguage)
  if (i18n.language !== nextLanguage) void i18n.changeLanguage(nextLanguage)
})

export const t = i18n.t

export function getLanguage(): Language {
  return i18n.language === 'en' ? 'en' : 'zh-CN'
}

export function getLanguageMode(): LanguageMode {
  return currentLanguageMode
}

export function setLanguageMode(mode: LanguageMode) {
  currentLanguageMode = mode
  if (readLocal(LANGUAGE_KEY) !== mode) writeLocal(LANGUAGE_KEY, mode)
  const nextLanguage = resolveLanguage(mode)
  applyDocumentLanguage(nextLanguage)
  syncNativeLanguage(mode, nextLanguage)
  if (i18n.language !== nextLanguage) void i18n.changeLanguage(nextLanguage)
}

export function setLanguage(language: Language) {
  setLanguageMode(language)
}

export function syncAutoLanguage() {
  if (currentLanguageMode !== 'auto') return
  const nextLanguage = resolveLanguage(currentLanguageMode)
  applyDocumentLanguage(nextLanguage)
  syncNativeLanguage(currentLanguageMode, nextLanguage)
  if (i18n.language !== nextLanguage) void i18n.changeLanguage(nextLanguage)
}

export function useLanguage() {
  useTranslation(undefined, { i18n })
  return getLanguage()
}
