import { useRef } from 'react'
import type { AppSettings } from '../../types'
import { hasActiveDataOperations } from '../../lib/dataOperations'
import { useSettingsDataTransfer } from '../../lib/dataProgress'
import { isTauri } from '../../lib/platform'
import { isPresetConfigOnlyEnabled } from '../../lib/presetConfig'
import { clearData, exportData, importData, useStore } from '../../store'
import { Checkbox } from '../Checkbox'
import { ExportIcon, ImportIcon, SpinnerIcon, TrashIcon } from '../icons'
import {
  SETTING_BLOCK_BUTTON_CLASS,
  SETTING_BLOCK_DANGER_BUTTON_CLASS,
  SETTING_CARD_CLASS,
  SETTING_DANGER_CARD_CLASS,
} from './settingFields'
import StorageInfoSection from './StorageInfoSection'
import { t, useLanguage } from '../../lib/i18n'

export const DEFAULT_DATA_OPTIONS = {
  exportConfig: true,
  exportTasks: true,
  importConfig: true,
  importTasks: true,
  clearConfig: true,
  clearTasks: true,
}

interface DataSettingsTabProps {
  draft: AppSettings
  options: typeof DEFAULT_DATA_OPTIONS
  onOptionsChange: (options: typeof DEFAULT_DATA_OPTIONS) => void
  onReloadSettings: () => void
}

export default function DataSettingsTab({ draft, options, onOptionsChange, onReloadSettings }: DataSettingsTabProps) {
  useLanguage()
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const syncEnabled = useStore((s) => s.syncConfig.enabled)
  const hasRunningOperations = useStore((s) => hasActiveDataOperations(s.tasks, s.agentConversations, s.batchProgress))
  const importInputRef = useRef<HTMLInputElement>(null)
  const dataTransferMode = useSettingsDataTransfer((s) => s.mode)
  const isExportingData = dataTransferMode === 'export'
  const isImportingData = dataTransferMode === 'import'
  const isDataBusy = dataTransferMode !== null
  const presetConfigOnly = isPresetConfigOnlyEnabled()

  const importConfig = !presetConfigOnly && options.importConfig

  const splitBackupDestination = draft.saveLocationMode === 'default'
    ? t('dataSettingsTab.allPartsAreSavedToTheDefault')
    : t('dataSettingsTab.chooseOneFolderForAllPartsWhen')

  const handleExport = async () => {
    if (options.exportTasks && hasRunningOperations) {
      showToast(t('dataSettingsTab.finishOrStopRunningTasksBeforeExporting'), 'error')
      return
    }
    await exportData({ exportConfig: options.exportConfig, exportTasks: options.exportTasks })
  }

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (files.length) {
      if (options.importTasks && hasRunningOperations) {
        showToast(t('dataSettingsTab.finishOrStopRunningTasksBeforeImporting'), 'error')
        e.target.value = ''
        return
      }
      const imported = await importData(files, { importConfig, importTasks: options.importTasks })
      if (imported) onReloadSettings()
    }
    e.target.value = ''
  }

  const handleClearAllData = async () => {
    const cleared = await clearData({ clearConfig: options.clearConfig, clearTasks: options.clearTasks })
    if (cleared) onReloadSettings()
  }

  return (
    <div className="space-y-4">
      <div className={`${SETTING_CARD_CLASS} flex items-start gap-3`}>
        <svg className="w-5 h-5 text-blue-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
        </svg>
        <div className="text-sm leading-relaxed text-fg-muted">
          {isTauri
            ? syncEnabled
              ? t('dataSettingsTab.configurationsTasksAndGeneratedImagesAreStored')
              : t('dataSettingsTab.configurationsTasksAndGeneratedImagesAreStored2')
            : syncEnabled
              ? t('dataSettingsTab.configurationsTasksAndGeneratedImagesAreStored3')
              : t('dataSettingsTab.configurationsTasksAndGeneratedImagesAreStored4')}
        </div>
      </div>

      {isTauri && <StorageInfoSection />}

      <div className={`${SETTING_CARD_CLASS} space-y-4`}>
        <div className="flex items-center gap-2 mb-1">
          <ExportIcon className="w-4 h-4 text-fg-body" />
          <h4 className="text-sm font-bold text-fg">{t('dataSettingsTab.exportData')}</h4>
        </div>
        <p className="text-xs leading-relaxed text-fg-muted">{isTauri ? t('dataSettingsTab.largeBackupsAreSplitIntoPartsDue', { splitBackupDestination }) : t('dataSettingsTab.theBrowserSFileSizeLimitsCan')}</p>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <Checkbox
            checked={options.exportConfig}
            onChange={(checked) => onOptionsChange({ ...options, exportConfig: checked })}
            label={t('common.includeConfigurations')}
          />
          <Checkbox
            checked={options.exportTasks}
            onChange={(checked) => onOptionsChange({ ...options, exportTasks: checked })}
            label={t('common.includeTasksAndImages')}
          />
        </div>
        <button
          onClick={handleExport}
          disabled={(!options.exportConfig && !options.exportTasks) || isDataBusy}
          className={SETTING_BLOCK_BUTTON_CLASS}
        >
          {isExportingData ? (
            <>
              <SpinnerIcon className="w-4 h-4 animate-spin" />
              {t('dataSettingsTab.exporting')}
            </>
          ) : (
            t('dataSettingsTab.exportSelectedData')
          )}
        </button>
      </div>

      <div className={`${SETTING_CARD_CLASS} space-y-4`}>
        <div className="flex items-center gap-2 mb-1">
          <ImportIcon className="w-4 h-4 text-fg-body" />
          <h4 className="text-sm font-bold text-fg">{t('dataSettingsTab.importData')}</h4>
        </div>
        <p className="text-xs leading-relaxed text-fg-muted">{t('dataSettingsTab.youCanImportMultipleStandardBackupsAt')}</p>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {!presetConfigOnly && <Checkbox
            checked={options.importConfig}
            onChange={(checked) => onOptionsChange({ ...options, importConfig: checked })}
            label={t('common.includeConfigurations')}
          />}
          <Checkbox
            checked={options.importTasks}
            onChange={(checked) => onOptionsChange({ ...options, importTasks: checked })}
            label={t('common.includeTasksAndImages')}
          />
        </div>
        <button
          onClick={() => importInputRef.current?.click()}
          disabled={(!importConfig && !options.importTasks) || isDataBusy}
          className={SETTING_BLOCK_BUTTON_CLASS}
        >
          {isImportingData ? (
            <>
              <SpinnerIcon className="w-4 h-4 animate-spin" />
              {t('common.importing')}
            </>
          ) : (
            t('dataSettingsTab.importSelectedDataFromZip')
          )}
        </button>
        <input
          ref={importInputRef}
          type="file"
          accept=".zip"
          multiple
          className="hidden"
          onChange={handleImport}
        />
      </div>

      <div className={`${SETTING_DANGER_CARD_CLASS} space-y-4`}>
        <div className="flex items-center gap-2 mb-1">
          <TrashIcon className="w-4 h-4 text-tone-red" />
          <h4 className="text-sm font-bold text-tone-red">{t('dataSettingsTab.clearData')}</h4>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <Checkbox
            checked={options.clearConfig}
            onChange={(checked) => onOptionsChange({ ...options, clearConfig: checked })}
            label={t('common.includeConfigurations')}
            tone="danger"
          />
          <Checkbox
            checked={options.clearTasks}
            onChange={(checked) => onOptionsChange({ ...options, clearTasks: checked })}
            label={t('common.includeTasksAndImages')}
            tone="danger"
          />
        </div>
        <button
          onClick={() =>
            setConfirmDialog({
              title: t('dataSettingsTab.clearSelectedData'),
              message: syncEnabled
                ? t('dataSettingsTab.permanentlyClearTheSelectedLocalDataSynced')
                : t('dataSettingsTab.permanentlyClearTheSelectedData'),
              tone: 'danger',
              action: () => handleClearAllData(),
            })
          }
          disabled={(!options.clearConfig && !options.clearTasks) || isDataBusy}
          className={SETTING_BLOCK_DANGER_BUTTON_CLASS}
        >
          {t('dataSettingsTab.clearSelectedData')}
        </button>
      </div>
    </div>
  )
}
