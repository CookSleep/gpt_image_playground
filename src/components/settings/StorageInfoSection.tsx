import { useEffect, useState } from 'react'
import { changeDataDir, getStorageInfo, openStorageDir, pickDataDir, type StorageInfo } from '../../lib/dbTauri'
import { formatBytes } from '../../lib/formatBytes'
import { flushTauriStorage } from '../../lib/tauriStorage'
import { useStore } from '../../store'
import { DatabaseIcon, ExternalLinkIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { PathBox } from './saveDirMigration'
import { SETTING_BLOCK_BUTTON_CLASS, SETTING_CARD_CLASS } from './settingFields'
import { t, useLanguage } from '../../lib/i18n'

/** 仅客户端：显示本地数据目录与占用空间，可更改数据目录 */
export default function StorageInfoSection() {
  useLanguage()
  const showToast = useStore((s) => s.showToast)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const [info, setInfo] = useState<StorageInfo | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    getStorageInfo()
      .then(setInfo)
      .catch((err) => {
        console.error('读取存储信息失败：', err)
        setError(err instanceof Error ? err.message : String(err))
      })
  }, [])

  const handleOpen = async () => {
    try {
      await openStorageDir()
    } catch (err) {
      console.error('打开数据目录失败：', err)
      showToast(err instanceof Error ? err.message : t('storageInfoSection.couldNotOpenTheDataFolder'), 'error')
    }
  }

  const handleChange = async () => {
    const change = await pickDataDir().catch((err) => {
      console.error('选择数据目录失败：', err)
      setConfirmDialog({
        title: t('storageInfoSection.cannotUseThisFolder'),
        message: err instanceof Error ? err.message : String(err),
        confirmText: t('common.gotIt'),
        showCancel: false,
      })
      return null
    })
    if (!change) return
    if (change.blocked) {
      setConfirmDialog({
        title: t('storageInfoSection.cannotUseThisFolder'),
        message: change.blocked,
        content: <PathBox rows={[[t('storageInfoSection.currentFolder'), change.from], [t('storageInfoSection.selectedFolder'), change.to]]} />,
        confirmText: t('common.gotIt'),
        showCancel: false,
      })
      return
    }
    setConfirmDialog({
      title: t('storageInfoSection.changeDataFolder'),
      message: t('storageInfoSection.copyFilesToTheNewFolderAnd', { count: change.files, bytes: formatBytes(change.bytes) }),
      content: (
        <div className="space-y-3">
          <PathBox rows={[[t('storageInfoSection.oldFolder'), change.from], [t('storageInfoSection.newFolder'), change.to]]} />
          <p className="text-xs leading-relaxed text-fg-muted">
            {t('storageInfoSection.theOldFolderWillBeRemovedAfter')}
          </p>
        </div>
      ),
      confirmText: t('storageInfoSection.changeAndRestart'),
      busyText: t('storageInfoSection.restarting'),
      awaitAction: true,
      action: async () => {
        try {
          // 重启前写入尚未保存的设置
          await flushTauriStorage()
          await changeDataDir()
          return false
        } catch (err) {
          console.error('更改数据目录失败：', err)
          showToast(err instanceof Error ? err.message : t('storageInfoSection.couldNotChangeTheDataFolder'), 'error')
          return true
        }
      },
    })
  }

  const rows = info
    ? [
        [t('storageInfoSection.database'), formatBytes(info.dbBytes)],
        [t('storageInfoSection.originalImages'), t('storageInfoSection.images', { imageBytes: formatBytes(info.imageBytes), count: info.imageCount })],
        [t('storageInfoSection.thumbnails'), formatBytes(info.thumbnailBytes)],
      ]
    : []

  return (
    <div className={`${SETTING_CARD_CLASS} space-y-4`}>
      <div className="flex items-center gap-2 mb-1">
        <DatabaseIcon className="w-4 h-4 text-fg-body" />
        <h4 className="text-sm font-bold text-fg">{t('storageInfoSection.localStorage')}</h4>
      </div>
      {error ? (
        <p className="text-xs text-tone-red break-all">{error}</p>
      ) : (
        <div className="space-y-2 text-xs text-fg-muted">
          <div className="break-all">
            <span className="text-fg-secondary">{t('storageInfoSection.dataFolder')}</span>
            <span className="select-text">{info?.dataDir ?? t('common.loading2')}</span>
            {info && (
              // 紧跟在路径末尾，与文字同高同色，悬停时才加深
              <TooltipButton
                tooltip={t('storageInfoSection.openDataFolder')}
                onClick={handleOpen}
                wrapperClassName="relative ml-1 inline-flex align-[-2px]"
                className="inline-flex text-fg-faint transition hover:text-tone-blue"
              >
                <ExternalLinkIcon className="h-3.5 w-3.5" />
              </TooltipButton>
            )}
          </div>
          {/* 统计期间占住一行，避免加载完后内容下移、恢复的滚动位置被截短 */}
          {rows.length > 0 ? (
            <div className="flex flex-wrap gap-x-6 gap-y-1">
              {rows.map(([label, value]) => (
                <span key={label}>
                  <span className="text-fg-secondary">{t('storageInfoSection.statLabel', { label })}</span>
                  {value}
                </span>
              ))}
            </div>
          ) : (
            <div>{t('storageInfoSection.calculatingStorageUsage')}</div>
          )}
        </div>
      )}
      <button
        onClick={handleChange}
        className={SETTING_BLOCK_BUTTON_CLASS}
      >
        {t('storageInfoSection.changeDataFolder')}
      </button>
    </div>
  )
}
