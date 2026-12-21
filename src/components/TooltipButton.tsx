import type { MouseEvent as ReactMouseEvent, ReactNode } from 'react'
import { useTooltip } from '../hooks/useTooltip'
import ViewportTooltip from './ViewportTooltip'

export function TooltipButton({
  tooltip,
  ariaLabel,
  ariaPressed,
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
  ariaPressed?: boolean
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
  const tooltipState = useTooltip({ showOnClick })
  const { onClick: handleTooltipClick, ...wrapperHandlers } = tooltipState.handlers

  return (
    <span className={wrapperClassName} {...wrapperHandlers}>
      <button
        type="button"
        className={className}
        aria-label={ariaLabel ?? tooltip}
        aria-pressed={ariaPressed}
        aria-disabled={disabled}
        disabled={disabled && !showOnClick}
        onClick={(e) => {
          if (stopPropagation) e.stopPropagation()
          handleTooltipClick()
          if (disabled) return
          void onClick?.(e)
        }}
        onMouseDown={(e) => {
          if (!showOnClick) tooltipState.dismiss()
          if (disabled) return
          onMouseDown?.(e)
        }}
      >
        {children}
      </button>
      <ViewportTooltip {...tooltipState.tooltipProps} className={tooltipClassName}>
        {tooltip}
      </ViewportTooltip>
    </span>
  )
}
