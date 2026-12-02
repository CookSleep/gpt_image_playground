import type { AppSettings } from '../types'
import { isAgentTextApiProfile } from '../providers/profileConfig'
import { getPresetAgentSettings } from '../providers/presetMerge'
import { normalizeSettings } from '../store/settingsSchema'
import { getDefaultPresetProfileId, getPresetConfig, getPresetProfileIds, isPresetConfigDeletionPrevented, isPresetConfigOnlyEnabled, isPresetConfigParamsLocked } from './presetRegistry'

export * from './presetRegistry'

export function enforcePresetConfigPolicy(
  settings: AppSettings,
  options: { dismissedPresetProviderIds?: string[] } = {},
): AppSettings {
  const presetConfigOnly = isPresetConfigOnlyEnabled()
  const paramsLocked = isPresetConfigParamsLocked()
  const preset = getPresetConfig()
  if (!preset?.profiles.length) return settings
  const { profiles: presetProfiles, customProviders: presetProviders, agent: presetAgent } = preset
  const defaultPresetProfileId = getDefaultPresetProfileId()

  const dismissedProviderIds = new Set(options.dismissedPresetProviderIds ?? [])
  const profileIds = getPresetProfileIds()
  const presetProfilesById = new Map(presetProfiles.map((profile) => [profile.id, profile]))
  const presetProvidersById = new Map(presetProviders.map((provider) => [provider.id, provider]))
  const profiles = settings.profiles.map((profile) => {
    const preset = presetProfilesById.get(profile.id)
    if (!preset) return profile.isDefault ? { ...profile, isDefault: undefined } : profile
    if ((paramsLocked || presetConfigOnly) && preset.provider !== profile.provider) {
      return { ...preset, isDefault: profile.id === defaultPresetProfileId ? true : undefined }
    }
    return {
      ...(paramsLocked ? preset : profile),
      apiKey: profile.apiKey,
      selectedModel: profile.selectedModel,
      provider: paramsLocked || presetConfigOnly ? preset.provider : profile.provider,
      isDefault: profile.id === defaultPresetProfileId ? true : undefined,
    }
  })
  if (isPresetConfigDeletionPrevented()) {
    for (const profile of presetProfiles) {
      if (!profiles.some((item) => item.id === profile.id)) profiles.push({ ...profile, isDefault: profile.id === defaultPresetProfileId ? true : undefined })
    }
  }
  const customProviders = settings.customProviders.filter((provider) => !dismissedProviderIds.has(provider.id)).map((provider) => {
    const preset = presetProvidersById.get(provider.id)
    return preset && paramsLocked ? preset : provider
  })
  for (const provider of presetProviders) {
    if (dismissedProviderIds.has(provider.id)) continue
    if (!customProviders.some((item) => item.id === provider.id)) customProviders.push(provider)
  }
  const activeProfileId = presetConfigOnly && !profileIds.has(settings.activeProfileId)
    ? defaultPresetProfileId ?? presetProfiles[0]?.id ?? settings.activeProfileId
    : settings.activeProfileId
  const agentTextProfileId = presetConfigOnly && (!settings.agentTextProfileId || !profileIds.has(settings.agentTextProfileId))
    ? presetProfiles.find(isAgentTextApiProfile)?.id ?? null
    : settings.agentTextProfileId
  const agentImageProfileId = presetConfigOnly && (!settings.agentImageProfileId || !profileIds.has(settings.agentImageProfileId))
    ? defaultPresetProfileId ?? presetProfiles[0]?.id ?? null
    : settings.agentImageProfileId

  // 配置删除后的引用回退沿用归一化逻辑，不恢复已删除的配置。
  const agentSettings = paramsLocked && presetAgent
    ? normalizeSettings({ ...settings, profiles, ...getPresetAgentSettings(presetAgent) })
    : null

  return {
    ...settings,
    ...(agentSettings ? { agentApiConfigMode: agentSettings.agentApiConfigMode } : {}),
    customProviders,
    profiles,
    activeProfileId,
    agentTextProfileId: agentSettings && presetAgent?.textProfileId !== undefined ? agentSettings.agentTextProfileId : agentTextProfileId,
    agentImageProfileId: agentSettings && presetAgent?.imageProfileId !== undefined ? agentSettings.agentImageProfileId : agentImageProfileId,
  }
}
