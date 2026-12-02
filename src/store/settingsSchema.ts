import type { AgentApiConfigMode, ApiProfile, AppSettings, CustomProviderDefinition, ReferenceImageEditAction, RetryMode } from '../types'
import { DEFAULT_AGENT_MAX_TOOL_ROUNDS, DEFAULT_ZIP_DOWNLOAD_ROUTES, ZIP_DOWNLOAD_ROUTE_VALUES } from '../types'
import { normalizeBatchPromptConcurrency } from '../lib/batchPrompts'
import { normalizeStreamPartialImages } from '../lib/defaultApiUrl'
import { normalizeFontMode } from '../lib/fonts'
import { isRecord } from '../lib/isRecord'
import { DEFAULT_PRIVACY_MODE_SHORTCUT, normalizeShortcutSetting } from '../lib/keyboardShortcut'
import { normalizeCustomProviderDefinition } from '../providers/customProviderSchema'
import {
  BUILT_IN_PROVIDER_IDS,
  createDefaultOpenAIProfile,
  createImportedProfileId,
  createPresetProfileId,
  getCustomProviderDefinition,
  isAgentTextApiProfile,
  normalizeApiProfile,
  normalizeProfileCollection,
  resolveApiProfileModel,
} from '../providers/profileConfig'

export { normalizeReasoningEffort, normalizeStreamPartialImages } from '../lib/defaultApiUrl'
export { getDefaultApiProfileId } from '../providers/profileConfig'

export function normalizeAgentMaxToolRounds(value: unknown, fallback: number | undefined = DEFAULT_AGENT_MAX_TOOL_ROUNDS): number {
  const fallbackValue = fallback ?? DEFAULT_AGENT_MAX_TOOL_ROUNDS
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return fallbackValue
  return Math.min(50, Math.max(1, Math.trunc(numeric)))
}

function normalizeReferenceImageEditAction(value: unknown): ReferenceImageEditAction {
  return value === 'sketch' || value === 'mask' ? value : 'ask'
}

function normalizeRetryMode(value: unknown, alwaysShowRetryButton: boolean): RetryMode {
  if (value === 'overwriteAll') return alwaysShowRetryButton ? value : 'overwriteFailed'
  return value === 'overwriteFailed' ? value : 'new'
}

function normalizeZipDownloadRoutes(value: unknown) {
  if (!Array.isArray(value)) return [...DEFAULT_ZIP_DOWNLOAD_ROUTES]
  const allowed = new Set<string>(ZIP_DOWNLOAD_ROUTE_VALUES)
  return value.filter((item): item is typeof ZIP_DOWNLOAD_ROUTE_VALUES[number] => typeof item === 'string' && allowed.has(item))
}

function normalizeProviderOrder(value: unknown, customProviders: CustomProviderDefinition[]): string[] | undefined {
  if (!Array.isArray(value)) return undefined

  const providerIds = [...BUILT_IN_PROVIDER_IDS, ...customProviders.map((provider) => provider.id)]
  const knownIds = new Set(providerIds)
  const ordered = value
    .map(String)
    .filter((id, idx, list) => knownIds.has(id) && list.indexOf(id) === idx)

  return [...ordered, ...providerIds.filter((id) => !ordered.includes(id))]
}

function normalizeAgentApiConfigMode(value: unknown): AgentApiConfigMode {
  return value === 'native' || value === 'hybrid' ? value : 'off'
}

function validateImportedProfileRecord(input: unknown) {
  if (!isRecord(input)) return

  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl.trim() : ''
  if (baseUrl && (baseUrl.startsWith('[') || baseUrl.includes(']('))) {
    throw new Error('JSON 包含 Markdown 链接，请粘贴纯文本')
  }

  if (typeof input.apiMode === 'string' && input.apiMode !== 'images' && input.apiMode !== 'responses') {
    throw new Error('apiMode 格式无效，应为 images 或 responses')
  }
}

export function validateDeploymentProviderIds(input: unknown) {
  if (!Array.isArray(input)) return
  const usedIds = new Set<string>()

  for (const item of input) {
    if (!isRecord(item)) throw new Error('部署文件中的服务商配置必须是对象')
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    const label = name ? `「${name}」` : ''
    const id = typeof item.id === 'string' ? item.id.trim() : ''
    if (!id) throw new Error(`部署服务商${label}缺少 id`)
    if (BUILT_IN_PROVIDER_IDS.has(id)) throw new Error(`部署服务商${label}的 id「${id}」与内置服务商冲突`)
    if (usedIds.has(id)) throw new Error(`部署服务商${label}的 id「${id}」重复`)
    if (!normalizeCustomProviderDefinition(item)) throw new Error(`部署服务商${label}的 Manifest 无效`)
    usedIds.add(id)
  }
}

export function normalizeDeploymentProfileEntries(input: unknown, customProviderIds: Set<string>, nativeTransparentProviderIds = new Set<string>(), deploymentConfig = false) {
  const records = Array.isArray(input)
    ? input.flatMap((item) => {
        validateImportedProfileRecord(item)
        if (!isRecord(item)) throw new Error('API 配置必须是对象')
        if (typeof item.provider !== 'string' || (!BUILT_IN_PROVIDER_IDS.has(item.provider) && !customProviderIds.has(item.provider))) {
          const name = typeof item.name === 'string' ? item.name.trim() : ''
          const id = typeof item.id === 'string' ? item.id.trim() : ''
          const label = name || id ? `「${name || id}」` : ''
          throw new Error(`API 配置${label}引用了不存在的自定义服务商`)
        }
        return [item]
      })
    : []
  const usedIds = new Set<string>()
  if (deploymentConfig && records.length > 1) {
    const defaultCount = records.filter((record) => record.isDefault === true).length
    if (defaultCount !== 1) throw new Error('部署文件包含多个 API 配置时，必须且只能有一项设置 isDefault: true')
  }

  for (const record of records) {
    const id = typeof record.id === 'string' ? record.id.trim() : ''
    if (id) {
      if (usedIds.has(id)) {
        const name = typeof record.name === 'string' ? record.name.trim() : ''
        const label = name ? `「${name}」` : ''
        throw new Error(`API 配置${label}的 id「${id}」重复`)
      }
      usedIds.add(id)
      continue
    }
  }

  return records.map((record) => {
    const rawId = typeof record.id === 'string' ? record.id.trim() : ''
    const fallback = nativeTransparentProviderIds.has(record.provider as string) ? { transparentBackgroundMethod: 'api' as const } : undefined
    if (rawId) return { source: record, profile: normalizeApiProfile({ ...record, id: rawId }, fallback, customProviderIds, nativeTransparentProviderIds) }

    const provider = record.provider as string
    const id = deploymentConfig
      ? createPresetProfileId(provider, record, usedIds)
      : createImportedProfileId(provider, usedIds)
    return { source: record, profile: normalizeApiProfile({ ...record, id }, fallback, customProviderIds, nativeTransparentProviderIds) }
  })
}

export function normalizeSettings(input: Partial<AppSettings> | unknown): AppSettings {
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const { customProviders, profiles, activeProfileId } = normalizeProfileCollection(record)
  const active = profiles.find((p) => p.id === activeProfileId) ?? profiles[0]
  const agentApiConfigMode = normalizeAgentApiConfigMode(record.agentApiConfigMode)
  const firstAgentTextProfile = profiles.find(isAgentTextApiProfile)
  const agentTextProfileId = typeof record.agentTextProfileId === 'string' && profiles.some((p) => p.id === record.agentTextProfileId && isAgentTextApiProfile(p))
    ? record.agentTextProfileId
    : (isAgentTextApiProfile(active) ? active.id : firstAgentTextProfile?.id ?? null)
  const agentImageProfileId = typeof record.agentImageProfileId === 'string' && profiles.some((p) => p.id === record.agentImageProfileId)
    ? record.agentImageProfileId
    : active.id

  return {
    baseUrl: active.baseUrl,
    apiKey: active.apiKey,
    model: active.model,
    timeout: active.timeout,
    apiMode: active.apiMode,
    codexCli: active.codexCli,
    apiProxy: active.apiProxy,
    streamImages: active.streamImages,
    streamPartialImages: active.streamPartialImages,
    customProviders,
    providerOrder: normalizeProviderOrder(record.providerOrder, customProviders),
    clearInputAfterSubmit: typeof record.clearInputAfterSubmit === 'boolean' ? record.clearInputAfterSubmit : false,
    persistInputOnRestart: typeof record.persistInputOnRestart === 'boolean' ? record.persistInputOnRestart : true,
    reuseTaskApiProfileTemporarily: typeof record.reuseTaskApiProfileTemporarily === 'boolean' ? record.reuseTaskApiProfileTemporarily : false,
    alwaysShowRetryButton: typeof record.alwaysShowRetryButton === 'boolean' ? record.alwaysShowRetryButton : false,
    saveTasksToActiveFavoriteCollection: typeof record.saveTasksToActiveFavoriteCollection === 'boolean' ? record.saveTasksToActiveFavoriteCollection : true,
    retryMode: normalizeRetryMode(record.retryMode, record.alwaysShowRetryButton === true),
    allowPromptRewrite: typeof record.allowPromptRewrite === 'boolean' ? record.allowPromptRewrite : false,
    imagePromptHints: typeof record.imagePromptHints === 'boolean' ? record.imagePromptHints : true,
    taskCompletionNotification: typeof record.taskCompletionNotification === 'boolean' ? record.taskCompletionNotification : false,
    autoCheckUpdate: typeof record.autoCheckUpdate === 'boolean' ? record.autoCheckUpdate : true,
    writeLogFile: typeof record.writeLogFile === 'boolean' ? record.writeLogFile : true,
    enterSubmit: typeof record.enterSubmit === 'boolean' ? record.enterSubmit : false,
    privacyModeShortcut: normalizeShortcutSetting(record.privacyModeShortcut, DEFAULT_PRIVACY_MODE_SHORTCUT),
    colorMode: record.colorMode === 'light' || record.colorMode === 'dark' ? record.colorMode : 'system',
    uiFont: normalizeFontMode(record.uiFont),
    uiFontName: typeof record.uiFontName === 'string' ? record.uiFontName.trim() : '',
    monoFont: normalizeFontMode(record.monoFont),
    monoFontName: typeof record.monoFontName === 'string' ? record.monoFontName.trim() : '',
    showBatchPrompt: typeof record.showBatchPrompt === 'boolean' ? record.showBatchPrompt : false,
    batchPromptEnabled: typeof record.batchPromptEnabled === 'boolean' ? record.batchPromptEnabled : false,
    batchPromptMode: record.batchPromptMode === 'concurrent' ? 'concurrent' : 'queue',
    batchPromptConcurrencyLimited: typeof record.batchPromptConcurrencyLimited === 'boolean' ? record.batchPromptConcurrencyLimited : true,
    batchPromptConcurrency: normalizeBatchPromptConcurrency(record.batchPromptConcurrency),
    referenceImageEditAction: normalizeReferenceImageEditAction(record.referenceImageEditAction),
    zipDownloadRoutes: normalizeZipDownloadRoutes(record.zipDownloadRoutes),
    saveLocationMode: record.saveLocationMode === 'default' ? 'default' : 'ask',
    agentScrollToBottomAfterSubmit: typeof record.agentScrollToBottomAfterSubmit === 'boolean' ? record.agentScrollToBottomAfterSubmit : true,
    agentMaxToolRounds: normalizeAgentMaxToolRounds(record.agentMaxToolRounds),
    agentWebSearch: typeof record.agentWebSearch === 'boolean' ? record.agentWebSearch : false,
    agentMathFormattingPrompt: typeof record.agentMathFormattingPrompt === 'boolean' ? record.agentMathFormattingPrompt : true,
    agentApiConfigMode,
    agentTextProfileId,
    agentImageProfileId,
    profiles,
    activeProfileId,
  }
}

function getAgentApiProfile(settings: AppSettings, kind: 'text' | 'image'): ApiProfile | null {
  const id = settings.agentApiConfigMode === 'off' ? settings.activeProfileId
    : kind === 'image' && settings.agentApiConfigMode === 'hybrid' ? settings.agentImageProfileId : settings.agentTextProfileId
  const profile = settings.profiles.find((item) => item.id === id)
  return profile ? resolveApiProfileModel(profile, undefined, getCustomProviderDefinition(settings, profile.provider)) : null
}

export function getAgentTextApiProfile(settings: Partial<AppSettings> | unknown): ApiProfile | null {
  return getAgentApiProfile(normalizeSettings(settings), 'text')
}

export function getAgentImageApiProfile(settings: Partial<AppSettings> | unknown): ApiProfile | null {
  return getAgentApiProfile(normalizeSettings(settings), 'image')
}

export function getActiveApiProfile(settings: Partial<AppSettings> | unknown, normalized = normalizeSettings(settings)): ApiProfile {
  const record = settings && typeof settings === 'object' ? settings as Record<string, unknown> : {}
  const profile = normalized.profiles.find((p) => p.id === normalized.activeProfileId) ?? normalized.profiles[0] ?? createDefaultOpenAIProfile()
  const apiMode = profile.provider === 'openai' && (record.apiMode === 'images' || record.apiMode === 'responses')
    ? record.apiMode
    : profile.apiMode

  return resolveApiProfileModel({
    ...profile,
    baseUrl: typeof record.baseUrl === 'string' ? record.baseUrl : profile.baseUrl,
    apiKey: typeof record.apiKey === 'string' ? record.apiKey : profile.apiKey,
    model: typeof record.model === 'string' && record.model.trim() ? record.model : profile.model,
    timeout: typeof record.timeout === 'number' && Number.isFinite(record.timeout) ? record.timeout : profile.timeout,
    apiMode,
    codexCli: typeof record.codexCli === 'boolean' ? record.codexCli : profile.codexCli,
    apiProxy: typeof record.apiProxy === 'boolean' ? record.apiProxy : profile.apiProxy,
    streamImages: profile.provider === 'openai' && typeof record.streamImages === 'boolean' ? record.streamImages : profile.streamImages,
    streamPartialImages: normalizeStreamPartialImages(record.streamPartialImages, profile.streamPartialImages),
  }, undefined, getCustomProviderDefinition(normalized, profile.provider))
}

export function createSettingsForApiProfile(settings: AppSettings, profile: ApiProfile): AppSettings {
  const normalized = normalizeSettings(settings)
  return normalizeSettings({
    ...normalized,
    baseUrl: profile.baseUrl,
    apiKey: profile.apiKey,
    model: profile.model,
    timeout: profile.timeout,
    apiMode: profile.apiMode,
    codexCli: profile.codexCli,
    apiProxy: profile.apiProxy,
    profiles: normalized.profiles.map((item) => item.id === profile.id ? profile : item),
    activeProfileId: profile.id,
  })
}

export const DEFAULT_SETTINGS: AppSettings = normalizeSettings({
  profiles: [createDefaultOpenAIProfile()],
})
