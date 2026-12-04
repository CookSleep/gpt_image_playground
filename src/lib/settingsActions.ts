import { DEFAULT_STREAM_PARTIAL_IMAGES, type ApiProfile, type AppSettings, type CustomProviderDefinition } from '../types'
import { builtinAdapters, findProviderAdapter } from '../providers/registry'
import {
  createDefaultOpenAIProfile,
  getDefaultApiProfileId,
  switchApiProfileProvider,
} from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { normalizeCustomProviderDefinition } from '../providers/customProviderSchema'
import { normalizeStreamPartialImages } from './defaultApiUrl'
import { normalizeBaseUrl, normalizeNewApiBaseUrl, isApiProxyAvailable, isApiProxyLocked, readClientDevProxyConfig } from './devProxy'
import { isTauri } from './platform'
import {
  getDefaultPresetBaseUrl,
  getDefaultPresetProfileId,
  getPresetProfileIds,
  isPresetConfigDeletionPrevented,
  isPresetConfigOnlyEnabled,
  isPresetProvider,
  isPresetProviderDeletionPrevented,
} from './presetConfig'
import { recordSyncDeletion } from './syncStateStorage'

// 设置页与命令行共用的设置修改，结果都交给 store 的 setSettings 保存

export function newId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
}

export function isProfileApiProxyEligible(settings: AppSettings, profile: ApiProfile) {
  return findProviderAdapter(settings, profile.provider)?.features.apiProxy ?? false
}

/** 保存前整理各 API 配置：补齐空的名称、地址、模型和超时，按服务商清理不适用的选项 */
export function prepareSettingsForCommit(draft: AppSettings): AppSettings {
  const proxyConfig = readClientDevProxyConfig()
  const apiProxyAvailable = isApiProxyAvailable(proxyConfig)
  const apiProxyLocked = isApiProxyLocked(proxyConfig)
  const defaultProfileId = getDefaultPresetProfileId() ?? getDefaultApiProfileId(draft)
  const profiles = draft.profiles.map((profile) => {
    const adapter = findProviderAdapter(draft, profile.provider)
    const { defaults, features } = adapter ?? builtinAdapters.get('openai')!
    const nextApiProxy = Boolean(adapter?.features.apiProxy) && apiProxyAvailable && (apiProxyLocked || profile.apiProxy)
    const isDefault = profile.id === defaultProfileId
    const fallbackBaseUrl = isDefault && features.openAICompatible && profile.provider !== 'new-api' ? getDefaultPresetBaseUrl() : defaults.baseUrl
    const base = profile.baseUrl.trim()
    const baseUrl = features.optionalBaseUrl
      ? base.replace(/\/+$/, '') || (isDefault ? '' : defaults.baseUrl)
      : profile.provider === 'new-api' ? normalizeNewApiBaseUrl(base)
      : nextApiProxy && !base ? '' : normalizeBaseUrl(base || fallbackBaseUrl, defaults.apiVersion)
    const defaultModel = typeof defaults.defaultModel === 'string' ? defaults.defaultModel : defaults.defaultModel(profile.apiMode)
    return {
      ...profile,
      name: profile.name.trim() || (profile.id === defaultProfileId ? '默认' : '新配置'),
      baseUrl,
      model: profile.model.trim() || defaultModel,
      timeout: Number(profile.timeout) || DEFAULT_SETTINGS.timeout,
      apiProxy: isTauri ? profile.apiProxy : nextApiProxy,
      codexCli: features.codexCli ? profile.codexCli : false,
      streamImages: features.streaming ? profile.streamImages : false,
      streamPartialImages: features.streaming ? normalizeStreamPartialImages(profile.streamPartialImages) : DEFAULT_STREAM_PARTIAL_IMAGES,
    }
  })
  const fallbackProfile = createDefaultOpenAIProfile({ id: newId('openai') })
  return normalizeSettings({
    ...draft,
    profiles: profiles.length ? profiles : [fallbackProfile],
    activeProfileId: profiles.some((profile) => profile.id === draft.activeProfileId)
      ? draft.activeProfileId
      : (profiles[0]?.id ?? fallbackProfile.id),
  })
}

/** 不能删除这个 API 配置的原因；可以删除时为 null */
export function getApiProfileDeleteBlock(settings: AppSettings, id: string) {
  const preset = getPresetProfileIds().has(id)
  const defaultProfileId = getDefaultPresetProfileId() ?? getDefaultApiProfileId(settings)
  if (!settings.profiles.some((item) => item.id === id)) return '找不到这个 API 配置'
  if (isPresetConfigOnlyEnabled()) return '应用只允许使用预置的 API 配置，不能删除'
  if (settings.profiles.length <= 1) return '至少要保留一个 API 配置'
  if (preset && isPresetConfigDeletionPrevented()) return '预置的 API 配置不能删除'
  if (!preset && id === defaultProfileId) return '默认 API 配置不能删除'
  return null
}

export type ModelListConnection = Pick<ApiProfile, 'id' | 'provider' | 'apiMode' | 'baseUrl' | 'apiKey' | 'apiProxy'> & {
  modelList?: CustomProviderDefinition['modelList']
}

/** 拉取模型列表期间判断配置连接信息是否未变；单独修改模型列表仍允许追加 */
export function isSameModelListConnection(a: ModelListConnection, b: ModelListConnection) {
  return a.id === b.id
    && a.provider === b.provider
    && a.apiMode === b.apiMode
    && a.baseUrl === b.baseUrl
    && a.apiKey === b.apiKey
    && a.apiProxy === b.apiProxy
    && JSON.stringify(a.modelList) === JSON.stringify(b.modelList)
}

/** 删除 API 配置；删除的是启用中的配置时改为启用第一个。调用方先用 getApiProfileDeleteBlock 检查 */
export function removeApiProfile(settings: AppSettings, id: string) {
  const profiles = settings.profiles.filter((item) => item.id !== id)
  return normalizeSettings({
    ...settings,
    profiles,
    activeProfileId: settings.activeProfileId === id ? profiles[0].id : settings.activeProfileId,
  })
}

/** 执行删除 API 配置的全部副作用；不可删除时返回阻断原因，成功时返回 null */
export function applyApiProfileDeletion(
  settings: AppSettings,
  id: string,
  actions: {
    reusedTaskApiProfileId: string | null
    clearReusedTaskApiProfile: () => void
    dismissPresetProfile: (id: string) => void
    commit: (next: AppSettings) => void
  },
) {
  const block = getApiProfileDeleteBlock(settings, id)
  if (block) return block
  if (id === actions.reusedTaskApiProfileId) actions.clearReusedTaskApiProfile()
  if (getPresetProfileIds().has(id)) actions.dismissPresetProfile(id)
  actions.commit(removeApiProfile(settings, id))
  void recordSyncDeletion('profiles', [id])
  return null
}

/** 不能删除这个自定义服务商的原因；可以删除时为 null */
export function getCustomProviderDeleteBlock(settings: AppSettings, id: string) {
  if (!settings.customProviders.some((item) => item.id === id)) return '找不到这个自定义服务商'
  if (isPresetConfigOnlyEnabled() || isPresetProviderDeletionPrevented(id, settings.profiles)) return '预置的服务商不能删除'
  return null
}

/** 删除自定义服务商，使用它的配置切回 OpenAI 兼容接口 */
export function removeCustomProvider(settings: AppSettings, id: string) {
  return normalizeSettings({
    ...settings,
    customProviders: settings.customProviders.filter((provider) => provider.id !== id),
    profiles: settings.profiles.map((profile) =>
      profile.provider === id ? switchApiProfileProvider(profile, 'openai') : profile,
    ),
  })
}

/** 执行删除自定义服务商的全部副作用；不可删除时返回阻断原因，成功时返回 null */
export function applyCustomProviderDeletion(
  settings: AppSettings,
  id: string,
  actions: {
    dismissPresetProvider: (id: string) => void
    commit: (next: AppSettings) => void
  },
) {
  const block = getCustomProviderDeleteBlock(settings, id)
  if (block) return block
  if (isPresetProvider(id)) actions.dismissPresetProvider(id)
  actions.commit(removeCustomProvider(settings, id))
  void recordSyncDeletion('customProviders', [id])
  return null
}

/** 由服务商 JSON 生成自定义服务商；editingId 为要替换的服务商，新建时 id 不与已有的重复。无效时抛出错误 */
export function buildCustomProvider(input: unknown, existing: CustomProviderDefinition[], editingId: string | null) {
  const usedIds = new Set(existing.filter((item) => item.id !== editingId).map((item) => item.id))
  const provider = normalizeCustomProviderDefinition(
    editingId && input && typeof input === 'object' ? { ...input, id: editingId } : input,
    usedIds,
  )
  if (!provider) throw new Error('自定义服务商配置无效')
  return provider
}
