import { useState } from 'react'
import { createPortal } from 'react-dom'
import { readText } from '@tauri-apps/plugin-clipboard-manager'
import type { ApiProfile, AppSettings, CustomProviderDefinition } from '../../types'
import { useDialogLayer } from '../../hooks/useDialogLayer'
import { copyTextToClipboard, getClipboardFailureMessage } from '../../lib/clipboard'
import { isRecord } from '../../lib/isRecord'
import { isTauri } from '../../lib/platform'
import { getPresetProfileIds, isPresetConfigOnlyEnabled, isPresetProviderLocked } from '../../lib/presetConfig'
import { buildCustomProvider } from '../../lib/settingsActions'
import { getCustomProviderLlmPrompt, getDefaultCustomProviderJson, serializeCustomProviderManifest } from '../../lib/settingsCustomProvider'
import { findEquivalentApiProfile, importCustomProviderSettingsFromJson, mergeImportedSettings } from '../../providers/presetMerge'
import { isPristineNewOpenAIProfile, switchApiProfileProvider } from '../../providers/profileConfig'
import { useStore } from '../../store'
import { normalizeSettings } from '../../store/settingsSchema'
import { CloseIcon, LinkIcon, SpinnerIcon } from '../icons'
import { TooltipButton } from '../TooltipButton'
import { t, useLanguage } from '../../lib/i18n'
import { createSettingsErrorDialog } from '../../lib/settingsMessages'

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
  const language = useLanguage()
  const restorePresetProvider = useStore((s) => s.restorePresetProvider)
  const showToast = useStore((s) => s.showToast)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const [json, setJson] = useState(() => provider ? serializeCustomProviderManifest(provider) : getDefaultCustomProviderJson(language))
  const [isImportingJson, setIsImportingJson] = useState(false)
  const editingCustomProviderId = provider?.id ?? null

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
        showToast(t('customProviderModal.providerConfigurationUpdated'), 'success')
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
      setConfirmDialog(createSettingsErrorDialog(editingCustomProviderId ? t('customProviderModal.couldNotSaveCustomProvider') : t('customProviderModal.couldNotCreateCustomProvider'), err))
    }
  }

  const copyCustomProviderLlmPrompt = async () => {
    try {
      await copyTextToClipboard(getCustomProviderLlmPrompt(language))
      showToast(t('customProviderModal.promptCopied'), 'success')
    } catch (err) {
      showToast(getClipboardFailureMessage(t('customProviderModal.couldNotCopyThePrompt'), err), 'error')
    }
  }

  const handleCustomProviderJsonPaste = async () => {
    setIsImportingJson(true)
    try {
      // 客户端中 navigator.clipboard.readText 会弹出 WebView2 的剪贴板权限框，改由插件读取；剪贴板为空或不是文本时插件抛英文错误，按空处理
      const text = isTauri ? await readText().catch(() => '') : await navigator.clipboard.readText()
      if (!text.trim()) {
        showToast(t('customProviderModal.clipboardIsEmpty'), 'error')
        return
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
        showToast(shouldReplaceActiveProfile ? t('customProviderModal.replacedTheCurrentEmptyConfiguration') : switchedToExistingProfile ? t('customProviderModal.thisConfigurationAlreadyExistsSwitchedToIt') : t('customProviderModal.importedAndSwitchedToTheJsonConfiguration'), 'success')
        return
      }

      const provider = imported.customProviders[0]
      setJson(serializeCustomProviderManifest(provider))
      showToast(t('customProviderModal.jsonConfigurationImported'), 'success')
    } catch (err) {
      if (isRecord(err) && err.name === 'NotAllowedError') {
        showToast(t('customProviderModal.couldNotReadTheClipboardGrantClipboard'), 'error')
      } else {
        setConfirmDialog(createSettingsErrorDialog(t('customProviderModal.couldNotImportCustomProvider'), err))
      }
    } finally {
      setIsImportingJson(false)
    }
  }

  const layer = useDialogLayer(onClose)
  return createPortal(
    <div className="modal-shell">
      <div className="modal-backdrop" onClick={onClose} />
      <div className="relative z-10 w-full max-w-md modal-panel p-5 animate-modal-in flex flex-col h-[85vh] sm:h-[680px] max-h-[90vh] overflow-hidden">
        <div className="mb-5 flex items-center justify-between gap-4 shrink-0">
          <h3 className="text-base font-bold text-fg">
            {provider ? t('customProviderModal.editCustomProvider') : t('common.createCustomProvider')}
          </h3>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="modal-close"
              aria-label={t('common.close')}
            >
              <CloseIcon className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex-1 flex flex-col min-h-0 px-1 -mx-1 pb-2">
          <div className="mb-6 shrink-0 rounded-2xl bg-fill p-4 border border-transparent">
            <div className="mb-1.5 flex items-center gap-1.5 text-sm font-medium text-fg">
              <svg className="h-4 w-4 text-blue-500" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
              </svg>
              {t('customProviderModal.generateWithAiAndImport')}
            </div>
            <div data-selectable-text className="mb-4 text-xs leading-relaxed text-fg-muted">
              {t('customProviderModal.sendTheCopiedPromptToAnLlm')}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <TooltipButton
                tooltip={t('customProviderModal.generateAFullProviderConfigurationWithModels')}
                ariaLabel={t('customProviderModal.copyThePromptToGenerateImportableJson')}
                tooltipClassName="w-56 whitespace-normal text-center"
                onClick={copyCustomProviderLlmPrompt}
                className="btn-secondary flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-fg-body hover:text-fg"
              >
                <LinkIcon className="h-3.5 w-3.5" />
                {t('customProviderModal.copyGenerationPrompt')}
              </TooltipButton>
              <button
                type="button"
                onClick={handleCustomProviderJsonPaste}
                disabled={isImportingJson}
                className="btn-secondary flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-medium text-fg-body hover:text-fg disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isImportingJson ? (
                  <>
                    <SpinnerIcon className="w-3.5 h-3.5 animate-spin" />
                    {t('common.importing')}
                  </>
                ) : (
                  t('customProviderModal.pasteAndImport')
                )}
              </button>
            </div>
          </div>

          <div className="flex-1 flex flex-col min-h-0">
            <span className="mb-1 shrink-0 block text-xs text-fg-muted">{t('customProviderModal.editManuallyApiMappingManifestOnly')}</span>
            <textarea
              aria-label={t('customProviderModal.editManuallyApiMappingManifestOnly')}
              value={json}
              onChange={(e) => setJson(e.target.value)}
              spellCheck={false}
              className="input-field flex-1 min-h-[150px] w-full resize-none px-3 py-2 font-mono text-xs leading-relaxed custom-scrollbar ios-rounded-scroll-fix"
            />
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="btn-secondary rounded-xl px-4 py-2 text-sm"
          >
            {t('common.cancel')}
          </button>
          <button
            type="button"
            onClick={saveCustomProvider}
            className="rounded-xl btn-primary px-4 py-2 text-sm font-medium transition"
          >
            {provider ? t('customProviderModal.saveChanges') : t('customProviderModal.createAndUse')}
          </button>
        </div>
      </div>
    </div>,
    layer,
  )
}
