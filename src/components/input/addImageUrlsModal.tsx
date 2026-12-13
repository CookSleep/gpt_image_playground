import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { t, translateMessage, useLanguage } from '../../lib/i18n'
import { addImageFromUrl, useStore } from '../../store'
import { isTauri } from '../../lib/platform'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { LinkIcon } from '../icons'

/** 以图片链接添加参考图：每行一个链接，按顺序下载入库，并记录原链接 */
export default function AddImageUrlsModal({ inputImageLimit, onClose }: { inputImageLimit: number; onClose: () => void }) {
  useLanguage()
  const [text, setText] = useState('')
  const [errorLines, setErrorLines] = useState<Set<number>>(() => new Set())
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const highlightRef = useRef<HTMLDivElement>(null)

  const handleClose = () => {
    if (!progress) onClose()
  }

  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(handleClose, 'app-dialogs', hasDialogRoot)

  useEffect(() => {
    textareaRef.current?.focus()
  }, [])

  const handleSubmit = async () => {
    if (progress) return
    const showToast = useStore.getState().showToast
    const lines = text.split('\n').map((line) => line.trim())
    if (!lines.some(Boolean)) {
      showToast(t('addImageUrlsModal.enterAnImageUrl'), 'error')
      return
    }

    const invalidLines = lines.flatMap((line, idx) => {
      if (!line) return []
      if (/\s/.test(line)) return [idx]
      try {
        return /^https?:$/.test(new URL(line).protocol) ? [] : [idx]
      } catch {
        return [idx]
      }
    })
    if (invalidLines.length) {
      setErrorLines(new Set(invalidLines))
      showToast(invalidLines.length < lines.filter(Boolean).length
        ? t('addImageUrlsModal.someLinksAreNotValidHttpOr')
        : t('addImageUrlsModal.enterValidHttpOrHttpsUrls'), 'error')
      return
    }

    const urls = [...new Set(lines.filter(Boolean))]

    setErrorLines(new Set())
    setProgress({ done: 0, total: urls.length })
    // 弹窗随隐私模式切换卸载时停止添加，避免参考图出现在切换后的输入框中
    const epoch = useStore.getState().privacyModeEpoch
    const countBefore = useStore.getState().inputImages.length
    const failures: Array<{ url: string; reason: string }> = []
    for (const url of urls) {
      if (useStore.getState().privacyModeEpoch !== epoch) return
      try {
        await addImageFromUrl(url)
      } catch (err) {
        console.warn('addImageFromUrl failed', url, err)
        failures.push({
          url,
          // fetch 本身失败时只有 TypeError，没有具体原因
          reason: err instanceof TypeError
            ? isTauri ? t('addImageUrlsModal.theLinkMayBeBrokenOrThe') : t('addImageUrlsModal.theLinkMayBlockCrossOriginRequests')
            : translateMessage(err instanceof Error ? err.message : String(err)),
        })
      }
      setProgress((current) => current && { ...current, done: current.done + 1 })
    }
    if (useStore.getState().privacyModeEpoch !== epoch) return

    setProgress(null)
    const added = useStore.getState().inputImages.length - countBefore
    const duplicated = urls.length - failures.length - added
    const summary = [
      added > 0 && t('addImageUrlsModal.referenceImagesAdded', { count: added }),
      duplicated > 0 && t('addImageUrlsModal.duplicatesSkipped', { count: duplicated }),
    ].filter(Boolean).join(t('common.separator3'))
    if (!failures.length) {
      showToast(summary, 'success')
      onClose()
      return
    }

    // 只留下失败的链接并全部标红，成功的已经添加，不再重复提交
    setText(failures.map((item) => item.url).join('\n'))
    setErrorLines(new Set(failures.map((_, idx) => idx)))
    if (failures.length === 1) {
      const failureText = t('addImageUrlsModal.couldNotAddTheLink', { reason: failures[0].reason })
      showToast(summary ? t('addImageUrlsModal.summaryWithFailure', { summary, failure: failureText }) : failureText, 'error')
      return
    }

    // 多个链接失败时原因可能各不相同，逐条列出
    useStore.getState().setConfirmDialog({
      title: t('addImageUrlsModal.someLinksCouldNotBeAdded'),
      message: summary
        ? t('addImageUrlsModal.reviewTheFailedLinksWithSummary', { summary })
        : t('addImageUrlsModal.reviewTheFailedLinks'),
      content: (
        <div className="space-y-2">
          {failures.map((item) => (
            <div key={item.url} className="overflow-hidden rounded-lg text-xs leading-relaxed">
              <div className="break-all bg-tint-red px-2 py-1 font-mono text-tone-red">{item.url}</div>
              <div className="bg-fill-subtle px-2 py-1 text-fg-muted">{item.reason}</div>
            </div>
          ))}
        </div>
      ),
      confirmText: t('common.gotIt'),
      showCancel: false,
    })
  }

  const content = (
    <div
      data-no-drag-select
      className="modal-shell z-[70]"
      onClick={handleClose}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 flex max-h-full w-full max-w-md flex-col modal-panel p-6 animate-confirm-in"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="mb-2 flex shrink-0 items-center gap-2 text-base font-bold text-fg">
          <LinkIcon className="h-5 w-5 shrink-0 text-blue-500" />
          {t('common.addLinks')}
        </h3>
        {/* 窗口较矮时只滚动说明和输入框，标题和按钮始终可见 */}
        <div className="custom-scrollbar -mx-2 min-h-0 overflow-y-auto overscroll-contain px-2">
          <p className="mb-3 text-sm leading-relaxed text-fg-muted text-pretty">
            {t('addImageUrlsModal.enterOneUrlPerLineDescription', { limit: inputImageLimit })}
          </p>
          {/* 文本框文字透明，文字由下方同样排版的一层绘制，以便把出错行标红；不换行。
              这一层没有滚动条，可滚动范围与文本框不同，因此按文本框的滚动位置整体平移 */}
          <div className="relative h-40">
            <div
              aria-hidden
              className={`absolute inset-0 overflow-hidden whitespace-pre rounded-xl border border-transparent bg-fill font-mono text-xs leading-relaxed text-fg-body ${progress ? 'opacity-60' : ''}`}
            >
              <div ref={highlightRef} className="px-3 py-2">
                {text.split('\n').map((line, idx) => (
                  <div key={idx} className={errorLines.has(idx) ? 'text-tone-red' : undefined}>
                    {line || ' '}
                  </div>
                ))}
              </div>
            </div>
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setErrorLines(new Set())
              }}
              onScroll={(e) => {
                if (!highlightRef.current) return
                highlightRef.current.style.transform = `translate(${-e.currentTarget.scrollLeft}px, ${-e.currentTarget.scrollTop}px)`
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
              disabled={Boolean(progress)}
              autoFocus
              wrap="off"
              spellCheck={false}
              placeholder={'https://example.com/a.png\nhttps://example.com/b.jpg'}
              className="custom-scrollbar absolute inset-0 h-full w-full resize-none rounded-xl border border-transparent bg-transparent px-3 py-2 font-mono text-xs leading-relaxed text-transparent caret-gray-700 outline-none transition placeholder:text-fg-faint focus:border-focus-line dark:caret-gray-200"
            />
          </div>
        </div>
        <div className="mt-4 flex shrink-0 gap-2">
          <button
            onClick={handleClose}
            disabled={Boolean(progress)}
            className="btn-secondary flex-1 py-2 rounded-xl text-sm disabled:cursor-not-allowed disabled:opacity-60"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={() => void handleSubmit()}
            disabled={Boolean(progress)}
            className="flex-1 py-2 rounded-xl btn-primary text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-60"
          >
            {progress ? t('addImageUrlsModal.adding', { done: progress.done, total: progress.total }) : t('addImageUrlsModal.add')}
          </button>
        </div>
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
