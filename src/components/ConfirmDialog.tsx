import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { Checkbox } from './Checkbox'
import { CopyIcon, ExclamationIcon, InfoCircleIcon } from './icons'
import { t, translateMessage, useLanguage } from '../lib/i18n'

/** 「」和“”中的内容连同括号/引号加粗，**…** 中的内容去掉星号加粗，反引号中的内容显示为代码；启动提示的补充说明也用它 */
export function renderMessage(message: string) {
  return message.split(/(`[^`]+`|「[^」]+」|“[^”]+”|\*\*[^*]+\*\*)/g).map((part, index) => {
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <code key={index} className="inline-code text-[0.85em]">
          {part.slice(1, -1)}
        </code>
      )
    }

    if ((part.startsWith('「') && part.endsWith('」')) || (part.startsWith('“') && part.endsWith('”'))) {
      return (
        <strong key={index} className="font-semibold text-fg-body">
          {part}
        </strong>
      )
    }

    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={index} className="font-semibold text-fg-body">
          {part.slice(2, -2)}
        </strong>
      )
    }

    return part
  })
}

function getActionButtonClass(tone: 'primary' | 'secondary' | 'danger' | 'warning' = 'primary') {
  if (tone === 'secondary') return 'btn-secondary'
  if (tone === 'warning') return 'bg-orange-500 text-white hover:bg-orange-600'
  if (tone === 'danger') return 'btn-danger'
  return 'btn-primary'
}

export default function ConfirmDialog() {
  useLanguage()
  const confirmDialog = useStore((s) => s.confirmDialog)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const [canConfirm, setCanConfirm] = useState(true)
  const [checkboxChecked, setCheckboxChecked] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    const delay = confirmDialog?.minConfirmDelayMs ?? 0
    if (!confirmDialog || delay <= 0) {
      setCanConfirm(true)
      return
    }

    setCanConfirm(false)
    const timer = window.setTimeout(() => setCanConfirm(true), delay)
    return () => window.clearTimeout(timer)
  }, [confirmDialog])

  useEffect(() => {
    setCheckboxChecked(confirmDialog?.checkbox?.defaultChecked ?? false)
  }, [confirmDialog])

  const handleClose = () => {
    if (!canConfirm || isSubmitting) return
    setConfirmDialog(null)
  }

  const handleCancel = () => {
    confirmDialog?.cancelAction?.(checkboxChecked)
    handleClose()
  }

  const layer = useDialogLayer(handleClose, 'confirm-dialogs', Boolean(confirmDialog))
  if (!confirmDialog) return null
  const confirmClassName = getActionButtonClass(confirmDialog.tone)
  const confirmText = confirmDialog.confirmText ?? (confirmDialog.tone === 'danger' ? t('confirmDialog.confirmDeletion') : t('common.confirm'))
  const cancelText = confirmDialog.cancelText ?? t('common.cancel')
  const customButtons = confirmDialog.buttons?.filter((button) => button.label.trim()) ?? []

  return createPortal(
    <div
      data-no-drag-select
      className="modal-shell"
      onClick={handleClose}
    >
      <div className="modal-backdrop" />
      <div
        role="dialog" aria-modal="true" aria-label={translateMessage(confirmDialog.title)}
        className={`modal-panel relative ${confirmDialog.content ? 'max-w-md' : 'max-w-sm'} w-full max-h-full flex flex-col p-6 z-10 animate-confirm-in`}
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-2 flex items-center gap-2 text-base font-bold text-fg">
          {confirmDialog.icon === 'info' && (
            <InfoCircleIcon className="h-5 w-5 shrink-0 text-blue-500" />
          )}
          {confirmDialog.icon === 'copy' && (
            <CopyIcon className="h-5 w-5 shrink-0 text-blue-500" />
          )}
          {confirmDialog.icon === 'error' && (
            <ExclamationIcon className="h-5 w-5 shrink-0 text-red-500" />
          )}
          {translateMessage(confirmDialog.title)}
        </h3>
        {/* 空行分段；text-pretty 避免末行只剩一两个字 */}
        <div data-selectable-text className={`space-y-2 text-sm text-fg-muted ${confirmDialog.content ? 'mb-3' : confirmDialog.checkbox ? 'mb-4' : 'mb-6'} leading-relaxed whitespace-pre-line text-pretty ${confirmDialog.messageAlign === 'center' ? 'text-center' : ''}`}>
          {translateMessage(confirmDialog.message).split(/\n{2,}/).map((para, idx) => <p key={idx}>{renderMessage(para)}</p>)}
        </div>
        {confirmDialog.content && (
          // 内容过长时只滚动这一区域，标题和按钮始终可见
          <div className={`custom-scrollbar -mx-2 max-h-[min(60vh,32rem)] min-h-0 overflow-y-auto overscroll-contain px-2 ${confirmDialog.checkbox ? 'mb-4' : 'mb-6'}`}>
            {confirmDialog.content}
          </div>
        )}
        {confirmDialog.checkbox && (
          <Checkbox
            checked={checkboxChecked}
            onChange={setCheckboxChecked}
            label={translateMessage(confirmDialog.checkbox.label)}
            tone={confirmDialog.checkbox.tone}
            disabled={confirmDialog.checkbox.disabled}
            className="mb-6"
          />
        )}
        {customButtons.length > 0 ? (
          <div className={customButtons.length > 2 ? 'flex flex-wrap gap-2' : 'flex gap-2'}>
            {customButtons.map((button) => (
              <button
                key={button.label}
                onClick={() => {
                  if (!canConfirm) return
                  button.action(checkboxChecked)
                  setConfirmDialog(null)
                }}
                disabled={!canConfirm}
                className={`flex-1 min-w-[5.5rem] px-3 py-2 rounded-xl text-sm font-medium leading-snug transition disabled:cursor-not-allowed disabled:opacity-60 ${getActionButtonClass(button.tone)}`}
              >
                {translateMessage(button.label)}
              </button>
            ))}
          </div>
        ) : (
          <div className="flex gap-2">
            {confirmDialog.showCancel !== false && (
              <button
                onClick={handleCancel}
                disabled={isSubmitting}
                className="btn-secondary flex-1 px-3 py-2 rounded-xl text-sm leading-snug disabled:cursor-not-allowed disabled:opacity-60"
              >
                {translateMessage(cancelText)}
              </button>
            )}
            <button
              onClick={() => {
                if (!canConfirm || isSubmitting) return
                if (!confirmDialog.awaitAction) {
                  confirmDialog.action?.(checkboxChecked)
                  setConfirmDialog(null)
                  return
                }
                setIsSubmitting(true)
                void (async () => {
                  try {
                    const shouldClose = await confirmDialog.action?.(checkboxChecked)
                    if (shouldClose !== false) setConfirmDialog(null)
                  } finally {
                    setIsSubmitting(false)
                  }
                })()
              }}
              disabled={!canConfirm || isSubmitting}
              className={`flex-1 px-3 py-2 rounded-xl text-sm font-medium leading-snug transition disabled:cursor-not-allowed disabled:opacity-60 ${confirmClassName}`}
            >
              {translateMessage(isSubmitting && confirmDialog.busyText ? confirmDialog.busyText : confirmText)}
            </button>
          </div>
        )}
      </div>
    </div>,
    layer,
  )
}
