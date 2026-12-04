import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { cancelDataProgress, useDataProgress } from '../lib/dataProgress'
import { formatBytes } from '../lib/formatBytes'
import { isTauri } from '../lib/platform'
import { useStore } from '../store'

const UNIT_LABELS = { image: '张图片', file: '个文件' }
const MODE_TITLES = {
  export: '正在导出数据',
  import: '正在导入数据',
  sync: '正在同步数据',
} as const

const noop = () => {}

/** 数据导出、导入与云同步的进度弹窗；导出导入超过 300ms 才显示，云同步立即显示并挂载到顶层弹窗层屏蔽页面交互。层级在设置与更新弹窗之上、确认框和 Toast 之下 */
export default function DataProgressDialog() {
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
  const percent = progress.total > 0 ? Math.min(100, Math.round((progress.done / progress.total) * 100)) : null
  const count = !progress.unit || !progress.total
    ? ''
    : progress.unit === 'byte'
      ? `${formatBytes(progress.done)} / ${formatBytes(progress.total)}`
      : `已处理 ${progress.done} / ${progress.total} ${UNIT_LABELS[progress.unit]}`

  const title = progress.title ?? MODE_TITLES[progress.mode]
  const content = (
    <div data-no-drag-select className="fixed inset-0 z-[105] flex items-center justify-center p-4">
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
          <span className="min-w-0">{progress.stage}</span>
          {percent !== null && <span className="shrink-0 tabular-nums">{percent}%</span>}
        </div>
        <div
          role="progressbar"
          aria-label={progress.stage}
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
          <p className="mt-3 text-xs leading-relaxed text-fg-muted">正在写入，请勿关闭{isTauri ? '应用' : '页面'}。</p>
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
            className="mt-5 w-full rounded-xl border border-transparent bg-fill py-2 text-sm text-fg-secondary transition hover:bg-fill-hover disabled:cursor-not-allowed disabled:opacity-60"
          >
            {canceling ? '正在取消…' : '取消'}
          </button>
        )}
      </div>
    </div>
  )

  return hasDialogRoot ? createPortal(content, layer) : content
}
