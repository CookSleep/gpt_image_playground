import { useCallback, useEffect, useRef, useState } from 'react'
import { onDismissTooltips } from '../lib/tooltipDismiss'
import { useLongPress } from './useLongPress'

export interface UseTooltipOptions {
  delay?: number
  showOnClick?: boolean
  autoHideMs?: number
  enabled?: () => boolean
}

/**
 * 统一处理悬停、聚焦和长按提示。透传 tooltipProps，让气泡关闭时同步重置显示状态。
 *
 *   const tooltip = useTooltip()
 *   <button {...tooltip.handlers}>...</button>
 *   <ViewportTooltip {...tooltip.tooltipProps}>...</ViewportTooltip>
 */
export function useTooltip(options: UseTooltipOptions = {}) {
  const optionsRef = useRef(options)
  optionsRef.current = options
  const [visible, setVisible] = useState(false)
  const autoHideRef = useRef<number | undefined>(undefined)
  const longPress = useLongPress({ delay: options.delay })

  const clearAutoHide = useCallback(() => {
    window.clearTimeout(autoHideRef.current)
    autoHideRef.current = undefined
  }, [])

  useEffect(() => clearAutoHide, [clearAutoHide])

  const hide = useCallback(() => {
    clearAutoHide()
    setVisible(false)
  }, [clearAutoHide])

  const show = useCallback(() => {
    if (optionsRef.current.enabled?.() === false) return
    clearAutoHide()
    setVisible(true)
    const ms = optionsRef.current.autoHideMs
    if (ms != null) autoHideRef.current = window.setTimeout(hide, ms)
  }, [clearAutoHide, hide])

  const dismiss = useCallback(() => {
    longPress.cancel()
    hide()
  }, [longPress.cancel, hide])

  // 打开弹窗时也要取消尚未触发的长按。
  useEffect(() => {
    return onDismissTooltips(dismiss)
  }, [dismiss])

  const onClick = useCallback(() => {
    if (!optionsRef.current.showOnClick) return dismiss()
    longPress.clearTimer()
    show()
  }, [dismiss, longPress.clearTimer, show])

  const handlers = {
    onMouseEnter: show,
    onMouseLeave: hide,
    onFocus: show,
    onBlur: hide,
    onClick,
    ...longPress.bind(show, { shouldIgnore: () => optionsRef.current.enabled?.() === false, onCancel: hide }),
  }

  return { tooltipProps: { visible, onDismiss: dismiss }, handlers, visible, show, hide, dismiss }
}
