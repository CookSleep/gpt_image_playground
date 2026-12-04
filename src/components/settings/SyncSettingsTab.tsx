import { useState } from 'react'
import type { S3SyncConfig, SyncConfig, SyncProtocol, WebDavSyncConfig } from '../../types'
import { hasActiveDataOperations } from '../../lib/dataOperations'
import { useSettingsDataTransfer } from '../../lib/dataProgress'
import { isTauri } from '../../lib/platform'
import { isPresetConfigOnlyEnabled } from '../../lib/presetConfig'
import {
  DEFAULT_SYNC_CONCURRENCY,
  getSyncScopeKey,
  hasSyncContentSelected,
  MAX_SYNC_CONCURRENCY,
  MIN_SYNC_CONCURRENCY,
  validateSyncConnectionConfig,
} from '../../lib/syncConfig'
import { useSyncStatus } from '../../lib/syncStateStorage'
import { cleanupUnusedCloudImages, clearCloudSyncData, syncCloudData, testCloudSyncConnection, useStore } from '../../store'
import { BoundedNumberInput } from '../BoundedNumberInput'
import { Checkbox } from '../Checkbox'
import { CloudSyncIcon, InfoCircleIcon, SettingsIcon, SparklesIcon, SpinnerIcon, TrashIcon } from '../icons'
import { PasswordInput } from '../PasswordInput'
import Select from '../Select'
import { Switch } from '../Switch'
import { TooltipButton } from '../TooltipButton'
import {
  SETTING_BLOCK_BUTTON_CLASS,
  SETTING_BLOCK_DANGER_BUTTON_CLASS,
  SETTING_CARD_CLASS,
  SETTING_DANGER_CARD_CLASS,
  SETTING_INPUT_CLASS,
  SETTING_NUMBER_SM_CLASS,
  SETTING_SELECT_SM_CLASS,
  SettingRow,
} from './settingFields'

interface SyncSettingsTabProps {
  onBeforeSync?: () => void
  onReloadSettings: () => void
}

function formatSyncTime(timestamp: number) {
  return new Date(timestamp).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  })
}

function InfoHint({ text, label }: { text: string; label: string }) {
  return (
    <TooltipButton
      tooltip={text}
      ariaLabel={label}
      showOnClick
      tooltipClassName="w-64 max-w-[calc(100vw-1rem)] whitespace-normal text-left"
      wrapperClassName="relative inline-flex align-middle"
      className="inline-flex rounded-full p-0.5 text-fg-faint transition hover:text-fg-secondary"
    >
      <InfoCircleIcon className="h-3.5 w-3.5" />
    </TooltipButton>
  )
}

export default function SyncSettingsTab({ onBeforeSync, onReloadSettings }: SyncSettingsTabProps) {
  const syncConfig = useStore((s) => s.syncConfig)
  const setSyncConfig = useStore((s) => s.setSyncConfig)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const hasRunningOperations = useStore((s) => hasActiveDataOperations(s.tasks, s.agentConversations, s.batchProgress))
  const dataTransferMode = useSettingsDataTransfer((s) => s.mode)
  const syncStatus = useSyncStatus()
  const presetConfigOnly = isPresetConfigOnlyEnabled()

  const [testing, setTesting] = useState(false)
  const [testError, setTestError] = useState('')

  const validationError = validateSyncConnectionConfig(syncConfig)
  const canOperate = !validationError && !dataTransferMode && !testing
  const canSync = canOperate && hasSyncContentSelected(syncConfig, presetConfigOnly)
  const currentScopeKey = getSyncScopeKey(syncConfig)
  const showLastSync = Boolean(syncStatus.lastSyncAt && syncStatus.scopeKey === currentScopeKey)

  const updateConfig = (patch: Partial<SyncConfig>) => {
    setTestError('')
    setSyncConfig(patch)
  }

  const trimS3Field = (key: keyof Pick<S3SyncConfig, 'endpoint' | 'bucket' | 'region' | 'accessKeyId' | 'prefix'>) => {
    const trimmed = syncConfig.s3[key].trim()
    if (trimmed !== syncConfig.s3[key]) updateConfig({ s3: { ...syncConfig.s3, [key]: trimmed } })
  }

  const trimWebDavField = (key: keyof Pick<WebDavSyncConfig, 'url' | 'username'>) => {
    const trimmed = syncConfig.webdav[key].trim()
    if (trimmed !== syncConfig.webdav[key]) updateConfig({ webdav: { ...syncConfig.webdav, [key]: trimmed } })
  }

  const handleTest = async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const latestConfig = useStore.getState().syncConfig
    const err = validateSyncConnectionConfig(latestConfig)
    if (err) {
      setTestError(err)
      showToast(err, 'error')
      return
    }
    setTesting(true)
    setTestError('')
    try {
      await testCloudSyncConnection(latestConfig)
      showToast('连接测试成功', 'success')
    } catch (testErr) {
      const msg = testErr instanceof Error ? testErr.message : String(testErr)
      setTestError(msg)
      showToast(msg, 'error')
    } finally {
      setTesting(false)
    }
  }

  const handleSyncNow = async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (hasRunningOperations) {
      showToast('有任务正在进行，完成或停止后再同步', 'error')
      return
    }
    onBeforeSync?.()
    setTestError('')
    const result = await syncCloudData({ reason: 'manual', configOverride: useStore.getState().syncConfig })
    if (result.synced && result.settingsUpdated) onReloadSettings()
  }

  return (
    <div className="space-y-4">
      <section className={`${SETTING_CARD_CLASS} space-y-4`}>
        <div className="mb-1 flex items-center gap-2">
          <SettingsIcon className="h-4 w-4 text-fg-body" />
          <h4 className="text-sm font-bold text-fg">同步设置</h4>
        </div>

        <SettingRow
          label="启用云同步"
          control={(
            <Switch
              checked={syncConfig.enabled}
              onChange={(checked) => updateConfig({ enabled: checked })}
              label="启用云同步"
            />
          )}
          description="开启后会在顶栏显示同步入口，通过 S3 兼容存储或 WebDAV 在多台设备间增量同步数据。"
        />

        <SettingRow
          label="启动时自动同步"
          control={(
            <Switch
              checked={syncConfig.autoSyncOnStartup}
              onChange={(checked) => updateConfig({ autoSyncOnStartup: checked })}
              disabled={!syncConfig.enabled}
              label="启动时自动同步"
            />
          )}
          description="关闭时仅在手动点击同步按钮后执行同步。"
        />

        <SettingRow
          label="传输并发数"
          control={(
            <div className="w-20 shrink-0">
              <BoundedNumberInput
                label="传输并发数"
                value={syncConfig.concurrency}
                min={MIN_SYNC_CONCURRENCY}
                max={MAX_SYNC_CONCURRENCY}
                emptyValue={DEFAULT_SYNC_CONCURRENCY}
                onCommit={(concurrency) => updateConfig({ concurrency })}
                className={SETTING_NUMBER_SM_CLASS}
              />
            </div>
          )}
          description={`同时上传或下载图片的最大请求数（${MIN_SYNC_CONCURRENCY}–${MAX_SYNC_CONCURRENCY}，默认 ${DEFAULT_SYNC_CONCURRENCY}），若网盘限流可适当调低此值。`}
        />

        <div className="block">
          <span className="mb-2 block text-sm text-fg-secondary">同步内容</span>
          <div className="flex flex-wrap gap-x-6 gap-y-2.5">
            {!presetConfigOnly && (
              <Checkbox
                checked={syncConfig.syncSettings}
                onChange={(checked) => updateConfig({ syncSettings: checked })}
                label="包含配置"
              />
            )}
            <Checkbox
              checked={syncConfig.syncTasks}
              onChange={(checked) => updateConfig({ syncTasks: checked })}
              label="包含任务和图片"
            />
          </div>
        </div>
      </section>

      <section className={`${SETTING_CARD_CLASS} space-y-4`}>
        <div className="mb-1 flex items-center gap-2">
          <CloudSyncIcon className="h-4 w-4 text-fg-body" />
          <h4 className="text-sm font-bold text-fg">存储服务</h4>
        </div>

        <SettingRow
          label="存储协议"
          control={(
            <div className="w-32 shrink-0">
              <Select
                value={syncConfig.protocol}
                onChange={(val) => updateConfig({ protocol: val as SyncProtocol })}
                options={[
                  { label: 'S3 兼容存储', value: 's3' },
                  { label: 'WebDAV', value: 'webdav' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
        />

        {syncConfig.protocol === 's3' ? (
          <div className="space-y-4">
            <div className="block">
              <div className="mb-1.5 flex items-center gap-1 text-sm text-fg-secondary">
                <label>服务端点（Endpoint）</label>
                {!isTauri && (
                  <InfoHint
                    label="查看网页版 CORS 配置说明"
                    text="网页版直连 S3 / R2 / MinIO 时，需在存储桶中为当前站点配置 CORS 规则，允许 GET、PUT、HEAD、DELETE 方法及 Authorization、Content-Type、x-amz-date、x-amz-content-sha256 请求头（或 *）。"
                  />
                )}
              </div>
              <input
                type="text"
                value={syncConfig.s3.endpoint}
                onChange={(e) => updateConfig({ s3: { ...syncConfig.s3, endpoint: e.target.value } })}
                onBlur={() => trimS3Field('endpoint')}
                placeholder="https://<account-id>.r2.cloudflarestorage.com"
                spellCheck={false}
                autoComplete="off"
                className={SETTING_INPUT_CLASS}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
              <div className="block">
                <label className="mb-1.5 block text-sm text-fg-secondary">存储桶（Bucket）</label>
                <input
                  type="text"
                  value={syncConfig.s3.bucket}
                  onChange={(e) => updateConfig({ s3: { ...syncConfig.s3, bucket: e.target.value } })}
                  onBlur={() => trimS3Field('bucket')}
                  placeholder="my-playground-sync"
                  spellCheck={false}
                  autoComplete="off"
                  className={SETTING_INPUT_CLASS}
                />
              </div>
              <div className="block">
                <label className="mb-1.5 block text-sm text-fg-secondary">区域（Region）</label>
                <input
                  type="text"
                  value={syncConfig.s3.region}
                  onChange={(e) => updateConfig({ s3: { ...syncConfig.s3, region: e.target.value } })}
                  onBlur={() => trimS3Field('region')}
                  placeholder="auto"
                  spellCheck={false}
                  autoComplete="off"
                  className={SETTING_INPUT_CLASS}
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="block">
                <label className="mb-1.5 block text-sm text-fg-secondary">Access Key ID</label>
                <input
                  type="text"
                  value={syncConfig.s3.accessKeyId}
                  onChange={(e) => updateConfig({ s3: { ...syncConfig.s3, accessKeyId: e.target.value } })}
                  onBlur={() => trimS3Field('accessKeyId')}
                  placeholder="AKIA..."
                  spellCheck={false}
                  autoComplete="off"
                  className={SETTING_INPUT_CLASS}
                />
              </div>
              <div className="block">
                <label className="mb-1.5 block text-sm text-fg-secondary">Secret Access Key</label>
                <PasswordInput
                  value={syncConfig.s3.secretAccessKey}
                  onChange={(e) => updateConfig({ s3: { ...syncConfig.s3, secretAccessKey: e.target.value } })}
                  placeholder="••••••••"
                  spellCheck={false}
                  autoComplete="off"
                  showLabel="显示密钥"
                  hideLabel="隐藏密钥"
                  className={SETTING_INPUT_CLASS}
                />
              </div>
            </div>

            <div className="block">
              <label className="mb-1.5 block text-sm text-fg-secondary">目录前缀（可选）</label>
              <div className="sm:max-w-xs">
                <input
                  type="text"
                  value={syncConfig.s3.prefix}
                  onChange={(e) => updateConfig({ s3: { ...syncConfig.s3, prefix: e.target.value } })}
                  onBlur={() => trimS3Field('prefix')}
                  placeholder="gpt-image-playground"
                  spellCheck={false}
                  autoComplete="off"
                  className={SETTING_INPUT_CLASS}
                />
              </div>
            </div>

            <SettingRow
              label={(
                <span className="inline-flex items-center gap-1">
                  使用路径风格地址（Path-Style）
                  <InfoHint
                    label="了解路径风格地址"
                    text="Cloudflare R2、MinIO 等多数自建或第三方 S3 兼容服务建议开启。"
                  />
                </span>
              )}
              control={(
                <Switch
                  checked={syncConfig.s3.forcePathStyle}
                  onChange={(checked) => updateConfig({ s3: { ...syncConfig.s3, forcePathStyle: checked } })}
                  label="使用路径风格地址（Path-Style）"
                />
              )}
            />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="block">
              <div className="mb-1.5 flex items-center gap-1 text-sm text-fg-secondary">
                <label>WebDAV 目录地址</label>
                {!isTauri && (
                  <InfoHint
                    label="查看网页版 WebDAV 跨域说明"
                    text="网页版访问 WebDAV 受浏览器跨域（CORS）限制。坚果云等公有网盘通常不支持网页直连，建议在桌面客户端中使用，或通过同域反向代理访问自建 WebDAV，也可改用 S3 兼容存储。"
                  />
                )}
              </div>
              <input
                type="text"
                value={syncConfig.webdav.url}
                onChange={(e) => updateConfig({ webdav: { ...syncConfig.webdav, url: e.target.value } })}
                onBlur={() => trimWebDavField('url')}
                placeholder="https://dav.example.com/dav/gpt-image-playground"
                spellCheck={false}
                autoComplete="off"
                className={SETTING_INPUT_CLASS}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="block">
                <label className="mb-1.5 block text-sm text-fg-secondary">用户名（可选）</label>
                <input
                  type="text"
                  value={syncConfig.webdav.username}
                  onChange={(e) => updateConfig({ webdav: { ...syncConfig.webdav, username: e.target.value } })}
                  onBlur={() => trimWebDavField('username')}
                  placeholder="user@example.com"
                  spellCheck={false}
                  autoComplete="off"
                  className={SETTING_INPUT_CLASS}
                />
              </div>
              <div className="block">
                <label className="mb-1.5 block text-sm text-fg-secondary">密码或应用专用密码（可选）</label>
                <PasswordInput
                  value={syncConfig.webdav.password}
                  onChange={(e) => updateConfig({ webdav: { ...syncConfig.webdav, password: e.target.value } })}
                  placeholder="••••••••"
                  spellCheck={false}
                  autoComplete="off"
                  showLabel="显示密码"
                  hideLabel="隐藏密码"
                  className={SETTING_INPUT_CLASS}
                />
              </div>
            </div>
          </div>
        )}

        {testError && (
          <div data-selectable-text className="rounded-xl bg-red-500/10 px-3 py-2 text-xs leading-relaxed text-red-600 dark:text-red-400">
            {testError}
          </div>
        )}

        {showLastSync && syncStatus.lastSyncAt && (
          <p data-selectable-text className="text-xs leading-relaxed text-fg-muted">
            上次同步：{formatSyncTime(syncStatus.lastSyncAt)}{syncStatus.lastSyncSummary ? `（${syncStatus.lastSyncSummary}）` : ''}
          </p>
        )}

        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            onClick={handleTest}
            disabled={!canOperate}
            className={SETTING_BLOCK_BUTTON_CLASS}
          >
            {testing ? (
              <>
                <SpinnerIcon className="h-4 w-4 animate-spin" />
                测试中…
              </>
            ) : (
              '测试连接'
            )}
          </button>
          <button
            type="button"
            onClick={handleSyncNow}
            disabled={!canSync || syncStatus.syncing}
            className="flex w-full items-center justify-center gap-2 rounded-xl btn-primary px-4 py-2.5 text-sm font-medium transition-all disabled:opacity-50"
          >
            {syncStatus.syncing ? (
              <>
                <SpinnerIcon className="h-4 w-4 animate-spin" />
                同步中…
              </>
            ) : (
              '立即同步'
            )}
          </button>
        </div>
      </section>

      <section className={`${SETTING_CARD_CLASS} space-y-4`}>
        <div className="mb-1 flex items-center gap-2">
          <SparklesIcon className="h-4 w-4 text-fg-body" />
          <h4 className="text-sm font-bold text-fg">清理云端未引用图片</h4>
        </div>
        <p className="text-xs leading-relaxed text-fg-muted">同步删除历史记录时会自动清理不再被引用的云端原图，此操作可手动扫描并清除因中断残留的孤立图片</p>
        <button
          type="button"
          onClick={() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
            setConfirmDialog({
              title: '清理云端未引用图片',
              message: '将扫描云端历史记录并清理不再被引用的孤立原图和临时文件。',
              confirmText: '开始清理',
              action: () => void cleanupUnusedCloudImages({ configOverride: useStore.getState().syncConfig }),
            })
          }}
          disabled={!canOperate || syncStatus.syncing}
          className={SETTING_BLOCK_BUTTON_CLASS}
        >
          开始清理
        </button>
      </section>

      <section className={`${SETTING_DANGER_CARD_CLASS} space-y-4`}>
        <div className="mb-1 flex items-center gap-2">
          <TrashIcon className="h-4 w-4 text-red-600 dark:text-red-400/90" />
          <h4 className="text-sm font-bold text-red-600 dark:text-red-400/90">清空云端数据</h4>
        </div>
        <p className="text-xs leading-relaxed text-red-600/70 dark:text-red-400/60">删除当前云端存储目录下的全部同步数据，不影响本机已保存的数据</p>
        <button
          type="button"
          onClick={() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
            setConfirmDialog({
              title: '清空云端数据',
              message: '确定要删除当前云端存储目录下的全部同步数据吗？此操作不可恢复，不会删除本机已保存的数据。',
              confirmText: '确认清空',
              tone: 'danger',
              action: () => void clearCloudSyncData({ configOverride: useStore.getState().syncConfig }),
            })
          }}
          disabled={!canOperate || syncStatus.syncing}
          className={SETTING_BLOCK_DANGER_BUTTON_CLASS}
        >
          清空云端数据
        </button>
      </section>
    </div>
  )
}