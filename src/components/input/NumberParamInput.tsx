import { useEffect, useRef, useState } from 'react'
import { DEFAULT_PARAMS } from '../../types'
import { IMAGE_PARAMETER_SCHEMA, type resolveImageSpec } from '../../domain/image'
import { useStore } from '../../store'

type NumberField = 'n' | 'output_compression' | 'frame_count' | 'frame_duration_ms'

export function useNumberParam(spec: ReturnType<typeof resolveImageSpec>, field: NumberField, auto = false) {
  const saved = spec.params[field]
  const control = spec.controls[field]
  const savedText = auto ? 'auto' : String(saved ?? '')
  const [draft, setDraft] = useState<string | null>(null)
  const [atLimit, setAtLimit] = useState(false)
  useEffect(() => {
    setDraft(null)
    setAtLimit(false)
  }, [savedText])

  const input = draft ?? savedText
  const empty = field === 'n' ? DEFAULT_PARAMS.n : field === 'output_compression' ? null : saved
  function parse(text: string) {
    const trimmed = text.trim()
    const value = trimmed ? Number(trimmed) : empty
    if (trimmed && !Number.isInteger(value)) {
      const label = field === 'n' ? '请求数量' : IMAGE_PARAMETER_SCHEMA[field].label
      return { value, reason: `${label}须为整数` }
    }
    const reason = field === 'n' && value !== null && control.min !== undefined && value < control.min ? `最小请求数量为 ${control.min}`
      : field === 'n' && value !== null && control.max !== undefined && value > control.max ? `最大请求数量为 ${control.max}`
      : spec.output.valueReason(field, value)
    return { value, reason }
  }

  const { value, reason } = parse(input)
  const edit = (text: string) => {
    setDraft(text)
    setAtLimit(false)
    return Boolean(parse(text).reason)
  }
  const commit = () => {
    if (draft !== null && !control.disabledReason && !reason && value !== saved) {
      const state = useStore.getState()
      if (state.params[field] === saved) state.setParams({ [field]: value })
    }
    setDraft(null)
    setAtLimit(false)
  }

  return { input, edit, reason, control, auto, atLimit, setAtLimit, commit }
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
  const pending = useRef<(() => void) | null>(null)
  pending.current = param.commit
  // 弹层关闭时浏览器可能不派发 blur。
  useEffect(() => () => pending.current?.(), [])

  const handleIncrease = (event: React.SyntheticEvent<HTMLInputElement>) => {
    if (param.control.max === undefined || Number(param.input) < param.control.max) return
    event.preventDefault()
    param.setAtLimit(true)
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
        pending.current = null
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
      min={param.auto ? undefined : param.control.min}
      max={param.auto ? undefined : param.control.max}
      placeholder={placeholder}
      style={fitWidth ? { width: `${Math.max(1, param.input.length)}ch` } : undefined}
      className={className}
    />
  )
}
