import { useRef, useState, type ReactNode } from 'react'
import { dismissAllTooltips } from '../../lib/tooltipDismiss'
import { usePopoverDismiss } from '../../hooks/usePopoverDismiss'
import { ChevronDownIcon } from '../icons'

export const CHIP_BASE_CLASS = 'h-8 px-3.5 rounded-full text-xs transition-colors duration-200 focus:outline-none'
export const CHIP_IDLE_CLASS = 'bg-fill hover:bg-fill-hover text-fg-body'
const PANEL_WIDTH = 240
const ACTIVE_CLASS = 'bg-blue-500/[0.1] dark:bg-blue-500/[0.16] hover:bg-blue-500/[0.14] dark:hover:bg-blue-500/[0.22] text-tone-blue'

/** 参数栏中点击展开弹层的胶囊，summary 为折叠时显示的当前值 */
export default function ParamPopoverChip({
  label,
  summary,
  active = false,
  className = '',
  mobileMenu = false,
  inlineMobile = false,
  children,
}: {
  label: string
  summary?: string
  active?: boolean
  className?: string
  mobileMenu?: boolean
  inlineMobile?: boolean
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const [alignRight, setAlignRight] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  usePopoverDismiss(open, [panelRef, buttonRef], () => {
    if (panelRef.current?.contains(document.activeElement)) {
      (document.activeElement as HTMLElement).blur()
    }
    setOpen(false)
  })

  if (mobileMenu) {
    return (
      <div className={`relative min-w-0 max-sm:flex-auto sm:contents ${className}`}>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => {
            dismissAllTooltips()
            if (open && panelRef.current?.contains(document.activeElement)) {
              (document.activeElement as HTMLElement).blur()
            }
            setOpen((value) => !value)
          }}
          aria-expanded={open}
          className={`flex w-full items-center gap-1 min-w-0 sm:hidden ${CHIP_BASE_CLASS} ${active ? ACTIVE_CLASS : CHIP_IDLE_CLASS} ${open && !active ? '!bg-fill-hover' : ''}`}
        >
          <span className="flex-shrink-0">{label}</span>
          {summary && <span className={`flex-1 truncate text-left ${active ? 'opacity-75' : 'text-fg-faint'}`}>· {summary}</span>}
          <ChevronDownIcon className={`ml-auto w-3.5 h-3.5 flex-shrink-0 transition-transform duration-200 ${active ? '' : 'text-fg-faint'} ${open ? 'rotate-180' : ''}`} />
        </button>
        <div
          ref={panelRef}
          className={open
            ? 'popover-panel absolute bottom-full left-0 right-0 z-40 mb-2 flex max-h-[70dvh] flex-col gap-2 overflow-y-auto rounded-xl p-3 animate-dropdown-up sm:contents'
            : 'hidden sm:contents'}
        >
          {children}
        </div>
      </div>
    )
  }

  if (inlineMobile) {
    return (
      <div className={`relative min-w-0 max-sm:contents sm:shrink-0 ${className}`}>
        <button
          ref={buttonRef}
          type="button"
          onClick={() => {
            dismissAllTooltips()
            const rect = buttonRef.current?.getBoundingClientRect()
            if (rect) setAlignRight(rect.left + PANEL_WIDTH > window.innerWidth - 8)
            setOpen((value) => !value)
          }}
          aria-expanded={open}
          className={`hidden w-full items-center gap-1 min-w-0 sm:flex ${CHIP_BASE_CLASS} ${active ? ACTIVE_CLASS : CHIP_IDLE_CLASS} ${open && !active ? '!bg-fill-hover' : ''}`}
        >
          <span className="flex-shrink-0">{label}</span>
          {summary && <span className={`flex-1 truncate text-left ${active ? 'opacity-75' : 'text-fg-faint'}`}>· {summary}</span>}
          <ChevronDownIcon className={`ml-auto w-3.5 h-3.5 flex-shrink-0 transition-transform duration-200 ${active ? '' : 'text-fg-faint'} ${open ? 'rotate-180' : ''}`} />
        </button>
        <div
          ref={panelRef}
          style={{ width: PANEL_WIDTH }}
          className={`${open ? `popover-panel sm:absolute sm:bottom-full ${alignRight ? 'sm:right-0' : 'sm:left-0'} sm:z-40 sm:mb-2 sm:flex sm:flex-col sm:gap-2 sm:rounded-xl sm:p-3 sm:animate-dropdown-up` : 'sm:hidden'} max-sm:contents`}
        >
          {children}
        </div>
      </div>
    )
  }

  return (
    <div className={`relative min-w-0 max-sm:flex-auto ${className}`}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => {
          dismissAllTooltips()
          // 胶囊靠近窗口右侧时弹层改为右对齐，避免超出屏幕
          const rect = buttonRef.current?.getBoundingClientRect()
          if (rect) setAlignRight(rect.left + PANEL_WIDTH > window.innerWidth - 8)
          setOpen((value) => !value)
        }}
        aria-expanded={open}
        className={`flex w-full items-center gap-1 min-w-0 ${CHIP_BASE_CLASS} ${active ? ACTIVE_CLASS : CHIP_IDLE_CLASS} ${open && !active ? '!bg-fill-hover' : ''}`}
      >
        <span className="flex-shrink-0">{label}</span>
        {summary && <span className={`flex-1 truncate text-left ${active ? 'opacity-75' : 'text-fg-faint'}`}>· {summary}</span>}
        <ChevronDownIcon className={`ml-auto w-3.5 h-3.5 flex-shrink-0 transition-transform duration-200 ${active ? '' : 'text-fg-faint'} ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div
          ref={panelRef}
          style={{ width: PANEL_WIDTH }}
          className={`popover-panel absolute bottom-full ${alignRight ? 'right-0' : 'left-0'} z-40 mb-2 flex flex-col gap-2 rounded-xl p-3 animate-dropdown-up`}
        >
          {children}
        </div>
      )}
    </div>
  )
}
