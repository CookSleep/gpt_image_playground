import { useCallback, useEffect, useState } from 'react'
import { onDismissTooltips } from '../lib/tooltipDismiss'
import { useLongPress } from './useLongPress'

/**
 * Unified tooltip hook that manages visibility, hover/focus/touch handlers,
 * and a `dismiss()` helper to hide the tooltip before opening modals, etc.
 *
 * Automatically subscribes to the global `dismissAllTooltips()` signal so
 * that every tooltip using this hook is hidden when any modal opens.
 *
 * Usage:
 *   const tooltip = useTooltip()
 *   <button {...tooltip.handlers} onClick={() => { tooltip.dismiss(); openModal() }}>
 *   <ViewportTooltip visible={tooltip.visible}>...</ViewportTooltip>
 */
export function useTooltip(delay = 500) {
  const [visible, setVisible] = useState(false)
  const longPress = useLongPress({ delay })

  /** Immediately hide the tooltip and cancel any pending timer.
   *  Call this before opening a modal / performing an action that takes focus away. */
  const dismiss = useCallback(() => {
    longPress.cancel()
    setVisible(false)
  }, [longPress.cancel])

  // Auto-dismiss when any modal opens via the global bus
  useEffect(() => {
    return onDismissTooltips(dismiss)
  }, [dismiss])

  const show = useCallback(() => {
    setVisible(true)
  }, [])

  const hide = useCallback(() => {
    setVisible(false)
  }, [])

  const handlers = {
    onMouseEnter: show,
    onMouseLeave: hide,
    onFocus: show,
    onBlur: hide,
    onClick: longPress.clearTimer,
    ...longPress.bind(show),
  }

  return { visible, handlers, show, dismiss }
}
