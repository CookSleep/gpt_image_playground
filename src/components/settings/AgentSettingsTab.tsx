import { Trans } from 'react-i18next'
import {
  DEFAULT_AGENT_MAX_TOOL_ROUNDS,
  type AgentApiConfigMode,
  type ApiProfile,
  type AppSettings,
} from '../../types'
import { getEffectiveImageGenerationModel } from '../../domain/image'
import { isApiProxyAvailable, isApiProxyLocked, readClientDevProxyConfig } from '../../lib/devProxy'
import { getPresetProfileIds, isPresetConfigOnlyEnabled, isPresetAgentFieldLocked } from '../../lib/presetConfig'
import { getApiProfileDisplayName } from '../../lib/profileDisplay'
import { getApiProviderDisplayLabel } from '../../lib/providerDisplay'
import { DEFAULT_RESPONSES_MODEL, isAgentTextApiProfile } from '../../providers/profileConfig'
import { findProviderAdapter } from '../../providers/registry'
import { resolveAgentProfile } from '../../store/settingsSchema'
import { BoundedNumberInput } from '../BoundedNumberInput'
import Select from '../Select'
import { Switch } from '../Switch'
import { SETTING_NUMBER_SM_CLASS, SETTING_SELECT_SM_CLASS, SETTING_SELECT_WRAPPER_CLASS, SettingRow } from './settingFields'
import { i18n, t, useLanguage } from '../../lib/i18n'

interface AgentSettingsTabProps {
  draft: AppSettings
  commitSettings: (nextDraft: AppSettings) => void
}

export default function AgentSettingsTab({
  draft,
  commitSettings,
}: AgentSettingsTabProps) {
  useLanguage()
  const apiProxyConfig = readClientDevProxyConfig()
  const apiProxyAvailable = isApiProxyAvailable(apiProxyConfig)
  const apiProxyLocked = isApiProxyLocked(apiProxyConfig)
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const presetProfileIds = getPresetProfileIds()
  const agentProfiles = draft.profiles
    .filter((profile) => {
      if (presetConfigOnly && !presetProfileIds.has(profile.id)) return false
      if (!profile.apiKey.trim()) return false
      const features = findProviderAdapter(draft, profile.provider)?.features
      if (profile.baseUrl.trim() || features?.optionalBaseUrl) return true
      return apiProxyAvailable && features?.apiProxy && (apiProxyLocked || profile.apiProxy)
    })
  const getTextProfilesForMode = (mode: AgentApiConfigMode) => agentProfiles.filter((profile) => isAgentTextApiProfile(profile, mode))
  const getEffectiveTextModel = (profile: ApiProfile, mode: AgentApiConfigMode) =>
    resolveAgentProfile(draft, profile, 'text', mode).model || DEFAULT_RESPONSES_MODEL
  const getEffectiveImageModel = (profile: ApiProfile) => {
    const resolved = resolveAgentProfile(draft, profile, 'image', 'hybrid')
    return getEffectiveImageGenerationModel(resolved) || resolved.model
  }
  const agentTextProfiles = getTextProfilesForMode(draft.agentApiConfigMode)
  const selectedAgentTextProfile = agentTextProfiles.find((profile) => profile.id === draft.agentTextProfileId)
    ?? null
  const selectedAgentImageProfile = agentProfiles.find((profile) => profile.id === draft.agentImageProfileId)
    ?? null
  const agentTextProfileOptions = agentTextProfiles.map((profile) => ({
    label: `${getApiProfileDisplayName(profile)} · ${getApiProviderDisplayLabel(draft, profile.provider)} · ${getEffectiveTextModel(profile, draft.agentApiConfigMode)}`,
    value: profile.id,
  }))
  const agentImageProfileOptions = agentProfiles.map((profile) => ({
    label: `${getApiProfileDisplayName(profile)} · ${getApiProviderDisplayLabel(draft, profile.provider)} · ${getEffectiveImageModel(profile)}`,
    value: profile.id,
  }))

  const updateAgentApiConfigMode = (mode: AgentApiConfigMode) => {
    const nextTextProfiles = getTextProfilesForMode(mode)
    const currentTextProfile = nextTextProfiles.find((profile) => profile.id === draft.agentTextProfileId)
    commitSettings({
      ...draft,
      agentApiConfigMode: mode,
      agentTextProfileId: mode !== 'off'
        ? currentTextProfile?.id
          ?? nextTextProfiles.find((profile) => profile.id === draft.activeProfileId)?.id
          ?? nextTextProfiles[0]?.id
          ?? null
        : draft.agentTextProfileId,
      agentImageProfileId: mode === 'hybrid'
        ? selectedAgentImageProfile?.id
          ?? agentProfiles.find((profile) => profile.id === draft.activeProfileId)?.id
          ?? agentProfiles[0]?.id
          ?? null
        : draft.agentImageProfileId,
    })
  }

  return (
    <div className="space-y-4">
      <SettingRow
        label={t('agentSettingsTab.useSeparateApiConfigurations')}
        control={(
          <div className={SETTING_SELECT_WRAPPER_CLASS}>
            <Select
              fitOptions
              value={draft.agentApiConfigMode}
              disabled={isPresetAgentFieldLocked('apiConfigMode')}
              onChange={(value) => updateAgentApiConfigMode(value as AgentApiConfigMode)}
              options={[
                { label: t('common.off'), value: 'off' },
                { label: t('agentSettingsTab.native'), value: 'native' },
                { label: t('agentSettingsTab.hybrid'), value: 'hybrid' },
              ]}
              className={SETTING_SELECT_SM_CLASS}
            />
          </div>
        )}
        description={(
          <div className="space-y-1">
            {(['apiConfigMode', 'textProfileId', 'imageProfileId'] as const).some(isPresetAgentFieldLocked) && (
              <div>{t('agentSettingsTab.someOptionsAreLockedByTheDeployment')}</div>
            )}
            <div>{t('agentSettingsTab.ifYourConfigurationDoesnTSupportNative')}</div>
            <div>
              <Trans
                i18n={i18n}
                i18nKey="agentSettingsTab.nativeModeDescription"
                components={{ code: <code className="inline-code text-[10px]" /> }}
              />
            </div>
            <div>{t('agentSettingsTab.hybridConfigureTheTextAndImageModels')}</div>
          </div>
        )}
      />

      {draft.agentApiConfigMode !== 'off' && (
        <>
          <SettingRow
            label={t('agentSettingsTab.textModelApiConfiguration')}
            control={(
              <div className={SETTING_SELECT_WRAPPER_CLASS}>
                {agentTextProfileOptions.length > 0 ? (
                  <Select
                    fitOptions
                    value={selectedAgentTextProfile?.id ?? t('agentSettingsTab.selectAConfiguration')}
                    disabled={isPresetAgentFieldLocked('textProfileId')}
                    onChange={(value) => commitSettings({ ...draft, agentTextProfileId: String(value) })}
                    options={agentTextProfileOptions}
                    showValueTooltips
                    className={SETTING_SELECT_SM_CLASS}
                  />
                ) : (
                  <div className="w-full truncate whitespace-nowrap rounded-xl border border-transparent bg-fill px-3 py-1.5 text-center text-xs text-fg-body transition-all duration-200">
                    {t('agentSettingsTab.noConfigurationsAvailable')}
                  </div>
                )}
              </div>
            )}
            description={draft.agentApiConfigMode === 'hybrid'
              ? t('agentSettingsTab.forChatAndToolCallsSupportsText')
              : t('agentSettingsTab.forChatAndToolCallsRequiresA')}
          />

          {draft.agentApiConfigMode === 'hybrid' && (
            <SettingRow
              label={t('agentSettingsTab.imageModelApiConfiguration')}
              control={(
                <div className={SETTING_SELECT_WRAPPER_CLASS}>
                  {agentImageProfileOptions.length > 0 ? (
                    <Select
                      fitOptions
                      value={selectedAgentImageProfile?.id ?? t('agentSettingsTab.selectAConfiguration')}
                      disabled={isPresetAgentFieldLocked('imageProfileId')}
                      onChange={(value) => commitSettings({ ...draft, agentImageProfileId: String(value) })}
                      options={agentImageProfileOptions}
                      showValueTooltips
                      className={SETTING_SELECT_SM_CLASS}
                    />
                  ) : (
                    <div className="w-full truncate whitespace-nowrap rounded-xl border border-transparent bg-fill px-3 py-1.5 text-center text-xs text-fg-body transition-all duration-200">
                      {t('agentSettingsTab.noConfigurationsAvailable')}
                    </div>
                  )}
                </div>
              )}
              description={t('agentSettingsTab.forImageGenerationSupportsAllApiConfiguration')}
            />
          )}
        </>
      )}

      <SettingRow
        label={t('agentSettingsTab.maxToolCallRounds')}
        control={(
          <div className="w-20 shrink-0">
            <BoundedNumberInput
              label={t('agentSettingsTab.maxToolCallRounds')}
              value={draft.agentMaxToolRounds}
              min={1}
              max={50}
              emptyValue={DEFAULT_AGENT_MAX_TOOL_ROUNDS}
              onCommit={(agentMaxToolRounds) => commitSettings({ ...draft, agentMaxToolRounds })}
              className={SETTING_NUMBER_SM_CLASS}
            />
          </div>
        )}
        description={t('agentSettingsTab.defaultLimitsConsecutiveToolCallsByThe', { value: DEFAULT_AGENT_MAX_TOOL_ROUNDS })}
      />

      <SettingRow
        label={t('agentSettingsTab.webSearch')}
        control={(
          <Switch
            checked={draft.agentWebSearch}
            onChange={(checked) => commitSettings({ ...draft, agentWebSearch: checked })}
            label={t('agentSettingsTab.webSearch')}
          />
        )}
        description={t('agentSettingsTab.letsTheAgentSearchTheWebOr')}
      />
    </div>
  )
}
