import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { CloseIcon } from '../icons'
import { t, useLanguage } from '../../lib/i18n'

interface FontLicensesModalProps {
  onClose: () => void
}

export default function FontLicensesModal({ onClose }: FontLicensesModalProps) {
  useLanguage()
  const [text, setText] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)

  // 清单由 npm run notices 生成，约 700 KB，打开弹窗时才加载，不进主包
  useEffect(() => {
    import('../../assets/third-party-notices.txt?raw')
      .then((mod) => setText(mod.default))
      .catch((err) => {
        console.error(t('fontLicensesModal.couldNotLoadThirdPartyLicenses'), err)
        setFailed(true)
      })
  }, [])

  const layer = useDialogLayer(onClose)
  return createPortal(
    <div
      data-no-drag-select
      className="modal-shell"
      onClick={onClose}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 w-full max-w-2xl overflow-hidden modal-panel animate-confirm-in flex flex-col max-h-[85vh] sm:max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 p-6 pb-2">
          <div className="flex items-center justify-between gap-4">
            <h3 className="text-base font-bold text-fg">{t('common.thirdPartyLicenses')}</h3>
            <button
              type="button"
              onClick={onClose}
              className="modal-close shrink-0"
              aria-label={t('common.close')}
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-6 pb-6 pt-2 custom-scrollbar min-h-0">
          {text === null ? (
            <div className="py-8 text-center text-sm text-fg-muted">{failed ? t('fontLicensesModal.couldNotLoadLicensesRefreshThePage') : t('common.loading')}</div>
          ) : (
            <pre
              data-selectable-text
              className="whitespace-pre-wrap break-words rounded-xl bg-fill p-3 font-mono text-xs leading-relaxed text-fg-secondary"
            >
              {text}
            </pre>
          )}
        </div>
      </div>
    </div>,
    layer,
  )
}
