import type { ReactNode } from 'react'

export const SETTING_INPUT_CLASS = 'input-field w-full px-3 py-2.5 text-sm'

export const SETTING_NUMBER_SM_CLASS = 'input-field w-full px-3 py-1.5 text-xs disabled:cursor-not-allowed disabled:opacity-50'

export const SETTING_SELECT_SM_CLASS = 'w-full rounded-xl border border-transparent bg-fill px-3 py-1.5 text-xs text-fg-body outline-none transition-all duration-200 hover:bg-fill-hover'

export const SETTING_SELECT_WRAPPER_CLASS = 'w-max min-w-24 max-w-[65%] sm:max-w-56 shrink-0'

export const SETTING_SELECT_MD_CLASS = 'input-field w-full px-3 py-2.5 text-sm transition-all duration-200 hover:bg-fill-hover'

export const SETTING_ACTION_BUTTON_CLASS = 'btn-secondary shrink-0 rounded-xl px-3 py-1.5 text-xs font-medium text-fg-body hover:text-fg disabled:cursor-not-allowed disabled:opacity-50'

export const SETTING_DANGER_BUTTON_CLASS = 'btn-danger-soft shrink-0 rounded-xl px-3 py-1.5 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-50'

export const SETTING_CARD_CLASS = 'rounded-2xl border border-transparent bg-fill p-4'

export const SETTING_DANGER_CARD_CLASS = 'rounded-2xl bg-red-500/[0.06] p-4 dark:bg-red-500/[0.1]'

export const SETTING_BLOCK_BUTTON_CLASS = 'btn-secondary flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium text-fg-body transition-all hover:text-fg disabled:opacity-50 disabled:hover:text-fg-body'

export const SETTING_BLOCK_DANGER_BUTTON_CLASS = 'btn-danger-soft flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-all disabled:opacity-50'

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
        <span className="block min-w-0 text-sm text-fg-secondary">{label}</span>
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
