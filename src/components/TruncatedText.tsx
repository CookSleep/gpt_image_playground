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
}

/** 仅在文本发生横向或纵向截断时弹出气泡，桌面悬停或触屏长按查看完整内容 */
export default function TruncatedText({
  text,
  as = 'span',
  className = '',
  tooltipClassName = DEFAULT_TOOLTIP_CLASS,
  selectable = false,
}: TruncatedTextProps) {
  const ref = useRef<HTMLDivElement & HTMLParagraphElement & HTMLSpanElement>(null)
  const lastTouchAtRef = useRef(0)
  const tooltip = useTooltip()

  useEffect(() => {
    tooltip.dismiss()
  }, [text, tooltip.dismiss])

  const isTruncated = () => {
    const el = ref.current
    return Boolean(el && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1))
  }

  const showIfTruncated = () => {
    if (isTruncated()) tooltip.show()
  }

  const handlers = {
    ...tooltip.handlers,
    onMouseEnter: () => {
      // 忽略触屏轻点后浏览器补发的兼容 mouseenter，移动端仅靠长按展开气泡
      if (Date.now() - lastTouchAtRef.current < 800) return
      showIfTruncated()
    },
    onFocus: showIfTruncated,
    onClick: tooltip.dismiss,
    onTouchStart: (e: ReactTouchEvent) => {
      lastTouchAtRef.current = Date.now()
      if (!isTruncated()) return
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
