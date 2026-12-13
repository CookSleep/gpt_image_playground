import { useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { useStore } from '../../store'
import { CloseIcon, CopyIcon } from '../icons'
import { t, useLanguage } from '../../lib/i18n'

interface RawDialogProps {
  title: string
  response?: boolean
  onClose: () => void
  onCopy: () => void
  children: ReactNode
}

function RawDialog({ title, response, onClose, onCopy, children }: RawDialogProps) {
  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(onClose, 'app-dialogs', hasDialogRoot)
  const backdropPointerDown = useRef(false)
  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-[60] sm:p-6"
      onClick={(e) => {
        e.stopPropagation()
        backdropPointerDown.current = false
      }}
    >
      <div
        className="modal-backdrop"
        onPointerDown={() => {
          backdropPointerDown.current = true
        }}
        onClick={(e) => {
          e.stopPropagation()
          if (backdropPointerDown.current) onClose()
          backdropPointerDown.current = false
        }}
      />
      <div
        className={`relative z-10 flex w-full ${response ? 'max-w-3xl' : 'max-w-2xl'} max-h-[90vh] flex-col overflow-hidden modal-panel rounded-2xl animate-modal-in`}
        onPointerDown={(e) => {
          backdropPointerDown.current = false
          if (response && !(e.target as Element).closest('[data-selectable-text]')) {
            const selection = window.getSelection()
            if (selection && !selection.isCollapsed) selection.removeAllRanges()
          }
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-line px-5 py-4 shrink-0">
          <h3 className="text-base font-bold text-fg">{title}</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCopy}
              className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-fill-subtle text-fg-secondary hover:bg-fill transition-colors text-xs font-medium"
            >
              <CopyIcon className="w-3.5 h-3.5" />
              {t('taskRawModals.copyAll')}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="modal-close"
            >
              <CloseIcon className="w-5 h-5" />
            </button>
          </div>
        </div>
        {children}
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}

interface TaskRawModalsProps {
  rawImageUrls: string[]
  rawResponsePayload?: string
  showUrls: boolean
  showResponse: boolean
  onCloseUrls: () => void
  onCloseResponse: () => void
}

export default function TaskRawModals({
  rawImageUrls, rawResponsePayload, showUrls, showResponse, onCloseUrls, onCloseResponse,
}: TaskRawModalsProps) {
  useLanguage()
  const showToast = useStore((s) => s.showToast)
  const copy = async (value: string) => {
    try {
      await copyTextToClipboard(value)
      showToast(t('taskRawModals.copied'), 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(t('common.copyFailed'), err), 'error')
    }
  }

  return (
    <>
      {showUrls && rawImageUrls.length > 0 && (
        <RawDialog title={t('taskRawModals.originalImageLinks', { rawImageUrlsCount: rawImageUrls.length })} onCopy={() => copy(rawImageUrls.join('\n'))} onClose={onCloseUrls}>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5 bg-sunken overscroll-contain">
            <div className="space-y-2.5">
              {rawImageUrls.map((url, i) => (
                <div key={i} className="group flex items-center gap-3 p-3 sm:p-4 rounded-xl bg-card border border-line shadow-sm hover:shadow-md transition-all">
                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <div className="text-xs font-medium text-fg-faint">
                      {t('taskRawModals.image')} {i + 1}
                    </div>
                    <div className="text-sm text-fg-body truncate select-text">
                      {url}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copy(url)}
                    className="flex-shrink-0 p-2 sm:px-3 sm:py-1.5 flex items-center justify-center gap-1.5 rounded-lg bg-fill-subtle text-fg-secondary hover:bg-fill transition-colors text-xs font-medium border border-transparent dark:border-white/[0.04]"
                    aria-label={t('taskRawModals.copyLinkForImage', { value: i + 1 })}
                  >
                    <CopyIcon className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">{t('common.copy')}</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </RawDialog>
      )}
      {showResponse && rawResponsePayload && (
        <RawDialog title={t('taskRawModals.rawResponse')} response onCopy={() => copy(rawResponsePayload)} onClose={onCloseResponse}>
          <div className="flex-1 min-h-0 overflow-y-auto p-5 bg-sunken overscroll-contain">
            <pre data-selectable-text className="text-xs leading-relaxed text-fg-secondary font-mono whitespace-pre-wrap break-all select-text">
              {rawResponsePayload.replace(/"(b64_json|base64|data)":\s*"[^"]+"/g, '"$1": "<base64_data>"')}
            </pre>
          </div>
        </RawDialog>
      )}
    </>
  )
}
