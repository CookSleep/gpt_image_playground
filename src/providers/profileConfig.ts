import type { AgentApiConfigMode, ApiMode, ApiProfile, ApiProvider, AppSettings, CustomProviderDefinition } from '../types'
import { DEFAULT_STREAM_PARTIAL_IMAGES } from '../types'
import { customProviderSupportsNativeTransparentBackground } from '../domain/image/customCapabilities'
import {
  DEFAULT_IMAGES_MODEL, getImageModelFamily, isAgentTextModel, isGeminiTextModel, isGptImageModel,
  supportsNativeTransparentBackground, supportsResponsesApi, usesNativeGeminiApi, usesResponsesApi,
} from '../domain/image/modelCatalog'
import { getUnsupportedModelReason } from '../domain/image/modelSupport'
import { normalizeProfileBaseUrl, normalizeReasoningEffort, normalizeStreamPartialImages, parseDefaultApiUrl } from '../lib/defaultApiUrl'
import { normalizeNewApiBaseUrl, shouldUseApiProxy } from '../lib/devProxy'
import { isImportableConfigUrl } from '../lib/importableConfigUrl'
import { isRecord } from '../lib/isRecord'
import { isTauri } from '../lib/platform'
import { isPresetConfigOnlyEnabled, isPresetProfile } from '../lib/presetRegistry'
import { readRuntimeEnv } from '../lib/runtimeEnv'
import { getCustomProviderIds, remapStoredProviderIds, normalizeCustomProviderDefinitions, IMAGINEART_PROVIDER, SUB2API_PROVIDER } from './customProviderSchema'
import { BUILT_IN_PROVIDER_IDS, DEFAULT_FAL_BASE_URL, DEFAULT_IMAGINEART_BASE_URL, getNativeImageProvider, getProfileOptions, NATIVE_IMAGE_PROVIDERS } from './providerOptions'

export { BUILT_IN_PROVIDER_IDS, DEFAULT_FAL_BASE_URL, DEFAULT_IMAGINEART_BASE_URL, NATIVE_IMAGE_PROVIDERS } from './providerOptions'

type ApiProfileProviderDraft = NonNullable<ApiProfile['providerDrafts']>[ApiProvider]

const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1'
export const RAW_DEFAULT_API_URL = readRuntimeEnv(import.meta.env?.VITE_DEFAULT_API_URL)
export const DEFAULT_OPENAI_API_PROXY = readRuntimeEnv(import.meta.env?.VITE_API_PROXY_AVAILABLE) === 'true'
export const DOCKER_DEPLOYMENT = readRuntimeEnv(import.meta.env?.VITE_DOCKER_DEPLOYMENT) === 'true'
export const DEFAULT_API_URL_PATCH = isImportableConfigUrl(RAW_DEFAULT_API_URL)
  ? null
  : parseDefaultApiUrl(RAW_DEFAULT_API_URL || (DOCKER_DEPLOYMENT && DEFAULT_OPENAI_API_PROXY ? '' : OPENAI_DEFAULT_BASE_URL))
const OPENAI_DEFAULTS = !DEFAULT_API_URL_PATCH?.provider || DEFAULT_API_URL_PATCH.provider === 'openai' ? DEFAULT_API_URL_PATCH : null
export const DEFAULT_BASE_URL = OPENAI_DEFAULTS?.baseUrl ?? (DEFAULT_API_URL_PATCH ? OPENAI_DEFAULT_BASE_URL : '')
export { DEFAULT_IMAGES_MODEL } from '../domain/image/modelCatalog'
export const DEFAULT_RESPONSES_MODEL = 'gpt-6.2-sol'
export const DEFAULT_FAL_MODEL = 'openai/gpt-image-2'
export const DEFAULT_FAL_MODEL_LIST = [
  'openai/gpt-image-2.6/sunburst',
  'openai/gpt-image-2.6/flare',
  'google/nano-banana-3',
  'xai/grok-imagine-image/v2.0/text-to-image',
  'bytedance/seedream/v5.5/text-to-image',
].join(', ')
export const DEFAULT_IMAGINEART_MODEL_LIST = 'imagineart-2.0, imagineart-2.0-edit'
export const DEFAULT_OPENAI_PROFILE_ID = 'default-openai'
export const DEFAULT_API_TIMEOUT = 600

export function getDefaultModelForMode(mode: ApiMode) {
  return mode === 'responses' ? DEFAULT_RESPONSES_MODEL : DEFAULT_IMAGES_MODEL
}

export function getDefaultStreamImages(provider: ApiProvider, apiMode: ApiMode): boolean {
  return provider === 'google' || (supportsResponsesApi(provider) && apiMode === 'responses')
}

export function hasDefaultPresetConfig(): boolean {
  return Boolean(RAW_DEFAULT_API_URL) || DEFAULT_OPENAI_API_PROXY
}

export function getDefaultApiProfileId(settings: Partial<AppSettings> | unknown): string | null {
  const record = isRecord(settings) ? settings : {}
  const profiles = Array.isArray(record.profiles) ? record.profiles.filter(isRecord) : []
  const marked = profiles.find((profile) => profile.isDefault === true && typeof profile.id === 'string')
  if (marked && typeof marked.id === 'string') return marked.id
  return null
}

export function isAgentTextApiProfile(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>, mode?: AgentApiConfigMode): boolean
export function isAgentTextApiProfile(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>, mode?: AgentApiConfigMode | number): boolean
export function isAgentTextApiProfile(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>, mode?: AgentApiConfigMode | number): boolean {
  const effectiveMode = typeof mode === 'string' ? mode : undefined
  const isResponses = supportsResponsesApi(profile.provider) && profile.apiMode === 'responses'
  if (effectiveMode === 'hybrid') {
    return isResponses || ((profile.provider === 'google' || profile.provider === 'new-api') && splitModelList(profile.model).some(isGeminiTextModel))
  }
  if (!isResponses) return false
  const textModels = splitModelList(profile.model).filter(isAgentTextModel)
  return !textModels.length || !textModels.every(isGeminiTextModel)
}

export function createDefaultOpenAIProfile(overrides: Partial<ApiProfile> = {}): ApiProfile {
  const apiMode = overrides.apiMode ?? OPENAI_DEFAULTS?.apiMode ?? 'images'
  const streamImages = overrides.streamImages ?? OPENAI_DEFAULTS?.streamImages ?? getDefaultStreamImages('openai', apiMode)

  return {
    id: DEFAULT_OPENAI_PROFILE_ID,
    ...(!overrides.id && OPENAI_DEFAULTS?.showInModelList !== undefined
      ? { showInModelList: OPENAI_DEFAULTS.showInModelList }
      : {}),
    name: OPENAI_DEFAULTS?.name ?? '默认',
    provider: 'openai',
    baseUrl: DEFAULT_BASE_URL,
    apiKey: '',
    model: OPENAI_DEFAULTS?.model ?? getDefaultModelForMode(apiMode),
    imageGenerationModel: OPENAI_DEFAULTS?.imageGenerationModel ?? DEFAULT_IMAGES_MODEL,
    timeout: OPENAI_DEFAULTS?.timeout ?? DEFAULT_API_TIMEOUT,
    svgModel: OPENAI_DEFAULTS?.svgModel,
    svgReasoningEffort: OPENAI_DEFAULTS?.svgReasoningEffort,
    responseFormatB64Json: OPENAI_DEFAULTS?.responseFormatB64Json,
    reasoningEffort: OPENAI_DEFAULTS?.reasoningEffort,
    codexCli: OPENAI_DEFAULTS?.codexCli ?? false,
    apiProxy: DEFAULT_OPENAI_API_PROXY,
    streamPartialImages: OPENAI_DEFAULTS?.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES,
    transparentBackgroundMethod: OPENAI_DEFAULTS?.transparentBackgroundMethod ?? 'api',
    ...overrides,
    apiMode,
    streamImages,
  }
}

export function createDefaultDeploymentProfile(): ApiProfile {
  if (!DEFAULT_API_URL_PATCH?.provider || DEFAULT_API_URL_PATCH.provider === 'openai') {
    return createDefaultOpenAIProfile({ apiKey: DEFAULT_API_URL_PATCH?.apiKey ?? '' })
  }
  return normalizeApiProfile({
    id: DEFAULT_OPENAI_PROFILE_ID, name: '默认', imageGenerationModel: DEFAULT_IMAGES_MODEL, ...DEFAULT_API_URL_PATCH,
  })
}

export function createDefaultFalProfile(overrides: Partial<ApiProfile> = {}): ApiProfile {
  return {
    id: `fal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: '新配置',
    provider: 'fal',
    baseUrl: DEFAULT_FAL_BASE_URL,
    apiKey: '',
    model: DEFAULT_FAL_MODEL_LIST,
    imageGenerationModel: DEFAULT_IMAGES_MODEL,
    timeout: DEFAULT_API_TIMEOUT,
    apiMode: 'images',
    codexCli: false,
    apiProxy: false,
    streamImages: false,
    streamPartialImages: DEFAULT_STREAM_PARTIAL_IMAGES,
    transparentBackgroundMethod: 'api',
    ...overrides,
  }
}

export function switchApiProfileProvider(profile: ApiProfile, provider: ApiProvider, customProvider?: CustomProviderDefinition): ApiProfile {
  const providerDrafts = {
    ...profile.providerDrafts,
    [profile.provider]: {
      baseUrl: profile.baseUrl,
      model: profile.model,
      imageGenerationModel: profile.imageGenerationModel,
      apiMode: profile.apiMode,
      reasoningEffort: profile.reasoningEffort,
      codexCli: profile.codexCli,
      apiProxy: profile.apiProxy,
      responseFormatB64Json: profile.responseFormatB64Json,
      streamImages: profile.streamImages,
      streamPartialImages: profile.streamPartialImages,
      transparentBackgroundMethod: profile.transparentBackgroundMethod,
    },
  }
  const savedDraft = providerDrafts[provider]

  const defaults = getNativeImageProvider(provider)
  if (defaults) {
    return {
      ...profile,
      provider,
      baseUrl: savedDraft?.baseUrl ?? defaults.baseUrl,
      model: savedDraft?.model ?? defaults.model,
      apiMode: 'images',
      reasoningEffort: savedDraft?.reasoningEffort,
      codexCli: false,
      apiProxy: false,
      streamImages: getProfileOptions(provider).streaming
        ? savedDraft?.streamImages ?? getDefaultStreamImages(provider, 'images')
        : false,
      streamPartialImages: savedDraft?.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES,
      responseFormatB64Json: savedDraft?.responseFormatB64Json,
      transparentBackgroundMethod: defaults.nativeTransparent ? savedDraft?.transparentBackgroundMethod ?? 'api' : 'local',
      providerDrafts,
    }
  }

  if (provider === 'fal') {
    return {
      ...profile,
      provider,
      baseUrl: savedDraft?.baseUrl ?? DEFAULT_FAL_BASE_URL,
      model: savedDraft?.model ?? DEFAULT_FAL_MODEL_LIST,
      imageGenerationModel: savedDraft?.imageGenerationModel ?? profile.imageGenerationModel,
      apiMode: 'images',
      reasoningEffort: savedDraft?.reasoningEffort,
      codexCli: false,
      apiProxy: false,
      responseFormatB64Json: savedDraft?.responseFormatB64Json,
      streamImages: false,
      streamPartialImages: savedDraft?.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES,
      transparentBackgroundMethod: savedDraft?.transparentBackgroundMethod ?? 'api',
      providerDrafts,
    }
  }

  if (provider === 'imagineart') {
    return {
      ...profile,
      provider,
      baseUrl: savedDraft?.baseUrl ?? DEFAULT_IMAGINEART_BASE_URL,
      model: savedDraft?.model ?? DEFAULT_IMAGINEART_MODEL_LIST,
      imageGenerationModel: savedDraft?.imageGenerationModel ?? profile.imageGenerationModel,
      apiMode: 'images',
      reasoningEffort: savedDraft?.reasoningEffort,
      codexCli: false,
      apiProxy: false,
      responseFormatB64Json: undefined,
      streamImages: false,
      streamPartialImages: savedDraft?.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES,
      transparentBackgroundMethod: 'local',
      providerDrafts,
    }
  }

  if (customProvider) {
    const shouldUseOpenAIDefaults = profile.provider === 'fal' || profile.provider === 'imagineart'
    const supportsNativeTransparentBackground = customProviderSupportsNativeTransparentBackground(customProvider)
    return {
      ...profile,
      provider: customProvider.id,
      baseUrl: savedDraft?.baseUrl ?? (shouldUseOpenAIDefaults ? DEFAULT_BASE_URL : profile.baseUrl || DEFAULT_BASE_URL),
      model: savedDraft?.model ?? (shouldUseOpenAIDefaults ? DEFAULT_IMAGES_MODEL : profile.model || DEFAULT_IMAGES_MODEL),
      imageGenerationModel: savedDraft?.imageGenerationModel ?? profile.imageGenerationModel,
      apiMode: 'images',
      reasoningEffort: savedDraft?.reasoningEffort,
      codexCli: savedDraft?.codexCli ?? false,
      apiProxy: false,
      responseFormatB64Json: savedDraft?.responseFormatB64Json,
      streamImages: false,
      streamPartialImages: savedDraft?.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES,
      transparentBackgroundMethod: supportsNativeTransparentBackground ? savedDraft?.transparentBackgroundMethod ?? 'api' : 'local',
      providerDrafts,
    }
  }

  const nextApiMode = savedDraft?.apiMode ?? profile.apiMode
  const nextStreamImages = savedDraft?.streamImages ?? (supportsResponsesApi(profile.provider)
    ? profile.streamImages
    : getDefaultStreamImages(provider, nextApiMode))
  const nextStreamPartialImages = savedDraft?.streamPartialImages ?? (supportsResponsesApi(profile.provider)
    ? profile.streamPartialImages
    : DEFAULT_STREAM_PARTIAL_IMAGES)

  return {
    ...profile,
    provider,
    baseUrl: savedDraft?.baseUrl ?? (provider === 'new-api' ? '' : DEFAULT_BASE_URL),
    model: savedDraft?.model ?? getDefaultModelForMode(nextApiMode),
    imageGenerationModel: savedDraft?.imageGenerationModel ?? profile.imageGenerationModel,
    apiMode: nextApiMode,
    reasoningEffort: savedDraft ? savedDraft.reasoningEffort : (supportsResponsesApi(profile.provider) ? profile.reasoningEffort : undefined),
    codexCli: savedDraft?.codexCli ?? profile.codexCli,
    apiProxy: savedDraft?.apiProxy ?? DEFAULT_OPENAI_API_PROXY,
    responseFormatB64Json: savedDraft?.responseFormatB64Json,
    streamImages: nextStreamImages,
    streamPartialImages: nextStreamPartialImages,
    transparentBackgroundMethod: savedDraft?.transparentBackgroundMethod ?? 'api',
    providerDrafts,
  }
}

function normalizeProviderDraft(
  input: unknown,
  provider: ApiProvider,
  customProviderIds: Set<string>,
  nativeTransparentProviderIds: Set<string>,
): ApiProfileProviderDraft {
  if (!isRecord(input)) return undefined
  const nativeProvider = getNativeImageProvider(provider)
  const nativeTransparentBackgroundUnavailable = provider === 'imagineart' || nativeProvider?.nativeTransparent === false
    || (customProviderIds.has(provider) && !nativeTransparentProviderIds.has(provider))
  const transparentBackgroundMethod = nativeTransparentBackgroundUnavailable ? 'local' : 'api'
  const apiMode = input.apiMode === 'responses' ? 'responses' : input.apiMode === 'images' ? 'images' : undefined
  const fallback = provider === 'fal'
    ? createDefaultFalProfile()
    : createDefaultOpenAIProfile({
      transparentBackgroundMethod,
      streamImages: getDefaultStreamImages(provider, apiMode ?? 'images'),
    })
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl : undefined
  const model = (typeof input.model === 'string' && normalizeModelList(input.model)) || undefined
  const imageGenerationModel = typeof input.imageGenerationModel === 'string' ? input.imageGenerationModel.trim() : ''
  const knownProvider = BUILT_IN_PROVIDER_IDS.has(provider) || customProviderIds.has(provider)
  if (!knownProvider) return undefined

  return {
    baseUrl: provider === 'fal'
      ? baseUrl?.trim().replace(/\/+$/, '') || DEFAULT_FAL_BASE_URL
      : baseUrl,
    model,
    imageGenerationModel,
    apiMode,
    reasoningEffort: normalizeReasoningEffort(input.reasoningEffort),
    codexCli: typeof input.codexCli === 'boolean' ? input.codexCli : fallback.codexCli,
    apiProxy: typeof input.apiProxy === 'boolean' ? input.apiProxy : fallback.apiProxy,
    responseFormatB64Json: typeof input.responseFormatB64Json === 'boolean' ? input.responseFormatB64Json : undefined,
    streamImages: typeof input.streamImages === 'boolean' ? input.streamImages : fallback.streamImages,
    streamPartialImages: normalizeStreamPartialImages(input.streamPartialImages, fallback.streamPartialImages),
    transparentBackgroundMethod: !nativeTransparentBackgroundUnavailable && (input.transparentBackgroundMethod === 'api' || input.transparentBackgroundMethod === 'local')
      ? input.transparentBackgroundMethod
      : fallback.transparentBackgroundMethod,
  }
}

function normalizeProviderDrafts(
  input: unknown,
  customProviderIds: Set<string>,
  nativeTransparentProviderIds: Set<string>,
): ApiProfile['providerDrafts'] {
  if (!isRecord(input)) return undefined
  const entries = Object.entries(input)
    .map(([provider, draft]) => [provider, normalizeProviderDraft(draft, provider, customProviderIds, nativeTransparentProviderIds)] as const)
    .filter((entry): entry is [ApiProvider, NonNullable<ApiProfileProviderDraft>] => Boolean(entry[1]))

  return entries.length ? Object.fromEntries(entries) : undefined
}

export function normalizeApiProfile(
  input: unknown,
  fallback?: Partial<ApiProfile>,
  customProviderIds = new Set<string>(),
  nativeTransparentProviderIds = new Set<string>(),
): ApiProfile {
  const record = input && typeof input === 'object' ? input as Record<string, unknown> : {}
  const rawProvider = typeof record.provider === 'string' ? record.provider : ''
  const provider = rawProvider || 'openai'
  const options = getProfileOptions(provider)
  const apiMode: ApiMode = options.apiModes.includes('responses') && record.apiMode === 'responses' ? 'responses' : 'images'
  const nativeProvider = getNativeImageProvider(provider)
  const providerFallback = nativeProvider
    ? {
      baseUrl: nativeProvider.baseUrl,
      apiProxy: false,
      model: nativeProvider.model,
      streamImages: getDefaultStreamImages(provider, apiMode),
      transparentBackgroundMethod: nativeProvider.nativeTransparent ? 'api' as const : 'local' as const,
      ...fallback,
    }
    : provider === 'imagineart'
    ? { baseUrl: DEFAULT_IMAGINEART_BASE_URL, model: DEFAULT_IMAGINEART_MODEL_LIST, streamImages: false, transparentBackgroundMethod: 'local' as const, ...fallback }
    : provider === 'new-api' || provider === 'sb2api-async'
    ? { baseUrl: provider === 'new-api' ? '' : DEFAULT_BASE_URL, model: getDefaultModelForMode(apiMode), streamImages: getDefaultStreamImages(provider, apiMode), transparentBackgroundMethod: 'api' as const, ...fallback }
    : customProviderIds.has(provider)
    ? { transparentBackgroundMethod: 'local' as const, ...fallback }
    : fallback
  const defaults = provider === 'fal'
    ? createDefaultFalProfile(providerFallback)
    : createDefaultOpenAIProfile({ ...providerFallback, apiMode })
  const rawBaseUrl = typeof record.baseUrl === 'string' ? record.baseUrl : defaults.baseUrl
  const streamImages = options.streaming
    ? typeof record.streamImages === 'boolean' ? record.streamImages : defaults.streamImages
    : false
  const nativeTransparentBackgroundUnavailable = provider === 'imagineart' || nativeProvider?.nativeTransparent === false || (customProviderIds.has(provider) && !nativeTransparentProviderIds.has(provider))

  return {
    ...defaults,
    id: typeof record.id === 'string' && record.id.trim() ? record.id : defaults.id,
    isDefault: typeof record.isDefault === 'boolean' ? record.isDefault : undefined,
    name: typeof record.name === 'string' && record.name.trim() ? record.name : defaults.name,
    description: typeof record.description === 'string' && record.description.trim() ? record.description : undefined,
    provider,
    baseUrl: provider === 'fal' ? rawBaseUrl.trim().replace(/\/+$/, '') : rawBaseUrl,
    apiKey: typeof record.apiKey === 'string' ? record.apiKey : '',
    model: (typeof record.model === 'string' && normalizeModelList(record.model)) || defaults.model,
    selectedModel: typeof record.selectedModel === 'string' && record.selectedModel.trim() ? record.selectedModel.trim() : undefined,
    showInModelList: record.showInModelList === true ? true : undefined,
    imageGenerationModel: typeof record.imageGenerationModel === 'string'
      ? record.imageGenerationModel.trim()
      : '',
    timeout: typeof record.timeout === 'number' && Number.isFinite(record.timeout) ? record.timeout : defaults.timeout,
    apiMode,
    reasoningEffort: normalizeReasoningEffort(record.reasoningEffort),
    codexCli: options.codexCli && Boolean(record.codexCli),
    apiProxy: provider === 'sb2api-async' || provider === 'imagineart' ? false : typeof record.apiProxy === 'boolean' ? record.apiProxy : defaults.apiProxy,
    responseFormatB64Json: typeof record.responseFormatB64Json === 'boolean' ? record.responseFormatB64Json : undefined,
    streamImages,
    streamPartialImages: normalizeStreamPartialImages(record.streamPartialImages, defaults.streamPartialImages),
    transparentBackgroundMethod: !nativeTransparentBackgroundUnavailable && (record.transparentBackgroundMethod === 'api' || record.transparentBackgroundMethod === 'local')
      ? record.transparentBackgroundMethod
      : defaults.transparentBackgroundMethod,
    svgReasoningEffort: normalizeReasoningEffort(record.svgReasoningEffort),
    svgModel: typeof record.svgModel === 'string' && record.svgModel.trim() ? record.svgModel.trim() : undefined,
    providerDrafts: normalizeProviderDrafts(record.providerDrafts, customProviderIds, nativeTransparentProviderIds),
  }
}

export function normalizeProfileCollection(input: unknown) {
  const record = remapStoredProviderIds(input)
  const customProviders = normalizeCustomProviderDefinitions(record.customProviders, true)
  const { customProviderIds, nativeTransparentProviderIds } = getCustomProviderIds(customProviders)
  const legacyApiMode: ApiMode = record.apiMode === 'responses' ? 'responses' : 'images'
  const legacyProfile = normalizeApiProfile({
    baseUrl: typeof record.baseUrl === 'string' ? record.baseUrl : DEFAULT_BASE_URL,
    apiKey: typeof record.apiKey === 'string' ? record.apiKey : '',
    model: record.model,
    imageGenerationModel: record.imageGenerationModel,
    timeout: typeof record.timeout === 'number' && Number.isFinite(record.timeout) ? record.timeout : DEFAULT_API_TIMEOUT,
    apiMode: legacyApiMode,
    codexCli: Boolean(record.codexCli),
    apiProxy: typeof record.apiProxy === 'boolean' ? record.apiProxy : DEFAULT_OPENAI_API_PROXY,
    responseFormatB64Json: typeof record.responseFormatB64Json === 'boolean' ? record.responseFormatB64Json : undefined,
    streamImages: typeof record.streamImages === 'boolean' ? record.streamImages : undefined,
    streamPartialImages: normalizeStreamPartialImages(record.streamPartialImages),
  })
  const entries = Array.isArray(record.profiles) ? record.profiles : []
  const reserved = new Set<string>(entries.flatMap((p) => typeof p?.id === 'string' && p.id.trim() ? [p.id] : []))
  const seen = new Set<string>()
  const normalizedProfiles = entries.length ? entries.map((entry) => {
    const source = isRecord(entry) ? entry : {}
    const provider = typeof source.provider === 'string' ? source.provider : 'openai'
    const fallback = nativeTransparentProviderIds.has(provider) ? { transparentBackgroundMethod: 'api' as const } : undefined
    const explicit = typeof source.id === 'string' && source.id.trim() ? source.id : ''
    const id = explicit && !seen.has(explicit) ? explicit
      : !explicit && provider === 'openai' && !reserved.has(DEFAULT_OPENAI_PROFILE_ID) ? DEFAULT_OPENAI_PROFILE_ID
      : createPresetProfileId(provider, source, reserved)
    reserved.add(id)
    seen.add(id)
    return normalizeApiProfile({ ...source, id }, fallback, customProviderIds, nativeTransparentProviderIds)
  }) : [legacyProfile]
  const defaultProfileId = getDefaultApiProfileId({ profiles: normalizedProfiles })
  const profiles = normalizedProfiles.map((profile) => ({
    ...profile,
    isDefault: profile.id === defaultProfileId ? true : undefined,
  }))
  const activeProfileId = typeof record.activeProfileId === 'string' && profiles.some((p) => p.id === record.activeProfileId)
    ? record.activeProfileId
    : profiles[0].id
  return { customProviders, profiles, activeProfileId, providerOrder: record.providerOrder }
}

export function getCustomProviderDefinition(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider): CustomProviderDefinition | null {
  if (provider === 'sb2api-async') return SUB2API_PROVIDER
  if (provider === 'imagineart') return IMAGINEART_PROVIDER
  return settings.customProviders.find((item) => item.id === provider) ?? null
}

export function getApiProviderLabel(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider): string {
  if (provider === 'google' || provider === 'xai' || provider === 'bytedance') return NATIVE_IMAGE_PROVIDERS[provider].name
  if (provider === 'fal') return 'fal.ai'
  if (provider === 'new-api') return 'New API'
  if (provider === 'openai') return 'OpenAI'
  if (provider === 'sb2api-async') return SUB2API_PROVIDER.name
  if (provider === 'imagineart') return IMAGINEART_PROVIDER.name
  return getCustomProviderDefinition(settings, provider)?.name ?? provider
}

export function isOpenAICompatibleProvider(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider): boolean {
  return supportsResponsesApi(provider) || (provider !== 'imagineart' && Boolean(getCustomProviderDefinition(settings, provider)))
}

/** 拆分模型列表，兼容中英文逗号并去重 */
export function splitModelList(value: string) {
  return Array.from(new Set(value.split(/[,，]/).map((item) => item.trim()).filter(Boolean)))
}

export function normalizeModelList(value: string) {
  return splitModelList(value).join(', ')
}

/** 将模型列表解析为实际请求使用的单个模型，优先使用 preferred，其次是首页选中的模型 */
export function resolveApiProfileModel(profile: ApiProfile, preferred?: string, customProvider?: CustomProviderDefinition | null): ApiProfile {
  const models = splitModelList(profile.model)
  const model = [preferred, profile.selectedModel].find((item) => item && models.includes(item)) ?? models[0] ?? profile.model
  const resolved = { ...profile, model }
  if (models.length > 1 && resolved.apiMode === 'responses' && isGptImageModel(model)) return { ...resolved, apiMode: 'images' }
  const family = getImageModelFamily(resolved)
  if (family) {
    const nativeGemini = usesNativeGeminiApi(resolved)
    return {
      ...resolved,
      apiMode: 'images',
      codexCli: false,
      streamImages: nativeGemini ? resolved.streamImages : false,
      transparentBackgroundMethod: supportsNativeTransparentBackground(resolved, customProvider) ? resolved.transparentBackgroundMethod : 'local',
    }
  }
  return !supportsNativeTransparentBackground(resolved, customProvider)
    ? { ...resolved, transparentBackgroundMethod: 'local' }
    : resolved
}

export function getProfileById(settings: AppSettings, profileId: string | null | undefined, model?: string | null): ApiProfile | null {
  if (!profileId) return null
  const normalized = normalizeProfileCollection(settings)
  const profile = normalized.profiles.find((item) => item.id === profileId)
  return profile ? resolveApiProfileModel(profile, model ?? undefined, getCustomProviderDefinition(normalized, profile.provider)) : null
}

export interface ApiProfileModelGroup {
  profileId: string
  name: string
  nameKey?: ReturnType<typeof getApiProfileNameKey>
  provider: ApiProvider
  providerLabel: string
  models: string[]
}

/**
 * 当前配置排在最前，允许跨配置选择时按原顺序追加全部或勾选的配置。
 * 模型列表从保存的配置读取，解析后的运行时配置只包含当前选中的模型。
 */
export function getApiProfileModelGroups(
  settings: Partial<AppSettings> | unknown,
  activeProfileId?: string,
  canSwitchProfile = true,
): ApiProfileModelGroup[] {
  const normalized = normalizeProfileCollection(settings)
  const currentId = activeProfileId ?? normalized.activeProfileId
  const presetOnly = isPresetConfigOnlyEnabled()
  const showAllProfiles = isRecord(settings) && settings.showAllProfilesInModelList === true
  const groups = normalized.profiles
    .filter((profile) => !presetOnly || isPresetProfile(profile.id))
    .filter((profile) => profile.id === currentId || (canSwitchProfile && (showAllProfiles || profile.showInModelList)))
    .map((profile) => {
      const nameKey = getApiProfileNameKey(profile)
      return {
        profileId: profile.id,
        name: profile.name,
        ...(nameKey && { nameKey }),
        provider: profile.provider,
        providerLabel: getApiProviderLabel(normalized, profile.provider),
        models: splitModelList(profile.model),
      }
    })
    .filter((group) => group.models.length > 0)
  const activeIndex = groups.findIndex((group) => group.profileId === currentId)
  if (activeIndex <= 0) return groups
  const [active] = groups.splice(activeIndex, 1)
  groups.unshift(active)
  return groups
}

export function validateApiProfile(
  profile: ApiProfile,
  customProvider?: CustomProviderDefinition | null,
  options?: { checkImageGenerationModel?: boolean },
): string | null {
  if (!profile.name.trim()) return '缺少名称'
  if (profile.provider !== 'fal' && !profile.baseUrl.trim() && !shouldUseApiProxy(profile.apiProxy)) return '缺少 API URL'
  if (!profile.apiKey.trim()) return '缺少 API Key'
  if (!profile.model.trim()) return '缺少模型 ID'
  const resolved = resolveApiProfileModel(profile, undefined, customProvider)
  const unsupported = getUnsupportedModelReason(resolved, resolved.model, { customProvider })
  if (unsupported) return unsupported
  if (options?.checkImageGenerationModel !== false && usesResponsesApi(resolved) && resolved.imageGenerationModel?.trim()) {
    const unsupportedImage = getUnsupportedModelReason(resolved, resolved.imageGenerationModel, { role: 'image', customProvider })
    if (unsupportedImage) return unsupportedImage
  }
  return null
}

export function isDefaultOpenAIProfile(profile: ApiProfile): boolean {
  if (profile.id !== DEFAULT_OPENAI_PROFILE_ID || profile.apiKey || profile.isDefault || profile.provider !== 'openai') return false
  return getApiProfileContentKey(profile) === getApiProfileContentKey(normalizeApiProfile(createDefaultOpenAIProfile()))
}

export function getApiProfileNameKey(profile: Pick<ApiProfile, 'id' | 'name'>) {
  if (isPresetProfile(profile.id)) return
  const hasDefaultId = profile.id === DEFAULT_OPENAI_PROFILE_ID
  if (hasDefaultId && DEFAULT_API_URL_PATCH?.name) return
  if (hasDefaultId && profile.name === '默认') return 'common.default' as const
  if (profile.name === '新配置' && (hasDefaultId || /^(?:openai|fal|profile)-[a-z0-9]+-[a-z0-9]{0,5}$/.test(profile.id))) {
    return 'common.newConfiguration' as const
  }
}

export function hasOnlyDefaultProfiles(settings: AppSettings): boolean {
  return settings.customProviders.length === 0 &&
    settings.profiles.length === 1 &&
    settings.activeProfileId === DEFAULT_OPENAI_PROFILE_ID &&
    isDefaultOpenAIProfile(settings.profiles[0])
}

export function createImportedProfileId(provider: ApiProvider, usedIds: Set<string>): string {
  let id = `${provider}-imported-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  while (usedIds.has(id)) {
    id = `${provider}-imported-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  }
  usedIds.add(id)
  return id
}

export function createPresetProfileId(provider: ApiProvider, record: Record<string, unknown>, usedIds: Set<string>): string {
  const text = JSON.stringify(record)
  let hash = 2166136261
  for (let idx = 0; idx < text.length; idx += 1) {
    hash ^= text.charCodeAt(idx)
    hash = Math.imul(hash, 16777619)
  }

  const base = `${provider}-preset-${(hash >>> 0).toString(36)}`
  let id = base
  let suffix = 2
  while (usedIds.has(id)) {
    id = `${base}-${suffix}`
    suffix += 1
  }
  usedIds.add(id)
  return id
}

/** 配置内容比较忽略本地身份和默认标记，输入须已规整 */
export function getApiProfileContentKey(profile: ApiProfile): string {
  return JSON.stringify({ ...profile, baseUrl: profile.provider === 'new-api' ? normalizeNewApiBaseUrl(profile.baseUrl) : profile.baseUrl, id: undefined, isDefault: undefined })
}

export function isPristineNewOpenAIProfile(profile: ApiProfile): boolean {
  if (profile.apiKey || profile.isDefault || profile.provider !== 'openai') return false
  const initial = normalizeApiProfile(createDefaultOpenAIProfile({ id: profile.id, name: '新配置' }))
  return getApiProfileContentKey(profile) === getApiProfileContentKey(initial)
}

function getProfileMatchKey(profile: ApiProfile, mode: 'url' | 'import' | 'connection'): string {
  const url = mode === 'url'
  const features = url ? getProfileOptions(profile.provider) : undefined
  const responses = !features || features.apiModes.includes('responses')
  return JSON.stringify([
    profile.provider,
    url ? normalizeProfileBaseUrl(profile.provider, profile.baseUrl)
      : profile.provider === 'new-api' ? normalizeNewApiBaseUrl(profile.baseUrl) : profile.baseUrl.trim().toLowerCase(),
    ...(mode === 'connection' ? [] : [profile.apiKey.trim()]),
    url ? normalizeModelList(profile.model) : profile.model.trim(),
    responses ? profile.imageGenerationModel?.trim() : undefined,
    profile.apiMode,
    features?.reasoningEffort !== false ? profile.reasoningEffort : undefined,
    features?.supportsSvgModel !== false ? profile.svgModel?.trim() : undefined,
    features?.supportsSvgOptions !== false ? profile.svgReasoningEffort : undefined,
    features?.responseFormatB64Json !== false ? profile.responseFormatB64Json : undefined,
    profile.apiProxy,
    ...(url ? [
      profile.timeout,
      Boolean(profile.showInModelList),
      profile.codexCli === true,
      profile.streamImages === true,
      features?.streamPartialImages ? profile.streamPartialImages ?? 0 : undefined,
      profile.transparentBackgroundMethod,
    ] : [Boolean(profile.showInModelList), profile.timeout]),
  ])
}

/** URL 参数匹配运行选项，导入配置只比较连接字段及密钥。 */
export function getApiProfileDedupKey(profile: ApiProfile, mode: 'url' | 'import' = 'url'): string {
  return getProfileMatchKey(profile, mode)
}

export function getApiProfileConnectionKey(profile: ApiProfile): string {
  return getProfileMatchKey(profile, 'connection')
}

export function shouldReturnBase64(profile: Pick<ApiProfile, 'baseUrl' | 'responseFormatB64Json'>) {
  if (profile.responseFormatB64Json !== undefined) return profile.responseFormatB64Json
  if (isTauri) return false
  try {
    const host = new URL(profile.baseUrl).hostname
    return ['x.ai', 'volces.com', 'bytepluses.com'].some((domain) => host === domain || host.endsWith(`.${domain}`))
  } catch {
    return false
  }
}
