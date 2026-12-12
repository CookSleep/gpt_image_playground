import type { ApiProfile, AppSettings, CustomProviderDefinition, ReasoningEffort } from '../../types'
import { REASONING_EFFORT_VALUES } from '../../types'
import { DEFAULT_SVG_MODEL, getImageModelFamily, isGeminiTextModel, isGptImage26PlusModel, partitionSupportedModels, usesNativeGeminiTextApi } from '../../domain/image'
import { normalizeStreamPartialImages } from '../../lib/defaultApiUrl'
import { getProfileModelListCheckRole } from '../../lib/modelSupportHelpers'
import { isTauri } from '../../lib/platform'
import { getPresetProfileDescription, isPresetConfigOnlyEnabled, isPresetProviderDeletionPrevented, isPresetProviderLocked } from '../../lib/presetConfig'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { applyCustomProviderDeletion } from '../../lib/settingsActions'
import { DEFAULT_IMAGES_MODEL, DEFAULT_RESPONSES_MODEL, getCustomProviderDefinition, resolveApiProfileModel, shouldReturnBase64, splitModelList, switchApiProfileProvider } from '../../providers/profileConfig'
import { builtinAdapters } from '../../providers/registry'
import type { ProviderAdapter } from '../../providers/types'
import { useStore } from '../../store'
import { DEFAULT_SETTINGS, normalizeSettings } from '../../store/settingsSchema'
import { BoundedNumberInput } from '../BoundedNumberInput'
import { InfoCircleIcon } from '../icons'
import MarkdownRenderer from '../MarkdownRenderer'
import { PasswordInput } from '../PasswordInput'
import Select from '../Select'
import { Switch } from '../Switch'
import ApiProfileList from './ApiProfileList'
import ModelIdInput from './ModelIdInput'
import { SETTING_INPUT_CLASS, SETTING_NUMBER_SM_CLASS, SETTING_SELECT_MD_CLASS, SETTING_SELECT_SM_CLASS, SettingRow } from './settingFields'
import { t, translateMessage } from '../../lib/i18n'

const ADD_CUSTOM_PROVIDER_VALUE = ''

interface ApiSettingsTabProps {
  draft: AppSettings
  activeProfile: ApiProfile
  activeProfileLocked: boolean
  adapter: ProviderAdapter
  proxy: { available: boolean, locked: boolean, checked: boolean }
  updateActiveProfile: (patch: Partial<ApiProfile>, commit?: boolean, profileId?: string) => void
  commitSettings: (next: AppSettings) => void
  onEditProvider: (provider: CustomProviderDefinition | null) => void
  onOpenModelList: () => void
  onCopyImportUrl: (profile: ApiProfile) => void
}

export default function ApiSettingsTab({
  draft, activeProfile, activeProfileLocked, adapter, proxy,
  updateActiveProfile, commitSettings, onEditProvider, onOpenModelList, onCopyImportUrl,
}: ApiSettingsTabProps) {
  const dismissPresetProvider = useStore((s) => s.dismissPresetProvider)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const activePresetDescription = getPresetProfileDescription(activeProfile.id)
  const { defaults, features, customProvider: activeCustomProvider } = adapter
  const apiProxyEnabled = proxy.available && proxy.checked
  const defaultModel = typeof defaults.defaultModel === 'string' ? defaults.defaultModel : defaults.defaultModel(activeProfile.apiMode)
  const resolvedActiveProfile = resolveApiProfileModel(activeProfile, undefined, activeCustomProvider)
  const activeImageFamily = getImageModelFamily(resolvedActiveProfile)
  const supportsNativeTransparent = features.nativeTransparent(resolvedActiveProfile.model, activeProfile.apiMode)
  const isResponsesProfile = activeProfile.apiMode === 'responses'
  const configuredModels = splitModelList(activeProfile.model)
  const hasGeminiTextModel = (activeProfile.provider === 'google' || activeProfile.provider === 'new-api')
    && configuredModels.some(isGeminiTextModel)
  const showReasoningEffort = isResponsesProfile || hasGeminiTextModel
  const hasGeminiStreamModel = activeProfile.provider === 'google'
    || (activeProfile.provider === 'new-api' && configuredModels.some((model) => getImageModelFamily({ ...activeProfile, model }) === 'gemini' || isGeminiTextModel(model)))
  const hasOpenAiStreamModel = features.streaming && activeProfile.provider !== 'google' && (
    configuredModels.length
      ? configuredModels.some((model) => !getImageModelFamily({ ...activeProfile, model }) && !usesNativeGeminiTextApi({ ...activeProfile, model }))
      : !activeImageFamily
  )
  const showStreamingSwitch = hasGeminiStreamModel || hasOpenAiStreamModel
  const showStreamPartialImages = hasOpenAiStreamModel
  // 只有 GPT Image 2.6 及以上通过外部文本模型编写 SVG，才需要填写编写 SVG 的文本模型
  const showSvgModel = !activeProfile.codexCli && (configuredModels.some(isGptImage26PlusModel)
    || isResponsesProfile && isGptImage26PlusModel(activeProfile.imageGenerationModel || DEFAULT_IMAGES_MODEL))
  const removalLocation = isTauri ? t('apiSettingsTab.locally') : t('apiSettingsTab.inTheBrowser')
  const modelFieldLabel = isResponsesProfile && activeProfile.provider !== 'new-api' ? t('apiSettingsTab.textModelId') : t('common.modelId')

  const defaultProviderOrder = [...builtinAdapters.keys(), ...draft.customProviders.map((p) => p.id)]
  const providerOrder = draft.providerOrder || defaultProviderOrder

  const unorderedProviderOptions = [
    ...Array.from(builtinAdapters.values(), (item) => ({
      label: item.id === 'openai' ? t('apiSettingsTab.openaiCompatibleApi') : getApiProviderDisplayLabel(draft, item.id),
      value: item.id,
      draggable: true,
    })),
    ...draft.customProviders.map((provider) => {
      const actions = [
        ...(!presetConfigOnly && !isPresetProviderLocked(provider.id) ? [{ kind: 'edit' as const, label: t('common.edit'), onClick: () => onEditProvider(provider) }] : []),
        ...(!presetConfigOnly && !isPresetProviderDeletionPrevented(provider.id, draft.profiles) ? [{
          kind: 'delete' as const,
          label: t('common.delete'),
          variant: 'danger' as const,
          onClick: () => confirmDeleteCustomProvider(provider),
        }] : []),
      ]
      return {
        label: provider.name,
        value: provider.id,
        draggable: true,
        actions: actions.length ? actions : undefined,
      }
    }),
  ]

  const providerOptions = [
    ...(!presetConfigOnly && !activeProfileLocked
      ? [{ label: t('common.createCustomProvider'), value: ADD_CUSTOM_PROVIDER_VALUE, variant: 'action' as const }]
      : []),
    ...unorderedProviderOptions.sort((a, b) => {
      const aIndex = providerOrder.indexOf(String(a.value))
      const bIndex = providerOrder.indexOf(String(b.value))
      const validA = aIndex !== -1 ? aIndex : defaultProviderOrder.indexOf(String(a.value))
      const validB = bIndex !== -1 ? bIndex : defaultProviderOrder.indexOf(String(b.value))
      return validA - validB
    }),
  ]

  const handleProviderReorder = (sourceValue: string | number, targetValue: string | number, position: 'before' | 'after' | null) => {
    const sourceIndex = providerOrder.indexOf(String(sourceValue))
    const targetIndex = providerOrder.indexOf(String(targetValue))
    if (sourceIndex < 0 || targetIndex < 0) return

    const newOrder = [...providerOrder]
    const [removed] = newOrder.splice(sourceIndex, 1)

    let newTargetIndex = targetIndex
    if (position === 'after') newTargetIndex++
    if (sourceIndex < targetIndex) newTargetIndex--

    newOrder.splice(newTargetIndex, 0, removed)

    const nextDraft = normalizeSettings({ ...draft, providerOrder: newOrder })
    commitSettings(nextDraft)
  }

  const handleProviderTypeChange = (value: string | number) => {
    if (presetConfigOnly || activeProfileLocked) return
    if (value === ADD_CUSTOM_PROVIDER_VALUE) {
      onEditProvider(null)
      return
    }

    const provider = String(value) as ApiProfile['provider']
    const customProvider = getCustomProviderDefinition(draft, provider) ?? undefined
    updateActiveProfile(switchApiProfileProvider(activeProfile, provider, customProvider), true)
  }

  function confirmDeleteCustomProvider(provider: CustomProviderDefinition) {
    if (presetConfigOnly || isPresetProviderDeletionPrevented(provider.id, draft.profiles)) return
    setConfirmDialog({
      title: t('apiSettingsTab.deleteProvider'),
      message: t('apiSettingsTab.deleteTheCustomProviderConfigurationsUsingIt', { name: provider.name }),
      tone: 'danger',
      action: () => deleteCustomProvider(provider),
    })
  }

  function deleteCustomProvider(provider: CustomProviderDefinition) {
    if (applyCustomProviderDeletion(draft, provider.id, { dismissPresetProvider, commit: commitSettings })) return
    showToast(t('apiSettingsTab.providerDeleted'), 'success')
  }

  const activeProfileId = activeProfile.id

  function confirmUnsupportedModels(
    fieldLabel: string,
    models: string[],
    role: 'any' | 'image' | 'text',
    onRemove: (supported: string[]) => void,
  ) {
    if (!models.length) return
    const { supported, unsupported } = partitionSupportedModels(activeProfile, models, { role, customProvider: activeCustomProvider })
    if (!unsupported.length) return
    setConfirmDialog({
      title: t('apiSettingsTab.containsUnsupportedModels', { fieldLabel }),
      message: t('apiSettingsTab.theFollowingModelsAreUnsupportedInThis'),
      content: (
        <ul className="space-y-1.5 text-xs text-fg-secondary">
          {unsupported.map((item) => (
            <li key={item.model} className="rounded-xl bg-fill px-3 py-2 break-all">
              <div className="font-mono font-medium text-fg">{item.model}</div>
              <div className="mt-0.5 text-fg-muted">{translateMessage(item.reason)}</div>
            </li>
          ))}
        </ul>
      ),
      confirmText: t('apiSettingsTab.removeUnsupportedModels'),
      cancelText: t('apiSettingsTab.keep'),
      action: () => onRemove(supported),
    })
  }

  return (
    <div className="space-y-4">
      <div>
        <ApiProfileList
          draft={draft}
          activeProfile={activeProfile}
          commitSettings={commitSettings}
          onCopyImportUrl={onCopyImportUrl}
        />
        {activePresetDescription && (
          <div data-selectable-text className="mt-2.5 flex items-start gap-3 rounded-xl border border-transparent bg-fill px-3.5 py-3 text-sm leading-relaxed text-fg-secondary">
            <InfoCircleIcon className="mt-0.5 h-5 w-5 shrink-0 text-blue-500" aria-hidden="true" />
            <MarkdownRenderer content={activePresetDescription} className="min-w-0 flex-1" />
          </div>
        )}
        {!presetConfigOnly && !activeProfileLocked && (
          <SettingRow
            className="mt-4 block"
            label={t('common.showInTheModelPicker')}
            control={(
              <Switch
                checked={Boolean(activeProfile.showInModelList)}
                onChange={(checked) => updateActiveProfile({ showInModelList: checked || undefined }, true)}
                label={t('common.showInTheModelPicker')}
              />
            )}
            description={t('apiSettingsTab.showThisConfigurationAndItsModelsIn')}
          />
        )}
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('apiSettingsTab.configurationName')}</span>
        <input
          aria-label={t('apiSettingsTab.configurationName')}
          value={activeProfile.name}
          onChange={(e) => updateActiveProfile({ name: e.target.value })}
          onBlur={(e) => updateActiveProfile({ name: e.target.value }, true)}
          type="text"
          disabled={activeProfileLocked}
          className={SETTING_INPUT_CLASS}
        />
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.providerType')}</span>
        <Select
          value={activeProfile.provider}
          onChange={handleProviderTypeChange}
          onReorder={handleProviderReorder}
          options={providerOptions}
          disabled={presetConfigOnly || activeProfileLocked}
          className={SETTING_SELECT_MD_CLASS}
        />
      </div>

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('apiSettingsTab.apiUrlLabel')}</span>
        <input
          aria-label={t('apiSettingsTab.apiUrlLabel')}
          value={activeProfile.baseUrl}
          onChange={(e) => updateActiveProfile({ baseUrl: e.target.value })}
          onBlur={(e) => updateActiveProfile({ baseUrl: e.target.value }, true)}
          type="text"
          disabled={apiProxyEnabled || activeProfileLocked}
          placeholder={activeProfile.provider === 'new-api' ? 'https://newapi.example.com' : defaults.baseUrl}
          className={`${SETTING_INPUT_CLASS} ${apiProxyEnabled ? 'opacity-50 cursor-not-allowed' : ''}`}
        />
        <div data-selectable-text className="mt-1.5 min-h-[22px] flex items-center text-xs leading-relaxed text-fg-muted">
          {apiProxyEnabled ? (
            <span className="text-yellow-600 dark:text-yellow-500">{t('apiSettingsTab.proxyIsEnabledTheDeploymentControlsThe')}</span>
          ) : activeProfile.provider === 'new-api' ? (
            <span>{t('apiSettingsTab.enterTheNewApiSiteUrlSuffixes')}<code className="bg-fill px-1 py-0.5 rounded">/v1</code>{t('apiSettingsTab.or')}<code className="bg-fill px-1 py-0.5 rounded">/v1beta</code> {t('apiSettingsTab.areRemovedAutomatically')}</span>
          ) : activeProfile.provider === 'fal' ? (
            <span>{t('apiSettingsTab.defaultsTo')}<code className="bg-fill px-1 py-0.5 rounded">{defaults.baseUrl}</code>{t('apiSettingsTab.aCustomAddressIsUsedAsThe')}</span>
          ) : defaults.apiVersion !== 'v1' ? (
            <span>{t('apiSettingsTab.aTrailing')}<code className="bg-fill px-1 py-0.5 rounded">/</code> {t('apiSettingsTab.usesThisAddressDirectlyForApiPaths')}<code className="bg-fill px-1 py-0.5 rounded">/{defaults.apiVersion}</code> {t('apiSettingsTab.prefixYouCanImportThisSettingFrom')}</span>
          ) : (
            <span>{t('apiSettingsTab.aTrailing')}<code className="bg-fill px-1 py-0.5 rounded">/</code> {t('apiSettingsTab.usesThisAddressDirectlyForApiPaths')}<code className="bg-fill px-1 py-0.5 rounded">/v1</code> {t('apiSettingsTab.prefixImportUsingThisUrlParameter')}<code className="bg-fill px-1 py-0.5 rounded">?apiUrl=</code>{t('common.separator2')}</span>
          )}
        </div>
      </div>

      {proxy.available && (
        <SettingRow
          label={t('common.apiProxy')}
          control={(
            <Switch
              checked={proxy.checked}
              onChange={(checked) => {
                if (!proxy.locked && !activeProfileLocked) updateActiveProfile({ apiProxy: checked }, true)
              }}
              disabled={proxy.locked || activeProfileLocked}
              label={t('common.apiProxy')}
            />
          )}
          description={proxy.locked
            ? t('apiSettingsTab.thisDeploymentRequiresTheProxyRequestsGo')
            : t('apiSettingsTab.theServerForwardsRequestsToTheUpstream')}
        />
      )}

      <div className="block">
        <span className="mb-1.5 block text-sm text-fg-secondary">{t('apiSettingsTab.apiKeyLabel')}</span>
        <PasswordInput
          value={activeProfile.apiKey}
          onChange={(e) => updateActiveProfile({ apiKey: e.target.value })}
          onBlur={(e) => updateActiveProfile({ apiKey: e.target.value }, true)}
          placeholder={defaults.apiKeyPlaceholder ?? 'sk-...'}
          showLabel={t('apiSettingsTab.showApiKey')}
          hideLabel={t('apiSettingsTab.hideApiKey')}
          className={SETTING_INPUT_CLASS}
        />
        <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
          {t('apiSettingsTab.importUsingThisUrlParameter')}<code className="bg-fill px-1 py-0.5 rounded">?apiKey=</code>
        </div>
      </div>

      {features.apiModes.includes('responses') && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.apiEndpoint')}</span>
          <Select
            value={activeProfile.apiMode ?? DEFAULT_SETTINGS.apiMode}
            onChange={(value) => {
              const apiMode = value as AppSettings['apiMode']
              updateActiveProfile({ apiMode }, true)
            }}
            options={[
              { label: 'Images API (/v1/images)', value: 'images' },
              { label: 'Responses API (/v1/responses)', value: 'responses' },
            ]}
            disabled={activeProfileLocked}
            className={SETTING_SELECT_MD_CLASS}
          />
          <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
            {t('apiSettingsTab.imagesApiCallsTheImageModelDirectly')}{activeProfile.provider === 'new-api' ? t('apiSettingsTab.thisOptionAppliesToGptImageGemini') : ''}{t('apiSettingsTab.importUsingTheseUrlParameters')}<code className="rounded bg-fill px-1 py-0.5">?apiMode=images</code> {t('common.or')}<code className="rounded bg-fill px-1 py-0.5">?apiMode=responses</code>{t('common.separator2')}
          </div>
        </div>
      )}

      <div className="block">
        <div className="mb-1.5 flex items-center justify-between gap-3 text-sm text-fg-secondary">
          <span>{modelFieldLabel}</span>
          {features.modelList && (
            <button type="button" disabled={activeProfileLocked} onClick={(event) => {
              event.currentTarget.focus()
              onOpenModelList()
            }}
              className="text-xs text-blue-500 hover:text-blue-600 disabled:opacity-50">{t('common.fetchModelList')}</button>
          )}
        </div>
        <ModelIdInput
          key={`${activeProfile.id}-model`}
          aria-label={modelFieldLabel}
          value={activeProfile.model}
          onChange={(value) => updateActiveProfile({ model: value })}
          onBlur={(value) => {
            updateActiveProfile({ model: value }, true)
            confirmUnsupportedModels(modelFieldLabel, splitModelList(value), getProfileModelListCheckRole(activeProfile), (supported) => {
              updateActiveProfile({ model: supported.join(', ') }, true, activeProfileId)
            })
          }}
          disabled={activeProfileLocked}
          placeholder={defaultModel}
        />
        <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
          {activeProfile.provider === 'fal' ? (
            <MarkdownRenderer
              content={t('apiSettingsTab.supportsGptImageHttpsFalAiExplore')}
            />
          ) : activeProfile.provider === 'google' ? (
            <>{t('apiSettingsTab.supportsGeminiImageModelsSuchAs')}<code className="rounded bg-fill px-1 py-0.5">{defaultModel}</code>{t('apiSettingsTab.andTextModelsForHybridAgentMode')}</>
          ) : activeProfile.provider === 'new-api' && isResponsesProfile ? (
            <>{t('apiSettingsTab.enterATextModelSuchAs')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_RESPONSES_MODEL}</code>{t('apiSettingsTab.youCanAlsoAddGptImageGemini')}</>
          ) : activeProfile.provider === 'new-api' ? (
            <>{t('apiSettingsTab.supportsGptImageGeminiGrokAndSeedream')}</>
          ) : !features.openAICompatible ? (
            <>{t('apiSettingsTab.imageModelForExample')}<code className="rounded bg-fill px-1 py-0.5">{defaultModel}</code>{t('common.separator2')}</>
          ) : activeCustomProvider ? (
            <>{t('apiSettingsTab.currentlyUsing')}<code className="rounded bg-fill px-1 py-0.5">{activeCustomProvider.name}</code>{t('common.separator2')}</>
          ) : isResponsesProfile ? (
            <>{t('apiSettingsTab.enterATextModelToCallThe')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_RESPONSES_MODEL}</code>{t('common.separator2')}</>
          ) : (
            <>{t('apiSettingsTab.supportsGptImageGeminiGrokAndSeedream2')}</>
          )}
          {t('apiSettingsTab.separateMultipleModelsWithCommasSwitchBetween')}
          {features.apiModes.includes('responses') && (
            <>{t('apiSettingsTab.importUsingThisUrlParameter')}<code className="rounded bg-fill px-1 py-0.5">?model=</code>{t('common.separator2')}</>
          )}
        </div>
      </div>

      {showReasoningEffort && (
        <SettingRow
          label={t('common.reasoningEffort')}
          control={(
            <div className="w-28 shrink-0">
              <Select
                value={activeProfile.reasoningEffort ?? ''}
                onChange={(value) => updateActiveProfile({ reasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                options={[
                  { label: t('common.default'), value: '' },
                  ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                ]}
                disabled={activeProfileLocked}
                className={SETTING_SELECT_SM_CLASS}
              />
            </div>
          )}
          description={(
            <>
              {t('apiSettingsTab.higherReasoningLevelsTakeLongerAndCan')}<code className="rounded bg-fill px-1 py-0.5">minimal</code>{t('apiSettingsTab.importUsingThisUrlParameter2')}<code className="rounded bg-fill px-1 py-0.5">?reasoningEffort=</code>{t('common.separator2')}
            </>
          )}
        />
      )}

      {isResponsesProfile && (
        <div className="block">
          <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.imageModelId')}</span>
          <input
            aria-label={t('common.imageModelId')}
            value={activeProfile.imageGenerationModel ?? ''}
            onChange={(e) => updateActiveProfile({ imageGenerationModel: e.target.value })}
            onBlur={(e) => {
              const value = e.target.value
              updateActiveProfile({ imageGenerationModel: value }, true)
              const trimmed = value.trim()
              if (trimmed) {
                confirmUnsupportedModels(t('common.imageModelId'), [trimmed], 'image', (supported) => {
                  updateActiveProfile({ imageGenerationModel: supported[0] ?? '' }, true, activeProfileId)
                })
              }
            }}
            type="text"
            disabled={activeProfileLocked}
            placeholder={t('apiSettingsTab.leaveBlankToUseTheApiDefault')}
            className={SETTING_INPUT_CLASS}
          />
          <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
            <code className="rounded bg-fill px-1 py-0.5">image_generation</code> {t('apiSettingsTab.toolUsesThisGptImageModelFor')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_IMAGES_MODEL}</code>{t('apiSettingsTab.importUsingThisUrlParameter2')}<code className="rounded bg-fill px-1 py-0.5">?imageGenerationModel=</code>{t('common.separator2')}
          </div>
        </div>
      )}

      {showSvgModel && (
        <div className="space-y-3">
          <div className="block">
            <span className="mb-1.5 block text-sm text-fg-secondary">{t('common.svgAuthoringModelId')}</span>
            <input
              aria-label={t('common.svgAuthoringModelId')}
              value={activeProfile.svgModel ?? ''}
              onChange={(e) => updateActiveProfile({ svgModel: e.target.value })}
              onBlur={(e) => {
                const trimmed = e.target.value.trim()
                updateActiveProfile({ svgModel: trimmed || undefined }, true)
                if (trimmed) {
                  confirmUnsupportedModels(t('common.svgAuthoringModelId'), [trimmed], 'text', (supported) => {
                    updateActiveProfile({ svgModel: supported[0] || undefined }, true, activeProfileId)
                  })
                }
              }}
              type="text"
              disabled={activeProfileLocked}
              placeholder={!features.supportsSvgOptions ? t('apiSettingsTab.leaveBlankToUseTheDefaultApi') : isResponsesProfile ? t('apiSettingsTab.leaveBlankToUseTheResponsesModel') : DEFAULT_SVG_MODEL}
              className={SETTING_INPUT_CLASS}
            />
            <div data-selectable-text className="mt-1.5 text-xs leading-relaxed text-fg-muted">
              {!features.supportsSvgOptions
                ? t('apiSettingsTab.forSvgOutputTheImageModelGenerates')
                : <>{t('apiSettingsTab.forSvgOutputTheImageModelGenerates2')}{isResponsesProfile
                  ? t('apiSettingsTab.ifBlankTheApiChoosesTheResponses')
                  : <>{t('apiSettingsTab.ifBlankUses')}<code className="rounded bg-fill px-1 py-0.5">{DEFAULT_SVG_MODEL}</code>{t('common.separator2')}</>}</>}
            </div>
          </div>
          {features.supportsSvgOptions && (
            <SettingRow
              label={t('common.svgReasoningEffort')}
              control={(
                <div className="w-28 shrink-0">
                  <Select
                    value={activeProfile.svgReasoningEffort ?? ''}
                    onChange={(value) => updateActiveProfile({ svgReasoningEffort: value ? value as ReasoningEffort : undefined }, true)}
                    options={[
                      { label: t('common.default'), value: '' },
                      ...REASONING_EFFORT_VALUES.map((value) => ({ label: value, value })),
                    ]}
                    disabled={activeProfileLocked}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description={t('apiSettingsTab.higherReasoningLevelsTakeLongerAndCan2')}
            />
          )}
        </div>
      )}

      {showStreamingSwitch && (
        <div className="block space-y-3">
          <SettingRow
            label={t('common.streaming')}
            control={(
              <Switch
                checked={Boolean(activeProfile.streamImages)}
                onChange={(checked) => updateActiveProfile({ streamImages: checked }, true)}
                disabled={activeProfileLocked}
                label={t('common.streaming')}
              />
            )}
            description={showStreamPartialImages
              ? t('apiSettingsTab.streamResponsesWhereSupportedByTheProvider')
              : t('apiSettingsTab.streamIntermediateImagePreviewsDuringGenerationGateway')}
          />
          {showStreamPartialImages && (
            <SettingRow
              className={activeProfile.streamImages ? 'block' : 'block opacity-60'}
              label={t('common.numberOfPreviewImages')}
              control={(
                <div className="w-28 shrink-0">
                  <Select
                    value={normalizeStreamPartialImages(activeProfile.streamPartialImages)}
                    onChange={(value) => updateActiveProfile({ streamPartialImages: normalizeStreamPartialImages(value) }, true)}
                    disabled={!activeProfile.streamImages || activeProfileLocked}
                    options={[
                      { label: t('apiSettingsTab.0None'), value: 0 },
                      { label: t('apiSettingsTab.1Image'), value: 1 },
                      { label: t('apiSettingsTab.2Images'), value: 2 },
                      { label: t('apiSettingsTab.3Images'), value: 3 },
                    ]}
                    className={SETTING_SELECT_SM_CLASS}
                  />
                </div>
              )}
              description={(
                <>
                  {t('apiSettingsTab.setsThe')}<code className="rounded bg-fill px-1 py-0.5">partial_images</code> {t('apiSettingsTab.parameter03Use2Or3')}
                </>
              )}
            />
          )}
        </div>
      )}

      <SettingRow
        label={t('common.transparentBackgroundMethod')}
        control={(
          <div className="w-28 shrink-0">
            <Select
              value={resolvedActiveProfile.transparentBackgroundMethod}
              onChange={(value) => updateActiveProfile({ transparentBackgroundMethod: value as ApiProfile['transparentBackgroundMethod'] }, true)}
              options={[
                { label: t('common.nativeApi'), value: 'api' },
                { label: t('common.localProcessing'), value: 'local' },
              ]}
              disabled={activeProfileLocked || !supportsNativeTransparent}
              className={SETTING_SELECT_SM_CLASS}
            />
          </div>
        )}
        description={(
          <>
            {supportsNativeTransparent
              ? t('apiSettingsTab.nativeApiRequestsATransparentBackgroundAnd', { removalLocation })
              : activeImageFamily ? t('apiSettingsTab.thisModelUsesLocalProcessingToMake') : <>{t('apiSettingsTab.thisProviderSManifestDoesnTMap')}<code className="rounded bg-fill px-1 py-0.5">$params.background</code>{t('apiSettingsTab.soNativeTransparencyIsUnavailable')}</>}
          </>
        )}
      />

      {features.responseFormatB64Json && !(activeProfile.provider === 'new-api' && (activeImageFamily === 'gemini' || resolvedActiveProfile.apiMode === 'responses' || usesNativeGeminiTextApi(resolvedActiveProfile))) && (
        <SettingRow
          label={t('common.returnBase64ImageData')}
          control={(
            <Switch
              checked={shouldReturnBase64(activeProfile)}
              onChange={(checked) => updateActiveProfile({ responseFormatB64Json: checked }, true)}
              disabled={activeProfileLocked}
              label={t('common.returnBase64ImageData')}
            />
          )}
          description={(
            <>
              {t('apiSettingsTab.adds')}<code className="bg-fill px-1 py-0.5 rounded">response_format: b64_json</code>{t('apiSettingsTab.toTheRequestSoTheApiReturns')}{!isTauri && t('apiSettingsTab.onTheWebThisIsEnabledBy')}{t('apiSettingsTab.providerAndGatewaySupportVaries')}
            </>
          )}
        />
      )}

      {features.codexCli && !activeImageFamily && !usesNativeGeminiTextApi(resolvedActiveProfile) && (
        <SettingRow
          label={t('common.codexCliCompatibilityMode')}
          control={(
            <Switch
              checked={activeProfile.codexCli}
              onChange={(checked) => updateActiveProfile({ codexCli: checked }, true)}
              disabled={activeProfileLocked}
              label={t('common.codexCliCompatibilityMode')}
            />
          )}
          description={(
            <>
              {t('apiSettingsTab.usesTheParametersSupportedByCodexCli')}<code className="bg-fill px-1 py-0.5 rounded">codexCli=true</code>{t('common.separator2')}
            </>
          )}
        />
      )}

      {!features.optionalBaseUrl && (
        <SettingRow
          label={t('common.requestTimeoutSeconds')}
          control={(
            <div className="w-20 shrink-0">
              <BoundedNumberInput
                key={`${activeProfileId}-timeout`}
                label={t('common.requestTimeoutSeconds')}
                value={activeProfile.timeout}
                min={10}
                max={600}
                emptyValue={DEFAULT_SETTINGS.timeout}
                disabled={activeProfileLocked}
                onCommit={(timeout) => updateActiveProfile({ timeout }, true, activeProfileId)}
                className={SETTING_NUMBER_SM_CLASS}
              />
            </div>
          )}
          description={t('apiSettingsTab.maximumWaitPerRequest10600Seconds', { timeout: DEFAULT_SETTINGS.timeout })}
        />
      )}
    </div>
  )
}
