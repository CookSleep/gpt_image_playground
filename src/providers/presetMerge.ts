import type { AgentApiConfigMode, ApiProfile, AppSettings, CustomProviderDefinition, PresetAgentConfig, PresetConfig } from '../types'
import { isRecord } from '../lib/isRecord'
import { normalizeDeploymentProfileEntries, normalizeSettings, validateDeploymentProviderIds } from '../store/settingsSchema'
import {
  getCustomProviderDedupKey,
  getCustomProviderIds,
  mergeImportedCustomProviders,
  normalizeCustomProviderDefinition,
  normalizeCustomProviderDefinitions,
  validateCustomProviderTaskMappings,
} from './customProviderSchema'
import {
  createImportedProfileId,
  getApiProfileConnectionKey,
  getApiProfileContentKey,
  getApiProfileDedupKey,
  hasOnlyDefaultProfiles,
  isAgentTextApiProfile,
} from './profileConfig'

export interface ImportedProviderSettings extends PresetConfig {
  presetProfileFields?: Record<string, string[]>
}

export function normalizePresetAgent(value: unknown, profiles: ApiProfile[]): PresetAgentConfig | undefined {
  if (value === undefined) return undefined
  if (!isRecord(value)
    || (value.apiConfigMode !== undefined && value.apiConfigMode !== 'off' && value.apiConfigMode !== 'native' && value.apiConfigMode !== 'hybrid')
    || (value.textProfileId !== undefined && !profiles.some((profile) => profile.id === value.textProfileId && isAgentTextApiProfile(profile)))
    || (value.imageProfileId !== undefined && !profiles.some((profile) => profile.id === value.imageProfileId))) {
    console.warn('忽略无效的 Agent 预置配置：请检查模式及引用的配置 ID（文本配置必须使用 Responses API）')
    return undefined
  }
  return {
    ...(value.apiConfigMode !== undefined ? { apiConfigMode: value.apiConfigMode as AgentApiConfigMode } : {}),
    ...(value.textProfileId !== undefined ? { textProfileId: value.textProfileId as string } : {}),
    ...(value.imageProfileId !== undefined ? { imageProfileId: value.imageProfileId as string } : {}),
  }
}

export function getPresetAgentSettings(agent: PresetAgentConfig | undefined): Partial<AppSettings> {
  return {
    ...(agent?.apiConfigMode !== undefined ? { agentApiConfigMode: agent.apiConfigMode } : {}),
    ...(agent?.textProfileId !== undefined ? { agentTextProfileId: agent.textProfileId } : {}),
    ...(agent?.imageProfileId !== undefined ? { agentImageProfileId: agent.imageProfileId } : {}),
  }
}

function stripMarkdownCodeFence(text: string): string {
  const trimmed = text.trim()
  const match = trimmed.match(/^```[^\r\n]*\r?\n([\s\S]*?)\r?\n```$/)
  return match ? match[1].trim() : trimmed
}

export function importCustomProviderSettingsFromJson(
  jsonText: string,
  existingProviders: CustomProviderDefinition[] = [],
  options: { deploymentConfig?: boolean } = {},
): ImportedProviderSettings {
  let parsed: unknown
  try {
    parsed = JSON.parse(stripMarkdownCodeFence(jsonText))
  } catch {
    throw new Error('JSON 格式无效')
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('JSON 根节点必须是对象')
  }

  const record = parsed as Record<string, unknown>

  // 包裹结构：profiles 可独立于自定义服务商配置导入。
  if (Array.isArray(record.profiles) || Array.isArray(record.customProviders)) {
    if (options.deploymentConfig) validateDeploymentProviderIds(record.customProviders)
    const customProviders = normalizeCustomProviderDefinitions(record.customProviders)
    if (!options.deploymentConfig && Array.isArray(record.customProviders) && record.customProviders.length > 0 && !customProviders.length) {
      throw new Error('customProviders 数组中没有有效的服务商配置')
    }
    validateCustomProviderTaskMappings(customProviders)
    const { customProviderIds, nativeTransparentProviderIds } = getCustomProviderIds(customProviders)
    const profileEntries = normalizeDeploymentProfileEntries(record.profiles, customProviderIds, nativeTransparentProviderIds, options.deploymentConfig)
    const profiles = profileEntries.map((entry) => entry.profile)
    if (!options.deploymentConfig) return { customProviders, profiles }

    const agent = normalizePresetAgent(record.agent, profiles)
    return {
      customProviders,
      profiles,
      ...(agent ? { agent } : {}),
      ...(profileEntries.length
        ? { presetProfileFields: Object.fromEntries(profileEntries.map((entry) => [entry.profile.id, Object.keys(entry.source)])) }
        : {}),
    }
  }

  // 单个 Manifest 对象：{name, submit, ...}
  if (options.deploymentConfig) validateDeploymentProviderIds([parsed])
  const usedIds = new Set(existingProviders.map((provider) => provider.id))
  const direct = normalizeCustomProviderDefinition(parsed, usedIds)
  if (direct) {
    validateCustomProviderTaskMappings([direct])
    return { customProviders: [direct], profiles: [] }
  }

  throw new Error('无法识别该 JSON。请粘贴自定义服务商配置。')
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
  options: { preserveInternalIds?: boolean } = {},
): AppSettings {
  const current = normalizeSettings(currentSettings)
  const normalizedImported = normalizeSettings(importedSettings)
  const imported = normalizeSettings({
    ...normalizedImported,
    customProviders: normalizedImported.customProviders,
    profiles: normalizedImported.profiles.map((profile) => ({
      ...profile,
      isDefault: undefined,
    })),
  })

  if (options.preserveInternalIds) {
    if (hasOnlyDefaultProfiles(current)) return imported

    const customProviders = [...current.customProviders]
    for (const provider of imported.customProviders) {
      const idx = customProviders.findIndex((item) => item.id === provider.id)
      if (idx >= 0) customProviders[idx] = provider
      else customProviders.push(provider)
    }
    const profiles = [...current.profiles]
    for (const profile of imported.profiles) {
      const idx = profiles.findIndex((item) => item.id === profile.id)
      if (idx >= 0) profiles[idx] = profile
      else profiles.push(profile)
    }
    return normalizeSettings({ ...current, customProviders, profiles, activeProfileId: current.activeProfileId })
  }

  if (hasOnlyDefaultProfiles(current)) {
    return imported
  }

  const { providers: customProviders, providerIdMap } = mergeImportedCustomProviders(current.customProviders, imported.customProviders)
  const profiles = [...current.profiles]
  const hasProfileArray = isRecord(importedSettings) && Array.isArray(importedSettings.profiles)
  for (const importedProfile of imported.profiles) {
    const mappedProfile = providerIdMap.has(importedProfile.provider)
      ? { ...importedProfile, provider: providerIdMap.get(importedProfile.provider) ?? importedProfile.provider }
      : importedProfile
    const profile = hasProfileArray
      ? mappedProfile
      : { ...mappedProfile, id: createImportedProfileId(mappedProfile.provider, new Set(profiles.map((item) => item.id))) }
    const sameIdIdx = profiles.findIndex((item) => item.id === profile.id)
    if (sameIdIdx >= 0) {
      profiles[sameIdIdx] = profile
      continue
    }
    profiles.push(profile)
  }

  return normalizeSettings({
    ...current,
    customProviders,
    profiles,
    activeProfileId: current.activeProfileId,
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
): { settings: AppSettings; presetConfig: PresetConfig } {
  const importedRecord = isRecord(importedSettings) ? importedSettings : {}
  validateDeploymentProviderIds(importedRecord.customProviders)
  const normalizedImported = normalizeSettings(importedSettings)
  const current = normalizeSettings(currentSettings)
  const { customProviderIds, nativeTransparentProviderIds } = getCustomProviderIds(normalizedImported.customProviders)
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
  const replacingPristineDefault = !options.previousPresetConfig?.profiles.length && sourceProfiles.length > 0 && hasOnlyDefaultProfiles(current)
  const currentProvidersById = new Map(current.customProviders.map((provider) => [provider.id, provider]))
  const previousProfilesById = new Map(options.previousPresetConfig?.profiles.map((profile) => [profile.id, profile]) ?? [])
  const previousProvidersById = new Map(options.previousPresetConfig?.customProviders.map((provider) => [provider.id, provider]) ?? [])
  const nextProviders = normalizedImported.customProviders.filter((provider) => !dismissedProviderIds.has(provider.id)).map((provider) => {
    const matched = currentProvidersById.get(provider.id)
    const previous = previousProvidersById.get(provider.id)
    if (!matched || options.lockPresetParams) return provider
    if (!previous || JSON.stringify(provider) === JSON.stringify(previous)) return matched
    return provider
  })
  const sourceProviderIds = new Set(normalizedImported.customProviders.map((provider) => provider.id))
  const usedPresetProfileIds = new Set(options.usedPresetProfileIds ?? [])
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
    if (options.lockPresetParams) return { ...importedProfile, apiKey: matched.apiKey }
    if (!previous) return {
      ...matched,
      baseUrl: importedProfile.baseUrl,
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
          .map((profile) => nextProfilesById.get(profile.id) ?? (profile.isDefault ? { ...profile, isDefault: undefined } : profile)),
        ...nextProfiles.filter((profile) => !currentProfilesById.has(profile.id)),
      ]
  const retainedProviders = current.customProviders
    .filter((provider) => !sourceProviderIds.has(provider.id))
    .filter((provider) => {
      const previous = previousProvidersById.get(provider.id)
      const unchangedRemovedPreset = previous && JSON.stringify(provider) === JSON.stringify(previous)
      return !unchangedRemovedPreset || profiles.some((profile) => profile.provider === provider.id)
    })
  const customProviders = [...nextProviders, ...retainedProviders]
  const presetProviders = [...normalizedImported.customProviders]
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
    settings: normalizeSettings({
      ...current,
      ...agentSettings,
      customProviders,
      profiles,
      activeProfileId: replacingPristineDefault ? sourceDefaultProfileId ?? nextProfiles[0].id : current.activeProfileId,
    }),
    presetConfig: {
      customProviders: presetProviders,
      profiles: presetProfiles,
      ...(agent ? { agent } : {}),
    },
  }
}
