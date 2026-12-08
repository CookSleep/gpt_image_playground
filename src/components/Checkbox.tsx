import React from 'react'

export interface CheckboxProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'onChange'> {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: React.ReactNode
  tone?: 'primary' | 'danger'
}

export function Checkbox({ checked, onChange, label, tone = 'primary', className, ...props }: CheckboxProps) {
  const disabled = Boolean(props.disabled)
  const toneClasses = tone === 'danger'
    ? `border-red-300/80 ${disabled ? '' : 'hover:border-red-400/80 dark:hover:border-red-500/50'} checked:bg-red-500/85 checked:border-transparent focus:ring-red-500/20 dark:border-red-500/30 dark:checked:bg-red-500/60 dark:checked:border-transparent`
    : `border-gray-300 ${disabled ? '' : 'hover:border-gray-400 dark:hover:border-white/30'} checked:bg-blue-500 checked:border-blue-500 focus:ring-blue-500/20 dark:border-white/15 dark:checked:bg-blue-500 dark:checked:border-transparent`
  const cursorClass = disabled ? 'cursor-not-allowed' : 'cursor-pointer'
  return (
    <label className={`flex items-center gap-2.5 ${cursorClass} group ${className || ''}`}>
      <div className="relative flex items-center justify-center">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className={`peer appearance-none w-4 h-4 rounded-[4px] border bg-white focus:outline-none focus:ring-2 focus:ring-offset-1 focus:ring-offset-white dark:bg-white/5 dark:focus:ring-offset-gray-900 transition-all ${cursorClass} ${toneClasses}`}
          {...props}
        />
        <svg
          className="absolute w-2.5 h-2.5 pointer-events-none opacity-0 peer-checked:opacity-100 scale-50 peer-checked:scale-100 transition-all duration-200 text-white"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2.5}
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.5l3.5 3.5L19 6.5" />
        </svg>
      </div>
      {label && <span className={`text-sm font-medium text-fg-body ${disabled ? '' : 'group-hover:text-fg'} transition-colors select-none`}>{label}</span>}
    </label>
  )
}
