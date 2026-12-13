import { afterEach, beforeEach } from 'vitest'

const LANGUAGE_KEY = 'playground-language'
const resetters = new Set<() => void>()

declare global {
  var __registerI18nTestReset: ((fn: () => void) => void) | undefined
}

globalThis.__registerI18nTestReset = (fn) => {
  resetters.add(fn)
}

function stubDefaultChineseNavigator() {
  if (typeof navigator === 'undefined') return
  Object.defineProperty(navigator, 'languages', {
    get: () => ['zh-CN'],
    configurable: true,
  })
  Object.defineProperty(navigator, 'language', {
    get: () => 'zh-CN',
    configurable: true,
  })
}

function resetTestLanguage() {
  stubDefaultChineseNavigator()
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(LANGUAGE_KEY)
  } catch {
    // 忽略无可用 localStorage 的测试环境
  }
  for (const reset of resetters) reset()
  if (typeof document !== 'undefined') document.documentElement.lang = 'zh-CN'
}

resetTestLanguage()
beforeEach(resetTestLanguage)
afterEach(resetTestLanguage)
