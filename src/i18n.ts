import { createInstance } from 'i18next'
import { initReactI18next, useTranslation } from 'react-i18next'
import { readLocal, writeLocal } from './lib/localRecord'
import zhCN from './locales/zh-CN/translation.json'
import en from './locales/en/translation.json'

export type Language = 'zh-CN' | 'en'

const LANGUAGE_KEY = 'playground-language'
const i18n = createInstance()

// 主程序在客户端读取本地设置后加载；同步初始化也供组件外的任务文案使用。
void i18n.use(initReactI18next).init({
  lng: readLocal(LANGUAGE_KEY) === 'en' ? 'en' : 'zh-CN',
  fallbackLng: 'zh-CN',
  supportedLngs: ['zh-CN', 'en'],
  resources: {
    'zh-CN': { translation: zhCN },
    en: { translation: en },
  },
  initAsync: false,
  interpolation: { escapeValue: false },
})

export const t = i18n.t

export function getLanguage(): Language {
  return i18n.language === 'en' ? 'en' : 'zh-CN'
}

export function useLanguage() {
  useTranslation(undefined, { i18n })
  return getLanguage()
}

export function setLanguage(language: Language) {
  writeLocal(LANGUAGE_KEY, language)
  void i18n.changeLanguage(language)
}
