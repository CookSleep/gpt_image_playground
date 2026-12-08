import { useCallback, useEffect, useRef } from 'react'
import type { MouseEvent as ReactMouseEvent, TouchEvent as ReactTouchEvent } from 'react'

const DEFAULT_DELAY_MS = 500
const DEFAULT_MOVE_THRESHOLD = 10
const COMPAT_CLICK_SUPPRESS_MS = 450

interface UseLongPressOptions {
  delay?: number
  moveThreshold?: number
  preventContextMenu?: boolean
}

interface BindLongPressOptions {
  disabled?: boolean
  shouldIgnore?: (target: EventTarget | null) => boolean
  onCancel?: () => void
}

/**
 * 统一移动端长按交互：计时触发、位移或中断取消，并拦截松手后可能补发的兼容 mousedown / click，
 * 避免长按查看提示或呼出操作栏后误触发元素本身的点击行为。
 */
export function useLongPress(options: UseLongPressOptions = {}) {
  const {
    delay = DEFAULT_DELAY_MS,
    moveThreshold = DEFAULT_MOVE_THRESHOLD,
    preventContextMenu = false,
  } = options

  const timerRef = useRef<number | null>(null)
  const startPointRef = useRef<{ x: number; y: number } | null>(null)
  const triggeredRef = useRef(false)
  const suppressCompatClickUntilRef = useRef(0)

  const clearTimer = useCallback(() => {
    startPointRef.current = null
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const cancel = useCallback(() => {
    clearTimer()
    triggeredRef.current = false
    suppressCompatClickUntilRef.current = 0
  }, [clearTimer])

  useEffect(() => clearTimer, [clearTimer])

  const bind = useCallback((onTrigger: () => void, bindOpts?: BindLongPressOptions) => {
    const handlers = {
      onPointerDownCapture: () => {
        suppressCompatClickUntilRef.current = 0
        triggeredRef.current = false
      },
      onMouseDownCapture: (e: ReactMouseEvent) => {
        if (Date.now() < suppressCompatClickUntilRef.current) {
          e.preventDefault()
          e.stopPropagation()
        }
      },
      onClickCapture: (e: ReactMouseEvent) => {
        if (Date.now() < suppressCompatClickUntilRef.current) {
          suppressCompatClickUntilRef.current = 0
          e.preventDefault()
          e.stopPropagation()
        }
      },
      onTouchStart: (e: ReactTouchEvent) => {
        clearTimer()
        suppressCompatClickUntilRef.current = 0
        triggeredRef.current = false
        if (bindOpts?.disabled || bindOpts?.shouldIgnore?.(e.target)) return
        const touch = e.touches?.[0]
        startPointRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null
          triggeredRef.current = true
          onTrigger()
        }, delay)
      },
      onTouchMove: (e: ReactTouchEvent) => {
        if (timerRef.current == null && !triggeredRef.current) return
        const touch = e.touches?.[0]
        const start = startPointRef.current
        if (!touch || !start || Math.hypot(touch.clientX - start.x, touch.clientY - start.y) > moveThreshold) {
          clearTimer()
          bindOpts?.onCancel?.()
        }
      },
      onTouchEnd: (e: ReactTouchEvent | TouchEvent) => {
        clearTimer()
        if (triggeredRef.current) {
          if (e.cancelable) e.preventDefault()
          suppressCompatClickUntilRef.current = Date.now() + COMPAT_CLICK_SUPPRESS_MS
        }
        triggeredRef.current = false
      },
      onTouchCancel: () => {
        cancel()
        bindOpts?.onCancel?.()
      },
    }

    if (!preventContextMenu) return handlers

    return {
      ...handlers,
      onContextMenu: (e: ReactMouseEvent) => {
        if (triggeredRef.current || Date.now() < suppressCompatClickUntilRef.current) {
          e.preventDefault()
        }
      },
    }
  }, [cancel, clearTimer, delay, moveThreshold, preventContextMenu])

  return { bind, clearTimer, cancel }
}
