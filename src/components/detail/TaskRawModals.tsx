import { useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { useStore } from '../../store'
import { CloseIcon, CopyIcon } from '../icons'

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
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm sm:p-6"
      onPointerDown={(e) => {
        backdropPointerDown.current = e.target === e.currentTarget
      }}
      onClick={(e) => {
        e.stopPropagation()
        if (backdropPointerDown.current && e.target === e.currentTarget) onClose()
        backdropPointerDown.current = false
      }}
    >
      <div
        className={`flex w-full ${response ? 'max-w-3xl' : 'max-w-2xl'} max-h-[90vh] flex-col overflow-hidden rounded-2xl bg-white shadow-xl dark:bg-[#1c1c1e]`}
        onPointerDown={(e) => {
          if (response && !(e.target as Element).closest('[data-selectable-text]')) {
            const selection = window.getSelection()
            if (selection && !selection.isCollapsed) selection.removeAllRanges()
          }
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-4 dark:border-white/[0.08] shrink-0">
          <h3 className="text-base font-semibold text-gray-900 dark:text-white">{title}</h3>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onCopy}
              className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-50 dark:bg-white/[0.04] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/[0.08] transition-colors text-xs font-medium"
            >
              <CopyIcon className="w-3.5 h-3.5" />
              全部复制
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1 text-gray-400 hover:bg-gray-100 hover:text-gray-500 dark:hover:bg-white/[0.08] dark:hover:text-gray-300 transition-colors"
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
  const showToast = useStore((s) => s.showToast)
  const copy = async (value: string) => {
    try {
      await copyTextToClipboard(value)
      showToast('复制成功', 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage('复制失败', err), 'error')
    }
  }

  return (
    <>
      {showUrls && rawImageUrls.length > 0 && (
        <RawDialog title={`原始图片链接 (${rawImageUrls.length})`} onCopy={() => copy(rawImageUrls.join('\n'))} onClose={onCloseUrls}>
          <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5 bg-gray-50/50 dark:bg-black/20 overscroll-contain">
            <div className="space-y-2.5">
              {rawImageUrls.map((url, i) => (
                <div key={i} className="group flex items-center gap-3 p-3 sm:p-4 rounded-xl bg-white dark:bg-[#1c1c1e] border border-gray-100 dark:border-white/[0.06] shadow-sm hover:shadow-md transition-all">
                  <div className="flex-1 min-w-0 flex flex-col gap-1">
                    <div className="text-xs font-medium text-gray-400 dark:text-gray-500">
                      图片 {i + 1}
                    </div>
                    <div className="text-sm text-gray-700 dark:text-gray-300 truncate select-text">
                      {url}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copy(url)}
                    className="flex-shrink-0 p-2 sm:px-3 sm:py-1.5 flex items-center justify-center gap-1.5 rounded-lg bg-gray-50 dark:bg-white/[0.04] text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-white/[0.08] transition-colors text-xs font-medium border border-transparent dark:border-white/[0.04]"
                    aria-label={`复制第 ${i + 1} 张图片链接`}
                  >
                    <CopyIcon className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">复制</span>
                  </button>
                </div>
              ))}
            </div>
          </div>
        </RawDialog>
      )}
      {showResponse && rawResponsePayload && (
        <RawDialog title="原始响应数据" response onCopy={() => copy(rawResponsePayload)} onClose={onCloseResponse}>
          <div className="flex-1 min-h-0 overflow-y-auto p-5 bg-gray-50/50 dark:bg-black/20 overscroll-contain">
            <pre data-selectable-text className="text-[11px] sm:text-xs text-gray-600 dark:text-gray-300 font-mono whitespace-pre-wrap break-all select-text">
              {rawResponsePayload.replace(/"(b64_json|base64|data)":\s*"[^"]+"/g, '"$1": "<base64_data>"')}
            </pre>
          </div>
        </RawDialog>
      )}
    </>
  )
}
