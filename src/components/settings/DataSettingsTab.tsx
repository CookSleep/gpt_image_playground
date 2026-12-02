import { useRef } from 'react'
import type { AppSettings } from '../../types'
import { hasActiveDataOperations, trackDataTransfer } from '../../lib/dataOperations'
import { useSettingsDataTransfer } from '../../lib/dataProgress'
import { isTauri } from '../../lib/platform'
import { isPresetConfigOnlyEnabled } from '../../lib/presetConfig'
import { clearData, exportData, importData, useStore } from '../../store'
import { Checkbox } from '../Checkbox'
import { ExportIcon, ImportIcon, TrashIcon } from '../icons'
import StorageInfoSection from './StorageInfoSection'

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
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const hasRunningOperations = useStore((s) => hasActiveDataOperations(s.tasks, s.agentConversations))
  const importInputRef = useRef<HTMLInputElement>(null)
  const dataTransferMode = useSettingsDataTransfer((s) => s.mode)
  const isExportingData = dataTransferMode === 'export'
  const isImportingData = dataTransferMode === 'import'
  const presetConfigOnly = isPresetConfigOnlyEnabled()

  const importConfig = !presetConfigOnly && options.importConfig

  const handleExport = async () => {
    if (options.exportTasks && hasRunningOperations) {
      showToast('有任务正在进行，完成或停止后再导出', 'error')
      return
    }
    useSettingsDataTransfer.setState({ mode: 'export' })
    try {
      await trackDataTransfer(() => exportData({ exportConfig: options.exportConfig, exportTasks: options.exportTasks }))
    } finally {
      useSettingsDataTransfer.setState({ mode: null })
    }
  }

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    if (files.length) {
      if (options.importTasks && hasRunningOperations) {
        showToast('有任务正在进行，完成或停止后再导入', 'error')
        e.target.value = ''
        return
      }
      useSettingsDataTransfer.setState({ mode: 'import' })
      try {
        const imported = await trackDataTransfer(() => importData(files, { importConfig, importTasks: options.importTasks }))
        if (imported) onReloadSettings()
      } finally {
        useSettingsDataTransfer.setState({ mode: null })
      }
    }
    e.target.value = ''
  }

  const handleClearAllData = async () => {
    await trackDataTransfer(() => clearData({ clearConfig: options.clearConfig, clearTasks: options.clearTasks }))
    onReloadSettings()
  }

  return (
    <div className="space-y-4">
      <div className="rounded-2xl bg-black/[0.04] p-4 border border-transparent dark:bg-white/[0.06] flex items-start gap-3">
        <svg className="w-5 h-5 text-blue-500 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m5.618-4.016A11.955 11.955 0 0112 2.944a11.955 11.955 0 01-8.618 3.04A12.02 12.02 0 003 9c0 5.591 3.824 10.29 9 11.622 5.176-1.332 9-6.03 9-11.622 0-1.042-.133-2.052-.382-3.016z" />
        </svg>
        <div className="text-[13px] leading-relaxed text-gray-500 dark:text-gray-400">
          {isTauri
            ? '所有的配置、任务和生成的图片均仅保存在本机的数据目录中（除非您使用的服务商存储了它们）。如果您需要更换安装位置或使用其他设备，请先导出备份。'
            : '所有的配置、任务和生成的图片均仅保存在您的浏览器本地（除非您使用的服务商存储了它们）。如果您需要清理浏览器站点数据、重置浏览器或使用其他设备，请先导出备份。'}
        </div>
      </div>

      {isTauri && <StorageInfoSection />}

      <div className="rounded-2xl border border-transparent bg-black/[0.04] p-4 dark:bg-white/[0.06] space-y-4">
        <div className="flex items-center gap-2 mb-1">
          <ExportIcon className="w-4 h-4 text-gray-700 dark:text-gray-300" />
          <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">导出数据</h4>
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400">{isTauri ? `受文件大小限制，过大的备份将自动分卷，${draft.saveLocationMode === 'default' ? '全部分卷保存到默认保存地址' : '导出时选择一个文件夹保存全部分卷'}` : '受浏览器文件大小限制，过大的备份将自动分卷导出，请允许浏览器下载多个文件'}</p>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <Checkbox
            checked={options.exportConfig}
            onChange={(checked) => onOptionsChange({ ...options, exportConfig: checked })}
            label="包含配置"
          />
          <Checkbox
            checked={options.exportTasks}
            onChange={(checked) => onOptionsChange({ ...options, exportTasks: checked })}
            label="包含任务和图片"
          />
        </div>
        <button
          onClick={handleExport}
          disabled={(!options.exportConfig && !options.exportTasks) || isExportingData}
          className="w-full rounded-xl bg-gray-100/80 px-4 py-2.5 text-sm font-medium text-gray-700 transition-all hover:bg-gray-200 hover:text-gray-900 disabled:opacity-50 disabled:hover:bg-gray-100/80 disabled:hover:text-gray-700 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1] dark:hover:text-white dark:disabled:hover:bg-white/[0.06] dark:disabled:hover:text-gray-300 flex items-center justify-center gap-2"
        >
          {isExportingData ? (
            <>
              <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              导出中...
            </>
          ) : (
            '导出所选数据'
          )}
        </button>
      </div>

      <div className="rounded-2xl border border-transparent bg-black/[0.04] p-4 dark:bg-white/[0.06] space-y-4">
        <div className="flex items-center gap-2 mb-1">
          <ImportIcon className="w-4 h-4 text-gray-700 dark:text-gray-300" />
          <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">导入数据</h4>
        </div>
        <p className="text-xs text-gray-500 dark:text-gray-400">支持一次导入多个普通备份；分卷备份请一次性选中同一批次的全部分卷</p>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          {!presetConfigOnly && <Checkbox
            checked={options.importConfig}
            onChange={(checked) => onOptionsChange({ ...options, importConfig: checked })}
            label="包含配置"
          />}
          <Checkbox
            checked={options.importTasks}
            onChange={(checked) => onOptionsChange({ ...options, importTasks: checked })}
            label="包含任务和图片"
          />
        </div>
        <button
          onClick={() => importInputRef.current?.click()}
          disabled={(!importConfig && !options.importTasks) || isImportingData}
          className="w-full rounded-xl bg-gray-100/80 px-4 py-2.5 text-sm font-medium text-gray-700 transition-all hover:bg-gray-200 hover:text-gray-900 disabled:opacity-50 disabled:hover:bg-gray-100/80 disabled:hover:text-gray-700 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1] dark:hover:text-white dark:disabled:hover:bg-white/[0.06] dark:disabled:hover:text-gray-300 flex items-center justify-center gap-2"
        >
          {isImportingData ? (
            <>
              <svg className="w-4 h-4 animate-spin" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
              </svg>
              导入中...
            </>
          ) : (
            '从 ZIP 导入所选数据'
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

      <div className="rounded-2xl bg-red-500/[0.06] p-4 dark:bg-red-500/[0.1] space-y-4">
        <div className="flex items-center gap-2 mb-1">
          <TrashIcon className="w-4 h-4 text-red-600 dark:text-red-400/90" />
          <h4 className="text-sm font-bold text-red-600 dark:text-red-400/90">清除数据</h4>
        </div>
        <div className="flex flex-wrap gap-x-6 gap-y-3">
          <Checkbox
            checked={options.clearConfig}
            onChange={(checked) => onOptionsChange({ ...options, clearConfig: checked })}
            label="包含配置"
            tone="danger"
          />
          <Checkbox
            checked={options.clearTasks}
            onChange={(checked) => onOptionsChange({ ...options, clearTasks: checked })}
            label="包含任务和图片"
            tone="danger"
          />
        </div>
        <button
          onClick={() =>
            setConfirmDialog({
              title: '清空所选数据',
              message: `确定要清空所选的数据吗？此操作不可恢复。`,
              action: () => handleClearAllData(),
            })
          }
          disabled={!options.clearConfig && !options.clearTasks}
          className="w-full rounded-xl bg-red-500/[0.12] px-4 py-2.5 text-sm font-medium text-red-600 transition-all hover:bg-red-500/[0.18] hover:text-red-700 disabled:opacity-50 disabled:hover:bg-red-500/[0.12] disabled:hover:text-red-600 dark:bg-red-500/[0.18] dark:text-red-400/90 dark:hover:bg-red-500/[0.25] dark:hover:text-red-400 dark:disabled:hover:bg-red-500/[0.18] dark:disabled:hover:text-red-400/90"
        >
          清空所选数据
        </button>
      </div>
    </div>
  )
}
