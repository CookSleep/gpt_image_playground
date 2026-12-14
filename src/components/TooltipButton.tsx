import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { useTooltip } from '../hooks/useTooltip'
import ViewportTooltip from './ViewportTooltip'

export function TooltipButton({
  tooltip,
  ariaLabel,
  className,
  wrapperClassName = 'relative inline-flex',
  tooltipClassName = 'whitespace-nowrap',
  disabled = false,
  showOnClick = false,
  stopPropagation = false,
  onClick,
  onMouseDown,
  children,
}: {
  tooltip: string
  ariaLabel?: string
  className: string
  wrapperClassName?: string
  tooltipClassName?: string
  disabled?: boolean
  showOnClick?: boolean
  stopPropagation?: boolean
  onClick?: (e: ReactMouseEvent<HTMLButtonElement>) => void
  onMouseDown?: (e: ReactMouseEvent<HTMLButtonElement>) => void
  children: ReactNode
}) {
  const tooltipState = useTooltip()

  return (
    <span className={wrapperClassName} {...tooltipState.handlers}>
      <button
        type="button"
        className={className}
        aria-label={ariaLabel ?? tooltip}
        aria-disabled={disabled}
        disabled={disabled && !showOnClick}
        onClick={(e) => {
          if (stopPropagation) e.stopPropagation()
          if (showOnClick) tooltipState.show()
          else tooltipState.dismiss()
          if (disabled) return
          void onClick?.(e)
        }}
        onMouseDown={(e) => {
          tooltipState.dismiss()
          if (disabled) return
          onMouseDown?.(e)
        }}
      >
        {children}
      </button>
      <ViewportTooltip visible={tooltipState.visible} onDismiss={tooltipState.dismiss} className={tooltipClassName}>
        {tooltip}
      </ViewportTooltip>
    </span>
  )
}
