import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ApiProfile, AppSettings, CustomProviderDefinition, ZipDownloadRoute } from '../types'
import { DEFAULT_AGENT_MAX_TOOL_ROUNDS } from '../types'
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
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeAgentMaxToolRounds, normalizeSettings } from '../store/settingsSchema'
import { CloseIcon } from './icons'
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
  const [timeoutInput, setTimeoutInput] = useState(() => String(getActiveApiProfile(settings).timeout))
  const [agentMaxToolRoundsInput, setAgentMaxToolRoundsInput] = useState(String(settings.agentMaxToolRounds))
  const [showApiKey, setShowApiKey] = useState(false)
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
    setDraft(nextDraft)
    setTimeoutInput(String(getActiveApiProfile(nextDraft).timeout))
    setAgentMaxToolRoundsInput(String(nextDraft.agentMaxToolRounds))
  }, [apiProxyAvailable, apiProxyLocked, showSettings, settings, reusedTaskApiProfileId])

  useEffect(() => {
    setTimeoutInput(String(activeProfile.timeout))
  }, [activeProfile.id, activeProfile.timeout])

  // 设置打开期间首次保存（例如导出备份）时会询问并写入保存方式，同步到草稿，避免之后提交草稿时被改回
  useEffect(() => {
    setDraft((prev) => prev.saveLocationMode === settings.saveLocationMode ? prev : { ...prev, saveLocationMode: settings.saveLocationMode })
  }, [settings.saveLocationMode])

  useEffect(() => {
    if (showSettings && settingsTabRequest) setActiveTab(settingsTabRequest)
  }, [settingsTabRequest, showSettings])

  useLayoutEffect(() => {
    if (tabScrollRef.current) tabScrollRef.current.scrollTop = tabScrollTopsRef.current[activeTab] ?? 0
  }, [activeTab, showSettings])

  const commitSettings = (nextDraft: AppSettings) => {
    setSettings(prepareSettingsForCommit(nextDraft))
    draftSourceRef.current = useStore.getState().settings
    setDraft(draftSourceRef.current)
  }

  const setZipDownloadRouteEnabled = (route: ZipDownloadRoute, enabled: boolean) => {
    const nextRoutes = enabled
      ? Array.from(new Set([...draft.zipDownloadRoutes, route]))
      : draft.zipDownloadRoutes.filter((item) => item !== route)
    commitSettings({ ...draft, zipDownloadRoutes: nextRoutes })
  }

  const updateActiveProfile = (patch: Partial<ApiProfile>, commit = false) => {
    if (activeProfileLocked && (Object.keys(patch).length !== 1 || patch.apiKey === undefined)) return
    const nextDraft = {
      ...draft,
      profiles: draft.profiles.map((profile) => profile.id === activeProfile.id ? { ...profile, ...patch } : profile),
    }
    if (commit) commitSettings(nextDraft)
    else setDraft(nextDraft)
  }

  const handleClose = () => {
    if (dataTransferMode) {
      showDataTransferBusyToast()
      return
    }
    const nextTimeout = Number(timeoutInput)
    const normalizedTimeout =
      timeoutInput.trim() === '' || Number.isNaN(nextTimeout)
        ? DEFAULT_SETTINGS.timeout
        : nextTimeout
    const normalizedAgentMaxToolRounds = agentMaxToolRoundsInput.trim() === ''
      ? DEFAULT_AGENT_MAX_TOOL_ROUNDS
      : normalizeAgentMaxToolRounds(agentMaxToolRoundsInput, draft.agentMaxToolRounds)
    const nextDraft = {
      ...draft,
      agentMaxToolRounds: normalizedAgentMaxToolRounds,
      profiles: providerAdapter.features.openAICompatible && !activeProfileLocked
        ? draft.profiles.map((profile) =>
            profile.id === activeProfile.id ? { ...profile, timeout: normalizedTimeout } : profile,
          )
        : draft.profiles,
    }
    setAgentMaxToolRoundsInput(String(normalizedAgentMaxToolRounds))
    commitSettings(nextDraft)
    setShowSettings(false)
  }

  const commitAgentMaxToolRounds = () => {
    const value = agentMaxToolRoundsInput.trim() === ''
      ? DEFAULT_AGENT_MAX_TOOL_ROUNDS
      : normalizeAgentMaxToolRounds(agentMaxToolRoundsInput, draft.agentMaxToolRounds)
    setAgentMaxToolRoundsInput(String(value))
    if (value !== draft.agentMaxToolRounds) commitSettings({ ...draft, agentMaxToolRounds: value })
  }

  const showDataTransferBusyToast = () => {
    const now = Date.now()
    if (now - dataTransferToastAtRef.current < 1000) return
    dataTransferToastAtRef.current = now
    showToast(dataTransferMode === 'export' ? '正在导出' : '正在导入', 'info')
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
            <svg className="w-5 h-5 text-blue-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            </svg>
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

          <SettingsNavigation activeTab={activeTab} onChange={setActiveTab} />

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
                  agentMaxToolRoundsInput={agentMaxToolRoundsInput}
                  setAgentMaxToolRoundsInput={setAgentMaxToolRoundsInput}
                  commitSettings={commitSettings}
                  commitAgentMaxToolRounds={commitAgentMaxToolRounds}
                />
              )}

              {activeTab === 'api' && (
                <ApiSettingsTab
                  draft={draft}
                  activeProfile={activeProfile}
                  activeProfileLocked={activeProfileLocked}
                  adapter={providerAdapter}
                  proxy={proxy}
                  timeoutInput={timeoutInput}
                  setTimeoutInput={setTimeoutInput}
                  showApiKey={showApiKey}
                  setShowApiKey={setShowApiKey}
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

              {activeTab === 'data' && (
                <DataSettingsTab
                  draft={draft}
                  options={dataOptions}
                  onOptionsChange={setDataOptions}
                  onReloadSettings={() => {
                    const nextDraft = normalizeSettings(useStore.getState().settings)
                    setDraft(nextDraft)
                    setTimeoutInput(String(getActiveApiProfile(nextDraft).timeout))
                  }}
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
            setDraft(nextDraft)
            setSettings(nextDraft)
            setTimeoutInput(String(getActiveApiProfile(nextDraft).timeout))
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
