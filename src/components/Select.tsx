import { useState, useRef, useEffect, type CSSProperties, type ReactNode } from 'react'
import { DEFAULT_DROPDOWN_MAX_HEIGHT, DROPDOWN_PANEL_CLASS, DROPDOWN_SCROLL_CLASS, getDropdownSpace } from '../lib/dropdown'
import { useTooltip } from '../hooks/useTooltip'
import { useVerticalDragReorder } from '../hooks/useVerticalDragReorder'
import { ChevronDownIcon, EditIcon, PlusIcon, TrashIcon, DragHandleIcon } from './icons'
import { TooltipButton } from './TooltipButton'
import ViewportTooltip from './ViewportTooltip'

export interface SelectOption {
  label: string
  value: string | number
  /** 选项文字的样式，如用对应字体渲染字体名 */
  style?: CSSProperties
  variant?: 'action' | 'danger'
  /** 不可选的原因；设置后选项置灰，悬停或点击时显示原因 */
  disabledReason?: string
  draggable?: boolean
  actions?: Array<{
    label: string
    variant?: 'danger'
    onClick: () => void
  }>
}

interface SelectProps {
  value: string | number
  onChange: (value: any) => void
  onReorder?: (sourceValue: string | number, targetValue: string | number, position: 'before' | 'after' | null) => void
  options: SelectOption[]
  disabled?: boolean
  className?: string
  onOpenChange?: (isOpen: boolean) => void
  showValueTooltips?: boolean
  /** 触发器中显示在当前值之前的内容 */
  prefix?: ReactNode
  /** 追加到下拉菜单的类名，如 min-w-max 让菜单宽于触发器 */
  menuClassName?: string
}

export default function Select({ value, onChange, onReorder, options, disabled, className, onOpenChange, showValueTooltips = false, prefix, menuClassName }: SelectProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [menuMaxHeight, setMenuMaxHeight] = useState(DEFAULT_DROPDOWN_MAX_HEIGHT)
  const [placement, setPlacement] = useState<'bottom' | 'top'>('bottom')
  const containerRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLDivElement>(null)

  const triggerTooltip = useTooltip()
  const [hoveredOptionTooltip, setHoveredOptionTooltip] = useState<string | number | null>(null)
  const optionTooltipTimerRef = useRef<number | null>(null)
  const optionLongPressTriggeredRef = useRef(false)

  const clearOptionTooltipTimer = () => {
    if (optionTooltipTimerRef.current) {
      window.clearTimeout(optionTooltipTimerRef.current)
      optionTooltipTimerRef.current = null
    }
  }

  const reorder = useVerticalDragReorder({
    disabled: !onReorder || !isOpen,
    onReorder: (sourceId, targetId, position) => {
      if (!onReorder) return
      const sourceOption = options.find((o) => String(o.value) === sourceId)
      const targetOption = options.find((o) => String(o.value) === targetId)
      if (!sourceOption || !targetOption || sourceOption.value === targetOption.value) return
      onReorder(sourceOption.value, targetOption.value, position)
    },
  })

  const selectedOption = options.find((o) => o.value === value)

  useEffect(() => () => {
    clearOptionTooltipTimer()
  }, [])

  useEffect(() => {
    onOpenChange?.(isOpen)
    if (!isOpen) {
      clearOptionTooltipTimer()
      setHoveredOptionTooltip(null)
      optionLongPressTriggeredRef.current = false
    }
  }, [isOpen, onOpenChange])

  useEffect(() => {
    if (!reorder.draggedId) return
    clearOptionTooltipTimer()
    setHoveredOptionTooltip(null)
    optionLongPressTriggeredRef.current = false
  }, [reorder.draggedId])

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  useEffect(() => {
    if (!isOpen) return

    const updateMenuMaxHeight = () => {
      if (!triggerRef.current) return
      const space = getDropdownSpace(triggerRef.current)
      const openUp = space.below < 120 && space.above > space.below
      setPlacement(openUp ? 'top' : 'bottom')
      setMenuMaxHeight(Math.max(0, Math.min(DEFAULT_DROPDOWN_MAX_HEIGHT, Math.floor(openUp ? space.above : space.below))))
    }

    updateMenuMaxHeight()
    window.addEventListener('resize', updateMenuMaxHeight)
    window.addEventListener('scroll', updateMenuMaxHeight, true)
    return () => {
      window.removeEventListener('resize', updateMenuMaxHeight)
      window.removeEventListener('scroll', updateMenuMaxHeight, true)
    }
  }, [isOpen])

  const handleToggle = (e: React.MouseEvent) => {
    if (disabled) return
    e.preventDefault()
    e.stopPropagation()
    setIsOpen(!isOpen)
  }

  return (
    <div ref={containerRef} className="relative w-full">
      <div
        ref={triggerRef}
        {...(showValueTooltips ? triggerTooltip.handlers : {})}
        onClick={(e) => {
          if (showValueTooltips) triggerTooltip.handlers.onClick?.()
          handleToggle(e)
          triggerTooltip.dismiss()
        }}
        className={`flex items-center justify-between gap-1 w-full cursor-pointer select-none ${className ?? ''} ${
          disabled ? '!opacity-50 !cursor-not-allowed !bg-gray-100/50 dark:!bg-white/[0.05]' : ''
        }`}
      >
        <span className="truncate">{prefix}<span style={selectedOption?.style}>{selectedOption?.label ?? value}</span></span>
        <ChevronDownIcon className={`w-3.5 h-3.5 flex-shrink-0 text-gray-400 dark:text-gray-500 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
        {showValueTooltips && (
          <ViewportTooltip visible={triggerTooltip.visible} className="max-w-[300px] break-words whitespace-pre-wrap">
            {selectedOption?.label ?? value}
          </ViewportTooltip>
        )}
      </div>

      {isOpen && (
        <div
          className={`absolute z-50 w-full ${DROPDOWN_PANEL_CLASS} ${menuClassName ?? ''} ${
            placement === 'top' ? 'bottom-full mb-1.5 animate-dropdown-up' : 'top-full mt-1.5 animate-dropdown-down'
          }`}
          style={{ maxHeight: menuMaxHeight }}
        >
          <div className={DROPDOWN_SCROLL_CLASS}>
            {options.map((option) => {
              const optionId = String(option.value)
              const isDragged = reorder.draggedId === optionId
              const isOver = reorder.overId === optionId && !isDragged
              return (
                <div
                  key={option.value}
                  data-option-value={optionId}
                  {...(option.draggable ? reorder.getItemProps(optionId) : {})}
                  onTouchStart={(e) => {
                    if (!showValueTooltips || (e.target as HTMLElement).closest('[data-drag-handle]')) return
                    clearOptionTooltipTimer()
                    optionLongPressTriggeredRef.current = false
                    optionTooltipTimerRef.current = window.setTimeout(() => {
                      optionLongPressTriggeredRef.current = true
                      setHoveredOptionTooltip(option.value)
                    }, 500)
                  }}
                  onTouchMove={clearOptionTooltipTimer}
                  onTouchEnd={(e) => {
                    clearOptionTooltipTimer()
                    if (optionLongPressTriggeredRef.current && e.cancelable) e.preventDefault()
                    optionLongPressTriggeredRef.current = false
                  }}
                  onTouchCancel={() => {
                    clearOptionTooltipTimer()
                    optionLongPressTriggeredRef.current = false
                  }}
                  onClick={(e) => {
                    if ((e.target as HTMLElement).closest('button, [data-drag-handle]')) return
                    e.preventDefault()
                    if (option.disabledReason) {
                      setHoveredOptionTooltip(option.value)
                      return
                    }
                    onChange(option.value)
                    setIsOpen(false)
                    clearOptionTooltipTimer()
                    setHoveredOptionTooltip(null)
                  }}
                  onMouseEnter={() => !reorder.draggedId && (showValueTooltips || option.disabledReason) && setHoveredOptionTooltip(option.value)}
                  onMouseLeave={() => {
                    clearOptionTooltipTimer()
                    setHoveredOptionTooltip(null)
                  }}
                  onFocus={() => !reorder.draggedId && (showValueTooltips || option.disabledReason) && setHoveredOptionTooltip(option.value)}
                  onBlur={() => {
                    clearOptionTooltipTimer()
                    setHoveredOptionTooltip(null)
                  }}
                  className={`relative flex min-h-9 items-center justify-between gap-2 px-3 py-2 text-xs transition-colors ${option.disabledReason ? 'cursor-not-allowed' : 'cursor-pointer'} ${
                    option.disabledReason
                      ? 'opacity-40 text-gray-700 dark:text-gray-300'
                      : isDragged
                      ? 'opacity-40 bg-gray-100 dark:bg-white/[0.04]'
                      : option.variant === 'action'
                      ? 'font-semibold text-blue-600 hover:bg-blue-50 dark:text-blue-400 dark:hover:bg-blue-500/10'
                      : option.variant === 'danger'
                      ? 'font-semibold text-red-600 hover:bg-red-500/[0.1] dark:text-red-400/90 dark:hover:bg-red-500/[0.16]'
                      : option.value === value
                      ? 'bg-black/[0.05] dark:bg-white/[0.08] text-blue-600 dark:text-blue-400 font-medium'
                      : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-white/[0.06]'
                  }`}
                >
                  {isOver && reorder.dropPosition === 'before' && (
                    <div className="absolute -top-[1px] left-0 right-0 h-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
                  )}
                  {isOver && reorder.dropPosition === 'after' && (
                    <div className="absolute -bottom-[1px] left-0 right-0 h-[2px] bg-blue-500 rounded-full z-40 shadow-sm pointer-events-none" />
                  )}
                  {!reorder.draggedId && (showValueTooltips || option.disabledReason) && hoveredOptionTooltip === option.value && (
                    <ViewportTooltip visible={true} className="max-w-[300px] break-words whitespace-pre-wrap">
                      {option.disabledReason ?? option.label}
                    </ViewportTooltip>
                  )}
                  <div className="flex min-w-0 flex-1 items-center gap-2 pr-2">
                    {option.draggable && (
                      <div
                        {...reorder.getHandleProps(optionId)}
                        aria-label="拖拽排序"
                        className="flex cursor-grab active:cursor-grabbing items-center justify-center text-gray-400 opacity-60 transition-opacity hover:opacity-100 dark:text-gray-500 touch-none select-none"
                      >
                        <DragHandleIcon className="h-3.5 w-3.5" />
                      </div>
                    )}
                    <span className="min-w-0 truncate" style={option.style}>{option.label}</span>
                  </div>
                  {option.actions?.length ? (
                    <span
                      className="ml-auto flex shrink-0 items-center gap-1"
                      onPointerDown={(event) => event.stopPropagation()}
                    >
                      {option.actions.map((action) => (
                        <TooltipButton
                          key={action.label}
                          tooltip={action.label}
                          stopPropagation
                          onClick={(event) => {
                            event.preventDefault()
                            action.onClick()
                            setIsOpen(false)
                          }}
                          wrapperClassName="relative flex h-5 w-5 shrink-0"
                          className={`flex h-5 w-5 shrink-0 items-center justify-center rounded transition ${action.variant === 'danger'
                            ? 'text-red-600 hover:bg-red-500/[0.1] dark:text-red-400/90 dark:hover:bg-red-500/[0.16]'
                            : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.08] dark:hover:text-gray-200'}`}
                        >
                          {action.label === '编辑' ? (
                            <EditIcon className="w-3.5 h-3.5" />
                          ) : action.label === '删除' ? (
                            <TrashIcon className="w-3.5 h-3.5" />
                          ) : (
                            action.label
                          )}
                        </TooltipButton>
                      ))}
                    </span>
                  ) : null}
                  {option.variant === 'action' && (
                    <span className="flex h-5 w-5 shrink-0 items-center justify-center">
                      <PlusIcon className="h-4 w-4" />
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
