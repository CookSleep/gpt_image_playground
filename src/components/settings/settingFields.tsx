import type { ReactNode } from 'react'

export const SETTING_INPUT_CLASS = 'w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50'

export const SETTING_NUMBER_SM_CLASS = 'w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-1.5 text-xs text-gray-700 outline-none transition focus:border-blue-300 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50'

export const SETTING_SELECT_SM_CLASS = 'w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-1.5 text-xs text-gray-700 outline-none transition-all duration-200 hover:bg-black/[0.07] dark:bg-white/[0.06] dark:text-gray-200 dark:hover:bg-white/[0.1]'

export const SETTING_SELECT_MD_CLASS = 'w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2.5 text-sm text-gray-700 outline-none transition-all duration-200 hover:bg-black/[0.07] focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:hover:bg-white/[0.1] dark:focus:border-blue-500/50'

export const SETTING_ACTION_BUTTON_CLASS = 'shrink-0 rounded-xl border border-transparent bg-black/[0.04] px-3 py-1.5 text-xs font-medium text-gray-700 transition hover:bg-black/[0.07] hover:text-gray-900 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1] dark:hover:text-white'

export const SETTING_DANGER_BUTTON_CLASS = 'shrink-0 rounded-xl border border-transparent bg-red-500/[0.12] px-3 py-1.5 text-xs font-medium text-red-600 transition hover:bg-red-500/[0.18] hover:text-red-700 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-red-500/[0.18] dark:text-red-400/90 dark:hover:bg-red-500/[0.25] dark:hover:text-red-400'

export const SETTING_CARD_CLASS = 'rounded-2xl border border-transparent bg-black/[0.04] p-4 dark:bg-white/[0.06]'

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
        <span className="block text-sm text-gray-600 dark:text-gray-300">{label}</span>
        {control}
      </div>
      {description && (
        <div data-selectable-text className="text-xs text-gray-500 dark:text-gray-500">
          {description}
        </div>
      )}
    </div>
  )
}
