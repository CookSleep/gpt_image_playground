import { useCallback, useEffect, useState } from 'react'
import { onDismissTooltips } from '../lib/tooltipDismiss'
import { useLongPress } from './useLongPress'

/**
 * 统一处理悬停、聚焦和长按提示。透传 tooltipProps，让气泡关闭时同步重置显示状态。
 *
 *   const tooltip = useTooltip()
 *   <button {...tooltip.handlers}>...</button>
 *   <ViewportTooltip {...tooltip.tooltipProps}>...</ViewportTooltip>
 */
export function useTooltip(delay = 500) {
  const [visible, setVisible] = useState(false)
  const longPress = useLongPress({ delay })

  const dismiss = useCallback(() => {
    longPress.cancel()
    setVisible(false)
  }, [longPress.cancel])

  // 打开弹窗时也要取消尚未触发的长按。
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

  return { tooltipProps: { visible, onDismiss: dismiss }, handlers, show, dismiss }
}
