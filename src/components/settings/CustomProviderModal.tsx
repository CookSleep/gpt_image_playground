import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import type { ApiProfile, AppSettings, CustomProviderDefinition } from '../../types'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { isTauri } from '../../lib/platform'
import { getPresetProfileIds, isPresetConfigOnlyEnabled, isPresetProviderLocked } from '../../lib/presetConfig'
import { buildCustomProvider } from '../../lib/settingsActions'
import { CUSTOM_PROVIDER_LLM_PROMPT, DEFAULT_CUSTOM_PROVIDER_JSON, serializeCustomProviderManifest } from '../../lib/settingsCustomProvider'
import { findEquivalentApiProfile, importCustomProviderSettingsFromJson, mergeImportedSettings } from '../../providers/presetMerge'
import { isPristineNewOpenAIProfile, switchApiProfileProvider } from '../../providers/profileConfig'
import { useStore } from '../../store'
import { normalizeSettings } from '../../store/settingsSchema'
import ViewportTooltip from '../ViewportTooltip'
import { CloseIcon, LinkIcon } from '../icons'

interface CustomProviderModalProps {
  draft: AppSettings
  activeProfile: ApiProfile
  provider: CustomProviderDefinition | null
  commitSettings: (next: AppSettings) => void
  onImportSettings: (next: AppSettings) => void
  onClose: () => void
}

function getImportedProfileFromMergedSettings(
  nextSettings: AppSettings,
  previousProfileIds: Set<string>,
  importedSettings: { customProviders: CustomProviderDefinition[], profiles: ApiProfile[] },
) {
  const existingProfile = importedSettings.profiles
    .map((profile) => findEquivalentApiProfile(nextSettings, profile, importedSettings.customProviders))
    .find((profile): profile is ApiProfile => profile != null && previousProfileIds.has(profile.id))
  if (existingProfile) return existingProfile

  return nextSettings.profiles.find((profile) => !previousProfileIds.has(profile.id)) ?? nextSettings.profiles[0]
}

export default function CustomProviderModal({
  draft, activeProfile, provider, commitSettings, onImportSettings, onClose,
}: CustomProviderModalProps) {
  const restorePresetProvider = useStore((s) => s.restorePresetProvider)
  const showToast = useStore((s) => s.showToast)
  const [json, setJson] = useState(() => provider ? serializeCustomProviderManifest(provider) : DEFAULT_CUSTOM_PROVIDER_JSON)
  const [error, setError] = useState<string | null>(null)
  const [isImportingJson, setIsImportingJson] = useState(false)
  const editingCustomProviderId = provider?.id ?? null
  const llmPromptTooltipTimerRef = useRef<number | null>(null)
  const [llmPromptTooltipVisible, setLlmPromptTooltipVisible] = useState(false)

  const clearLlmPromptTooltipTimer = () => {
    if (llmPromptTooltipTimerRef.current == null) return
    window.clearTimeout(llmPromptTooltipTimerRef.current)
    llmPromptTooltipTimerRef.current = null
  }

  useEffect(() => () => clearLlmPromptTooltipTimer(), [])

  const saveCustomProvider = () => {
    if (isPresetConfigOnlyEnabled() || (editingCustomProviderId && isPresetProviderLocked(editingCustomProviderId))) return
    try {
      const customProvider = buildCustomProvider(JSON.parse(json), draft.customProviders, editingCustomProviderId)
      if (editingCustomProviderId) {
        const nextDraft = normalizeSettings({
          ...draft,
          customProviders: draft.customProviders.map((provider) =>
            provider.id === editingCustomProviderId ? customProvider : provider,
          ),
        })
        commitSettings(nextDraft)
        onClose()
        showToast('服务商配置已更新', 'success')
        return
      }

      const nextProfile = switchApiProfileProvider(activeProfile, customProvider.id, customProvider)
      const nextDraft = normalizeSettings({
        ...draft,
        customProviders: [...draft.customProviders, customProvider],
        profiles: draft.profiles.map((profile) => profile.id === activeProfile.id ? nextProfile : profile),
      })
      restorePresetProvider(customProvider.id)
      commitSettings(nextDraft)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const copyCustomProviderLlmPrompt = async () => {
    try {
      await copyTextToClipboard(CUSTOM_PROVIDER_LLM_PROMPT)
      showToast('LLM 生成提示词已复制', 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage('复制 LLM 生成提示词失败', err), 'error')
    }
  }

  const handleCustomProviderJsonPaste = async () => {
    setIsImportingJson(true)
    try {
      // 客户端中 navigator.clipboard.readText 会弹出 WebView2 的剪贴板权限框，改由插件读取；剪贴板为空或不是文本时插件抛英文错误，按空处理
      const text = isTauri ? await readText().catch(() => '') : await navigator.clipboard.readText()
      if (!text.trim()) {
        throw new Error('剪贴板为空')
      }
      const imported = importCustomProviderSettingsFromJson(text, draft.customProviders)
      if (imported.profiles.length > 0) {
        const previousProfileIds = new Set(draft.profiles.map((profile) => profile.id))
        const mergedDraft = mergeImportedSettings(draft, imported)
        const importedProfile = getImportedProfileFromMergedSettings(mergedDraft, previousProfileIds, imported)
        const importedProfileAlreadyExisted = previousProfileIds.has(importedProfile.id)
        const shouldReplaceActiveProfile = !editingCustomProviderId && !importedProfileAlreadyExisted && !getPresetProfileIds().has(activeProfile.id) && isPristineNewOpenAIProfile(activeProfile)
        const switchedToExistingProfile = !shouldReplaceActiveProfile && importedProfileAlreadyExisted
        const nextDraft = shouldReplaceActiveProfile
          ? normalizeSettings({
              ...mergedDraft,
              profiles: mergedDraft.profiles.filter((profile) => profile.id !== activeProfile.id),
              activeProfileId: importedProfile.id,
            })
          : normalizeSettings({
              ...mergedDraft,
              activeProfileId: importedProfile.id,
            })
        for (const provider of imported.customProviders) restorePresetProvider(provider.id)
        onImportSettings(nextDraft)
        onClose()
        showToast(shouldReplaceActiveProfile ? '已覆盖当前空配置' : switchedToExistingProfile ? '已存在相同配置，已切换到已有配置' : 'JSON 配置已导入并切换', 'success')
        return
      }

      const provider = imported.customProviders[0]
      setJson(serializeCustomProviderManifest(provider))
      setError(null)
      showToast('JSON 配置已导入', 'success')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setError(null)
      if (err instanceof Error && err.name === 'NotAllowedError') {
        showToast('无法读取剪贴板，请允许浏览器访问剪贴板，或直接粘贴到输入框中', 'error')
      } else {
        showToast(msg, 'error')
      }
    } finally {
      setIsImportingJson(false)
    }
  }

  const layer = useDialogLayer(onClose)
  return createPortal(
    <div className="fixed inset-0 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/30 backdrop-blur-sm animate-overlay-in" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md rounded-3xl border border-white/50 bg-white/95 p-5 shadow-2xl ring-1 ring-black/5 animate-modal-in dark:border-white/[0.08] dark:bg-gray-900/95 dark:ring-white/10 flex flex-col h-[85vh] sm:h-[680px] max-h-[90vh] overflow-hidden">
        <div className="mb-5 flex items-center justify-between gap-4 shrink-0">
          <h3 className="text-base font-bold text-gray-800 dark:text-gray-100">
            {provider ? '编辑自定义服务商' : '创建自定义服务商'}
          </h3>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-full p-1 text-gray-400 transition hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-white/[0.06] dark:hover:text-gray-200"
              aria-label="关闭"
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 flex flex-col min-h-0 px-1 -mx-1 pb-2">
          <div className="mb-6 shrink-0 rounded-2xl bg-black/[0.04] p-4 border border-transparent dark:bg-white/[0.06]">
            <div className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-gray-800 dark:text-gray-200">
              <svg className="h-4 w-4 text-blue-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              AI 一键生成与导入
            </div>
            <div data-selectable-text className="mb-4 text-xs leading-relaxed text-gray-500 dark:text-gray-400">
              复制提示词发给 LLM，可根据 API 文档自动生成完整的配置（包含服务商、模型、URL 等）。复制 LLM 输出的 JSON 后，点击“从剪贴板粘贴并导入”即可一键生效。
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="relative inline-flex">
                <button
                  type="button"
                  onClick={copyCustomProviderLlmPrompt}
                  aria-label="复制用于生成完整导入 JSON 的 LLM 提示词"
                  onMouseEnter={() => setLlmPromptTooltipVisible(true)}
                  onMouseLeave={() => setLlmPromptTooltipVisible(false)}
                  onFocus={() => setLlmPromptTooltipVisible(true)}
                  onBlur={() => setLlmPromptTooltipVisible(false)}
                  onTouchStart={() => {
                    clearLlmPromptTooltipTimer()
                    llmPromptTooltipTimerRef.current = window.setTimeout(() => {
                      setLlmPromptTooltipVisible(true)
                      llmPromptTooltipTimerRef.current = null
                    }, 450)
                  }}
                  onTouchEnd={clearLlmPromptTooltipTimer}
                  onTouchCancel={clearLlmPromptTooltipTimer}
                  className="flex items-center gap-1.5 rounded-xl bg-black/[0.04] px-3 py-2 text-xs font-medium text-gray-700 border border-transparent transition hover:bg-black/[0.07] hover:text-gray-900 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1] dark:hover:text-white"
                >
                  <LinkIcon className="h-3.5 w-3.5" />
                  复制生成提示词
                </button>
                <ViewportTooltip visible={llmPromptTooltipVisible} className="w-56 whitespace-normal text-center">
                  生成完整的服务商和配置信息，包含模型和接口地址，导入后只需填入 API Key。
                </ViewportTooltip>
              </span>
              <button
                type="button"
                onClick={handleCustomProviderJsonPaste}
                disabled={isImportingJson}
                className="flex items-center gap-1.5 rounded-xl bg-black/[0.04] px-3 py-2 text-xs font-medium text-gray-700 border border-transparent transition hover:bg-black/[0.07] hover:text-gray-900 disabled:opacity-50 disabled:cursor-not-allowed dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1] dark:hover:text-white"
              >
                {isImportingJson ? (
                  <>
                    <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                      <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                    </svg>
                    导入中...
                  </>
                ) : (
                  '从剪贴板粘贴并导入'
                )}
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col min-h-0">
            <span className="mb-1 shrink-0 block text-xs text-gray-500 dark:text-gray-400">手动编辑 (仅接口映射 Manifest)</span>
            <textarea
              aria-label="手动编辑 (仅接口映射 Manifest)"
              value={json}
              onChange={(e) => {
                setJson(e.target.value)
                setError(null)
              }}
              spellCheck={false}
              className="flex-1 min-h-[150px] w-full resize-none rounded-xl border border-transparent bg-black/[0.04] px-3 py-2 font-mono text-xs leading-relaxed text-gray-700 outline-none transition focus:border-blue-300 dark:bg-white/[0.06] dark:text-gray-200 dark:focus:border-blue-500/50 custom-scrollbar ios-rounded-scroll-fix"
            />
          </div>

          {error && (
            <div data-selectable-text className="shrink-0 mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-500 dark:bg-red-500/10 dark:text-red-300">
              {error}
            </div>
          )}
        </div>
        <div className="mt-4 flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-gray-100 px-4 py-2 text-sm text-gray-600 transition hover:bg-gray-200 dark:bg-white/[0.06] dark:text-gray-300 dark:hover:bg-white/[0.1]"
          >
            取消
          </button>
          <button
            type="button"
            onClick={saveCustomProvider}
            className="rounded-xl bg-blue-500 px-4 py-2 text-sm font-medium text-white transition hover:bg-blue-600"
          >
            {provider ? '保存修改' : '创建并使用'}
          </button>
        </div>
      </div>
    </div>,
    layer,
  )
}
