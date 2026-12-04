import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ApiProfile, AppSettings, CustomProviderDefinition, ZipDownloadRoute } from '../types'
import { useCloseOnEscape } from '../hooks/useCloseOnEscape'
import { usePreventBackgroundScroll } from '../hooks/usePreventBackgroundScroll'
import { useSettingsDataTransfer } from '../lib/dataProgress'
import { isApiProxyAvailable, isApiProxyLocked, readClientDevProxyConfig } from '../lib/devProxy'
import { isTauri } from '../lib/platform'
import { isPresetProfileLocked } from '../lib/presetConfig'
import { isProfileApiProxyEligible, prepareSettingsForCommit } from '../lib/settingsActions'
import { splitModelList } from '../providers/profileConfig'
import { builtinAdapters, findProviderAdapter } from '../providers/registry'
import { useStore, type SettingsTab } from '../store'
import { getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { CloseIcon, SettingsIcon } from './icons'
import AboutSettingsTab from './settings/AboutSettingsTab'
import AgentSettingsTab from './settings/AgentSettingsTab'
import ApiSettingsTab from './settings/ApiSettingsTab'
import AppearanceSettingsTab from './settings/AppearanceSettingsTab'
import CustomProviderModal from './settings/CustomProviderModal'
import DataSettingsTab, { DEFAULT_DATA_OPTIONS } from './settings/DataSettingsTab'
import FontLicensesModal from './settings/FontLicensesModal'
import GeneralSettingsTab from './settings/GeneralSettingsTab'
import ModelListModal from './settings/ModelListModal'
import ProfileImportUrlModal from './settings/ProfileImportUrlModal'
import SettingsNavigation from './settings/SettingsNavigation'
import SkillSettingsSection from './settings/SkillSettingsSection'
import SyncSettingsTab from './settings/SyncSettingsTab'
import ZipDownloadRouteModal from './settings/ZipDownloadRouteModal'

export default function SettingsModal() {
  const showSettings = useStore((s) => s.showSettings)
  const settingsTabRequest = useStore((s) => s.settingsTabRequest)
  const setShowSettings = useStore((s) => s.setShowSettings)
  const settings = useStore((s) => s.settings)
  const setSettings = useStore((s) => s.setSettings)
  const reusedTaskApiProfileId = useStore((s) => s.reusedTaskApiProfileId)
  const showToast = useStore((s) => s.showToast)
  const dataTransferToastAtRef = useRef(0)
  const settingsScrollBoundaryRef = useRef<HTMLDivElement>(null)
  const tabScrollRef = useRef<HTMLDivElement>(null)
  // 各选项卡共用一个滚动容器，按选项卡记录滚动位置，切换时各自恢复
  const tabScrollTopsRef = useRef<Partial<Record<SettingsTab, number>>>({})

  const [draft, setDraft] = useState(() => normalizeSettings(settings))
  const draftRef = useRef(draft)
  draftRef.current = draft
  const [showZipDownloadRouteManager, setShowZipDownloadRouteManager] = useState(false)
  const [modelListProfile, setModelListProfile] = useState<(ApiProfile & { modelList?: CustomProviderDefinition['modelList'] }) | null>(null)
  const [showFontLicenses, setShowFontLicenses] = useState(false)
  const [providerEditor, setProviderEditor] = useState<{ provider: CustomProviderDefinition | null } | null>(null)
  const [activeTab, setActiveTab] = useState<SettingsTab>('api')
  const [dataOptions, setDataOptions] = useState(DEFAULT_DATA_OPTIONS)
  const dataTransferMode = useSettingsDataTransfer((s) => s.mode)
  const [copyImportUrlProfile, setCopyImportUrlProfile] = useState<ApiProfile | null>(null)

  const apiProxyConfig = readClientDevProxyConfig()
  const apiProxyAvailable = isApiProxyAvailable(apiProxyConfig)
  const apiProxyLocked = isApiProxyLocked(apiProxyConfig)
  const activeProfile = draft.profiles.find((profile) => profile.id === draft.activeProfileId) ?? draft.profiles[0] ?? getActiveApiProfile(draft)
  const activeProfileLocked = isPresetProfileLocked(activeProfile.id)
  const adapter = findProviderAdapter(draft, activeProfile.provider)
  const providerAdapter = adapter ?? builtinAdapters.get('openai')!
  const proxy = {
    available: Boolean(adapter?.features.apiProxy) && apiProxyAvailable,
    locked: apiProxyLocked,
    checked: Boolean(adapter?.features.apiProxy) && (apiProxyLocked || activeProfile.apiProxy),
  }
  // 拉取期间若切换连接，关闭旧目录；单独编辑模型列表仍可在保存时追加。
  if (modelListProfile && (
    modelListProfile.id !== activeProfile.id ||
    modelListProfile.provider !== activeProfile.provider ||
    modelListProfile.baseUrl !== activeProfile.baseUrl ||
    modelListProfile.apiKey !== activeProfile.apiKey ||
    modelListProfile.apiMode !== activeProfile.apiMode ||
    JSON.stringify(modelListProfile.modelList) !== JSON.stringify(providerAdapter.customProvider?.modelList) ||
    modelListProfile.apiProxy !== (proxy.available && proxy.checked)
  )) {
    setModelListProfile(null)
  }

  // 草稿所对应的已保存设置。设置页打开期间设置被别处修改（例如 AI 工具通过命令行）时按新设置重建草稿，
  // 避免之后提交草稿时把别处的修改改回去
  const draftSourceRef = useRef<AppSettings | null>(null)

  useEffect(() => {
    if (!showSettings) {
      setModelListProfile(null)
      draftSourceRef.current = null
      tabScrollTopsRef.current = {}
      return
    }
    if (draftSourceRef.current === settings) return

    draftSourceRef.current = settings
    const normalizedSettings = normalizeSettings(settings)
    const displaySettings = normalizedSettings.reuseTaskApiProfileTemporarily && reusedTaskApiProfileId && normalizedSettings.profiles.some((profile) => profile.id === reusedTaskApiProfileId)
      ? normalizeSettings({ ...normalizedSettings, activeProfileId: reusedTaskApiProfileId })
      : normalizedSettings
    const nextDraft = normalizeSettings({
      ...displaySettings,
      profiles: displaySettings.profiles.map((profile) => ({
        ...profile,
        // 客户端不使用代理，但保留已保存的设置，导回网页版时仍然有效
        apiProxy: isProfileApiProxyEligible(displaySettings, profile) && apiProxyAvailable
          ? (apiProxyLocked || profile.apiProxy)
          : isTauri && profile.apiProxy,
      })),
    })
    draftRef.current = nextDraft
    setDraft(nextDraft)
  }, [apiProxyAvailable, apiProxyLocked, showSettings, settings, reusedTaskApiProfileId])

  // 设置打开期间首次保存（例如导出备份）时会询问并写入保存方式，同步到草稿，避免之后提交草稿时被改回
  useEffect(() => {
    setDraft((prev) => {
      if (prev.saveLocationMode === settings.saveLocationMode) return prev
      const next = { ...prev, saveLocationMode: settings.saveLocationMode }
      draftRef.current = next
      return next
    })
  }, [settings.saveLocationMode])

  useEffect(() => {
    if (showSettings && settingsTabRequest) setActiveTab(settingsTabRequest)
  }, [settingsTabRequest, showSettings])

  useLayoutEffect(() => {
    if (tabScrollRef.current) tabScrollRef.current.scrollTop = tabScrollTopsRef.current[activeTab] ?? 0
  }, [activeTab, showSettings])

  const commitSettings = (nextDraft: AppSettings) => {
    setSettings(prepareSettingsForCommit(nextDraft))
    const committed = useStore.getState().settings
    draftSourceRef.current = committed
    draftRef.current = committed
    setDraft(committed)
  }

  const setZipDownloadRouteEnabled = (route: ZipDownloadRoute, enabled: boolean) => {
    const nextRoutes = enabled
      ? Array.from(new Set([...draft.zipDownloadRoutes, route]))
      : draft.zipDownloadRoutes.filter((item) => item !== route)
    commitSettings({ ...draft, zipDownloadRoutes: nextRoutes })
  }

  const updateActiveProfile = (patch: Partial<ApiProfile>, commit = false, profileId = activeProfile.id) => {
    if (isPresetProfileLocked(profileId) && (Object.keys(patch).length !== 1 || patch.apiKey === undefined)) return
    const current = draftRef.current
    const nextDraft = {
      ...current,
      profiles: current.profiles.map((profile) => profile.id === profileId ? { ...profile, ...patch } : profile),
    }
    if (commit) commitSettings(nextDraft)
    else {
      draftRef.current = nextDraft
      setDraft(nextDraft)
    }
  }

  const commitPendingDraft = () => {
    const source = draftSourceRef.current ?? useStore.getState().settings
    if (JSON.stringify(prepareSettingsForCommit(draftRef.current)) === JSON.stringify(prepareSettingsForCommit(source))) return
    commitSettings(draftRef.current)
  }

  const reloadDraftFromStore = () => {
    const nextDraft = normalizeSettings(useStore.getState().settings)
    draftSourceRef.current = useStore.getState().settings
    draftRef.current = nextDraft
    setDraft(nextDraft)
  }

  const handleTabChange = (nextTab: SettingsTab) => {
    if (nextTab === activeTab) return
    // Safari 点击按钮不会触发输入框失焦，切换选项卡前先提交待保存草稿
    if (activeTab === 'api' || activeTab === 'agent' || nextTab === 'sync' || nextTab === 'data') {
      commitPendingDraft()
    }
    setActiveTab(nextTab)
  }

  const handleClose = () => {
    if (dataTransferMode) {
      showDataTransferBusyToast()
      return
    }
    commitPendingDraft()
    setShowSettings(false)
  }

  const showDataTransferBusyToast = () => {
    const now = Date.now()
    if (now - dataTransferToastAtRef.current < 1000) return
    dataTransferToastAtRef.current = now
    showToast(
      dataTransferMode === 'export'
        ? '正在导出'
        : dataTransferMode === 'sync'
          ? '正在同步'
          : dataTransferMode === 'clear'
            ? '正在清除数据'
            : '正在导入',
      'info',
    )
  }

  useEffect(() => {
    dataTransferToastAtRef.current = 0
    if (!dataTransferMode) return
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    const preventKeyDown = (e: KeyboardEvent) => {
      if (useStore.getState().confirmDialog) return
      e.preventDefault()
      e.stopImmediatePropagation()
      showDataTransferBusyToast()
    }
    window.addEventListener('keydown', preventKeyDown, true)
    return () => window.removeEventListener('keydown', preventKeyDown, true)
  }, [dataTransferMode, showToast])

  const blockDataTransferInteraction = (e: React.SyntheticEvent) => {
    if (!dataTransferMode) return
    e.preventDefault()
    e.stopPropagation()
    showDataTransferBusyToast()
  }

  const blockDataTransferClick = (e: React.SyntheticEvent) => {
    if (!dataTransferMode) return
    e.preventDefault()
    e.stopPropagation()
  }

  useCloseOnEscape(showSettings && !dataTransferMode, handleClose)
  usePreventBackgroundScroll(showSettings, settingsScrollBoundaryRef)

  if (!showSettings) return null

  return (
    <div
      data-no-drag-select
      className="fixed inset-0 z-[70] flex items-center justify-center p-4"
      onPointerDownCapture={blockDataTransferInteraction}
      onClickCapture={(e) => {
        blockDataTransferClick(e)
        if (e.defaultPrevented || !(e.target instanceof Element)) return
        if (e.target.closest('input, textarea, select, button, a, [contenteditable="true"], [role="button"]')) return
        if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) {
          document.activeElement.blur()
        }
      }}
      onContextMenuCapture={blockDataTransferInteraction}
    >
      <div
        className="absolute inset-0 bg-black/30 backdrop-blur-sm animate-overlay-in"
        onClick={handleClose}
      />
      <div
        ref={settingsScrollBoundaryRef}
        className="relative z-10 w-full max-w-3xl rounded-3xl border border-white/50 bg-white/95 shadow-2xl ring-1 ring-black/5 animate-modal-in dark:border-white/[0.08] dark:bg-gray-900/95 dark:ring-white/10 flex h-[85vh] sm:h-[600px] flex-col overflow-hidden"
      >
        <div className="flex items-center justify-between shrink-0 p-5 border-b border-gray-100 dark:border-white/[0.08]">
          <h3 className="text-lg font-bold text-gray-800 dark:text-gray-100 flex items-center gap-2">
            <SettingsIcon className="w-5 h-5 text-blue-500" />
            设置
          </h3>
          <div className="flex items-center gap-3">
            <span className="text-sm text-gray-400 dark:text-gray-500 font-mono select-none">v{__APP_VERSION__}</span>
            <button
              onClick={handleClose}
              className="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.06] dark:hover:text-gray-200"
              aria-label="关闭"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex flex-1 min-h-0 flex-col sm:flex-row">

          <SettingsNavigation activeTab={activeTab} onChange={handleTabChange} />

          <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-transparent relative overflow-hidden">
            <div
              ref={tabScrollRef}
              onScroll={(e) => { tabScrollTopsRef.current[activeTab] = e.currentTarget.scrollTop }}
              className="flex-1 overflow-y-auto overscroll-contain custom-scrollbar p-5 [scrollbar-gutter:stable_both-edges] sm:p-6"
            >
              {activeTab === 'general' && (
                <GeneralSettingsTab
                  draft={draft}
                  commitSettings={commitSettings}
                  onOpenZipDownloadRouteManager={() => setShowZipDownloadRouteManager(true)}
                />
              )}

              {activeTab === 'appearance' && <AppearanceSettingsTab draft={draft} commitSettings={commitSettings} />}

              {activeTab === 'agent' && (
                <AgentSettingsTab
                  draft={draft}
                  commitSettings={commitSettings}
                />
              )}

              {activeTab === 'api' && (
                <ApiSettingsTab
                  draft={draft}
                  activeProfile={activeProfile}
                  activeProfileLocked={activeProfileLocked}
                  adapter={providerAdapter}
                  proxy={proxy}
                  updateActiveProfile={updateActiveProfile}
                  commitSettings={commitSettings}
                  onEditProvider={(provider) => setProviderEditor({ provider })}
                  onOpenModelList={() => setModelListProfile({
                    ...activeProfile,
                    apiProxy: proxy.available && proxy.checked,
                    modelList: providerAdapter.customProvider?.modelList,
                  })}
                  onCopyImportUrl={setCopyImportUrlProfile}
                />
              )}

              {activeTab === 'sync' && (
                <SyncSettingsTab
                  onBeforeSync={commitPendingDraft}
                  onReloadSettings={reloadDraftFromStore}
                />
              )}

              {activeTab === 'data' && (
                <DataSettingsTab
                  draft={draft}
                  options={dataOptions}
                  onOptionsChange={setDataOptions}
                  onReloadSettings={reloadDraftFromStore}
                />
              )}

              {activeTab === 'skill' && isTauri && <SkillSettingsSection />}

              {activeTab === 'about' && <AboutSettingsTab onOpenFontLicenses={() => setShowFontLicenses(true)} />}
            </div>
          </div>
        </div>
      </div>

      {modelListProfile && (
        <ModelListModal
          profile={modelListProfile}
          mapping={modelListProfile.modelList}
          onClose={() => setModelListProfile(null)}
          onSave={(models) => {
            updateActiveProfile({ model: splitModelList([activeProfile.model, ...models].join(',')).join(', ') }, true)
            setModelListProfile(null)
          }}
        />
      )}

      {showZipDownloadRouteManager && (
        <ZipDownloadRouteModal
          routes={draft.zipDownloadRoutes}
          onSetEnabled={setZipDownloadRouteEnabled}
          onClose={() => setShowZipDownloadRouteManager(false)}
        />
      )}

      {showFontLicenses && (
        <FontLicensesModal
          onClose={() => setShowFontLicenses(false)}
        />
      )}

      {providerEditor && (
        <CustomProviderModal
          draft={draft}
          activeProfile={activeProfile}
          provider={providerEditor.provider}
          commitSettings={commitSettings}
          onImportSettings={(nextDraft) => {
            draftRef.current = nextDraft
            setDraft(nextDraft)
            setSettings(nextDraft)
          }}
          onClose={() => setProviderEditor(null)}
        />
      )}

      {copyImportUrlProfile && (
        <ProfileImportUrlModal
          profile={copyImportUrlProfile}
          customProvider={draft.customProviders.find((item) => item.id === copyImportUrlProfile.provider)}
          onClose={() => setCopyImportUrlProfile(null)}
        />
      )}
    </div>
  )
}
