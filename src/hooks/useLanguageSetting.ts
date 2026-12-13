import { useLayoutEffect } from 'react'
import { setLanguageMode, syncAutoLanguage } from '../lib/i18n'
import { useStore } from '../store'

export function useLanguageSetting() {
  const languageMode = useStore((s) => s.settings.language)

  useLayoutEffect(() => {
    setLanguageMode(languageMode)
    if (languageMode !== 'auto') return
    window.addEventListener('languagechange', syncAutoLanguage)
    return () => window.removeEventListener('languagechange', syncAutoLanguage)
  }, [languageMode])
}
