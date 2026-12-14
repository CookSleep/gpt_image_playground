import { describe, expect, it } from 'vitest'
import { getLanguageMode, setLanguageMode, translateMessage } from '../lib/i18n'
import { SEEDREAM_SIZE_LIMIT_TEXT } from '../lib/size'
import zhCN from './zh-CN/translation.json'
import en from './en/translation.json'

type LocaleTree = Record<string, unknown>

const PLURAL_SUFFIX_RE = /_(zero|one|two|few|many|other)$/
const INTERPOLATION_RE = /\{\{\s*([^},\s]+)\s*(?:,[^}]*)?\}\}/g
const CJK_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/
// react-i18next 的 html-parse-stringify 会将 HTML void 标签视为自闭合空元素，导致 <Trans> 内容被拆断
const DISALLOWED_VOID_TAG_RE = /<\/?(area|base|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b[^>]*>/gi

// 英文文案中明确允许保留的中文内容（例如引用实际发送给模型的字面前缀）
const ALLOWED_EN_CJK_PATTERNS: Record<string, RegExp[]> = {
  'generalSettingsTab.addsThePrefixToNativeGeminiImage': [/“生成图像：”/g],
}

function flattenLocale(tree: LocaleTree, prefix = ''): Map<string, string> {
  const entries = new Map<string, string>()
  for (const [key, value] of Object.entries(tree)) {
    const fullKey = prefix ? `${prefix}.${key}` : key
    if (typeof value === 'string') {
      entries.set(fullKey, value)
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      for (const [childKey, childValue] of flattenLocale(value as LocaleTree, fullKey)) {
        entries.set(childKey, childValue)
      }
    }
  }
  return entries
}

function toBaseKey(key: string) {
  return key.replace(PLURAL_SUFFIX_RE, '')
}

function extractVariables(text: string): Set<string> {
  const vars = new Set<string>()
  for (const match of text.matchAll(INTERPOLATION_RE)) {
    vars.add(match[1])
  }
  return vars
}

describe('locale consistency', () => {
  const zhEntries = flattenLocale(zhCN)
  const enEntries = flattenLocale(en)

  it('翻译 Seedream 总像素范围和自动比例限制', ({ onTestFinished }) => {
    const mode = getLanguageMode()
    onTestFinished(() => setLanguageMode(mode))
    expect(zhCN.imageMessages.sizesOutsideTheModelLimitsAreAdjusted2).toBe(SEEDREAM_SIZE_LIMIT_TEXT)
    setLanguageMode('en')
    expect(translateMessage(SEEDREAM_SIZE_LIMIT_TEXT)).toContain('921,600–8,294,400')
    expect(translateMessage('自动比例不支持 4K 分辨率')).toBe('Auto aspect ratio does not support 4K resolution')
  })

  it('keeps zh-CN and en key sets aligned including plural suffixes', () => {
    const zhBaseKeys = new Set(Array.from(zhEntries.keys(), toBaseKey))
    const enBaseKeys = new Set(Array.from(enEntries.keys(), toBaseKey))

    const missingInEn = Array.from(zhBaseKeys).filter((key) => !enBaseKeys.has(key))
    const missingInZh = Array.from(enBaseKeys).filter((key) => !zhBaseKeys.has(key))

    expect(missingInEn).toEqual([])
    expect(missingInZh).toEqual([])

    // 英文若声明了复数形式，必须同时提供 _one 与 _other
    const enPluralBases = new Set(
      Array.from(enEntries.keys())
        .filter((key) => PLURAL_SUFFIX_RE.test(key))
        .map(toBaseKey),
    )
    const incompletePlurals = Array.from(enPluralBases).filter(
      (base) => !enEntries.has(`${base}_one`) || !enEntries.has(`${base}_other`),
    )
    expect(incompletePlurals).toEqual([])
  })

  it('matches interpolation variables between zh-CN and en entries', () => {
    const mismatches: string[] = []

    for (const [enKey, enValue] of enEntries) {
      const isPlural = PLURAL_SUFFIX_RE.test(enKey)
      const baseKey = toBaseKey(enKey)
      const zhValue = zhEntries.get(enKey) ?? zhEntries.get(baseKey)
      if (zhValue === undefined) continue

      const zhVars = extractVariables(zhValue)
      const enVars = extractVariables(enValue)

      if (isPlural) {
        zhVars.delete('count')
        enVars.delete('count')
      }

      const zhSorted = Array.from(zhVars).sort()
      const enSorted = Array.from(enVars).sort()
      if (zhSorted.join(',') !== enSorted.join(',')) {
        mismatches.push(`${enKey}: zh=[${zhSorted.join(', ')}] en=[${enSorted.join(', ')}]`)
      }
    }

    expect(mismatches).toEqual([])
  })

  it('does not contain unexpected CJK characters or full-width punctuation in en locale', () => {
    const unexpected: string[] = []

    for (const [key, value] of enEntries) {
      const patterns = ALLOWED_EN_CJK_PATTERNS[key] ?? []
      const stripped = patterns.reduce((text, pattern) => text.replace(pattern, ''), value)
      if (CJK_RE.test(stripped)) {
        unexpected.push(`${key}: ${value}`)
      }
    }

    expect(unexpected).toEqual([])
  })

  it('does not use HTML void element tags (other than br) in locale strings', () => {
    const violations: string[] = []

    for (const [locale, entries] of [['zh-CN', zhEntries], ['en', enEntries]] as const) {
      for (const [key, value] of entries) {
        const matches = Array.from(value.matchAll(DISALLOWED_VOID_TAG_RE), (match) => match[0])
        if (matches.length) violations.push(`${locale}:${key} -> ${matches.join(', ')}`)
      }
    }

    expect(violations).toEqual([])
  })
})
