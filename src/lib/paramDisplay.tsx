import type { TaskParams, TaskRecord } from '../types'
import { t } from './i18n'
import { formatParameterOptionLabel } from '../domain/image'
import { useTooltip } from '../hooks/useTooltip'
import ViewportTooltip from '../components/ViewportTooltip'

type ParamKey = keyof TaskParams

export function formatBackgroundLabel(value: string) {
  const label = formatParameterOptionLabel('background', value)
  switch (value) {
    case 'auto': return t('common.auto')
    case 'transparent': return t('paramDisplay.transparent')
    case 'opaque': return t('paramDisplay.opaque')
    default: return label
  }
}

interface ParamValueProps {
  task: TaskRecord
  paramKey: ParamKey
  className?: string
  actualParams?: Partial<TaskParams>
  tooltip?: string
}

interface ActualValueBadgeProps {
  value: string
  className?: string
  variant?: 'highlight' | 'normal'
  tooltip?: string
}

export function ActualValueBadge({ value, className = '', variant = 'highlight', tooltip = t('paramDisplay.actualApiResponseValue') }: ActualValueBadgeProps) {
  const tooltipState = useTooltip({ showOnClick: true })
  const colorClass = variant === 'normal'
    ? 'bg-fill text-fg-muted'
    : 'bg-tint-yellow-strong text-yellow-800 dark:text-yellow-300'

  return (
    <span
      className={`relative inline-flex cursor-help ${colorClass} ${className}`}
      role="button"
      tabIndex={0}
      {...tooltipState.handlers}
      onClick={(e) => {
        e.stopPropagation()
        tooltipState.handlers.onClick()
      }}
    >
      {value}
      <ViewportTooltip {...tooltipState.tooltipProps} className="whitespace-nowrap">
        {tooltip}
      </ViewportTooltip>
    </span>
  )
}

export function getParamDisplay(task: TaskRecord, paramKey: ParamKey, actualParams = task.actualParams) {
  const requestedValue = task.sourceMode === 'agent' && paramKey === 'n'
    ? 'auto'
    : task.params[paramKey]
  const actualValue = actualParams?.[paramKey]
  const hasActualValue = actualValue !== undefined && actualValue !== null
  const actualOnly = hasActualValue && (requestedValue == null || !supportsTaskParam(task, paramKey))
  const displayValue = actualValue ?? requestedValue ?? t('paramDisplay.unset')
  const isMismatch =
    hasActualValue && !actualOnly &&
    requestedValue !== 'auto' &&
    // size 也可能是分辨率档位，只有像素宽高才能与图片尺寸直接比较。
    (paramKey !== 'size' || /^\s*\d+\s*[xX×]\s*\d+\s*$/.test(String(requestedValue))) &&
    String(actualValue) !== String(requestedValue)

  return {
    displayValue: String(displayValue),
    isMismatch,
    actualOnly,
    requestedValue: String(requestedValue),
    isAutoResolved: hasActualValue && requestedValue === 'auto' && String(actualValue) !== String(requestedValue),
  }
}

export function supportsTaskParam(task: TaskRecord, key: ParamKey) {
  return !Array.isArray(task.paramSupport?.disabled) || !task.paramSupport.disabled.includes(key)
}

export function DetailParamValue({ task, paramKey, className = '', actualParams, tooltip }: ParamValueProps) {
  const { displayValue, isMismatch, requestedValue, isAutoResolved, actualOnly } = getParamDisplay(task, paramKey, actualParams)

  if (actualOnly) {
    return <ActualValueBadge value={displayValue} variant="normal" className={className} tooltip={tooltip} />
  }

  if (!isMismatch) {
    if (isAutoResolved) {
      return (
        <span className={`inline-flex items-center gap-1 ${className}`}>
          <span className="text-fg-body">{requestedValue}</span>
          <span className="text-fg-disabled">|</span>
          <ActualValueBadge value={displayValue} variant="normal" className="rounded px-1 py-0.5" tooltip={tooltip} />
        </span>
      )
    }
    return <span className={`text-fg-body ${className}`}>{displayValue}</span>
  }

  return (
    <span className={`inline-flex items-center gap-1 ${className}`}>
      <span className="text-fg-body">{requestedValue}</span>
      <span className="text-fg-disabled">|</span>
      <ActualValueBadge value={displayValue} className="rounded px-1 py-0.5" tooltip={tooltip} />
    </span>
  )
}
