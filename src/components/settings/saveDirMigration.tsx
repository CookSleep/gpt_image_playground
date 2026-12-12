import type { ReactNode } from 'react'
import { trackDataTransfer } from '../../lib/dataOperations'
import { formatBytes } from '../../lib/formatBytes'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { changeDefaultSaveDir, migrateDefaultSaveDir, type MoveIssue, type MoveReport } from '../../lib/saveFile'
import { useStore } from '../../store'
import { CopyIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { t } from '../../lib/i18n'

// 与首次保存询问弹窗中的地址框一致；更改数据目录的确认框也使用
export function PathBox({ rows }: { rows: Array<[string, string]> }) {
  return (
    <div data-selectable-text className="space-y-1.5 rounded-xl bg-fill-subtle px-3 py-2.5 text-xs leading-relaxed">
      {rows.map(([label, path]) => (
        <div key={label} className="flex gap-3">
          <span className="shrink-0 text-fg-faint">{label}</span>
          <span className="min-w-0 break-all text-fg-secondary">{path}</span>
        </div>
      ))}
    </div>
  )
}

// 条目多时限高滚动；右上角按钮复制全部路径，每行一条
function IssueList({ title, items }: { title: string, items: MoveIssue[] }) {
  const copy = async () => {
    try {
      await copyTextToClipboard(items.map((item) => item.path).join('\n'))
      useStore.getState().showToast(t('saveDirMigration.allPathsCopied'), 'success')
    } catch (err) {
      useStore.getState().showToast(getClipboardFailureMessage(t('saveDirMigration.couldNotCopy'), err), 'error')
    }
  }
  return (
    <div className="space-y-1.5">
      <div className="text-xs font-medium text-fg-secondary">{title}</div>
      <div className="relative overflow-hidden rounded-xl bg-fill-subtle">
        <ul data-selectable-text className="custom-scrollbar ios-rounded-scroll-fix max-h-48 rounded-xl space-y-2 overflow-y-auto overscroll-contain py-2.5 pl-3 pr-10 text-xs leading-relaxed">
          {items.map((item, idx) => (
            <li key={idx}>
              <div className="break-all text-fg-secondary">{item.path}</div>
              <div className="break-all text-fg-faint">{item.error}</div>
            </li>
          ))}
        </ul>
        <TooltipButton
          tooltip={t('saveDirMigration.copyAllPaths')}
          onClick={copy}
          wrapperClassName="absolute right-1.5 top-1.5 inline-flex"
          className="rounded-lg p-1.5 text-fg-faint transition hover:bg-fill-hover hover:text-fg-secondary"
        >
          <CopyIcon className="h-3.5 w-3.5" />
        </TooltipButton>
      </div>
    </div>
  )
}

function showResult(report: MoveReport) {
  const store = useStore.getState()
  if (!report.failed.length && !report.notRemoved.length) {
    const renamed = report.renamed
      ? t('saveDirMigration.renamedToAvoidDuplicates', { renamed: report.renamed })
      : ''
    store.showToast(t('saveDirMigration.movedItems', { moved: report.moved, renamed }), 'success')
    return
  }
  const content: ReactNode = (
    <div className="space-y-3">
      {report.failed.length > 0 && <IssueList title={t('saveDirMigration.notMovedItems', { failedCount: report.failed.length })} items={report.failed} />}
      {report.notRemoved.length > 0 && <IssueList title={t('saveDirMigration.copiedOriginalsRetainedItems', { notRemovedCount: report.notRemoved.length })} items={report.notRemoved} />}
    </div>
  )
  store.setConfirmDialog({
    title: t('saveDirMigration.someFilesCouldNotBeMoved'),
    message: t('saveDirMigration.movedItemsTheFilesBelowMayBe', { moved: report.moved }),
    content,
    confirmText: t('common.ok'),
    showCancel: false,
    tone: 'warning',
  })
}

/** 仅客户端：弹出目录选择框更改默认保存地址；原地址中有文件时询问是否迁移。返回新地址，取消时返回 null */
export async function changeSaveDirWithMigration() {
  const change = await changeDefaultSaveDir()
  if (!change?.previous) return change?.path ?? null
  const prev = change.previous
  const store = useStore.getState()
  if (prev.blocked) {
    store.setConfirmDialog({
      title: t('saveDirMigration.originalFilesLeftInPlace'),
      message: t('saveDirMigration.theDefaultSaveLocationChangedFilesRemain', { blocked: prev.blocked }),
      content: <PathBox rows={[[t('saveDirMigration.oldLocation'), prev.path], [t('saveDirMigration.newLocation'), change.path]]} />,
      confirmText: t('common.ok'),
      showCancel: false,
    })
    return change.path
  }
  store.setConfirmDialog({
    title: t('saveDirMigration.moveExistingFiles'),
    message: t('saveDirMigration.moveTheFilesFromTheOldLocation', { files: prev.files, bytes: formatBytes(prev.bytes) }),
    content: (
      <div className="space-y-3">
        <PathBox rows={[[t('saveDirMigration.oldLocation'), prev.path], [t('saveDirMigration.newLocation'), change.path]]} />
        <p className="text-xs leading-relaxed text-fg-muted">
          <span className="font-medium text-tone-amber">{t('saveDirMigration.everythingInTheFolderWillMove')}</span>
          {t('saveDirMigration.includingFilesUnrelatedToThisAppDuplicate')}{prev.keepSource ? t('saveDirMigration.theOldFolderWillRemain') : t('saveDirMigration.theOldFolderWillBeRemovedOnce')}
        </p>
      </div>
    ),
    confirmText: t('saveDirMigration.moveFiles'),
    cancelText: t('saveDirMigration.leaveFilesInPlace'),
    busyText: t('saveDirMigration.moving'),
    awaitAction: true,
    action: async () => {
      try {
        const report = await trackDataTransfer(() => migrateDefaultSaveDir())
        showResult(report)
        // 已换成结果对话框时不再关闭
        return !report.failed.length && !report.notRemoved.length
      } catch (err) {
        console.error('迁移原有文件失败：', err)
        useStore.getState().showToast(typeof err === 'string' ? err : t('saveDirMigration.couldNotMoveTheExistingFiles'), 'error')
        return true
      }
    },
  })
  return change.path
}
