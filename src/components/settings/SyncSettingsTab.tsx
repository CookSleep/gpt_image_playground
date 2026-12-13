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
  SETTING_SELECT_WRAPPER_CLASS,
  SettingRow,
} from './settingFields'
import { t, useLanguage, type Language } from '../../lib/i18n'
import { translateSettingsMessage, translateSyncSummary } from '../../lib/settingsMessages'

interface SyncSettingsTabProps {
  onBeforeSync?: () => void
  onReloadSettings: () => void
}

function formatSyncTime(timestamp: number, language: Language) {
  return new Date(timestamp).toLocaleString(language, {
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
  const language = useLanguage()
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
  const lastSyncSummary = syncStatus.lastSyncSummary ? translateSyncSummary(syncStatus.lastSyncSummary) : ''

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
      showToast(translateSettingsMessage(err), 'error')
      return
    }
    setTesting(true)
    setTestError('')
    try {
      await testCloudSyncConnection(latestConfig)
      showToast(t('syncSettingsTab.connectionTestSucceeded'), 'success')
    } catch (testErr) {
      const msg = testErr instanceof Error ? testErr.message : String(testErr)
      setTestError(msg)
      showToast(translateSettingsMessage(msg), 'error')
    } finally {
      setTesting(false)
    }
  }

  const handleSyncNow = async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (hasRunningOperations) {
      showToast(t('syncSettingsTab.finishOrStopRunningTasksBeforeSyncing'), 'error')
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
          <h4 className="text-sm font-bold text-fg">{t('syncSettingsTab.syncSettings')}</h4>
        </div>

        <SettingRow
          label={t('syncSettingsTab.enableCloudSync')}
          control={(
            <Switch
              checked={syncConfig.enabled}
              onChange={(checked) => updateConfig({ enabled: checked })}
              label={t('syncSettingsTab.enableCloudSync')}
            />
          )}
          description={t('syncSettingsTab.showASyncButtonInTheHeader')}
        />

        <SettingRow
          label={t('syncSettingsTab.syncAutomaticallyAtStartup')}
          control={(
            <Switch
              checked={syncConfig.autoSyncOnStartup}
              onChange={(checked) => updateConfig({ autoSyncOnStartup: checked })}
              disabled={!syncConfig.enabled}
              label={t('syncSettingsTab.syncAutomaticallyAtStartup')}
            />
          )}
          description={t('syncSettingsTab.whenOffSyncOnlyRunsWhenYou')}
        />

        <SettingRow
          label={t('syncSettingsTab.concurrentTransfers')}
          control={(
            <div className="w-20 shrink-0">
              <BoundedNumberInput
                label={t('syncSettingsTab.concurrentTransfers')}
                value={syncConfig.concurrency}
                min={MIN_SYNC_CONCURRENCY}
                max={MAX_SYNC_CONCURRENCY}
                emptyValue={DEFAULT_SYNC_CONCURRENCY}
                onCommit={(concurrency) => updateConfig({ concurrency })}
                className={SETTING_NUMBER_SM_CLASS}
              />
            </div>
          )}
          description={t('syncSettingsTab.maximumSimultaneousImageUploadsOrDownloadsDefault', { value: MIN_SYNC_CONCURRENCY, value2: MAX_SYNC_CONCURRENCY, value3: DEFAULT_SYNC_CONCURRENCY })}
        />

        <div className="block">
          <span className="mb-2 block text-sm text-fg-secondary">{t('syncSettingsTab.dataToSync')}</span>
          <div className="flex flex-wrap gap-x-6 gap-y-2.5">
            {!presetConfigOnly && (
              <Checkbox
                checked={syncConfig.syncSettings}
                onChange={(checked) => updateConfig({ syncSettings: checked })}
                label={t('common.includeConfigurations')}
              />
            )}
            <Checkbox
              checked={syncConfig.syncTasks}
              onChange={(checked) => updateConfig({ syncTasks: checked })}
              label={t('common.includeTasksAndImages')}
            />
          </div>
        </div>
      </section>

      <section className={`${SETTING_CARD_CLASS} space-y-4`}>
        <div className="mb-1 flex items-center gap-2">
          <CloudSyncIcon className="h-4 w-4 text-fg-body" />
          <h4 className="text-sm font-bold text-fg">{t('syncSettingsTab.storageService')}</h4>
        </div>

        <SettingRow
          label={t('syncSettingsTab.storageProtocol')}
          control={(
            <div className={SETTING_SELECT_WRAPPER_CLASS}>
              <Select
                fitOptions
                value={syncConfig.protocol}
                onChange={(val) => updateConfig({ protocol: val as SyncProtocol })}
                options={[
                  { label: t('syncSettingsTab.s3CompatibleStorage'), value: 's3' },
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
                <label>{t('syncSettingsTab.endpoint')}</label>
                {!isTauri && (
                  <InfoHint
                    label={t('syncSettingsTab.viewBrowserCorsSetupInstructions')}
                    text={t('syncSettingsTab.forDirectBrowserAccessToS3R2')}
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
                <label className="mb-1.5 block text-sm text-fg-secondary">{t('syncSettingsTab.bucket')}</label>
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
                <label className="mb-1.5 block text-sm text-fg-secondary">{t('syncSettingsTab.region')}</label>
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
                <label className="mb-1.5 block text-sm text-fg-secondary">{t('syncSettingsTab.accessKeyId')}</label>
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
                <label className="mb-1.5 block text-sm text-fg-secondary">{t('syncSettingsTab.secretAccessKey')}</label>
                <PasswordInput
                  value={syncConfig.s3.secretAccessKey}
                  onChange={(e) => updateConfig({ s3: { ...syncConfig.s3, secretAccessKey: e.target.value } })}
                  placeholder="••••••••"
                  spellCheck={false}
                  autoComplete="off"
                  showLabel={t('syncSettingsTab.showSecretKey')}
                  hideLabel={t('syncSettingsTab.hideSecretKey')}
                  className={SETTING_INPUT_CLASS}
                />
              </div>
            </div>

            <div className="block">
              <label className="mb-1.5 block text-sm text-fg-secondary">{t('syncSettingsTab.folderPrefixOptional')}</label>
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

            <SettingRow
              label={(
                <span className="inline-flex items-center gap-1">
                  {t('syncSettingsTab.usePathStyleAddressing')}
                  <InfoHint
                    label={t('syncSettingsTab.aboutPathStyleAddressing')}
                    text={t('syncSettingsTab.recommendedForServicesSuchAsCloudflareR2')}
                  />
                </span>
              )}
              control={(
                <Switch
                  checked={syncConfig.s3.forcePathStyle}
                  onChange={(checked) => updateConfig({ s3: { ...syncConfig.s3, forcePathStyle: checked } })}
                  label={t('syncSettingsTab.usePathStyleAddressing')}
                />
              )}
            />
          </div>
        ) : (
          <div className="space-y-4">
            <div className="block">
              <div className="mb-1.5 flex items-center gap-1 text-sm text-fg-secondary">
                <label>{t('syncSettingsTab.webdavFolderUrl')}</label>
                {!isTauri && (
                  <InfoHint
                    label={t('syncSettingsTab.viewBrowserWebdavCorsInformation')}
                    text={t('syncSettingsTab.browserAccessToWebdavRequiresCorsPublic')}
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
                <label className="mb-1.5 block text-sm text-fg-secondary">{t('syncSettingsTab.usernameOptional')}</label>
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
                <label className="mb-1.5 block text-sm text-fg-secondary">{t('syncSettingsTab.passwordOrAppPasswordOptional')}</label>
                <PasswordInput
                  value={syncConfig.webdav.password}
                  onChange={(e) => updateConfig({ webdav: { ...syncConfig.webdav, password: e.target.value } })}
                  placeholder="••••••••"
                  spellCheck={false}
                  autoComplete="off"
                  showLabel={t('syncSettingsTab.showPassword')}
                  hideLabel={t('syncSettingsTab.hidePassword')}
                  className={SETTING_INPUT_CLASS}
                />
              </div>
            </div>
          </div>
        )}

        {testError && (
          <div data-selectable-text className="rounded-xl bg-tint-red px-3 py-2 text-xs leading-relaxed text-tone-red">
            {translateSettingsMessage(testError)}
          </div>
        )}

        {showLastSync && syncStatus.lastSyncAt && (
          <p data-selectable-text className="text-xs leading-relaxed text-fg-muted">
            {lastSyncSummary
              ? t('syncSettingsTab.lastSyncedWithSummary', { time: formatSyncTime(syncStatus.lastSyncAt, language), summary: lastSyncSummary })
              : t('syncSettingsTab.lastSyncedAt', { time: formatSyncTime(syncStatus.lastSyncAt, language) })}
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
                {t('syncSettingsTab.testing')}
              </>
            ) : (
              t('syncSettingsTab.testConnection')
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
                {t('syncSettingsTab.syncing')}
              </>
            ) : (
              t('common.syncNow')
            )}
          </button>
        </div>
      </section>

      <section className={`${SETTING_CARD_CLASS} space-y-4`}>
        <div className="mb-1 flex items-center gap-2">
          <SparklesIcon className="h-4 w-4 text-fg-body" />
          <h4 className="text-sm font-bold text-fg">{t('syncSettingsTab.cleanUpUnreferencedCloudImages')}</h4>
        </div>
        <p className="text-xs leading-relaxed text-fg-muted">{t('syncSettingsTab.syncUsuallyRemovesCloudImagesWhenTheir')}</p>
        <button
          type="button"
          onClick={() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
            setConfirmDialog({
              title: t('syncSettingsTab.cleanUpUnreferencedCloudImages'),
              message: t('syncSettingsTab.scanCloudHistoryAndRemoveUnreferencedOriginal'),
              confirmText: t('syncSettingsTab.startCleanup'),
              action: () => void cleanupUnusedCloudImages({ configOverride: useStore.getState().syncConfig }),
            })
          }}
          disabled={!canOperate || syncStatus.syncing}
          className={SETTING_BLOCK_BUTTON_CLASS}
        >
          {t('syncSettingsTab.startCleanup')}
        </button>
      </section>

      <section className={`${SETTING_DANGER_CARD_CLASS} space-y-4`}>
        <div className="mb-1 flex items-center gap-2">
          <TrashIcon className="h-4 w-4 text-tone-red" />
          <h4 className="text-sm font-bold text-tone-red">{t('syncSettingsTab.clearCloudData')}</h4>
        </div>
        <p className="text-xs leading-relaxed text-tone-red/70">{t('syncSettingsTab.deleteAllSyncedDataFromTheCurrent')}</p>
        <button
          type="button"
          onClick={() => {
            if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
            setConfirmDialog({
              title: t('syncSettingsTab.clearCloudData'),
              message: t('syncSettingsTab.permanentlyDeleteAllSyncedDataFromThe'),
              confirmText: t('syncSettingsTab.clearCloudData2'),
              tone: 'danger',
              action: () => void clearCloudSyncData({ configOverride: useStore.getState().syncConfig }),
            })
          }}
          disabled={!canOperate || syncStatus.syncing}
          className={SETTING_BLOCK_DANGER_BUTTON_CLASS}
        >
          {t('syncSettingsTab.clearCloudData')}
        </button>
      </section>
    </div>
  )
}