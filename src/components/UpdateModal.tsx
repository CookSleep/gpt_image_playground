import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from '../hooks/useDialogLayer'
import { refreshClientUpdate, requestClientUpdateInstall, startClientUpdateDownload, useClientUpdate } from '../hooks/useClientUpdate'
import { PULL_THRESHOLD, usePullUpToLoad } from '../hooks/usePullUpToLoad'
import { checkForUpdates, ignoreReleaseVersion, loadOlderReleases, setUpdateModalOpen, useReleaseUpdates } from '../hooks/useReleaseUpdates'
import { formatUpdateProgress } from '../lib/clientUpdate'
import { isTauri, openExternal } from '../lib/platform'
import { compareVersions, extractReleaseNotes, MANUAL_CHECK_MIN_INTERVAL_MS, RELEASES_PAGE_URL, shouldShowUpdate } from '../lib/releaseUpdates'
import { useStore } from '../store'
import MarkdownRenderer from './MarkdownRenderer'
import TruncatedText from './TruncatedText'
import { CloseIcon, ExternalLinkIcon } from './icons'
import { t, translateMessage, useLanguage, type Language } from '../lib/i18n'

function formatReleaseDate(value: string, language: Language) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(language, { year: 'numeric', month: '2-digit', day: '2-digit' })
}

// 下载进度更新频繁，按钮单独订阅 store，避免整个弹窗随之重渲染
function ClientUpdateButton({ version }: { version: string }) {
  useLanguage()
  const status = useClientUpdate((s) => s.status)
  const progress = useClientUpdate((s) => s.progress)

  // 最新版本变化时重新检查本地安装包
  useEffect(() => {
    void refreshClientUpdate()
  }, [version])

  const handleClick = () => {
    if (status !== 'ready') return void startClientUpdateDownload(version)
    requestClientUpdateInstall(version)
  }

  const CLIENT_UPDATE_LABELS = {
    idle: t('common.download'),
    downloading: t('updateModal.downloading'),
    ready: t('common.install'),
    installing: t('updateModal.installing'),
  }
  const label = status === 'downloading' && progress ? t('updateModal.downloading2', { formatUpdateProgress: formatUpdateProgress(progress) }) : CLIENT_UPDATE_LABELS[status]
  return (
    <button
      type="button"
      disabled={status === 'downloading' || status === 'installing'}
      onClick={handleClick}
      className="whitespace-nowrap rounded-xl btn-primary px-3 py-2 text-sm font-medium tabular-nums sm:px-4 transition disabled:cursor-default disabled:opacity-70"
    >
      {label}
    </button>
  )
}

function UpdateModalContent() {
  const language = useLanguage()
  const releases = useReleaseUpdates((s) => s.releases)
  const hasMore = useReleaseUpdates((s) => s.hasMore)
  const ignoredVersion = useReleaseUpdates((s) => s.ignoredVersion)
  const checkError = useReleaseUpdates((s) => s.checkError)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  // 加载新一页后要滚动到的条目序号，-1 表示不滚动
  const scrollToRef = useRef(-1)
  const close = () => setUpdateModalOpen(false)
  const layer = useDialogLayer(close)
  const updateModalScrollRef = useRef<HTMLDivElement>(null)

  const latest = releases[0]

  const run = async (task: () => Promise<unknown>) => {
    setLoading(true)
    setError('')
    try {
      await task()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setLoading(false)
    }
  }

  const loadMore = () => {
    if (loading || !hasMore) return
    scrollToRef.current = releases.length
    void run(() => loadOlderReleases())
  }

  const { pull, dragging, armed } = usePullUpToLoad(updateModalScrollRef, loadMore)

  useEffect(() => {
    // 直接打开弹窗但还没有数据时（例如启动检查失败），补一次请求
    if (!useReleaseUpdates.getState().releases.length) void run(() => checkForUpdates())
  }, [])

  useEffect(() => {
    // 新一页显示后滚到它的第一条，让用户看到加载结果
    const idx = scrollToRef.current
    if (idx < 0 || idx >= releases.length) return
    scrollToRef.current = -1
    const el = updateModalScrollRef.current
    const item = el?.querySelector<HTMLElement>(`[data-release-index="${idx}"]`)
    if (el && item) el.scrollTo({ top: item.offsetTop - 12, behavior: 'smooth' })
  }, [releases.length])

  const displayError = error ? translateMessage(error) : ''
  const displayCheckError = checkError ? translateMessage(checkError) : ''
  const hasUpdate = Boolean(latest && compareVersions(latest.version, __APP_VERSION__) > 0)
  const showClientUpdate = isTauri && hasUpdate
  // 没有版本列表时正文已显示加载中或失败详情，标题下只给简短状态，不重复
  const status = !releases.length
    ? !loading && (displayError || displayCheckError)
      ? { label: t('updateModal.checkFailed'), text: 'text-tone-red', dot: 'bg-red-500 ring-red-500/20' }
      : { label: t('updateModal.currentVersion'), text: 'text-fg-muted', dot: 'bg-gray-300 ring-gray-300/25 dark:bg-gray-600 dark:ring-gray-600/30' }
    : hasUpdate
      ? { label: t('updateModal.newVersionAvailable'), text: 'font-medium text-tone-blue', dot: 'bg-blue-500 ring-blue-500/20' }
      : displayCheckError
        ? { label: t('updateModal.updateCheckFailed', { checkError: displayCheckError }), text: 'text-tone-red', dot: 'bg-red-500 ring-red-500/20' }
        : { label: t('updateModal.youReRunningTheLatestVersion'), text: 'text-fg-muted', dot: 'bg-emerald-500 ring-emerald-500/20' }
  const pullText = loading
    ? t('common.loading')
    : !hasMore
      ? t('updateModal.noEarlierVersions')
      : armed
        ? t('updateModal.releaseToLoadEarlierVersions')
        : t('updateModal.swipeUpToLoadEarlierVersions')
  const progress = loading ? 0 : Math.min(pull / PULL_THRESHOLD, 1)

  return createPortal(
    <div
      data-no-drag-select
      className="modal-shell"
      onClick={close}
    >
      <div className="modal-backdrop" />
      <div
        className="relative z-10 flex h-[85vh] max-h-[720px] w-full max-w-2xl flex-col overflow-hidden modal-panel animate-modal-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-start gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-3">
              <h3 className="text-base font-bold text-fg">{t('updateModal.updates')}</h3>
              {isTauri && (
                <button
                  type="button"
                  onClick={() => void openExternal(latest?.url ?? RELEASES_PAGE_URL)}
                  className="flex items-center gap-1 text-xs text-fg-faint transition-colors hover:text-tone-blue"
                >
                  <ExternalLinkIcon className="h-3.5 w-3.5" />
                  {t('updateModal.openOnGithub')}
                </button>
              )}
            </div>
            {/* 检查失败时列表可能来自过期缓存，不能断言已是最新；有新版本时仍以新版本信息优先 */}
            <div className={`mt-1.5 flex min-w-0 items-center gap-2 text-xs ${status.text}`}>
              <span className={`h-1.5 w-1.5 shrink-0 rounded-full ring-[3px] ${status.dot}`} />
              <TruncatedText text={status.label} showOnClick className="min-w-0 truncate" />
              <span data-selectable-text className="shrink-0 font-mono text-fg-faint">
                {hasUpdate ? `v${__APP_VERSION__} → ${latest?.tag}` : `v${__APP_VERSION__}`}
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={close}
            className="modal-close -mr-1 shrink-0"
            aria-label={t('common.close')}
          >
            <CloseIcon className="h-5 w-5" />
          </button>
        </div>

        <div className="relative min-h-0 flex-1 overflow-hidden">
          <div
            ref={updateModalScrollRef}
            className={`custom-scrollbar relative h-full overflow-y-auto overscroll-contain px-5 py-4 ${dragging ? '' : 'transition-transform duration-200 ease-out'}`}
            style={{ transform: pull ? `translateY(${-pull}px)` : undefined }}
          >
            {releases.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-fg-muted">
                {loading ? t('updateModal.loadingVersions') : displayError ? (
                  <>
                    <span>{t('updateModal.couldNotLoadVersions')}{displayError}</span>
                    <button type="button" onClick={() => void run(() => checkForUpdates(MANUAL_CHECK_MIN_INTERVAL_MS))} className="text-blue-500 hover:underline">{t('common.retry')}</button>
                  </>
                ) : t('updateModal.noVersionInformation')}
              </div>
            ) : (
              <div className="space-y-4">
                {releases.map((release, idx) => {
                  const cmp = compareVersions(release.version, __APP_VERSION__)
                  return (
                    <section
                      key={release.tag}
                      data-release-index={idx}
                      className={`rounded-2xl p-4 ${cmp > 0 ? 'bg-blue-50/80 ring-1 ring-blue-100 dark:bg-blue-500/[0.08] dark:ring-blue-400/15' : 'bg-fill-subtle'}`}
                    >
                      <div className="mb-3 flex flex-wrap items-center gap-2">
                        <h4 className="text-sm font-bold text-fg">{release.tag}</h4>
                        {idx === 0 && cmp > 0 && <span className="text-xs font-medium text-tone-blue">{t('updateModal.latest')}</span>}
                        {cmp === 0 && <span className="text-xs text-fg-faint">{t('updateModal.currentVersion')}</span>}
                        <span className="ml-auto text-xs text-fg-faint">{formatReleaseDate(release.publishedAt, language)}</span>
                      </div>
                      <div data-selectable-text className="text-sm leading-relaxed text-fg-body">
                        <MarkdownRenderer content={extractReleaseNotes(release.body, release.version, language).trim() || t('updateModal.noReleaseNotes')} />
                      </div>
                    </section>
                  )
                })}
                {/* 随列表一起被拉起，松手后一起落回 */}
                <div className={`flex items-center justify-center gap-2 pb-2 text-xs transition-colors ${armed && hasMore && !loading ? 'text-tone-blue' : 'text-fg-faint'}`}>
                  {displayError && !loading ? (
                    <>
                      <span>{t('updateModal.couldNotLoad')}{displayError}</span>
                      <button type="button" onClick={loadMore} className="text-blue-500 hover:underline">{t('common.retry')}</button>
                    </>
                  ) : (
                    <>
                      {(loading || hasMore) && (
                        <span
                          className={`inline-flex ${dragging ? '' : 'transition-transform duration-200 ease-out'}`}
                          style={{ transform: `rotate(${progress * 360}deg)` }}
                        >
                          <svg className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24">
                            <circle className="opacity-25" cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" />
                            <circle
                              cx="12"
                              cy="12"
                              r="9"
                              stroke="currentColor"
                              strokeWidth="3"
                              strokeLinecap="round"
                              pathLength={100}
                              strokeDasharray={`${loading ? 25 : 10 + progress * 65} 100`}
                              transform="rotate(-90 12 12)"
                            />
                          </svg>
                        </span>
                      )}
                      <span>{pullText}</span>
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 border-t border-line p-3 sm:p-4">
          {latest && shouldShowUpdate(latest, __APP_VERSION__, ignoredVersion) && (
            <button
              type="button"
              onClick={() => {
                ignoreReleaseVersion(latest.version)
                close()
              }}
              className="whitespace-nowrap rounded-xl px-2 py-2 text-xs text-fg-muted transition sm:px-3 sm:text-sm hover:bg-fill-hover hover:text-fg-body"
            >
              {t('updateModal.ignoreThisUpdate')}
            </button>
          )}
          <div className="ml-auto flex min-w-0 items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={close}
              className="btn-secondary whitespace-nowrap rounded-xl px-3 py-2 text-sm sm:px-4"
            >
              {t('common.close')}
            </button>
            {!isTauri && (
              <button
                type="button"
                onClick={() => void openExternal(latest?.url ?? RELEASES_PAGE_URL)}
                className="whitespace-nowrap rounded-xl btn-primary px-3 py-2 text-sm font-medium sm:px-4 transition"
              >
                {t('updateModal.viewOnGithub')}
              </button>
            )}
            {showClientUpdate && latest && <ClientUpdateButton version={latest.version} />}
          </div>
        </div>
      </div>
    </div>,
    layer,
  )
}

export default function UpdateModal() {
  const modalOpen = useReleaseUpdates((s) => s.modalOpen)
  if (!modalOpen) return null
  return <UpdateModalContent />
}
