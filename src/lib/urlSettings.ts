import type { ApiProfile, AppSettings } from '../types'
import { supportsResponsesApi } from '../domain/image/modelCatalog'
import { normalizeCustomProviderDefinitions, validateCustomProviderIds } from '../providers/customProviderSchema'
import { getProfileOptions, isBuiltInProvider } from '../providers/providerOptions'
import { hasSameProfileTarget, normalizeProfileBaseUrl, normalizeReasoningEffort, normalizeStreamPartialImages, parseProfileQuery } from './defaultApiUrl'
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
import { t } from '../i18n'
import { getPresetProfile, isPresetConfigOnlyEnabled, isPresetConfigParamsLocked, isPresetProfile, isPresetProfileLocked } from './presetConfig'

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
          throw new Error(t('settingsMessages.sharedConfigReferencesUnknownProvider', { provider: profile.provider }))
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

function ensureUrlSettingsProfileIds(value: { profiles?: unknown, customProviders?: unknown } | null, current: AppSettings, query?: Partial<ApiProfile>) {
  if (!Array.isArray(value?.profiles)) return value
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
      const hasName = typeof profile.name === 'string' && Boolean(profile.name.trim())
      const defaultName = t('providers.urlParamConfiguration')
      if (typeof profile.id === 'string' && profile.id.trim() && !emittedIds.has(profile.id.trim())) {
        const id = profile.id.trim()
        emittedIds.add(id)
        const existing = !hasName ? current.profiles.find((saved) => saved.id === id) : undefined
        return { ...profile, id, ...(!hasName && { name: existing?.name ?? defaultName }) }
      }
      if (typeof profile.id !== 'string' || !profile.id.trim()) {
        const normalized = normalizeSettings({ customProviders: value.customProviders, profiles: [profile] }).profiles[0]
        const contentKey = query
          ? getApiProfileDedupKey
          : (item: ApiProfile) => getApiProfileContentKey(hasName ? item : { ...item, name: '' })
        const key = contentKey(normalized)
        const existing = current.profiles.find((saved) =>
          !explicitIds.has(saved.id) && !emittedIds.has(saved.id)
          && (!query?.name || saved.name.trim() === query.name) && contentKey(saved) === key)
        if (existing) {
          emittedIds.add(existing.id)
          return { ...profile, id: existing.id, ...(!hasName && { name: existing.name }) }
        }
      }
      return {
        ...profile,
        id: createImportedProfileId(typeof profile.provider === 'string' ? profile.provider : 'openai', usedIds),
        ...(!hasName && { name: defaultName }),
      }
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

function conflictsWithLockedPreset(id: string, target: Record<string, unknown> | URLSearchParams | undefined) {
  const preset = isPresetConfigParamsLocked() && getPresetProfile(id)
  if (!preset || !target) return false
  const { provider, baseUrl, apiProxy } = target instanceof URLSearchParams
    ? { provider: target.get('provider'), baseUrl: target.get('apiUrl'), apiProxy: undefined }
    : target
  if ((provider != null && typeof provider !== 'string') || (baseUrl != null && typeof baseUrl !== 'string')
    || (apiProxy != null && typeof apiProxy !== 'boolean')) return true
  return !hasSameProfileTarget(preset, { provider: provider ?? undefined, baseUrl: baseUrl ?? undefined, apiProxy: apiProxy ?? (baseUrl != null ? false : undefined) }, 'link')
}

function buildPresetConfigOnlySettingsFromUrlParams(settings: AppSettings, searchParams: URLSearchParams, importedSettings: ReturnType<typeof getUrlSettingsPayload>): Partial<AppSettings> {
  const apiKeyOnly = isPresetConfigParamsLocked()
  const profiles = Array.isArray(importedSettings?.profiles) ? importedSettings.profiles.filter(isRecord) : []
  let id = searchParams.get('profileId')?.trim()
  let identified: Record<string, unknown> | undefined
  for (const profile of profiles) {
    if (profile.id == null || profile.id === '') continue
    if (typeof profile.id !== 'string') return {}
    const profileId = profile.id.trim()
    if (!profileId) continue
    if (identified || (id && id !== profileId)) return {}
    id = profileId
    identified = profile
  }
  const targetProfile = settings.profiles.find((profile) => profile.id === (id || settings.activeProfileId))
  const requestedProvider = searchParams.get('provider')
  if (!targetProfile || !isPresetProfile(targetProfile.id) || (requestedProvider !== null && requestedProvider !== targetProfile.provider)) return {}

  const supportsResponses = supportsResponsesApi(targetProfile.provider)
  const patch: Partial<typeof targetProfile> = {}
  const matched = identified ?? profiles.find((item) => item.provider === undefined || item.provider === targetProfile.provider)
  if (requestedProvider === null && matched?.provider === undefined && apiKeyOnly && !supportsResponses && searchParams.has('apiUrl') && searchParams.has('apiMode')) return {}
  if ((profiles.length && !matched) || (matched?.provider !== undefined && matched.provider !== targetProfile.provider)
    || conflictsWithLockedPreset(targetProfile.id, searchParams)
    || conflictsWithLockedPreset(targetProfile.id, matched)) return {}
  if (matched) {
    if (typeof matched.apiKey === 'string') patch.apiKey = matched.apiKey
    if (!apiKeyOnly) {
      const options = getProfileOptions(targetProfile.provider)
      if (typeof matched.name === 'string' && matched.name.trim()) patch.name = matched.name.trim()
      if (typeof matched.baseUrl === 'string') patch.baseUrl = matched.baseUrl
      if (typeof matched.model === 'string' && matched.model.trim()) patch.model = matched.model.trim()
      if (typeof matched.imageGenerationModel === 'string') patch.imageGenerationModel = matched.imageGenerationModel.trim()
      if (options.supportsSvgModel && typeof matched.svgModel === 'string') patch.svgModel = matched.svgModel.trim() || undefined
      if (options.supportsSvgOptions && matched.svgReasoningEffort !== undefined) {
        patch.svgReasoningEffort = normalizeReasoningEffort(matched.svgReasoningEffort)
      }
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
      }
      if (options.reasoningEffort && matched.reasoningEffort !== undefined) {
        patch.reasoningEffort = normalizeReasoningEffort(matched.reasoningEffort)
      }
      if (options.streaming && typeof matched.streamImages === 'boolean') {
        patch.streamImages = matched.streamImages
      }
      if (options.streamPartialImages && matched.streamPartialImages !== undefined) {
        patch.streamPartialImages = normalizeStreamPartialImages(matched.streamPartialImages)
      }
    }
  }

  const query = parseProfileQuery(searchParams, targetProfile.provider)
  if (!apiKeyOnly) Object.assign(patch, query)
  else if (query.apiKey !== undefined) patch.apiKey = query.apiKey

  if (patch.apiKey === undefined && !hasSameProfileTarget(targetProfile, patch)) patch.apiKey = ''
  if (Object.keys(patch).length === 0 && !id) return {}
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

function mergeUrlSettings(current: AppSettings, imported: unknown, query?: Partial<ApiProfile>) {
  const merged = mergeImportedSettings(current, imported, { keepInitialProfile: Boolean(query) })
  // 分享链接只导入 API 配置，复用配置时保留本地默认标记。
  return activateFirstImportedProfile(normalizeSettings({
    ...current,
    customProviders: merged.customProviders,
    profiles: merged.profiles.map((profile) => {
      const existing = current.profiles.find((item) => item.id === profile.id)
      if (existing && !query && isPresetProfileLocked(existing.id)) {
        return { ...existing, apiKey: profile.apiKey, selectedModel: profile.selectedModel }
      }
      return existing && (query || getApiProfileContentKey(existing) === getApiProfileContentKey(profile)) ? existing : profile
    }),
  }), imported)
}

function buildRegularSettingsFromUrlParams(current: AppSettings, searchParams: URLSearchParams, importedSettings: ReturnType<typeof ensureUrlSettingsProfileIds>, missingKeys: Set<string>): Partial<AppSettings> {
  const importedProfiles = Array.isArray(importedSettings?.profiles) ? importedSettings.profiles : []
  if (importedProfiles.some((item) => isRecord(item) && typeof item.id === 'string'
    && conflictsWithLockedPreset(item.id, item))) return {}
  const settings = importedSettings ? mergeUrlSettings(current, importedSettings) : current
  function updateProfile(id: string, patch: Partial<ApiProfile>) {
    if (patch.apiKey !== undefined) missingKeys.delete(id)
    return updateUrlProfile(settings, id, patch)
  }
  const id = searchParams.get('profileId')?.trim()
  const target = settings.profiles.find((profile) => profile.id === id)
  const requested = searchParams.get('provider')
  const explicit = isBuiltInProvider(requested) ? requested : undefined
  // JSON 只含一个配置时，附带的平铺参数用于该配置；单独的 Key 可更新当前锁定预置。
  const keyOnly = !importedSettings && !requested && searchParams.has('apiKey')
    && URL_SETTING_KEYS.every((key) => key === 'apiKey' || !searchParams.has(key))
  const queryTargetId = id || (importedProfiles.length === 1 || keyOnly ? settings.activeProfileId : undefined)
  if (queryTargetId && isPresetProfileLocked(queryTargetId)) {
    if (conflictsWithLockedPreset(queryTargetId, searchParams)) return {}
    const apiKey = searchParams.get('apiKey')
    return updateProfile(queryTargetId, apiKey === null ? {} : { apiKey: apiKey.trim() })
  }

  if (requested !== null && !explicit) return importedSettings == null ? {} : settings
  const legacyTarget = !explicit && target && !supportsResponsesApi(target.provider) ? target : undefined
  const provider = explicit ?? (legacyTarget ? 'openai' : target?.provider ?? 'openai')
  const patch = parseProfileQuery(searchParams, provider)

  // 旧链接仅用 profileId 更新非 Responses 配置的可选项，连接参数仍按 OpenAI 链接解释。
  if (legacyTarget) {
    const optional = parseProfileQuery(searchParams, legacyTarget.provider)
    delete optional.baseUrl
    delete optional.apiProxy
    delete optional.apiKey
    delete optional.name
    delete optional.model
    if (Object.keys(optional).length || 'responseFormatB64Json' in patch || 'svgReasoningEffort' in patch
      || (legacyTarget.provider !== 'fal' && patch.codexCli !== undefined)) {
      return updateProfile(legacyTarget.id, optional)
    }
  }
  if (!explicit && !Object.keys(patch).length) return importedSettings == null ? {} : settings
  // 链接已含 ?settings= 且未指定 profileId 时，不额外新建 OpenAI 配置；仅在目标唯一且服务商匹配时合并平铺参数。
  if (importedSettings && !id) {
    const importedTarget = importedProfiles.length === 1 ? settings.profiles.find((item) => item.id === settings.activeProfileId) : undefined
    if (!importedTarget || (explicit && explicit !== importedTarget.provider)) return settings
    const mergedPatch = parseProfileQuery(searchParams, importedTarget.provider)
    return Object.keys(mergedPatch).length ? updateProfile(importedTarget.id, mergedPatch) : settings
  }
  if (!id && !explicit && Object.keys(patch).length === 1 && patch.transparentBackgroundMethod) {
    return updateProfile(settings.activeProfileId, patch)
  }
  if (target && (explicit || target.provider === provider)) {
    if (explicit && explicit !== target.provider) {
      return updateProfile(target.id, { ...switchApiProfileProvider(target, explicit), ...patch })
    }
    if (explicit) patch.baseUrl ??= normalizeProfileBaseUrl(explicit, target.baseUrl)
    return updateProfile(target.id, patch)
  }

  const apiMode = patch.apiMode ?? 'images'
  const defaults = provider === 'openai'
    ? createDefaultOpenAIProfile({ apiMode, model: getDefaultModelForMode(apiMode) })
    : { apiKey: '', apiProxy: false, ...(supportsResponsesApi(provider) ? { imageGenerationModel: DEFAULT_IMAGES_MODEL } : {}) }
  const profile = { ...defaults, provider, name: t('providers.urlParamConfiguration'), ...patch, id }
  if (target) return updateProfile(target.id, { ...normalizeApiProfile(profile), isDefault: target.isDefault })
  return mergeUrlSettings(settings, ensureUrlSettingsProfileIds({ profiles: [profile] }, settings, patch), patch)
}

export { getProfileUnsupportedModelWarnings, type UnsupportedProfileModelWarning } from './modelSupportHelpers'

export function buildSettingsFromUrlParams(currentSettings: Partial<AppSettings> | unknown, searchParams: URLSearchParams): Partial<AppSettings> {
  const current = normalizeSettings(currentSettings)
  const payload = getUrlSettingsPayload(searchParams)
  if (isPresetConfigOnlyEnabled()) return buildPresetConfigOnlySettingsFromUrlParams(current, searchParams, payload)
  const id = searchParams.get('profileId')?.trim()
  if (id && isPresetProfileLocked(id) && Array.isArray(payload?.profiles) && payload.profiles.length === 1) {
    const profile = payload.profiles[0]
    if (isRecord(profile) && !(typeof profile.id === 'string' && profile.id.trim())) payload.profiles = [{ ...profile, id }]
  }
  const imported = ensureUrlSettingsProfileIds(payload, current)
  const missingKeys = new Set<string>()
  if (Array.isArray(imported?.profiles)) {
    for (const profile of imported.profiles) {
      if (isRecord(profile) && typeof profile.id === 'string' && profile.apiKey === undefined) missingKeys.add(profile.id)
    }
  }
  const patch = buildRegularSettingsFromUrlParams(current, searchParams, imported, missingKeys)
  if (!patch.profiles || !missingKeys.size) return patch
  // JSON 和平铺参数都生效后，才按最终连接目标复用本地 Key。
  const profiles = patch.profiles.map((profile) => {
    const saved = missingKeys.has(profile.id) && current.profiles.find((item) => item.id === profile.id)
    return saved && saved.apiKey && hasSameProfileTarget(saved, profile) ? { ...profile, apiKey: saved.apiKey } : profile
  })
  return normalizeSettings({ ...patch, profiles })
}
