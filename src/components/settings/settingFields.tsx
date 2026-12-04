import type { ReactNode } from 'react'

export const SETTING_INPUT_CLASS = 'w-full rounded-xl border border-transparent bg-fill px-3 py-2.5 text-sm text-fg-body outline-none transition focus:border-blue-300 dark:focus:border-blue-500/50'

export const SETTING_NUMBER_SM_CLASS = 'w-full rounded-xl border border-transparent bg-fill px-3 py-1.5 text-xs text-fg-body outline-none transition focus:border-blue-300 disabled:cursor-not-allowed disabled:opacity-50 dark:focus:border-blue-500/50'

export const SETTING_SELECT_SM_CLASS = 'w-full rounded-xl border border-transparent bg-fill px-3 py-1.5 text-xs text-fg-body outline-none transition-all duration-200 hover:bg-fill-hover'

export const SETTING_SELECT_MD_CLASS = 'w-full rounded-xl border border-transparent bg-fill px-3 py-2.5 text-sm text-fg-body outline-none transition-all duration-200 hover:bg-fill-hover focus:border-blue-300 dark:focus:border-blue-500/50'

export const SETTING_ACTION_BUTTON_CLASS = 'shrink-0 rounded-xl border border-transparent bg-fill px-3 py-1.5 text-xs font-medium text-fg-body transition hover:bg-fill-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-50'

export const SETTING_DANGER_BUTTON_CLASS = 'shrink-0 rounded-xl border border-transparent bg-red-500/[0.12] px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-500/[0.18] hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-500/[0.18] dark:text-red-400/90 dark:hover:bg-red-500/[0.25] dark:hover:text-red-400'

export const SETTING_CARD_CLASS = 'rounded-2xl border border-transparent bg-fill p-4'

export const SETTING_DANGER_CARD_CLASS = 'rounded-2xl bg-red-500/[0.06] p-4 dark:bg-red-500/[0.1]'

export const SETTING_BLOCK_BUTTON_CLASS = 'flex w-full items-center justify-center gap-2 rounded-xl bg-fill px-4 py-2.5 text-sm font-medium text-fg-body transition-all hover:bg-fill-hover hover:text-fg disabled:opacity-50 disabled:hover:bg-fill disabled:hover:text-fg-body'

export const SETTING_BLOCK_DANGER_BUTTON_CLASS = 'flex w-full items-center justify-center gap-2 rounded-xl bg-red-500/[0.12] px-4 py-2.5 text-sm font-medium text-red-600 transition-all hover:bg-red-500/[0.18] hover:text-red-700 disabled:opacity-50 disabled:hover:bg-red-500/[0.12] disabled:hover:text-red-600 dark:bg-red-500/[0.18] dark:text-red-400/90 dark:hover:bg-red-500/[0.25] dark:hover:text-red-400 dark:disabled:hover:bg-red-500/[0.18] dark:disabled:hover:text-red-400/90'

export interface SettingRowProps {
  label: ReactNode
  description?: ReactNode
  control: ReactNode
  className?: string
}

export function SettingRow({ label, description, control, className }: SettingRowProps) {
  return (
    <div className={className ?? 'block'}>
      <div className="mb-1 flex items-center justify-between gap-3">
        <span className="block text-sm text-fg-secondary">{label}</span>
        {control}
      </div>
      {description && (
        <div data-selectable-text className="text-xs leading-relaxed text-fg-muted">
          {description}
        </div>
      )}
    </div>
  )
}
