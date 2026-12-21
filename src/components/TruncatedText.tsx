import { useEffect, useRef, type TouchEvent as ReactTouchEvent } from 'react'
import { useTooltip } from '../hooks/useTooltip'
import ViewportTooltip from './ViewportTooltip'

const DEFAULT_TOOLTIP_CLASS = 'max-w-[min(24rem,calc(100vw-1.5rem))] max-h-[calc(100dvh-2rem)] overflow-hidden whitespace-pre-wrap break-words'

interface TruncatedTextProps {
  text: string
  as?: 'p' | 'span' | 'div'
  className?: string
  tooltipClassName?: string
  selectable?: boolean
  showOnClick?: boolean
}

/** 仅在文本发生横向或纵向截断时弹出气泡 */
export default function TruncatedText({
  text,
  as = 'span',
  className = '',
  tooltipClassName = DEFAULT_TOOLTIP_CLASS,
  selectable = false,
  showOnClick = false,
}: TruncatedTextProps) {
  const ref = useRef<HTMLDivElement & HTMLParagraphElement & HTMLSpanElement>(null)
  const lastTouchAtRef = useRef(0)

  const isTruncated = () => {
    const el = ref.current
    return Boolean(el && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1))
  }
  const tooltip = useTooltip({ showOnClick, enabled: isTruncated })

  useEffect(() => {
    tooltip.dismiss()
  }, [text, tooltip.dismiss])

  const handlers = {
    ...tooltip.handlers,
    onMouseEnter: () => {
      // 忽略触屏轻点后浏览器补发的兼容 mouseenter
      if (!showOnClick && Date.now() - lastTouchAtRef.current < 800) return
      tooltip.show()
    },
    onClick: () => {
      if (!showOnClick || (selectable && window.getSelection()?.toString())) {
        tooltip.dismiss()
        return
      }
      tooltip.handlers.onClick()
    },
    onTouchStart: (e: ReactTouchEvent) => {
      lastTouchAtRef.current = Date.now()
      tooltip.handlers.onTouchStart(e)
    },
  }

  const Tag = as
  return (
    <Tag ref={ref} data-selectable-text={selectable ? '' : undefined} className={className} {...handlers}>
      {text}
      <ViewportTooltip {...tooltip.tooltipProps} className={tooltipClassName}>
        {text}
      </ViewportTooltip>
    </Tag>
  )
}
