import type { ApiProfile, AppSettings } from '../types'
import { supportsResponsesApi } from '../domain/image/modelCatalog'
import { normalizeCustomProviderDefinitions, validateCustomProviderIds } from '../providers/customProviderSchema'
import { isBuiltInProvider } from '../providers/providerOptions'
import { normalizeProfileBaseUrl, normalizeReasoningEffort, normalizeStreamPartialImages, parseProfileQuery } from './defaultApiUrl'
import {
  DEFAULT_IMAGES_MODEL,
  createDefaultOpenAIProfile,
  createImportedProfileId,
  getDefaultModelForMode,
  normalizeApiProfile,
  switchApiProfileProvider,
  getApiProfileContentKey,
  getApiProfileDedupKey,
} from '../providers/profileConfig'
import { findEquivalentApiProfile, mergeImportedSettings } from '../providers/presetMerge'
import { normalizeSettings } from '../store/settingsSchema'
import { isRecord } from './isRecord'
import { isPresetConfigOnlyEnabled, isPresetConfigParamsLocked, isPresetProfile } from './presetConfig'

const URL_SETTING_KEYS = ['settings', 'profileId', 'apiUrl', 'apiKey', 'codexCli', 'apiMode', 'model', 'imageGenerationModel', 'profileName', 'reasoningEffort', 'streamImages', 'streamPartialImages', 'transparentBackgroundMethod', 'svgModel', 'svgReasoningEffort', 'responseFormatB64Json', 'showInModelList', 'timeout']

export function getUrlSettingsPayload(searchParams: URLSearchParams, validate = true) {
  const raw = searchParams.get('settings')
  if (!raw) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  const value = isRecord(parsed) && 'settings' in parsed ? parsed.settings : parsed
  if (!isRecord(value)) return null
  if (validate) {
    validateCustomProviderIds(value.customProviders)
    if (!isPresetConfigOnlyEnabled() && Array.isArray(value.profiles)) {
      const providers = normalizeCustomProviderDefinitions(value.customProviders)
      for (const profile of value.profiles) {
        if (isRecord(profile) && typeof profile.provider === 'string' && !isBuiltInProvider(profile.provider)
          && !providers.some((p) => p.id === profile.provider)) {
          throw new Error(`分享配置引用了不存在的服务商「${profile.provider}」`)
        }
      }
    }
  }
  return { customProviders: value.customProviders, profiles: value.profiles }
}

export function getExplicitUrlSettingsIds(searchParams: URLSearchParams) {
  const providerIds = new Set<string>()
  const profileIds = new Set<string>()
  const payload = getUrlSettingsPayload(searchParams)
  if (Array.isArray(payload?.customProviders)) {
    for (const item of payload.customProviders) {
      if (isRecord(item) && typeof item.id === 'string' && item.id.trim()) providerIds.add(item.id.trim())
    }
  }
  if (Array.isArray(payload?.profiles)) {
    for (const item of payload.profiles) {
      if (isRecord(item) && typeof item.id === 'string' && item.id.trim()) profileIds.add(item.id.trim())
    }
  }
  const profileId = searchParams.get('profileId')?.trim()
  if (profileId) profileIds.add(profileId)
  return { providerIds: [...providerIds], profileIds: [...profileIds] }
}

function ensureUrlSettingsProfileIds(value: unknown, current: AppSettings, query?: Partial<ApiProfile>) {
  if (!isRecord(value) || !Array.isArray(value.profiles)) return value
  const usedIds = new Set(current.profiles.map((profile) => profile.id))
  const explicitIds = new Set<string>()
  const emittedIds = new Set<string>()
  for (const item of value.profiles) {
    const id = isRecord(item) && typeof item.id === 'string' ? item.id.trim() : ''
    if (id) {
      usedIds.add(id)
      explicitIds.add(id)
    }
  }
  return {
    ...value,
    profiles: value.profiles.map((profile) => {
      if (!isRecord(profile)) return profile
      if (typeof profile.id === 'string' && profile.id.trim() && !emittedIds.has(profile.id.trim())) {
        emittedIds.add(profile.id.trim())
        return { ...profile, id: profile.id.trim() }
      }
      if (typeof profile.id !== 'string' || !profile.id.trim()) {
        const normalized = normalizeSettings({ customProviders: value.customProviders, profiles: [profile] }).profiles[0]
        const contentKey = query ? getApiProfileDedupKey : getApiProfileContentKey
        const key = contentKey(normalized)
        const existing = current.profiles.find((saved) =>
          !explicitIds.has(saved.id) && !emittedIds.has(saved.id)
          && (!query?.name || saved.name.trim() === query.name) && contentKey(saved) === key)
        if (existing) {
          emittedIds.add(existing.id)
          return { ...profile, id: existing.id }
        }
      }
      return { ...profile, id: createImportedProfileId(typeof profile.provider === 'string' ? profile.provider : 'openai', usedIds) }
    }),
  }
}

export function activateFirstImportedProfile(settings: AppSettings, importedSettings: unknown): AppSettings {
  if (!importedSettings || typeof importedSettings !== 'object' || Array.isArray(importedSettings)) return settings

  const record = importedSettings as Record<string, unknown>
  if (!Array.isArray(record.profiles) || record.profiles.length === 0) return settings

  const imported = normalizeSettings({
    customProviders: record.customProviders,
    profiles: record.profiles,
  })
  const importedProfile = imported.profiles[0]
  const importedById = settings.profiles.find((profile) => profile.id === importedProfile.id)
  if (importedById) return normalizeSettings({ ...settings, activeProfileId: importedById.id })
  const activeProfile = findEquivalentApiProfile(settings, importedProfile, imported.customProviders)

  return activeProfile
    ? normalizeSettings({ ...settings, activeProfileId: activeProfile.id })
    : settings
}

/**
 * 仅展示预置配置模式：从 URL 参数中提取可覆盖的字段，patch 到当前活跃配置上。
 * 不新建配置、不导入自定义服务商、不切换 provider。
 */
function buildPresetConfigOnlySettingsFromUrlParams(currentSettings: Partial<AppSettings> | unknown, searchParams: URLSearchParams, apiKeyOnly = false): Partial<AppSettings> {
  const settings = normalizeSettings(currentSettings)
  const requestedProfileId = searchParams.get('profileId')?.trim() ?? ''
  const requestedProfile = requestedProfileId && isPresetProfile(requestedProfileId)
    ? settings.profiles.find((profile) => profile.id === requestedProfileId)
    : undefined
  if (requestedProfileId && !requestedProfile) return {}
  const targetProfile = requestedProfile ?? settings.profiles.find((profile) => profile.id === settings.activeProfileId) ?? settings.profiles[0]
  const requestedProvider = searchParams.get('provider')
  if (!targetProfile || (requestedProvider !== null && requestedProvider !== targetProfile.provider)) return {}

  const supportsResponses = supportsResponsesApi(targetProfile.provider)
  if (requestedProvider === null && apiKeyOnly && !supportsResponses && searchParams.has('apiUrl') && searchParams.has('apiMode')) return {}
  const patch: Partial<typeof targetProfile> = {}

  // 从 ?settings= JSON 中提取同 provider 的 profile 字段
  const importedSettings = ensureUrlSettingsProfileIds(getUrlSettingsPayload(searchParams), settings)
  const matched = isRecord(importedSettings) && Array.isArray(importedSettings.profiles)
    ? importedSettings.profiles.find((item) => isRecord(item) && (!requestedProfile || item.id === requestedProfile.id)
        && (item.provider === undefined || item.provider === targetProfile.provider))
    : undefined
  if (isRecord(matched)) {
    if (typeof matched.apiKey === 'string') patch.apiKey = matched.apiKey
    if (!apiKeyOnly) {
      if (typeof matched.name === 'string' && matched.name.trim()) patch.name = matched.name.trim()
      if (typeof matched.baseUrl === 'string') patch.baseUrl = matched.baseUrl
      if (typeof matched.model === 'string' && matched.model.trim()) patch.model = matched.model.trim()
      if (typeof matched.imageGenerationModel === 'string') patch.imageGenerationModel = matched.imageGenerationModel.trim()
      if (typeof matched.svgModel === 'string') patch.svgModel = matched.svgModel.trim() || undefined
      if (matched.svgReasoningEffort !== undefined) patch.svgReasoningEffort = normalizeReasoningEffort(matched.svgReasoningEffort)
      if (typeof matched.showInModelList === 'boolean') patch.showInModelList = matched.showInModelList
      if (typeof matched.timeout === 'number' && Number.isFinite(matched.timeout)) patch.timeout = matched.timeout
      if (typeof matched.apiProxy === 'boolean') patch.apiProxy = matched.apiProxy
      if (typeof matched.responseFormatB64Json === 'boolean') patch.responseFormatB64Json = matched.responseFormatB64Json
      if (matched.transparentBackgroundMethod === 'api' || matched.transparentBackgroundMethod === 'local') {
        patch.transparentBackgroundMethod = matched.transparentBackgroundMethod
      }
      if (targetProfile.provider !== 'fal' && typeof matched.codexCli === 'boolean') patch.codexCli = matched.codexCli
      if (supportsResponses) {
        if (matched.apiMode === 'images' || matched.apiMode === 'responses') patch.apiMode = matched.apiMode
        if (matched.reasoningEffort !== undefined) patch.reasoningEffort = normalizeReasoningEffort(matched.reasoningEffort)
        if (typeof matched.streamImages === 'boolean') patch.streamImages = matched.streamImages
        if (matched.streamPartialImages !== undefined) patch.streamPartialImages = normalizeStreamPartialImages(matched.streamPartialImages)
      }
    }
  }

  const query = parseProfileQuery(searchParams, targetProfile.provider)
  if (!apiKeyOnly) Object.assign(patch, query)
  else if (query.apiKey !== undefined) patch.apiKey = query.apiKey

  if (Object.keys(patch).length === 0 && !requestedProfile) return {}
  return updateUrlProfile(settings, targetProfile.id, patch)
}

function updateUrlProfile(settings: AppSettings, id: string, patch: Partial<ApiProfile>) {
  return normalizeSettings({
    ...settings,
    profiles: settings.profiles.map((profile) => profile.id === id ? { ...profile, ...patch } : profile),
    activeProfileId: id,
  })
}

export function hasUrlSettingParams(searchParams: URLSearchParams) {
  return isBuiltInProvider(searchParams.get('provider')) || URL_SETTING_KEYS.some((key) => searchParams.has(key))
}

export function clearUrlSettingParams(searchParams: URLSearchParams) {
  for (const key of URL_SETTING_KEYS) searchParams.delete(key)
  if (isBuiltInProvider(searchParams.get('provider'))) searchParams.delete('provider')
}

function mergeUrlSettings(current: AppSettings, payload: unknown, query?: Partial<ApiProfile>) {
  const imported = ensureUrlSettingsProfileIds(payload, current, query)
  const merged = mergeImportedSettings(current, imported, { keepInitialProfile: Boolean(query) })
  // 分享链接只导入 API 配置，复用配置时保留本地默认标记。
  return activateFirstImportedProfile(normalizeSettings({
    ...current,
    customProviders: merged.customProviders,
    profiles: merged.profiles.map((profile) => {
      const existing = current.profiles.find((item) => item.id === profile.id)
      return existing && (query || getApiProfileContentKey(existing) === getApiProfileContentKey(profile)) ? existing : profile
    }),
  }), imported)
}

function buildRegularSettingsFromUrlParams(currentSettings: Partial<AppSettings> | unknown, searchParams: URLSearchParams): Partial<AppSettings> {
  const current = normalizeSettings(currentSettings)
  const importedSettings = getUrlSettingsPayload(searchParams)
  const settings = importedSettings ? mergeUrlSettings(current, importedSettings) : current
  const id = searchParams.get('profileId')?.trim()
  const target = settings.profiles.find((profile) => profile.id === id)
  const requested = searchParams.get('provider')
  const explicit = isBuiltInProvider(requested) ? requested : undefined
  if (requested !== null && !explicit) return importedSettings == null ? {} : settings
  const legacyTarget = !explicit && target && !supportsResponsesApi(target.provider) ? target : undefined
  const provider = explicit ?? (legacyTarget ? 'openai' : target?.provider ?? 'openai')
  const patch = parseProfileQuery(searchParams, provider)

  // 锁定预置配置不允许通过 URL 切换服务商，避免将错误服务商的凭据写入锁定目标。
  if (target && isPresetConfigParamsLocked() && isPresetProfile(target.id) && explicit && explicit !== target.provider) {
    return importedSettings == null ? {} : settings
  }

  // 旧链接仅用 profileId 更新非 Responses 配置的可选项，连接参数仍按 OpenAI 链接解释。
  if (legacyTarget) {
    const optional = parseProfileQuery(searchParams, legacyTarget.provider)
    delete optional.baseUrl
    delete optional.apiKey
    delete optional.name
    delete optional.model
    if (Object.keys(optional).length || 'responseFormatB64Json' in patch || 'svgReasoningEffort' in patch
      || (legacyTarget.provider !== 'fal' && patch.codexCli !== undefined)) {
      return updateUrlProfile(settings, legacyTarget.id, optional)
    }
  }
  if (!explicit && !Object.keys(patch).length) return importedSettings == null ? {} : settings
  // 链接已含 ?settings= 且未指定 profileId 时，不额外新建 OpenAI 配置；仅在目标唯一且服务商匹配时合并平铺参数。
  if (importedSettings && !id) {
    const importedProfiles = isRecord(importedSettings) && Array.isArray(importedSettings.profiles) ? importedSettings.profiles : []
    const importedTarget = importedProfiles.length === 1 ? settings.profiles.find((item) => item.id === settings.activeProfileId) : undefined
    if (!importedTarget || (explicit && explicit !== importedTarget.provider)) return settings
    const mergedPatch = parseProfileQuery(searchParams, importedTarget.provider)
    return Object.keys(mergedPatch).length ? updateUrlProfile(settings, importedTarget.id, mergedPatch) : settings
  }
  if (!id && !explicit && Object.keys(patch).length === 1 && patch.transparentBackgroundMethod) {
    return updateUrlProfile(settings, settings.activeProfileId, patch)
  }
  if (target && (explicit || target.provider === provider)) {
    if (explicit && explicit !== target.provider) {
      return updateUrlProfile(settings, target.id, { ...switchApiProfileProvider(target, explicit), apiKey: '', ...patch })
    }
    if (explicit) patch.baseUrl ??= normalizeProfileBaseUrl(explicit, target.baseUrl)
    return updateUrlProfile(settings, target.id, patch)
  }

  const apiMode = patch.apiMode ?? 'images'
  const directUrl = patch.baseUrl !== undefined ? { apiProxy: false } : {}
  const defaults = provider === 'openai'
    ? createDefaultOpenAIProfile({ apiMode, model: getDefaultModelForMode(apiMode), ...directUrl })
    : { apiKey: '', apiProxy: false, ...(supportsResponsesApi(provider) ? { imageGenerationModel: DEFAULT_IMAGES_MODEL } : {}) }
  const profile = { ...defaults, provider, name: 'URL 参数配置', ...patch, id }
  if (target) return updateUrlProfile(settings, target.id, { ...normalizeApiProfile(profile), isDefault: target.isDefault })
  return mergeUrlSettings(settings, { profiles: [profile] }, patch)
}

export function buildSettingsFromUrlParams(currentSettings: Partial<AppSettings> | unknown, searchParams: URLSearchParams): Partial<AppSettings> {
  return isPresetConfigOnlyEnabled()
    ? buildPresetConfigOnlySettingsFromUrlParams(currentSettings, searchParams, isPresetConfigParamsLocked())
    : buildRegularSettingsFromUrlParams(currentSettings, searchParams)
}
