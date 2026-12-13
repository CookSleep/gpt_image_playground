import { useEffect, useRef, useState } from 'react'
import { t, useLanguage } from '../../lib/i18n'
import { DEFAULT_PARAMS } from '../../types'
import type { resolveImageSpec } from '../../domain/image'
import { useStore } from '../../store'

type NumberField = 'n' | 'output_compression' | 'frame_count' | 'frame_duration_ms'

export function useNumberParam(spec: ReturnType<typeof resolveImageSpec>, field: NumberField, auto = false) {
  useLanguage()
  const saved = spec.params[field]
  const control = spec.controls[field]
  const savedText = auto ? 'auto' : String(saved ?? '')
  const [draft, setDraft] = useState<string | null>(null)
  useEffect(() => {
    setDraft(null)
  }, [savedText])

  const input = draft ?? savedText
  const empty = field === 'n' ? DEFAULT_PARAMS.n : field === 'output_compression' ? null : saved
  function parse(text: string) {
    const trimmed = text.trim()
    const value = trimmed ? Number(trimmed) : empty
    const reason = trimmed && !Number.isInteger(value) ? t('common.enterAWholeNumber')
      : field === 'n' && value !== null && control.min !== undefined && value < control.min ? t('numberParamInput.minimumImageCount', { min: control.min })
      : field === 'n' && value !== null && control.max !== undefined && value > control.max ? t('numberParamInput.maximumImageCount', { max: control.max })
      : spec.output.valueReason(field, value)
    return { value, reason }
  }

  const { reason } = parse(input)
  const latestRef = useRef({ draft, saved, control, field, parse })
  latestRef.current = { draft, saved, control, field, parse }

  const edit = (text: string) => {
    latestRef.current.draft = text
    setDraft(text)
    return Boolean(parse(text).reason)
  }
  const commit = () => {
    const latest = latestRef.current
    if (latest.draft === null) return
    const next = latest.parse(latest.draft)
    latestRef.current.draft = null
    setDraft(null)
    if (!latest.control.disabledReason && !next.reason && next.value !== latest.saved) {
      useStore.getState().setParams({ [latest.field]: next.value })
    }
  }

  return { input, edit, reason, control, auto, commit }
}

interface Props {
  param: ReturnType<typeof useNumberParam>
  label?: string
  className: string
  fitWidth?: boolean
  placeholder?: string
  onEdit?: (invalid: boolean) => void
  onFocus?: () => void
  onBlur?: () => void
  onLimit?: () => void
  blurOnEnter?: boolean
}

export default function NumberParamInput({
  param, label, className, fitWidth, placeholder, onEdit, onFocus, onBlur, onLimit, blurOnEnter,
}: Props) {
  const commitRef = useRef(param.commit)
  commitRef.current = param.commit
  // 弹层关闭时浏览器可能不派发 blur。
  useEffect(() => () => commitRef.current(), [])

  const handleIncrease = (event: React.SyntheticEvent<HTMLInputElement>) => {
    if (param.control.max === undefined) return
    const current = Number(param.input)
    if (!param.input.trim() || !Number.isFinite(current) || current < param.control.max) return
    event.preventDefault()
    onLimit?.()
  }

  return (
    <input
      aria-label={label}
      value={param.input}
      onChange={(e) => {
        const invalid = param.edit(e.target.value)
        onEdit?.(invalid)
      }}
      onFocus={onFocus}
      onBlur={() => {
        onBlur?.()
        param.commit()
      }}
      onKeyDown={(e) => {
        if (blurOnEnter && e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'ArrowUp' || e.key === '+') handleIncrease(e)
      }}
      onWheel={(e) => {
        if (e.currentTarget === document.activeElement && e.deltaY < 0) handleIncrease(e)
      }}
      disabled={Boolean(param.control.disabledReason)}
      type={param.auto ? 'text' : 'number'}
      step={param.auto ? undefined : 1}
      min={param.auto ? undefined : param.control.min}
      max={param.auto ? undefined : param.control.max}
      placeholder={placeholder}
      style={fitWidth ? { width: `${Math.max(1, param.input.length)}ch` } : undefined}
      className={className}
    />
  )
}
