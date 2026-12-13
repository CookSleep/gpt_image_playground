import { translateMessage, useLanguage } from '../lib/i18n'
import { useStore } from '../store'
import { CheckIcon, CloseIcon, ExclamationIcon, InfoCircleIcon } from './icons'

export default function Toast() {
  useLanguage()
  const toast = useStore((s) => s.toast)

  if (!toast) return null

  const getIcon = () => {
    switch (toast.type) {
      case 'success':
        return (
          <div className="flex items-center justify-center w-5 h-5 rounded-full bg-green-100 dark:bg-green-900/50 text-tone-green">
            <CheckIcon className="w-3.5 h-3.5" strokeWidth={2.5} />
          </div>
        )
      case 'warning':
        return <ExclamationIcon className="h-5 w-5 text-tone-amber" />
      case 'error':
        return (
          <div className="flex items-center justify-center w-5 h-5 rounded-full bg-red-100 dark:bg-red-900/50 text-tone-red">
            <CloseIcon className="w-3.5 h-3.5" strokeWidth={2.5} />
          </div>
        )
      default:
        return (
          <div className="flex items-center justify-center w-5 h-5 rounded-full bg-blue-100 dark:bg-blue-900/50 text-tone-blue">
            <InfoCircleIcon className="w-3.5 h-3.5" strokeWidth={2.5} />
          </div>
        )
    }
  }

  return (
    <div className="fixed bottom-24 left-[calc((100%-var(--page-scrollbar-width))/2)] z-[120] pointer-events-none toast-enter">
      <div className="flex items-center gap-2.5 w-max max-w-[calc(100vw-32px)] sm:max-w-[min(44rem,80vw)] px-5 py-3.5 bg-surface backdrop-blur-xl border border-line rounded-full shadow-float ring-1 ring-edge text-sm font-medium text-fg-body">
        <span className="flex-shrink-0">{getIcon()}</span>
        <span className="leading-5 whitespace-pre-line text-center">{translateMessage(toast.message)}</span>
      </div>
    </div>
  )
}
