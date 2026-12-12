import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useSettingsDataTransfer } from '../lib/dataProgress'
import { useStore } from '../store'
import { useAnnouncements } from '../hooks/useAnnouncements'
import { useIsDarkMode } from '../hooks/useColorMode'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { useReleaseUpdates } from '../hooks/useReleaseUpdates'
import MarkdownRenderer from './MarkdownRenderer'
import { CloseIcon } from './icons'

export default function AnnouncementModal({ ready }: { ready: boolean }) {
  const { t } = useTranslation()
  const { pending, dismiss } = useAnnouncements(ready)
  const announcement = pending[0]
  // 启动时可能同时出现导入确认、存储错误等弹窗，公告让位于其他弹窗，关闭后再显示；隐私模式中暂不显示，不记为已读
  const blocked = useStore((s) => Boolean(
    s.privacyMode || s.confirmDialog || s.supportPromptOpen || s.showSettings || s.detailTaskId || s.lightboxImageId || s.maskEditorImageId || s.sketchBoard
    || s.isManageCollectionsModalOpen || s.favoritePickerTaskIds,
  ))
  const dataTransferActive = useSettingsDataTransfer((s) => Boolean(s.mode))
  const updateModalOpen = useReleaseUpdates((s) => s.modalOpen)
  const isDark = useIsDarkMode()
  const visible = Boolean(announcement) && !blocked && !updateModalOpen && !dataTransferActive
  // X、Esc、点遮罩表示不想看公告，把剩下的未读公告一并记为已读；“下一条”和主按钮只读掉当前一条
  const close = () => dismiss(pending.map((item) => item.id))
  const next = () => dismiss([announcement.id])

  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(close, 'app-dialogs', visible && hasDialogRoot)

  if (!visible || !announcement) return null
  const media = announcement.media
  // 沙箱页面跨源，读不到应用的颜色模式，通过地址参数告知
  const frameSrc = media?.type === 'html' ? new URL(media.src) : null
  frameSrc?.searchParams.set('theme', isDark ? 'dark' : 'light')
  // 一句话的正文居中；多段或含列表的长正文左对齐，便于阅读
  const longContent = /\n\s*\n|^\s*([-*+]|\d+\.)\s/m.test(announcement.content.trim())

  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-[70]"
      onClick={close}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 flex max-h-[85vh] w-full max-w-md flex-col overflow-hidden modal-panel animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          onClick={close}
          className="absolute right-3 top-3 z-10 rounded-full bg-white/70 p-1 text-fg-faint backdrop-blur transition hover:bg-gray-100 hover:text-fg-secondary dark:bg-gray-900/60 dark:hover:bg-gray-800/80"
          aria-label={t('common.close')}
        >
          <CloseIcon className="h-5 w-5" />
        </button>
        <div key={announcement.id} className="custom-scrollbar min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 pt-5 pb-3 text-center">
          {media && (
            <div
              className="mb-5 overflow-hidden rounded-2xl bg-fill-subtle ring-1 ring-edge"
              style={{ aspectRatio: media.aspectRatio }}
            >
              {/* 只作演示：不给 same-origin，页面拿不到应用的存储；不接收指针和焦点，Esc 与点击仍由弹窗处理 */}
              {media.type === 'html' ? (
                <iframe
                  src={frameSrc?.href}
                  title={announcement.title}
                  sandbox="allow-scripts"
                  referrerPolicy="no-referrer"
                  tabIndex={-1}
                  aria-hidden="true"
                  className="pointer-events-none block h-full w-full border-0"
                />
              ) : (
                <img src={media.src} alt="" className="block h-full w-full object-cover" />
              )}
            </div>
          )}
          <h3 className={`text-lg font-bold text-fg ${media ? '' : 'px-6'}`}>{announcement.title}</h3>
          <div data-selectable-text className={`mt-2 text-[15px] leading-relaxed text-fg-secondary ${longContent ? 'text-left' : ''}`}>
            <MarkdownRenderer content={announcement.content} />
          </div>
          {announcement.note && (
            <p data-selectable-text className="mt-3 whitespace-pre-line text-xs leading-relaxed text-fg-faint">{announcement.note}</p>
          )}
        </div>
        <div className="flex shrink-0 items-center justify-center gap-2 px-5 pt-2 pb-5">
          <button
            type="button"
            onClick={next}
            className="btn-secondary whitespace-nowrap rounded-xl px-4 py-2 text-sm"
          >
            {pending.length > 1 ? t('announcementModal.next') : t('announcementModal.gotIt')}
          </button>
          {announcement.action && (
            <a
              href={announcement.action.url}
              target="_blank"
              rel="noopener noreferrer"
              onClick={next}
              className="whitespace-nowrap rounded-xl btn-primary px-4 py-2 text-sm font-medium transition"
            >
              {announcement.action.label}
            </a>
          )}
        </div>
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
