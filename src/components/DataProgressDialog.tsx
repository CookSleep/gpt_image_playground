import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { cancelDataProgress, useDataProgress } from '../lib/dataProgress'
import { formatBytes } from '../lib/formatBytes'
import { isTauri } from '../lib/platform'
import { useStore } from '../store'
import { t, translateMessage, useLanguage } from '../lib/i18n'

const noop = () => {}

/** 数据导出、导入与云同步的进度弹窗；导出导入超过 300ms 才显示，云同步立即显示并挂载到顶层弹窗层屏蔽页面交互。层级在设置与更新弹窗之上、确认框和 Toast 之下 */
export default function DataProgressDialog() {
  useLanguage()
  const progress = useDataProgress((s) => s.progress)
  const active = progress !== null
  const immediate = progress?.mode === 'sync'
  const [visible, setVisible] = useState(false)
  const [canceling, setCanceling] = useState(false)
  const dialogRef = useRef<HTMLDivElement>(null)
  const cancelButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    setCanceling(false)
    if (!active) {
      setVisible(false)
      return
    }
    if (immediate) {
      setVisible(true)
      return
    }
    const timer = window.setTimeout(() => setVisible(true), 300)
    return () => window.clearTimeout(timer)
  }, [active, immediate])

  const shown = Boolean(progress && visible)
  const hasDialogRoot = typeof document !== 'undefined' && Boolean(document.getElementById('app-dialogs'))
  const layer = useDialogLayer(noop, 'app-dialogs', shown && hasDialogRoot)

  useEffect(() => {
    if (!shown || !progress?.cancelable) return
    cancelButtonRef.current?.focus()
  }, [shown, progress?.cancelable])

  useEffect(() => {
    if (!active || !immediate) return
    if (document.activeElement instanceof HTMLElement && !dialogRef.current?.contains(document.activeElement)) {
      document.activeElement.blur()
    }
    const preventEvent = (e: Event) => {
      if (useStore.getState().confirmDialog) return
      if (e.type === 'keydown' && e instanceof KeyboardEvent) {
        const inside = e.target instanceof Node && dialogRef.current?.contains(e.target)
        const isNavOrActivate = e.key === 'Tab' || e.key === 'Enter' || e.key === ' '
        if (inside && isNavOrActivate && !e.ctrlKey && !e.metaKey && !e.altKey) return
      }
      e.preventDefault()
      e.stopImmediatePropagation()
    }
    const events = ['keydown', 'dragenter', 'dragover', 'drop', 'paste', 'contextmenu'] as const
    for (const type of events) window.addEventListener(type, preventEvent, true)
    return () => {
      for (const type of events) window.removeEventListener(type, preventEvent, true)
    }
  }, [active, immediate])

  if (!progress || !visible) return null
  const unitLabels = { image: t('dataProgressDialog.images'), file: t('dataProgressDialog.files') }
  const modeTitles = {
    export: t('dataProgressDialog.exportingData'),
    import: t('dataProgressDialog.importingData'),
    sync: t('dataProgressDialog.syncingData'),
  } as const
  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null
  const count = !progress.unit || !progress.total
    ? ''
    : progress.unit === 'byte'
      ? `${formatBytes(progress.done)} / ${formatBytes(progress.total)}`
      : t('dataProgressDialog.processedOf', { done: progress.done, total: progress.total, value: unitLabels[progress.unit] })

  const title = progress.title == null ? modeTitles[progress.mode] : translateMessage(progress.title)
  const stage = typeof progress.stage === 'function' ? progress.stage() : translateMessage(progress.stage)
  const content = (
    <div data-no-drag-select className="modal-shell z-[105]">
      <div className="modal-backdrop" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-10 w-full max-w-sm modal-panel p-6 animate-confirm-in"
      >
        <h3 className="mb-2 text-base font-bold text-fg">
          {title}
        </h3>
        <div className="mb-3 flex items-baseline justify-between gap-3 text-sm text-fg-muted">
          <span className="min-w-0">{stage}</span>
          {percent !== null && <span className="shrink-0 tabular-nums">{percent}%</span>}
        </div>
        <div
          role="progressbar"
          aria-label={stage}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent ?? undefined}
          className="h-1.5 overflow-hidden rounded-full bg-fill-hover"
        >
          {percent !== null
            ? <div className="h-full rounded-full bg-blue-500" style={{ width: `${percent}%` }} />
            : <div className="h-full w-2/5 rounded-full bg-blue-500 animate-progress-indeterminate" />}
        </div>
        <p className="mt-2 min-h-[1rem] text-xs tabular-nums text-fg-faint">{count}</p>
        {(progress.mode === 'import' || progress.mode === 'sync') && !progress.cancelable && (
          <p className="mt-3 text-xs leading-relaxed text-fg-muted">{isTauri ? t('dataProgressDialog.savingKeepTheAppOpen') : t('dataProgressDialog.savingKeepThisTabOpen')}</p>
        )}
        {progress.cancelable && (
          <button
            ref={cancelButtonRef}
            type="button"
            onClick={() => {
              setCanceling(true)
              cancelDataProgress()
            }}
            disabled={canceling}
            className="btn-secondary mt-5 w-full rounded-xl py-2 text-sm disabled:cursor-not-allowed disabled:opacity-60"
          >
            {canceling ? t('dataProgressDialog.canceling') : t('common.cancel')}
          </button>
        )}
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
