import { useState, type InputHTMLAttributes } from 'react'
import { EyeIcon, EyeOffIcon } from './icons'

export interface PasswordInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  maskable?: boolean
  showLabel?: string
  hideLabel?: string
}

export function PasswordInput({
  maskable = true,
  showLabel = '显示',
  hideLabel = '隐藏',
  className,
  ...props
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false)
  const masked = maskable && !visible

  return (
    <div className="relative">
      <input
        {...props}
        type={masked ? 'password' : 'text'}
        className={`${className ?? ''}${maskable ? ' pr-10' : ''}`}
      />
      {maskable && (
        <button
          type="button"
          onClick={() => setVisible((v) => !v)}
          className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-gray-400 transition-colors hover:text-gray-600 dark:hover:text-gray-200"
          tabIndex={-1}
          aria-label={visible ? hideLabel : showLabel}
        >
          {visible ? <EyeIcon className="h-4 w-4" /> : <EyeOffIcon className="h-4 w-4" />}
        </button>
      )}
    </div>
  )
}
