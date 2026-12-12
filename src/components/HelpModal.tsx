import { useState, useEffect } from 'react'
import { createPortal } from 'react-dom'
import { t } from '../lib/i18n'
import type { AppMode } from '../types'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { isTauri } from '../lib/platform'
import { CheckIcon, CloseIcon, GithubIcon, HelpCircleIcon, LinkIcon } from './icons'

interface HelpModalProps {
  appMode: AppMode
  isFavoriteCollectionOverview?: boolean
  onClose: () => void
}

function useIsMobile() {
  const [isMobile, setIsMobile] = useState(window.innerWidth < 640)
  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 640)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return isMobile
}

export default function HelpModal({ appMode, isFavoriteCollectionOverview = false, onClose }: HelpModalProps) {
  const isMobile = useIsMobile()
  const isAgentMode = appMode === 'agent'
  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(onClose, 'app-dialogs', hasDialogRoot)

  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-[100]"
      onClick={onClose}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 w-full max-w-md modal-panel p-5 animate-modal-in flex flex-col max-h-[85vh] custom-scrollbar"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-5 flex items-center justify-between gap-4">
          <h3 className="text-base font-bold text-fg flex items-center gap-2">
            <HelpCircleIcon className="w-5 h-5 text-blue-500" />
            {t('helpModal.userGuide')}
          </h3>
          <div className="flex items-center gap-3">
            <button
              onClick={onClose}
              className="modal-close"
              aria-label={t('common.close')}
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto overscroll-contain mb-6 text-sm leading-relaxed text-fg-secondary space-y-6 custom-scrollbar pr-2 [scrollbar-gutter:stable]">
          {isAgentMode ? (
            <>
              <section>
                <div className="space-y-4">
                  <ul className="list-disc pl-4 space-y-2">
                    <li>{t('helpModal.nativeModeUsesTheResponsesApiTo')}<strong className="font-semibold">{t('helpModal.settingsAgent')}</strong>{t('helpModal.andSwitchTheIndependentApiConfigurationTo')}<strong className="font-semibold">{t('helpModal.hybrid')}</strong>{t('helpModal.modeATextModelCanThenDrive')}</li>
                    <li>{t('helpModal.toLetAgentSearchTheWebAnd')}<strong className="font-semibold">{t('helpModal.settingsAgent')}</strong>{t('helpModal.andEnableWebSearchYourModelAnd')}</li>
                    <li>{t('helpModal.enter')}<strong className="text-tone-blue font-medium">@</strong>{t('helpModal.toReferenceImagesYouAddedOrGenerated')}</li>
                    <li>{t('helpModal.afterResendingOrEditingAMessageSwitch')}</li>
                    <li>{t('helpModal.generatedImagesAppearInTheGalleryBy')}</li>
                  </ul>
                </div>
              </section>
            </>
          ) : isFavoriteCollectionOverview ? (
            <>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <svg className="w-4 h-4 text-fg-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                  </svg>
                  {t('helpModal.selectMultipleCollections')}
                </h4>
                <div className="space-y-4">
                  {isMobile ? (
                    <p>{t('helpModal.onACollectionCard')}<strong className="text-tone-blue font-medium">{t('helpModal.swipeLeftOrRight')}</strong>{t('helpModal.toSelectOrDeselectIt')}</p>
                  ) : (
                    <ul className="list-disc pl-4 space-y-2">
                      <li>{t('helpModal.inABlankArea')}<strong className="text-tone-blue font-medium">{t('helpModal.dragASelectionBox')}</strong>{t('helpModal.aroundTheCollectionCards')}</li>
                      <li>{t('helpModal.hold')}<kbd className="kbd-key">{t('common.controlKey')}</kbd>{t('common.or')}<kbd className="kbd-key">⌘</kbd>{t('helpModal.andClickACardToToggleSelection')}</li>
                      <li>{t('helpModal.drawingAnotherBoxAroundSelectedCardsDeselects')}</li>
                      <li>{t('helpModal.clickTheBlankAreaOutsideTheCards')}</li>
                    </ul>
                  )}
                </div>
              </section>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <CheckIcon className="w-4 h-4 text-fg-faint" />
                  {t('helpModal.batchActions')}
                </h4>
                <div className="space-y-4">
                  <p>{t('helpModal.selectOneOrMoreCollectionsToOpen')}<strong className="text-fg-muted font-medium">{t('common.clearSelection')}</strong>{t('common.separator')}<strong className="text-tone-blue font-medium">{t('common.selectAllCollections')}</strong>{t('common.separator')}<strong className="text-tone-purple font-medium">{t('common.invertCollectionSelection')}</strong>{t('common.separator')}<strong className="text-tone-green font-medium">{t('common.downloadSelected')}</strong>{t('helpModal.and')}<strong className="text-tone-red font-medium">{t('common.deleteSelected')}</strong>{t('common.separator2')}</p>
                </div>
              </section>
            </>
          ) : isMobile ? (
            <>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <svg className="w-4 h-4 text-fg-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                  </svg>
                  {t('helpModal.selectMultipleTasks')}
                </h4>
                <div className="space-y-4">
                  <p>{t('helpModal.onATaskCard')}<strong className="text-tone-blue font-medium">{t('helpModal.swipeLeftOrRight')}</strong>{t('helpModal.toSelectOrDeselectIt')}</p>
                </div>
              </section>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <CheckIcon className="w-4 h-4 text-fg-faint" />
                  {t('helpModal.batchActions')}
                </h4>
                <div className="space-y-4">
                  <p>{t('helpModal.selectOneOrMoreTasksToOpen')}<strong className="text-fg-muted font-medium">{t('common.clearSelection')}</strong>{t('common.separator')}<strong className="text-tone-blue font-medium">{t('common.selectAllTasks')}</strong>{t('common.separator')}<strong className="text-tone-purple font-medium">{t('common.invertTaskSelection')}</strong>{t('common.separator')}<strong className="text-tone-yellow font-medium">{t('common.editCollections')}</strong>{t('common.separator')}<strong className="text-tone-green font-medium">{t('common.downloadSelected')}</strong>{t('helpModal.and')}<strong className="text-tone-red font-medium">{t('common.deleteSelected')}</strong>{t('common.separator2')}</p>
                </div>
              </section>
            </>
          ) : (
            <>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <svg className="w-4 h-4 text-fg-faint" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h7" />
                  </svg>
                  {t('helpModal.selectMultipleTasks')}
                </h4>
                <div className="space-y-4">
                  <ul className="list-disc pl-4 space-y-2">
                    <li>{t('helpModal.inABlankArea')}<strong className="text-tone-blue font-medium">{t('helpModal.dragASelectionBox')}</strong>{t('common.separator2')}</li>
                    <li>{t('helpModal.hold')}<kbd className="kbd-key">{t('common.controlKey')}</kbd>{t('common.or')}<kbd className="kbd-key">⌘</kbd>{t('helpModal.andClickACardToToggleSelection')}</li>
                    <li>{t('helpModal.drawingAnotherBoxAroundSelectedCardsDeselects')}</li>
                    <li>{t('helpModal.clickTheBlankAreaOutsideTheCards')}</li>
                  </ul>
                </div>
              </section>
              <section>
                <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                  <CheckIcon className="w-4 h-4 text-fg-faint" />
                  {t('helpModal.batchActions')}
                </h4>
                <div className="space-y-4">
                  <p>{t('helpModal.selectOneOrMoreTasksToOpen')}<strong className="text-fg-muted font-medium">{t('common.clearSelection')}</strong>{t('common.separator')}<strong className="text-tone-blue font-medium">{t('common.selectAllTasks')}</strong>{t('common.separator')}<strong className="text-tone-purple font-medium">{t('common.invertTaskSelection')}</strong>{t('common.separator')}<strong className="text-tone-yellow font-medium">{t('common.editCollections')}</strong>{t('common.separator')}<strong className="text-tone-green font-medium">{t('common.downloadSelected')}</strong>{t('helpModal.and')}<strong className="text-tone-red font-medium">{t('common.deleteSelected')}</strong>{t('common.separator2')}</p>
                </div>
              </section>
            </>
          )}
          {isTauri && (
            <section>
              <h4 className="mb-4 text-sm font-bold text-fg flex items-center gap-1.5">
                <LinkIcon className="w-4 h-4 text-fg-faint" />
                {t('helpModal.importConfigurationLinks')}
              </h4>
              <ul className="list-disc pl-4 space-y-2">
                <li>{t('helpModal.fromTheBrowserOrAnotherApp')}<strong className="text-tone-blue font-medium">{t('helpModal.copyTheImportLink')}</strong>{t('helpModal.andReturnToTheClientConfirmThe')}</li>
                <li>{t('helpModal.clickALinkThatStartsWith')}<code className="inline-code text-[0.85em]">gpt-image-playground://</code>{t('helpModal.toOpenTheClientAndConfirmThe')}</li>
              </ul>
            </section>
          )}
        </div>

        <div className="pt-4 border-t border-line flex justify-center">
          <a
            href="https://github.com/CookSleep/gpt_image_playground"
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-2 text-sm font-medium text-fg-muted hover:text-fg transition-colors group"
          >
            <GithubIcon className="w-5 h-5 group-hover:scale-110 transition-transform" />
            {t('common.authorHandle')}
          </a>
        </div>
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
