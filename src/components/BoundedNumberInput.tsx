import { useEffect, useRef, useState, type SyntheticEvent } from 'react'
import { t, useLanguage } from '../lib/i18n'
import ViewportTooltip from './ViewportTooltip'

export interface BoundedNumberInputProps {
  value: number
  min: number
  max?: number
  emptyValue?: number
  label: string
  disabled?: boolean
  placeholder?: string
  className?: string
  formatError?: (kind: 'integer' | 'min' | 'max') => string
  getWarning?: (value: number) => string | undefined
  onCommit: (next: number) => void
}

export function BoundedNumberInput({
  value,
  min,
  max,
  emptyValue,
  label,
  disabled,
  placeholder,
  className,
  formatError,
  getWarning,
  onCommit,
}: BoundedNumberInputProps) {
  useLanguage()
  const [draft, setDraft] = useState<string | null>(null)
  const [focused, setFocused] = useState(false)
  const [atLimit, setAtLimit] = useState(false)

  useEffect(() => {
    setDraft(null)
    setAtLimit(false)
  }, [value])

  const format = (kind: 'integer' | 'min' | 'max') => {
    if (formatError) return formatError(kind)
    if (kind === 'integer') return t('common.enterAWholeNumber')
    if (kind === 'min') return t('boundedNumberInput.enterAValueOfAtLeast', { min })
    return t('boundedNumberInput.enterAValueOfAtMost', { max })
  }

  const parse = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed) {
      return emptyValue !== undefined
        ? { valid: true as const, parsed: emptyValue, error: undefined }
        : { valid: false as const, parsed: undefined, error: undefined }
    }
    const parsed = Number(trimmed)
    if (!Number.isInteger(parsed)) {
      return { valid: false as const, parsed: undefined, error: format('integer') }
    }
    if (parsed < min) {
      return { valid: false as const, parsed: undefined, error: format('min') }
    }
    if (max !== undefined && parsed > max) {
      return { valid: false as const, parsed: undefined, error: format('max') }
    }
    return { valid: true as const, parsed, error: undefined }
  }

  const input = draft ?? String(value)
  const result = parse(input)
  const tooltipText = result.error
    ?? (atLimit && max !== undefined ? format('max') : undefined)
    ?? (result.valid && input.trim() ? getWarning?.(result.parsed) : undefined)

  const latestRef = useRef({ draft, disabled, value, parse, onCommit })
  latestRef.current = { draft, disabled, value, parse, onCommit }

  const commit = () => {
    const latest = latestRef.current
    if (latest.draft === null) return
    const next = latest.parse(latest.draft)
    latestRef.current.draft = null
    setDraft(null)
    setAtLimit(false)
    if (!latest.disabled && next.valid && next.parsed !== latest.value) {
      latest.onCommit(next.parsed)
    }
  }

  // Safari 切选项卡或直接关闭弹窗可能不派发 blur，卸载时补一次提交
  useEffect(() => () => commit(), [])

  const handleIncrease = (event: SyntheticEvent<HTMLInputElement>) => {
    if (max === undefined) return
    const current = Number(input)
    if (!input.trim() || !Number.isFinite(current) || current < max) return
    event.preventDefault()
    setAtLimit(true)
  }

  return (
    <div className="relative">
      <input
        aria-label={label}
        value={input}
        onChange={(e) => {
          const text = e.target.value
          latestRef.current.draft = text
          setDraft(text)
          setAtLimit(false)
        }}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false)
          setAtLimit(false)
          commit()
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit()
            e.currentTarget.blur()
            return
          }
          if (e.key === 'ArrowUp' || e.key === '+') handleIncrease(e)
        }}
        onWheel={(e) => {
          if (e.currentTarget === document.activeElement && e.deltaY < 0) handleIncrease(e)
        }}
        disabled={disabled}
        type="number"
        min={min}
        max={max}
        placeholder={placeholder}
        className={className}
      />
      <ViewportTooltip
        visible={focused && Boolean(tooltipText)}
        className="max-w-[min(22rem,calc(100vw-1rem))] text-center"
      >
        {tooltipText}
      </ViewportTooltip>
    </div>
  )
}
