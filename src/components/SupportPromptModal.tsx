import { createPortal } from 'react-dom'
import { Trans } from 'react-i18next'
import { useStore } from '../store'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { CloseIcon, HeartIcon } from './icons'
import { i18n, t, useLanguage } from '../lib/i18n'

export default function SupportPromptModal() {
  useLanguage()
  const supportPromptOpen = useStore((s) => s.supportPromptOpen)
  const dismissSupportPrompt = useStore((s) => s.dismissSupportPrompt)
  const confirmDialog = useStore((s) => s.confirmDialog)
  const detailTaskId = useStore((s) => s.detailTaskId)
  const lightboxImageId = useStore((s) => s.lightboxImageId)
  const showSettings = useStore((s) => s.showSettings)
  const maskEditorImageId = useStore((s) => s.maskEditorImageId)
  const sketchBoard = useStore((s) => s.sketchBoard)
  // 隐私模式中暂不显示，退出后再出现
  const privacyMode = useStore((s) => Boolean(s.privacyMode))

  const blockedByHigherPriorityModal = Boolean(
    privacyMode || confirmDialog || detailTaskId || lightboxImageId || showSettings || maskEditorImageId || sketchBoard,
  )
  const visible = supportPromptOpen && !blockedByHigherPriorityModal

  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(dismissSupportPrompt, 'app-dialogs', visible && hasDialogRoot)

  if (!visible) return null

  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-[70]"
      onClick={dismissSupportPrompt}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 w-full max-w-sm rounded-[2rem] modal-panel p-6 pb-7 animate-modal-in flex flex-col"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="absolute right-4 top-4">
          <button
            type="button"
            onClick={dismissSupportPrompt}
            className="modal-close p-2"
            aria-label={t('common.close')}
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="mb-5 mt-4 flex justify-center">
          <div className="flex h-20 w-20 items-center justify-center rounded-[1.5rem] bg-[#f4f0ff] text-[#946ce6] dark:bg-[#946ce6]/10 dark:text-[#bba3f2]">
            <HeartIcon className="h-10 w-10" strokeWidth={2.5} />
          </div>
        </div>

        <h3 className="mb-3 text-center text-lg font-bold text-fg">
          {t('supportPromptModal.thanksForUsingPlayground')}
        </h3>

        <p className="mb-8 px-2 text-center text-[15px] leading-relaxed text-fg-muted">
          <Trans
            i18n={i18n}
            i18nKey="supportPromptModal.milestoneMessage"
            components={{
              strong: <strong className="font-semibold text-fg" />,
              br: <br />,
            }}
          />
        </p>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
          <a
            href="https://www.ifdian.net/a/cooksleep"
            target="_blank"
            rel="noopener noreferrer"
            onClick={dismissSupportPrompt}
            className="flex w-full sm:w-auto flex-1 items-center justify-center gap-2 rounded-2xl bg-[#946ce6] px-5 py-3.5 text-[15px] font-semibold text-white transition-all hover:bg-[#8358dc] active:scale-[0.98] dark:bg-[#946ce6] dark:hover:bg-[#a885ee]"
          >
            <HeartIcon filled className="h-4 w-4" />
            {t('supportPromptModal.sponsor')}
          </a>
          <a
            href="https://github.com/CookSleep/gpt_image_playground/issues"
            target="_blank"
            rel="noopener noreferrer"
            onClick={dismissSupportPrompt}
            className="btn-secondary flex w-full sm:w-auto flex-1 items-center justify-center gap-2 rounded-2xl px-5 py-3.5 text-[15px] font-semibold transition-all active:scale-[0.98]"
          >
            <svg className="h-[18px] w-[18px] opacity-70" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
            </svg>
            {t('common.reportAnIssue')}
          </a>
        </div>
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
