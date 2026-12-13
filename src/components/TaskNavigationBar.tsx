import { useTooltip } from '../hooks/useTooltip'
import { t, useLanguage } from '../lib/i18n'
import { ChevronLeftIcon, ChevronRightIcon } from './icons'
import { TooltipButton } from './TooltipButton'
import ViewportTooltip from './ViewportTooltip'

export interface TaskNavigationBarProps {
  currentIndex: number
  total: number
  onPrev: () => void
  onNext: () => void
  shortcutMode?: 'arrows' | 'modified-arrows'
  className?: string
}

const NAV_BUTTON_CLASS = 'inline-flex h-8 w-9 items-center justify-center rounded-full text-fg-secondary hover:bg-fill hover:text-fg active:scale-95 transition'

export function TaskNavigationBar({
  currentIndex,
  total,
  onPrev,
  onNext,
  shortcutMode = 'arrows',
  className = '',
}: TaskNavigationBarProps) {
  useLanguage()
  const counterTooltip = useTooltip()
  const prevLabel = t('taskNavigation.previousTask')
  const nextLabel = t('taskNavigation.nextTask')
  const prevTooltip = shortcutMode === 'modified-arrows'
    ? t('taskNavigation.previousTaskModifiedShortcut')
    : t('taskNavigation.previousTaskShortcut')
  const nextTooltip = shortcutMode === 'modified-arrows'
    ? t('taskNavigation.nextTaskModifiedShortcut')
    : t('taskNavigation.nextTaskShortcut')
  const counterTooltipText = shortcutMode === 'modified-arrows'
    ? t('taskNavigation.switcherModifiedHint')
    : t('taskNavigation.switcherHint')

  return (
    <nav
      aria-label={t('taskNavigation.navigationLabel')}
      data-lightbox-control
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      className={`bg-popover backdrop-blur-xl shadow-float rounded-full border border-line flex items-center p-1 pointer-events-auto${className ? ` ${className}` : ''}`}
    >
      <TooltipButton
        tooltip={prevTooltip}
        ariaLabel={prevLabel}
        className={NAV_BUTTON_CLASS}
        onClick={onPrev}
      >
        <ChevronLeftIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
      </TooltipButton>
      <div className="w-px h-4 bg-line mx-0.5" aria-hidden="true" />
      <span className="relative inline-flex" {...counterTooltip.handlers}>
        <output className="min-w-[3.75rem] px-2 text-center text-xs sm:text-sm font-medium tabular-nums text-fg-secondary select-none">
          {currentIndex + 1} / {total}
        </output>
        <ViewportTooltip visible={counterTooltip.visible} onDismiss={counterTooltip.dismiss} className="whitespace-nowrap">
          {counterTooltipText}
        </ViewportTooltip>
      </span>
      <div className="w-px h-4 bg-line mx-0.5" aria-hidden="true" />
      <TooltipButton
        tooltip={nextTooltip}
        ariaLabel={nextLabel}
        className={NAV_BUTTON_CLASS}
        onClick={onNext}
      >
        <ChevronRightIcon className="w-4 h-4" strokeWidth={2} aria-hidden="true" />
      </TooltipButton>
    </nav>
  )
}

export default TaskNavigationBar
