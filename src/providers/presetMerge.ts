import type { ApiProfile, AppSettings, CustomProviderDefinition, PresetAgentConfig, PresetConfig } from '../types'
import { hasSameProfileTarget } from '../lib/defaultApiUrl'
import { isRecord } from '../lib/isRecord'
import { normalizeSettings } from '../store/settingsSchema'
import { getCustomProviderDedupKey, getCustomProviderIds, mergeImportedCustomProviders, validateCustomProviderIds } from './customProviderSchema'
import { normalizeDeploymentProfileEntries, normalizePresetAgent, validateDeploymentProviderIds } from './providerImport'
import { createImportedProfileId, getApiProfileConnectionKey, getApiProfileContentKey, getApiProfileDedupKey, hasOnlyDefaultProfiles } from './profileConfig'

export { importCustomProviderSettingsFromJson, normalizePresetAgent, type ImportedProviderSettings } from './providerImport'

export function getPresetAgentSettings(agent: PresetAgentConfig | undefined): Partial<AppSettings> {
  return {
    ...(agent?.apiConfigMode !== undefined ? { agentApiConfigMode: agent.apiConfigMode } : {}),
    ...(agent?.textProfileId !== undefined ? { agentTextProfileId: agent.textProfileId } : {}),
    ...(agent?.imageProfileId !== undefined ? { agentImageProfileId: agent.imageProfileId } : {}),
  }
}

export function findEquivalentApiProfile(
  settings: Partial<AppSettings> | unknown,
  importedProfile: ApiProfile,
  importedProviders: CustomProviderDefinition[] = [],
): ApiProfile | null {
  const normalized = normalizeSettings(settings)
  const importedProvider = importedProviders.find((provider) => provider.id === importedProfile.provider)
  const provider = importedProvider
    ? normalized.customProviders.find((provider) => getCustomProviderDedupKey(provider) === getCustomProviderDedupKey(importedProvider))?.id ?? importedProfile.provider
    : importedProfile.provider
  const profile = { ...importedProfile, provider }
  const byId = normalized.profiles.find((item) => item.id === profile.id)
  if (byId) return byId
  const dedupKey = getApiProfileDedupKey(profile, 'import')
  const exact = normalized.profiles.find((item) => getApiProfileDedupKey(item, 'import') === dedupKey)
  if (exact) return exact

  if (profile.apiKey.trim()) return null
  const connectionKey = getApiProfileConnectionKey(profile)
  return normalized.profiles.find((item) => getApiProfileConnectionKey(item) === connectionKey) ?? null
}

export function mergeImportedSettings(
  currentSettings: Partial<AppSettings> | unknown,
  importedSettings: Partial<AppSettings> | unknown,
  options: { preserveInternalIds?: boolean, keepInitialProfile?: boolean, importPreferences?: boolean } = {},
): AppSettings {
  const current = normalizeSettings(currentSettings)
  if (isRecord(importedSettings)) validateCustomProviderIds(importedSettings.customProviders)
  const normalizedImported = normalizeSettings(importedSettings)
  const imported = normalizeSettings({
    ...normalizedImported,
    profiles: normalizedImported.profiles.map((profile) => ({
      ...profile,
      isDefault: undefined,
    })),
  })

  const rawImported = isRecord(importedSettings) ? importedSettings : {}
  const pickPresentPreferences = (source: Record<string, unknown>, normalized: AppSettings): Partial<AppSettings> => {
    const excluded = new Set([
      'baseUrl', 'apiKey', 'model', 'timeout', 'apiMode', 'codexCli', 'apiProxy',
      'streamImages', 'streamPartialImages', 'profiles', 'customProviders',
      'activeProfileId', 'saveLocationMode', 'writeLogFile',
    ])
    const patch: Record<string, unknown> = {}
    for (const key of Object.keys(source)) {
      if (excluded.has(key) || source[key] === undefined) continue
      if (key in normalized) patch[key] = normalized[key as keyof AppSettings]
    }
    return patch as Partial<AppSettings>
  }

  if (!options.keepInitialProfile && hasOnlyDefaultProfiles(current)) {
    return options.importPreferences
      ? normalizeSettings({
          ...current,
          ...pickPresentPreferences(rawImported, imported),
          customProviders: imported.customProviders,
          profiles: imported.profiles,
          activeProfileId: imported.activeProfileId,
          saveLocationMode: current.saveLocationMode,
          writeLogFile: current.writeLogFile,
        })
      : imported
  }

  const { providers: customProviders, providerIdMap } = mergeImportedCustomProviders(current.customProviders, imported.customProviders)
  const profiles = [...current.profiles]
  const hasProfileArray = isRecord(importedSettings) && Array.isArray(importedSettings.profiles) && importedSettings.profiles.length > 0
  for (const importedProfile of imported.profiles) {
    const mappedProfile = providerIdMap.has(importedProfile.provider)
      ? { ...importedProfile, provider: providerIdMap.get(importedProfile.provider) ?? importedProfile.provider }
      : importedProfile
    const profile = hasProfileArray || (options.preserveInternalIds && !profiles.some((p) => p.id === mappedProfile.id))
      ? mappedProfile
      : { ...mappedProfile, id: createImportedProfileId(mappedProfile.provider, new Set(profiles.map((item) => item.id))) }
    const sameIdIdx = profiles.findIndex((item) => item.id === profile.id)
    if (sameIdIdx >= 0) {
      profiles[sameIdIdx] = profile
      continue
    }
    profiles.push(profile)
  }

  const base = options.importPreferences
    ? {
        ...current,
        ...pickPresentPreferences(rawImported, imported),
        saveLocationMode: current.saveLocationMode,
        writeLogFile: current.writeLogFile,
      }
    : current

  return normalizeSettings({
    ...base,
    customProviders,
    profiles,
    activeProfileId: profiles.some((item) => item.id === current.activeProfileId)
      ? current.activeProfileId
      : imported.activeProfileId,
  })
}

const PRESET_PROFILE_DEPLOYMENT_KEYS = [
  'name',
  'description',
  'provider',
  'baseUrl',
  'model',
  'showInModelList',
  'imageGenerationModel',
  'timeout',
  'apiMode',
  'reasoningEffort',
  'codexCli',
  'apiProxy',
  'responseFormatB64Json',
  'streamImages',
  'streamPartialImages',
  'transparentBackgroundMethod',
  'svgModel',
  'svgReasoningEffort',
  'providerDrafts',
] as const

function getPresetDeploymentFields(input: unknown, id: string, source: object) {
  if (!isRecord(input) || !Array.isArray(input[id])) return new Set(Object.keys(source))
  return new Set(input[id].filter((key): key is string => typeof key === 'string'))
}

function mergePresetProfileSnapshot(previous: ApiProfile, imported: ApiProfile, fields: Set<string>) {
  if (previous.provider !== imported.provider) return imported

  const patch: Partial<ApiProfile> = {}
  for (const key of PRESET_PROFILE_DEPLOYMENT_KEYS) {
    if (fields.has(key)) Object.assign(patch, { [key]: imported[key] })
  }
  return { ...previous, ...patch, id: imported.id, isDefault: imported.isDefault }
}

export function mergePresetImportedSettings(
  currentSettings: Partial<AppSettings> | unknown,
  importedSettings: Partial<AppSettings> | unknown,
  options: {
    lockPresetParams?: boolean
    dismissedPresetProfileIds?: string[]
    dismissedPresetProviderIds?: string[]
    previousPresetConfig?: PresetConfig | null
    usedPresetProfileIds?: string[]
  } = {},
): { settings: AppSettings; presetConfig: PresetConfig; migratedProfileIds: Map<string, string> } {
  const current = normalizeSettings(currentSettings)
  const importedRecord = isRecord(importedSettings) ? importedSettings : {}
  const providers = validateDeploymentProviderIds(importedRecord.customProviders)
  const { customProviderIds, nativeTransparentProviderIds } = getCustomProviderIds(providers)
  const allSourceProfileEntries = normalizeDeploymentProfileEntries(importedRecord.profiles, customProviderIds, nativeTransparentProviderIds, true).map((entry) => ({
    profile: entry.profile,
    source: entry.source,
    isDefault: entry.source.isDefault === true,
  }))
  const dismissedIds = new Set(options.dismissedPresetProfileIds ?? [])
  const dismissedProviderIds = new Set(options.dismissedPresetProviderIds ?? [])
  const sourceProfileEntries = allSourceProfileEntries.filter((entry) => !dismissedIds.has(entry.profile.id))
  const sourceProfiles = sourceProfileEntries.map((entry) => entry.profile)
  const sourceProfileIds = new Set(allSourceProfileEntries.map((entry) => entry.profile.id))
  const sourceDefaultProfileId = allSourceProfileEntries.length === 1
    ? allSourceProfileEntries[0].profile.id
    : allSourceProfileEntries.find((entry) => entry.isDefault)?.profile.id ?? null
  const usedPresetProfileIds = new Set(options.usedPresetProfileIds ?? [])
  const replacingPristineDefault = !options.previousPresetConfig?.profiles.length && sourceProfiles.length > 0
    && hasOnlyDefaultProfiles(current) && !usedPresetProfileIds.has(current.activeProfileId)
  const currentProvidersById = new Map(current.customProviders.map((provider) => [provider.id, provider]))
  const previousProfilesById = new Map(options.previousPresetConfig?.profiles.map((profile) => [profile.id, profile]) ?? [])
  const previousProvidersById = new Map(options.previousPresetConfig?.customProviders.map((provider) => [provider.id, provider]) ?? [])
  const nextProviders = providers.filter((provider) => !dismissedProviderIds.has(provider.id)).map((provider) => {
    const matched = currentProvidersById.get(provider.id)
    const previous = previousProvidersById.get(provider.id)
    if (matched && !previous && options.previousPresetConfig && JSON.stringify(matched) !== JSON.stringify(provider)) {
      throw new Error(`预置服务商 ID「${provider.id}」已被本地服务商使用，请修改预置服务商 ID 及其引用`)
    }
    if (!matched || options.lockPresetParams) return provider
    if (!previous || JSON.stringify(provider) === JSON.stringify(previous)) return matched
    return provider
  })
  const sourceProviderIds = new Set(providers.map((provider) => provider.id))
  const modifiedProviderIds = new Set(current.customProviders
    .filter((provider) => {
      const previous = previousProvidersById.get(provider.id)
      return previous && JSON.stringify(provider) !== JSON.stringify(previous)
    })
    .map((provider) => provider.id))
  const removableProfileIds = new Set(current.profiles
    .filter((profile) => {
      const previous = previousProfilesById.get(profile.id)
      if (!previous || sourceProfileIds.has(profile.id) || usedPresetProfileIds.has(profile.id) || modifiedProviderIds.has(profile.provider)) return false
      return getApiProfileContentKey(profile) === getApiProfileContentKey(previous)
    })
    .map((profile) => profile.id))

  const currentProfilesById = new Map(current.profiles.map((profile) => [profile.id, profile]))
  const movedProfiles = new Map<string, ApiProfile>()
  const usedIds = new Set([...sourceProfileIds, ...currentProfilesById.keys()])
  const nextProfiles = sourceProfileEntries.map((entry) => {
    const matched = replacingPristineDefault ? undefined : currentProfilesById.get(entry.profile.id)
    const normalizedProfile = {
      ...entry.profile,
      isDefault: entry.profile.id === sourceDefaultProfileId ? true : undefined,
    }
    const previous = previousProfilesById.get(entry.profile.id)
    const fields = getPresetDeploymentFields(importedRecord.presetProfileFields, entry.profile.id, entry.source)
    const importedProfile = previous
      ? mergePresetProfileSnapshot(previous, normalizedProfile, fields)
      : normalizedProfile
    if (!matched) return importedProfile
    if (!previous) {
      const conflict = matched.provider !== importedProfile.provider
        ? !dismissedProviderIds.has(importedProfile.provider)
        : !hasSameProfileTarget(matched, {
            baseUrl: fields.has('baseUrl') || options.lockPresetParams ? importedProfile.baseUrl : undefined,
            apiProxy: fields.has('apiProxy') || options.lockPresetParams ? importedProfile.apiProxy : undefined,
          })
      if (conflict) {
        // 配置与历史分开保存，重启后重试同一迁移时须得到相同 ID。
        const base = `${matched.provider}-imported-${matched.id}`
        let id = base
        for (let suffix = 2; usedIds.has(id); suffix++) id = `${base}-${suffix}`
        usedIds.add(id)
        movedProfiles.set(matched.id, { ...matched, id, isDefault: undefined })
        return importedProfile
      }
    }
    if (matched.provider !== importedProfile.provider) {
      if (options.lockPresetParams || (previous && previous.provider !== importedProfile.provider)) {
        return previous ? { ...importedProfile, apiKey: matched.apiKey } : importedProfile
      }
      return { ...matched, isDefault: importedProfile.isDefault }
    }
    if (options.lockPresetParams) return { ...importedProfile, apiKey: matched.apiKey }
    if (!previous) return {
      ...matched,
      ...(fields.has('baseUrl') ? { baseUrl: importedProfile.baseUrl } : {}),
      isDefault: importedProfile.isDefault,
      ...(fields.has('showInModelList') ? { showInModelList: importedProfile.showInModelList } : {}),
    }

    const changed: Partial<ApiProfile> = {}
    for (const key of PRESET_PROFILE_DEPLOYMENT_KEYS) {
      if (JSON.stringify(importedProfile[key]) !== JSON.stringify(previous[key])) {
        Object.assign(changed, { [key]: importedProfile[key] })
      }
    }
    return { ...matched, ...changed, isDefault: importedProfile.isDefault }
  })
  const nextProfilesById = new Map(nextProfiles.map((profile) => [profile.id, profile]))
  const profiles = replacingPristineDefault
    ? nextProfiles
    : [
        ...current.profiles
          .filter((profile) => !removableProfileIds.has(profile.id))
          .map((profile) => movedProfiles.get(profile.id) ?? nextProfilesById.get(profile.id) ?? (profile.isDefault ? { ...profile, isDefault: undefined } : profile)),
        ...nextProfiles.filter((profile) => movedProfiles.has(profile.id) || !currentProfilesById.has(profile.id)),
      ]
  const retainedProviders = current.customProviders
    .filter((provider) => !sourceProviderIds.has(provider.id))
    .filter((provider) => {
      const previous = previousProvidersById.get(provider.id)
      const unchangedRemovedPreset = previous && JSON.stringify(provider) === JSON.stringify(previous)
      return !unchangedRemovedPreset || profiles.some((profile) => profile.provider === provider.id)
    })
  const customProviders = [...nextProviders, ...retainedProviders]
  const presetProviders = [...providers]
  for (const provider of options.previousPresetConfig?.customProviders ?? []) {
    if (!sourceProviderIds.has(provider.id) && customProviders.some((item) => item.id === provider.id)) presetProviders.push(provider)
  }
  const presetProfiles: ApiProfile[] = allSourceProfileEntries.map((entry) => {
    const normalizedProfile = {
      ...entry.profile,
      isDefault: entry.profile.id === sourceDefaultProfileId ? true : undefined,
    }
    const previous = previousProfilesById.get(entry.profile.id)
    if (!previous) return normalizedProfile
    const fields = getPresetDeploymentFields(importedRecord.presetProfileFields, entry.profile.id, entry.source)
    return mergePresetProfileSnapshot(previous, normalizedProfile, fields)
  })
  for (const profile of options.previousPresetConfig?.profiles ?? []) {
    if (!sourceProfileIds.has(profile.id) && profiles.some((item) => item.id === profile.id)) presetProfiles.push(profile)
  }

  const agent = normalizePresetAgent(importedRecord.agent, allSourceProfileEntries.map((entry) => entry.profile))
  const previousAgentSettings = getPresetAgentSettings(options.previousPresetConfig?.agent)
  const agentSettings = Object.fromEntries(Object.entries(getPresetAgentSettings(agent))
    .filter(([key, value]) => options.lockPresetParams || value !== previousAgentSettings[key as keyof AppSettings]))

  return {
    migratedProfileIds: new Map([...movedProfiles].map(([id, profile]) => [id, profile.id])),
    settings: normalizeSettings({
      ...current,
      agentTextProfileId: movedProfiles.get(current.agentTextProfileId ?? '')?.id ?? current.agentTextProfileId,
      agentImageProfileId: movedProfiles.get(current.agentImageProfileId ?? '')?.id ?? current.agentImageProfileId,
      ...agentSettings,
      customProviders,
      profiles,
      activeProfileId: replacingPristineDefault ? sourceDefaultProfileId ?? nextProfiles[0].id : movedProfiles.get(current.activeProfileId)?.id ?? current.activeProfileId,
    }),
    presetConfig: {
      customProviders: presetProviders,
      profiles: presetProfiles,
      ...(agent ? { agent } : {}),
    },
  }
}
