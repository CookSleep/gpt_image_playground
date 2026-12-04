import { useEffect, useState } from 'react'
import type { AppSettings } from '../../types'
import { markSaveLocationAsked } from '../../hooks/useSaveLocationPrompt'
import { requestBrowserNotificationPermission, type BrowserNotificationPermissionResult } from '../../lib/browserNotification'
import { DEFAULT_PRIVACY_MODE_SHORTCUT } from '../../lib/keyboardShortcut'
import { isTauri } from '../../lib/platform'
import { getDefaultSaveDir, openDefaultSaveDir } from '../../lib/saveFile'
import { openTauriLogDir } from '../../lib/tauriLog'
import { useStore } from '../../store'
import Select from '../Select'
import { Switch } from '../Switch'
import ProxySettingsSection from './ProxySettingsSection'
import { SETTING_ACTION_BUTTON_CLASS, SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'
import ShortcutRecorder from './ShortcutRecorder'
import { ZIP_DOWNLOAD_ROUTE_OPTIONS } from './ZipDownloadRouteModal'
import { changeSaveDirWithMigration } from './saveDirMigration'

interface GeneralSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
  onOpenZipDownloadRouteManager: () => void
}

export default function GeneralSettingsTab({
  draft,
  commitSettings,
  onOpenZipDownloadRouteManager,
}: GeneralSettingsTabProps) {
  const showToast = useStore((s) => s.showToast)
  const [defaultSaveDir, setDefaultSaveDir] = useState('')

  const enabledZipDownloadRouteCount = ZIP_DOWNLOAD_ROUTE_OPTIONS
    .filter((option) => draft.zipDownloadRoutes.includes(option.route))
    .length

  const zipDownloadRouteSummary = enabledZipDownloadRouteCount
    ? `已开启 ${enabledZipDownloadRouteCount} 项使用压缩包进行批量下载的途径`
    : '未开启任何使用压缩包进行批量下载的途径'

  const showNotificationPermissionMessage = (result: Exclude<BrowserNotificationPermissionResult, { ok: true }>) => {
    if (result.reason === 'unsupported') {
      showToast(isTauri ? '当前环境不支持系统通知' : '当前浏览器不支持系统通知', 'error')
    } else if (result.reason === 'insecure') {
      showToast('系统通知需要 HTTPS 或 localhost 安全上下文', 'error')
    } else if (result.reason === 'denied') {
      showToast(isTauri ? '通知权限已被拒绝，请在 Windows 设置的「通知」中允许本应用发送通知' : '通知权限已被浏览器拒绝，请在地址栏左侧的网站设置中手动开启', 'error')
    } else {
      showToast('没有开启系统通知', 'info')
    }
  }

  const toggleTaskCompletionNotification = async () => {
    if (draft.taskCompletionNotification) {
      commitSettings({ ...draft, taskCompletionNotification: false })
      return
    }

    const result = await requestBrowserNotificationPermission()
    if (result.ok) {
      commitSettings({ ...draft, taskCompletionNotification: true })
      showToast('任务通知已开启', 'success')
    } else {
      showNotificationPermissionMessage(result)
    }
  }

  useEffect(() => {
    if (!isTauri) return
    getDefaultSaveDir().then(setDefaultSaveDir).catch((err) => {
      console.error('读取默认保存地址失败：', err)
      setDefaultSaveDir(typeof err === 'string' ? err : '读取失败')
    })
  }, [])

  const handleChangeDefaultSaveDir = async () => {
    try {
      const dir = await changeSaveDirWithMigration()
      if (dir) setDefaultSaveDir(dir)
    } catch (err) {
      console.error('更改默认保存地址失败：', err)
      showToast(typeof err === 'string' ? err : '更改默认保存地址失败', 'error')
    }
  }

  const handleOpenDefaultSaveDir = async () => {
    try {
      await openDefaultSaveDir()
    } catch (err) {
      console.error('打开默认保存地址失败：', err)
      showToast(typeof err === 'string' ? err : '打开默认保存地址失败', 'error')
    }
  }

  const handleOpenLogDir = async () => {
    try {
      await openTauriLogDir()
    } catch (err) {
      console.error('打开日志目录失败：', err)
      showToast(typeof err === 'string' ? err : '打开日志目录失败', 'error')
    }
  }

  const submitKeyLabel = navigator.userAgent.includes('Mac') ? '⌘ + Enter' : 'Ctrl + Enter'

  return (
    <div className="space-y-8">
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">输入</h4>
        <SettingRow
          className="hidden sm:block"
          label="任务提交方式"
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.enterSubmit ? 'enter' : 'ctrl-enter'}
                onChange={(val) => commitSettings({ ...draft, enterSubmit: val === 'enter' })}
                options={[
                  { label: submitKeyLabel, value: 'ctrl-enter' },
                  { label: 'Enter', value: 'enter' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={`选择 ${submitKeyLabel} 时，Enter 换行；选择 Enter 时，Shift + Enter 换行。`}
        />
        <SettingRow
          className="sm:hidden"
          label="任务提交方式"
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.enterSubmit ? 'enter' : 'button'}
                onChange={(val) => commitSettings({ ...draft, enterSubmit: val === 'enter' })}
                options={[
                  { label: '发送按钮', value: 'button' },
                  { label: '回车/发送按钮', value: 'enter' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description="选择回车/发送按钮时，回车可提交；否则仅使用发送按钮提交。"
        />
        <SettingRow
          label="多提示词批量提交"
          control={(
            <Switch
              checked={draft.showBatchPrompt}
              onChange={(checked) => commitSettings({ ...draft, showBatchPrompt: checked })}
              label="多提示词批量提交"
            />
          )}
          description="开启后，首页参数栏会显示“批量”选项，可将空两行分隔的多条提示词一次提交，支持排队或并发执行。"
        />
        <SettingRow
          label="提交任务后清空输入框"
          control={(
            <Switch
              checked={draft.clearInputAfterSubmit}
              onChange={(checked) => commitSettings({ ...draft, clearInputAfterSubmit: checked })}
              label="提交任务后清空输入框"
            />
          )}
          description="开启后，提交成功创建任务时会清空提示词和参考图。"
        />
        <SettingRow
          label="重启后加载上次的输入框"
          control={(
            <Switch
              checked={draft.persistInputOnRestart}
              onChange={(checked) => commitSettings({ ...draft, persistInputOnRestart: checked })}
              label="重启后加载上次的输入框"
            />
          )}
          description="关闭后，不再持久化提示词和参考图，下次启动会使用空输入框。"
        />
        <SettingRow
          label="参考图编辑方式"
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={draft.referenceImageEditAction}
                onChange={(val) => commitSettings({ ...draft, referenceImageEditAction: val as AppSettings['referenceImageEditAction'] })}
                options={[
                  { label: '每次询问', value: 'ask' },
                  { label: '画板', value: 'sketch' },
                  { label: '遮罩', value: 'mask' },
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description="控制在参考图预览中点击“编辑图片”时，是每次询问，还是直接用画板标注或添加遮罩。"
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">任务与下载</h4>
        <SettingRow
          label="复用配置时临时复用该任务的 API 配置"
          control={(
            <Switch
              checked={draft.reuseTaskApiProfileTemporarily}
              onChange={(checked) => commitSettings({ ...draft, reuseTaskApiProfileTemporarily: checked })}
              label="复用配置时临时复用该任务的 API 配置"
            />
          )}
          description="开启后，复用历史任务时会临时使用该任务的 API 配置，找不到该配置时提交会提示；关闭后，会继续使用当前的 API 配置。"
        />
        <SettingRow
          label="收藏夹页的新任务加入当前收藏夹"
          control={(
            <Switch
              checked={draft.saveTasksToActiveFavoriteCollection}
              onChange={(checked) => commitSettings({ ...draft, saveTasksToActiveFavoriteCollection: checked })}
              label="收藏夹页的新任务加入当前收藏夹"
            />
          )}
          description="开启后，在收藏夹页提交或重试出的新任务会自动加入当前收藏夹，重试出的任务同时沿用原任务的收藏夹；在收藏夹总览或“全部收藏”中提交的任务加入默认收藏夹。"
        />
        <SettingRow
          label="成功任务仍然展示重试按钮"
          control={(
            <Switch
              checked={draft.alwaysShowRetryButton}
              onChange={(checked) => commitSettings({ ...draft, alwaysShowRetryButton: checked })}
              label="成功任务仍然展示重试按钮"
            />
          )}
          description="开启后，即使任务成功生成，也会在任务卡片上显示重试按钮。"
        />
        <SettingRow
          label="重试方式"
          control={(
            <div className="w-32 shrink-0">
              <Select
                value={draft.retryMode}
                onChange={(val) => commitSettings({ ...draft, retryMode: val as AppSettings['retryMode'] })}
                options={[
                  { label: '新建任务', value: 'new' },
                  { label: '覆盖失败任务', value: 'overwriteFailed' },
                  ...(draft.alwaysShowRetryButton ? [{ label: '覆盖任何任务', value: 'overwriteAll' }] : []),
                ]}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description="覆盖时保留原任务的创建时间和收藏，清空旧的结果和耗时后重新生成；重试 Agent 对话中的图片卡片时，始终新建任务。"
        />
        <SettingRow
          label="附加图像生成提示词"
          control={(
            <Switch
              checked={draft.imagePromptHints}
              onChange={(checked) => commitSettings({ ...draft, imagePromptHints: checked })}
              label="附加图像生成提示词"
            />
          )}
          description="为 Gemini 原生图像请求添加“生成图像：”前缀，并在启用 Google Search 或 Image Search 时附加搜索提示词。关闭后仍保留搜索工具。"
        />
        <SettingRow
          label="允许模型改写优化提示词"
          control={(
            <Switch
              checked={draft.allowPromptRewrite}
              onChange={(checked) => commitSettings({ ...draft, allowPromptRewrite: checked })}
              label="允许模型改写优化提示词"
            />
          )}
          description="开启后，Codex CLI 兼容模式下的 Image API 请求和所有 Responses API 请求都不再附加防改写提示词，允许模型按服务商策略优化提示词。"
        />
        <SettingRow
          label="使用压缩包进行的批量下载途径"
          control={(
            <button type="button" onClick={onOpenZipDownloadRouteManager} className={SETTING_ACTION_BUTTON_CLASS}>
              管理
            </button>
          )}
          description={zipDownloadRouteSummary}
        />
        {isTauri && (
          <>
            <SettingRow
              label="文件保存位置"
              control={(
                <div className="w-28 shrink-0">
                  <Select
                    value={draft.saveLocationMode}
                    onChange={(val) => {
                      markSaveLocationAsked()
                      commitSettings({ ...draft, saveLocationMode: val as AppSettings['saveLocationMode'] })
                    }}
                    options={[
                      { label: '每次询问', value: 'ask' },
                      { label: '默认地址', value: 'default' },
                    ]}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description="下载图片、压缩包和导出备份时，每次选择保存位置，或直接保存到默认保存地址；直接保存时遇到同名文件会自动加序号，不会覆盖。"
            />
            <SettingRow
              label="默认保存地址"
              control={(
                <div className="flex shrink-0 gap-2">
                  <button type="button" onClick={handleChangeDefaultSaveDir} className={SETTING_ACTION_BUTTON_CLASS}>
                    更改
                  </button>
                  <button type="button" onClick={handleOpenDefaultSaveDir} className={SETTING_ACTION_BUTTON_CLASS}>
                    打开
                  </button>
                </div>
              )}
              description={<span className="break-all">{defaultSaveDir || '读取中…'}</span>}
            />
          </>
        )}
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">通知</h4>
        <SettingRow
          label="任务完成或失败时发送系统通知"
          control={(
            <Switch
              checked={draft.taskCompletionNotification}
              onChange={() => { void toggleTaskCompletionNotification() }}
              label="任务完成或失败时发送系统通知"
            />
          )}
          description={isTauri
            ? '开启后，画廊模式图像生成和 Agent 模式回复结束时（无论成功或失败）都会发送系统通知。如果没有收到通知，请检查 Windows 设置中本应用的通知开关。'
            : '开启后，画廊模式图像生成和 Agent 模式回复结束时（无论成功或失败）都会发送浏览器系统通知。浏览器可能会请求通知权限或默认拒绝，请查看相关提示。'}
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">隐私</h4>
        <SettingRow
          label="隐私模式快捷键"
          control={(
            <ShortcutRecorder
              value={draft.privacyModeShortcut}
              defaultValue={DEFAULT_PRIVACY_MODE_SHORTCUT}
              onChange={(value) => commitSettings({ ...draft, privacyModeShortcut: value })}
            />
          )}
          description="按下后关闭所有弹窗，隐藏历史记录、收藏夹和输入框内容，之前任务的通知不再提示；再按一次恢复。点击按钮后按下新组合即可修改。"
        />
      </section>
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">Agent 对话</h4>
        <SettingRow
          label="发送消息后自动滚动到底部"
          control={(
            <Switch
              checked={draft.agentScrollToBottomAfterSubmit}
              onChange={(checked) => commitSettings({ ...draft, agentScrollToBottomAfterSubmit: checked })}
              label="发送消息后自动滚动到底部"
            />
          )}
          description="开启后，在 Agent 模式发送消息成功后会自动滚动到对话底部。"
        />
        <SettingRow
          label="公式输出提示"
          control={(
            <Switch
              checked={draft.agentMathFormattingPrompt}
              onChange={(checked) => commitSettings({ ...draft, agentMathFormattingPrompt: checked })}
              label="公式输出提示"
            />
          )}
          description={(
            <>
              开启后，Agent 会被要求使用 <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-[0.9em] text-gray-700 dark:bg-white/10 dark:text-gray-200">$...$</code> 和 <code className="rounded bg-gray-100 px-1 py-0.5 font-mono text-[0.9em] text-gray-700 dark:bg-white/10 dark:text-gray-200">$$...$$</code> 输出数学公式，确保渲染效果正常。
            </>
          )}
        />
      </section>
      {isTauri && <ProxySettingsSection />}
      <section className="space-y-4">
        <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">更新</h4>
        <SettingRow
          label="自动检查更新"
          control={(
            <Switch
              checked={draft.autoCheckUpdate}
              onChange={(checked) => commitSettings({ ...draft, autoCheckUpdate: checked })}
              label="自动检查更新"
            />
          )}
          description="开启后，启动时会从 GitHub 获取版本信息，有新版本时在左上角显示 NEW 提示。关闭后可在“关于”中手动检查更新。"
        />
      </section>
      {isTauri && (
        <section className="space-y-4">
          <h4 className="text-sm font-bold text-gray-800 dark:text-gray-100">诊断</h4>
          <SettingRow
            label="写入日志文件"
            control={(
              <Switch
                checked={draft.writeLogFile}
                onChange={(checked) => commitSettings({ ...draft, writeLogFile: checked })}
                label="写入日志文件"
              />
            )}
            description="记录警告和错误，便于排查问题。"
          />
          <SettingRow
            label="日志目录"
            control={(
              <button type="button" onClick={handleOpenLogDir} className={SETTING_ACTION_BUTTON_CLASS}>
                打开
              </button>
            )}
            description="日志保存在数据目录的 logs 文件夹中，反馈问题时可以附上。"
          />
        </section>
      )}
    </div>
  )
}
