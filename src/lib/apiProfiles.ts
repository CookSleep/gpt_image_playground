import type {
  ApiMode,
  ApiProfile,
  ApiProvider,
  AppSettings,
  PresetAgentConfig,
  PresetConfig,
  AgentApiConfigMode,
  CustomProviderContentType,
  CustomProviderDefinition,
  DisabledParameterValues,
  CustomProviderModelMapping,
  CustomProviderFileMapping,
  CustomProviderPollMapping,
  CustomProviderRequestMethod,
  CustomProviderResultMapping,
  CustomProviderSubmitMapping,
  CustomProviderTemplate,
  ReferenceImageEditAction,
  RetryMode,
} from '../types'
import { DEFAULT_AGENT_MAX_TOOL_ROUNDS, DEFAULT_STREAM_PARTIAL_IMAGES, DEFAULT_ZIP_DOWNLOAD_ROUTES, IMAGE_PARAMETER_VALUES, ZIP_DOWNLOAD_ROUTE_VALUES } from '../types'
import { isRecord } from './isRecord'
import { assertImageCapabilityRules } from '../domain/image/capabilityRules'
import { customProviderSupportsNativeTransparentBackground } from '../domain/image/customCapabilities'
import { shouldUseApiProxy } from './devProxy'
import { normalizeReasoningEffort, normalizeStreamPartialImages, parseDefaultApiUrl } from './defaultApiUrl'
import { readRuntimeEnv } from './runtimeEnv'
import { isTauri } from './platform'
import { isImportableConfigUrl } from './importableConfigUrl'
import { DEFAULT_IMAGES_MODEL, getImageModelFamily } from '../domain/image/modelCatalog'
import { DEFAULT_BATCH_PROMPT_CONCURRENCY, normalizeBatchPromptConcurrency } from './batchPrompts'
import { normalizeFontMode } from './fonts'
import { DEFAULT_PRIVACY_MODE_SHORTCUT, normalizeShortcutSetting } from './keyboardShortcut'

const OPENAI_DEFAULT_BASE_URL = 'https://api.openai.com/v1'
const RAW_DEFAULT_API_URL = readRuntimeEnv(import.meta.env.VITE_DEFAULT_API_URL)
const DEFAULT_OPENAI_API_PROXY = readRuntimeEnv(import.meta.env.VITE_API_PROXY_AVAILABLE) === 'true'
const DOCKER_DEPLOYMENT = readRuntimeEnv(import.meta.env.VITE_DOCKER_DEPLOYMENT) === 'true'
const DEFAULT_API_URL_PATCH = isImportableConfigUrl(RAW_DEFAULT_API_URL)
  ? null
  : parseDefaultApiUrl(RAW_DEFAULT_API_URL || (DOCKER_DEPLOYMENT && DEFAULT_OPENAI_API_PROXY ? '' : OPENAI_DEFAULT_BASE_URL))
const DEFAULT_BASE_URL = DEFAULT_API_URL_PATCH?.baseUrl ?? ''
export { DEFAULT_IMAGES_MODEL } from '../domain/image/modelCatalog'
export const DEFAULT_RESPONSES_MODEL = 'gpt-6.1-sol'
export const DEFAULT_FAL_BASE_URL = 'https://fal.run'
export const DEFAULT_FAL_MODEL = 'openai/gpt-image-2'
export const DEFAULT_FAL_MODEL_LIST = [
  'openai/gpt-image-2.6/sunburst',
  'openai/gpt-image-2.6/flare',
  'google/nano-banana-2.1',
  'xai/grok-imagine-image/v2.0/text-to-image',
  'bytedance/seedream/v5.5/text-to-image',
].join(', ')
export const NATIVE_IMAGE_PROVIDERS = {
  google: { name: 'Google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-nano-banana-2.1' },
  bytedance: { name: '字节跳动', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3/', model: 'doubao-seedream-5-5-261028' },
  xai: { name: 'xAI', baseUrl: 'https://api.x.ai/v1', model: 'grok-imagine-image-2.0' },
}
export const DEFAULT_OPENAI_PROFILE_ID = 'default-openai'
export const DEFAULT_API_TIMEOUT = 600

export const BUILT_IN_PROVIDER_IDS: ReadonlySet<ApiProvider> = new Set<ApiProvider>(['openai', 'google', 'xai', 'bytedance', 'sb2api-async', 'fal'])
const DEFAULT_CUSTOM_PROVIDER_PATHS = {
  generationPath: 'images/generations',
  editPath: 'images/edits',
  taskPath: 'images/tasks/{task_id}',
}
const DEFAULT_GENERATE_BODY = {
  model: '$profile.model',
  prompt: '$prompt',
  size: '$params.size',
  quality: '$params.quality',
  output_format: '$params.output_format',
  moderation: '$params.moderation',
  output_compression: '$params.output_compression',
  n: '$params.n',
  background: '$params.background',
}
const DEFAULT_EDIT_BODY = DEFAULT_GENERATE_BODY
const DEFAULT_OPENAI_RESULT: CustomProviderResultMapping = {
  imageUrlPaths: ['data.*.url'],
  b64JsonPaths: ['data.*.b64_json'],
}
const DEFAULT_EDIT_FILES: CustomProviderFileMapping[] = [
  { field: 'image[]', source: 'inputImages', array: true },
  { field: 'mask', source: 'mask' },
]

const SUB2API_BODY = {
  ...DEFAULT_GENERATE_BODY,
  complexity: '$params.complexity',
  frame_count: '$params.frame_count',
  frame_duration_ms: '$params.frame_duration_ms',
  svg: '$params.svg',
}

const SUB2API_PROVIDER: CustomProviderDefinition = {
  id: 'sb2api-async',
  name: 'sub2api（异步）',
  template: 'http-image',
  submit: {
    path: 'images/generations/async',
    method: 'POST',
    contentType: 'json',
    body: SUB2API_BODY,
    taskIdPath: 'task_id',
  },
  editSubmit: {
    path: 'images/edits/async',
    method: 'POST',
    contentType: 'multipart',
    body: SUB2API_BODY,
    files: DEFAULT_EDIT_FILES,
    taskIdPath: 'task_id',
  },
  poll: {
    path: 'images/tasks/{task_id}',
    method: 'GET',
    intervalSeconds: 3,
    statusPath: 'status',
    successValues: ['completed'],
    failureValues: ['failed'],
    errorPath: 'error.message',
    result: {
      imageUrlPaths: ['result.data.*.url'],
      b64JsonPaths: ['result.data.*.b64_json'],
    },
  },
}

type ApiProfileProviderDraft = NonNullable<ApiProfile['providerDrafts']>[ApiProvider]

function getDefaultStreamImages(provider: ApiProvider, apiMode: ApiMode): boolean {
  return provider === 'openai' && apiMode === 'responses'
}

export { normalizeReasoningEffort, normalizeStreamPartialImages } from './defaultApiUrl'

export function normalizeAgentMaxToolRounds(value: unknown, fallback: number | undefined = DEFAULT_AGENT_MAX_TOOL_ROUNDS): number {
  const fallbackValue = fallback ?? DEFAULT_AGENT_MAX_TOOL_ROUNDS
  const numeric = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(numeric)) return fallbackValue
  return Math.min(50, Math.max(1, Math.trunc(numeric)))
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

  const providerIds = ['openai', 'google', 'xai', 'bytedance', 'sb2api-async', 'fal', ...customProviders.map((provider) => provider.id)]
  const knownIds = new Set(providerIds)
  const ordered = value
    .map(String)
    .filter((id, idx, list) => knownIds.has(id) && list.indexOf(id) === idx)

  return [...ordered, ...providerIds.filter((id) => !ordered.includes(id))]
}

function normalizeAgentApiConfigMode(value: unknown): AgentApiConfigMode {
  return value === 'native' || value === 'hybrid' ? value : 'off'
}

export function isAgentTextApiProfile(profile: ApiProfile): boolean {
  return profile.provider === 'openai' && profile.apiMode === 'responses'
}

function isCustomProviderTemplate(value: unknown): value is CustomProviderTemplate {
  return value === 'http-image'
}

function normalizeProviderPath(value: unknown, fallback: string): string {
  return (typeof value === 'string' && value.trim() ? value : fallback).trim().replace(/^\/+/, '').replace(/^v1\//, '')
}

function normalizeStringRecord(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== 'object') return undefined

  const entries = Object.entries(value as Record<string, unknown>)
    .filter((entry): entry is [string, string | number | boolean] =>
      typeof entry[0] === 'string' && ['string', 'number', 'boolean'].includes(typeof entry[1]),
    )
    .map(([key, item]) => [key, String(item)] as const)

  return entries.length ? Object.fromEntries(entries) : undefined
}

function normalizeStringArray(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string' && Boolean(item.trim())).map((item) => item.trim())
    : fallback
}

function normalizeRequestMethod(value: unknown, fallback: CustomProviderRequestMethod = 'POST'): CustomProviderRequestMethod {
  return value === 'GET' || value === 'POST' ? value : fallback
}

function normalizeContentType(value: unknown, fallback: CustomProviderContentType = 'json'): CustomProviderContentType {
  return value === 'multipart' || value === 'json' ? value : fallback
}

function normalizeBodyTemplate(value: unknown, fallback: Record<string, unknown>): Record<string, unknown> {
  return isRecord(value) ? value : fallback
}

function normalizeFileMappings(value: unknown, fallback: CustomProviderFileMapping[] = []): CustomProviderFileMapping[] {
  if (!Array.isArray(value)) return fallback
  const files = value
    .map((item): CustomProviderFileMapping | null => {
      if (!isRecord(item) || typeof item.field !== 'string' || !item.field.trim()) return null
      if (item.source !== 'inputImages' && item.source !== 'mask') return null
      return {
        field: item.field.trim(),
        source: item.source,
        array: Boolean(item.array),
      }
    })
    .filter((item): item is CustomProviderFileMapping => Boolean(item))
  return files.length ? files : fallback
}

function normalizeResultMapping(value: unknown, fallback: CustomProviderResultMapping = DEFAULT_OPENAI_RESULT): CustomProviderResultMapping {
  const record = isRecord(value) ? value : {}
  const imageUrlPaths = normalizeStringArray(record.imageUrlPaths, fallback.imageUrlPaths ?? [])
  const b64JsonPaths = normalizeStringArray(record.b64JsonPaths, fallback.b64JsonPaths ?? [])
  return {
    imageUrlPaths,
    b64JsonPaths,
  }
}

function normalizeDisabledParameterValues(value: unknown): DisabledParameterValues | undefined {
  if (!isRecord(value)) return undefined
  const entries = Object.entries(IMAGE_PARAMETER_VALUES).flatMap(([key, choices]) => {
    const input = value[key]
    if (!Array.isArray(input)) return []
    const disabled = choices.filter((choice) => input.includes(choice))
    return disabled.length ? [[key, disabled]] : []
  })
  return Object.fromEntries(entries)
}

function normalizeSubmitMapping(value: unknown, fallback: CustomProviderSubmitMapping): CustomProviderSubmitMapping {
  const record = isRecord(value) ? value : {}
  const contentType = normalizeContentType(record.contentType, fallback.contentType ?? 'json')
  const omitValues = isRecord(record.omitValues) ? Object.fromEntries(Object.entries(record.omitValues).flatMap(([key, values]) => {
    if (!key.startsWith('$') || !Array.isArray(values)) return []
    const items = values.filter((item): item is string | number | boolean => typeof item === 'string' || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item))
    return items.length ? [[key, items]] : []
  })) : fallback.omitValues
  return {
    path: normalizeProviderPath(record.path, fallback.path),
    method: normalizeRequestMethod(record.method, fallback.method ?? 'POST'),
    contentType,
    query: normalizeStringRecord(record.query) ?? fallback.query,
    body: normalizeBodyTemplate(record.body, fallback.body ?? (contentType === 'multipart' ? DEFAULT_EDIT_BODY : DEFAULT_GENERATE_BODY)),
    disabledParameterValues: normalizeDisabledParameterValues(record.disabledParameterValues),
    omitValues,
    files: contentType === 'multipart' ? normalizeFileMappings(record.files, fallback.files) : undefined,
    taskIdPath: typeof record.taskIdPath === 'string' && record.taskIdPath.trim() ? record.taskIdPath.trim() : fallback.taskIdPath,
    result: normalizeResultMapping(record.result, fallback.result ?? DEFAULT_OPENAI_RESULT),
  }
}

function normalizePollMapping(value: unknown, fallback?: CustomProviderPollMapping): CustomProviderPollMapping | undefined {
  if (!isRecord(value) && !fallback) return undefined
  const record = isRecord(value) ? value : {}
  const path = normalizeProviderPath(record.path, fallback?.path ?? DEFAULT_CUSTOM_PROVIDER_PATHS.taskPath)
  const statusPath = typeof record.statusPath === 'string' && record.statusPath.trim() ? record.statusPath.trim() : fallback?.statusPath
  if (!statusPath) return undefined

  return {
    path,
    method: normalizeRequestMethod(record.method, fallback?.method ?? 'GET'),
    query: normalizeStringRecord(record.query) ?? fallback?.query,
    intervalSeconds: typeof record.intervalSeconds === 'number' && Number.isFinite(record.intervalSeconds)
      ? Math.max(1, record.intervalSeconds)
      : fallback?.intervalSeconds ?? 5,
    statusPath,
    successValues: normalizeStringArray(record.successValues, fallback?.successValues ?? ['SUCCESS', 'succeeded', 'completed', 'COMPLETED']),
    failureValues: normalizeStringArray(record.failureValues, fallback?.failureValues ?? ['FAILURE', 'failed', 'error', 'FAILED', 'cancelled']),
    errorPath: typeof record.errorPath === 'string' && record.errorPath.trim() ? record.errorPath.trim() : fallback?.errorPath,
    result: normalizeResultMapping(record.result, fallback?.result ?? DEFAULT_OPENAI_RESULT),
  }
}

function legacyCustomProviderToManifest(record: Record<string, unknown>): Record<string, unknown> | null {
  if (record.template !== 'openai-compatible' && record.template !== 'openai-compatible-async') return null
  const isAsync = record.template === 'openai-compatible-async'
  const taskResultPath = typeof record.taskResultPath === 'string' && record.taskResultPath.trim() ? record.taskResultPath.trim() : 'data.data'
  return {
    id: record.id,
    name: record.name,
    modelList: record.modelList,
    capabilityRules: record.capabilityRules,
    disabledParameterValues: record.disabledParameterValues,
    template: 'http-image',
    submit: {
      path: record.generationPath ?? DEFAULT_CUSTOM_PROVIDER_PATHS.generationPath,
      method: 'POST',
      contentType: 'json',
      query: isAsync ? normalizeStringRecord(record.submitQuery) ?? { async: 'true' } : undefined,
      body: DEFAULT_GENERATE_BODY,
      taskIdPath: isAsync ? (record.taskIdPath ?? 'data') : undefined,
      result: DEFAULT_OPENAI_RESULT,
    },
    editSubmit: {
      path: record.editPath ?? DEFAULT_CUSTOM_PROVIDER_PATHS.editPath,
      method: 'POST',
      contentType: 'multipart',
      query: isAsync ? normalizeStringRecord(record.submitQuery) ?? { async: 'true' } : undefined,
      body: DEFAULT_EDIT_BODY,
      files: DEFAULT_EDIT_FILES,
      taskIdPath: isAsync ? (record.taskIdPath ?? 'data') : undefined,
      result: DEFAULT_OPENAI_RESULT,
    },
    poll: isAsync ? {
      path: record.taskPath ?? DEFAULT_CUSTOM_PROVIDER_PATHS.taskPath,
      method: 'GET',
      statusPath: record.taskStatusPath ?? 'data.status',
      successValues: normalizeStringArray(record.taskSuccessValues, ['SUCCESS', 'succeeded', 'completed', 'COMPLETED']),
      failureValues: normalizeStringArray(record.taskFailureValues, ['FAILURE', 'failed', 'error', 'FAILED']),
      errorPath: 'data.fail_reason',
      intervalSeconds: typeof record.pollIntervalSeconds === 'number' ? record.pollIntervalSeconds : 5,
      result: {
        imageUrlPaths: [`${taskResultPath}.data.*.url`],
        b64JsonPaths: [`${taskResultPath}.data.*.b64_json`],
      },
    } : undefined,
  }
}

function createCustomProviderId(name: string, usedIds: Set<string>): string {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'custom'
  let id = `custom-${slug}`
  let index = 2
  while (usedIds.has(id) || BUILT_IN_PROVIDER_IDS.has(id)) {
    id = `custom-${slug}-${index}`
    index += 1
  }
  usedIds.add(id)
  return id
}

function normalizeCustomProviderMapping(record: Record<string, unknown>): CustomProviderModelMapping {
  const capabilityRules = record.capabilityRules
  if (capabilityRules !== undefined) assertImageCapabilityRules(capabilityRules)
  const imageSize = isRecord(record.imageSize) ? record.imageSize : undefined
  const ratios = normalizeStringArray(imageSize?.ratios, []).filter((value) => /^[a-z][a-z0-9_-]*$/i.test(value) || /^\d+(?:\.\d+)?:\d+(?:\.\d+)?$/.test(value) && value.split(':').every((part) => Number(part) > 0))
  const resolutions = normalizeStringArray(imageSize?.resolutions, []).map((value) => value.toUpperCase())

  return {
    capabilityRules,
    disabledParameterValues: normalizeDisabledParameterValues(record.disabledParameterValues),
    imageSize: imageSize?.mode === 'pixels' ? { mode: 'pixels' }
      : imageSize?.mode === 'aspect-ratio' && ratios.length && Array.isArray(imageSize.resolutions)
        ? { mode: 'aspect-ratio', ratios: [...new Set(ratios)], resolutions: [...new Set(resolutions)] }
        : undefined,
    submit: normalizeSubmitMapping(record.submit, {
      path: DEFAULT_CUSTOM_PROVIDER_PATHS.generationPath,
      method: 'POST',
      contentType: 'json',
      body: DEFAULT_GENERATE_BODY,
      result: DEFAULT_OPENAI_RESULT,
    }),
    editSubmit: isRecord(record.editSubmit) ? normalizeSubmitMapping(record.editSubmit, {
      path: DEFAULT_CUSTOM_PROVIDER_PATHS.editPath,
      method: 'POST',
      contentType: 'multipart',
      body: DEFAULT_EDIT_BODY,
      files: DEFAULT_EDIT_FILES,
      result: DEFAULT_OPENAI_RESULT,
    }) : undefined,
    poll: normalizePollMapping(record.poll),
  }
}

export function normalizeCustomProviderDefinition(input: unknown, usedIds = new Set<string>()): CustomProviderDefinition | null {
  if (!input || typeof input !== 'object') return null
  const rawRecord = input as Record<string, unknown>
  const record = legacyCustomProviderToManifest(rawRecord) ?? rawRecord
  const template = record.template == null ? 'http-image' : isCustomProviderTemplate(record.template) ? record.template : null
  if (!template || !isRecord(record.submit)) return null

  const rawName = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : '自定义服务商'
  const id = typeof record.id === 'string' && record.id.trim() && !BUILT_IN_PROVIDER_IDS.has(record.id.trim()) && !usedIds.has(record.id.trim())
    ? record.id.trim()
    : createCustomProviderId(rawName, usedIds)
  usedIds.add(id)

  const modelList = isRecord(record.modelList) ? record.modelList : undefined
  const path = normalizeProviderPath(modelList?.path, '')
  return {
    id,
    name: rawName,
    template,
    modelList: path ? {
      path,
      listPath: typeof modelList?.listPath === 'string' ? modelList.listPath.trim() : undefined,
      nextCursorPath: typeof modelList?.nextCursorPath === 'string' ? modelList.nextCursorPath.trim() : undefined,
      cursorParam: typeof modelList?.cursorParam === 'string' ? modelList.cursorParam.trim() : undefined,
      idPath: typeof modelList?.idPath === 'string' ? modelList.idPath.trim() : undefined,
    } : undefined,
    ...normalizeCustomProviderMapping(record),
    modelOverrides: Array.isArray(record.modelOverrides) ? record.modelOverrides.flatMap((item) => {
      if (!isRecord(item) || !isRecord(item.submit)) return []
      const models = normalizeStringArray(item.models, [])
      return models.length ? [{ models, ...normalizeCustomProviderMapping(item) }] : []
    }) : undefined,
  }
}

export function normalizeCustomProviderDefinitions(input: unknown): CustomProviderDefinition[] {
  const usedIds = new Set<string>()
  const list = Array.isArray(input) ? input : []
  return list
    .map((item) => normalizeCustomProviderDefinition(item, usedIds))
    .filter((item): item is CustomProviderDefinition => Boolean(item))
}

export function createDefaultOpenAIProfile(overrides: Partial<ApiProfile> = {}): ApiProfile {
  const apiMode = overrides.apiMode ?? DEFAULT_API_URL_PATCH?.apiMode ?? 'images'
  const streamImages = overrides.streamImages ?? DEFAULT_API_URL_PATCH?.streamImages ?? getDefaultStreamImages('openai', apiMode)

  return {
    id: DEFAULT_OPENAI_PROFILE_ID,
    ...(!overrides.id && DEFAULT_API_URL_PATCH?.showInModelList !== undefined
      ? { showInModelList: DEFAULT_API_URL_PATCH.showInModelList }
      : {}),
    name: DEFAULT_API_URL_PATCH?.name ?? '默认',
    provider: 'openai',
    baseUrl: DEFAULT_BASE_URL,
    apiKey: DEFAULT_API_URL_PATCH?.apiKey ?? '',
    model: DEFAULT_API_URL_PATCH?.model ?? (apiMode === 'responses' ? DEFAULT_RESPONSES_MODEL : DEFAULT_IMAGES_MODEL),
    imageGenerationModel: DEFAULT_API_URL_PATCH?.imageGenerationModel ?? DEFAULT_IMAGES_MODEL,
    timeout: DEFAULT_API_URL_PATCH?.timeout ?? DEFAULT_API_TIMEOUT,
    svgModel: DEFAULT_API_URL_PATCH?.svgModel,
    svgReasoningEffort: DEFAULT_API_URL_PATCH?.svgReasoningEffort,
    responseFormatB64Json: DEFAULT_API_URL_PATCH?.responseFormatB64Json,
    reasoningEffort: DEFAULT_API_URL_PATCH?.reasoningEffort,
    codexCli: DEFAULT_API_URL_PATCH?.codexCli ?? false,
    apiProxy: DEFAULT_OPENAI_API_PROXY,
    streamPartialImages: DEFAULT_API_URL_PATCH?.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES,
    transparentBackgroundMethod: DEFAULT_API_URL_PATCH?.transparentBackgroundMethod ?? 'api',
    ...overrides,
    apiMode,
    streamImages,
  }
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

  if (provider === 'google' || provider === 'xai' || provider === 'bytedance') {
    const defaults = NATIVE_IMAGE_PROVIDERS[provider]
    return {
      ...profile,
      provider,
      baseUrl: savedDraft?.baseUrl ?? defaults.baseUrl,
      model: savedDraft?.model ?? defaults.model,
      apiMode: 'images',
      codexCli: false,
      apiProxy: false,
      streamImages: false,
      responseFormatB64Json: savedDraft?.responseFormatB64Json,
      transparentBackgroundMethod: provider === 'bytedance' ? savedDraft?.transparentBackgroundMethod ?? 'api' : 'local',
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

  if (customProvider) {
    const shouldUseOpenAIDefaults = profile.provider === 'fal'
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
  const nextStreamImages = savedDraft?.streamImages ?? (profile.provider === 'openai'
    ? profile.streamImages
    : getDefaultStreamImages(provider, nextApiMode))
  const nextStreamPartialImages = savedDraft?.streamPartialImages ?? (profile.provider === 'openai'
    ? profile.streamPartialImages
    : DEFAULT_STREAM_PARTIAL_IMAGES)

  return {
    ...profile,
    provider,
    baseUrl: savedDraft?.baseUrl ?? DEFAULT_BASE_URL,
    model: savedDraft?.model ?? DEFAULT_IMAGES_MODEL,
    imageGenerationModel: savedDraft?.imageGenerationModel ?? profile.imageGenerationModel,
    apiMode: nextApiMode,
    reasoningEffort: savedDraft?.reasoningEffort ?? profile.reasoningEffort,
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
  const nativeTransparentBackgroundUnavailable = customProviderIds.has(provider) && !nativeTransparentProviderIds.has(provider)
  const transparentBackgroundMethod = nativeTransparentBackgroundUnavailable ? 'local' : 'api'
  const fallback = provider === 'fal'
    ? createDefaultFalProfile()
    : createDefaultOpenAIProfile({ transparentBackgroundMethod })
  const baseUrl = typeof input.baseUrl === 'string' ? input.baseUrl : undefined
  const model = (typeof input.model === 'string' && normalizeModelList(input.model)) || undefined
  const imageGenerationModel = typeof input.imageGenerationModel === 'string' ? input.imageGenerationModel.trim() : ''
  const apiMode = input.apiMode === 'responses' ? 'responses' : input.apiMode === 'images' ? 'images' : undefined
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
  const provider: ApiProvider = BUILT_IN_PROVIDER_IDS.has(rawProvider) || customProviderIds.has(rawProvider) ? rawProvider : 'openai'
  const apiMode: ApiMode = provider === 'openai' && record.apiMode === 'responses' ? 'responses' : 'images'
  const nativeProvider = provider === 'google' || provider === 'xai' || provider === 'bytedance' ? NATIVE_IMAGE_PROVIDERS[provider] : null
  const providerFallback = nativeProvider
    ? { baseUrl: nativeProvider.baseUrl, model: nativeProvider.model, transparentBackgroundMethod: provider === 'bytedance' ? 'api' as const : 'local' as const, ...fallback }
    : customProviderIds.has(provider)
    ? { transparentBackgroundMethod: 'local' as const, ...fallback }
    : fallback
  const defaults = provider === 'fal'
    ? createDefaultFalProfile(providerFallback)
    : createDefaultOpenAIProfile({ ...providerFallback, apiMode })
  const rawBaseUrl = typeof record.baseUrl === 'string' ? record.baseUrl : defaults.baseUrl
  const streamImages = provider === 'openai'
    ? typeof record.streamImages === 'boolean' ? record.streamImages : defaults.streamImages
    : false
  const nativeTransparentBackgroundUnavailable = (Boolean(nativeProvider) && provider !== 'bytedance') || (customProviderIds.has(provider) && !nativeTransparentProviderIds.has(provider))

  return {
    ...defaults,
    id: typeof record.id === 'string' && record.id.trim() ? record.id : defaults.id,
    isDefault: typeof record.isDefault === 'boolean' ? record.isDefault : undefined,
    name: typeof record.name === 'string' && record.name.trim() ? record.name : defaults.name,
    description: typeof record.description === 'string' && record.description.trim() ? record.description : undefined,
    provider,
    baseUrl: provider === 'fal' ? rawBaseUrl.trim().replace(/\/+$/, '') : rawBaseUrl,
    apiKey: typeof record.apiKey === 'string' ? record.apiKey : defaults.apiKey,
    model: (typeof record.model === 'string' && normalizeModelList(record.model)) || defaults.model,
    selectedModel: typeof record.selectedModel === 'string' && record.selectedModel.trim() ? record.selectedModel.trim() : undefined,
    showInModelList: record.showInModelList === true ? true : undefined,
    imageGenerationModel: typeof record.imageGenerationModel === 'string'
      ? record.imageGenerationModel.trim()
      : '',
    timeout: typeof record.timeout === 'number' && Number.isFinite(record.timeout) ? record.timeout : defaults.timeout,
    apiMode,
    reasoningEffort: normalizeReasoningEffort(record.reasoningEffort),
    codexCli: !nativeProvider && Boolean(record.codexCli),
    apiProxy: provider === 'sb2api-async' ? false : typeof record.apiProxy === 'boolean' ? record.apiProxy : defaults.apiProxy,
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

function validateDeploymentProviderIds(input: unknown) {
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

function normalizeDeploymentProfileEntries(input: unknown, customProviderIds: Set<string>, nativeTransparentProviderIds = new Set<string>(), deploymentConfig = false) {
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
  const customProviders = normalizeCustomProviderDefinitions(record.customProviders)
  const customProviderIds = new Set(customProviders.map((provider) => provider.id))
  const nativeTransparentProviderIds = new Set(customProviders.filter((provider) => customProviderSupportsNativeTransparentBackground(provider)).map((provider) => provider.id))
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
  const normalizedProfiles = Array.isArray(record.profiles) && record.profiles.length
    ? record.profiles.map((profile) => {
        const provider = isRecord(profile) && typeof profile.provider === 'string' ? profile.provider : ''
        const fallback = nativeTransparentProviderIds.has(provider) ? { transparentBackgroundMethod: 'api' as const } : undefined
        return normalizeApiProfile(profile, fallback, customProviderIds, nativeTransparentProviderIds)
      })
    : [legacyProfile]
  const defaultProfileId = getDefaultApiProfileId({ profiles: normalizedProfiles })
  const profiles = normalizedProfiles.map((profile) => ({
    ...profile,
    isDefault: profile.id === defaultProfileId ? true : undefined,
  }))
  const activeProfileId = typeof record.activeProfileId === 'string' && profiles.some((p) => p.id === record.activeProfileId)
    ? record.activeProfileId
    : profiles[0].id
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

export function getCustomProviderDefinition(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider): CustomProviderDefinition | null {
  if (provider === 'sb2api-async') return SUB2API_PROVIDER
  return settings.customProviders.find((item) => item.id === provider) ?? null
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

export function getApiProviderLabel(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider): string {
  if (provider === 'google' || provider === 'xai' || provider === 'bytedance') return NATIVE_IMAGE_PROVIDERS[provider].name
  if (provider === 'fal') return 'fal.ai'
  if (provider === 'openai') return 'OpenAI'
  if (provider === 'sb2api-async') return SUB2API_PROVIDER.name
  return getCustomProviderDefinition(settings, provider)?.name ?? provider
}

export function isOpenAICompatibleProvider(settings: Pick<AppSettings, 'customProviders'>, provider: ApiProvider): boolean {
  return provider === 'openai' || Boolean(getCustomProviderDefinition(settings, provider))
}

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

function validateCustomProviderTaskMappings(providers: CustomProviderDefinition[]) {
  const invalid = providers.find((provider) =>
    ((provider.submit.taskIdPath || provider.editSubmit?.taskIdPath) && !provider.poll)
    || provider.modelOverrides?.some((item) => (item.submit.taskIdPath || item.editSubmit?.taskIdPath) && !item.poll && !provider.poll),
  )
  if (invalid) throw new Error(`自定义服务商「${invalid.name}」配置了 taskIdPath，但缺少 poll`)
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
    const customProviderIds = new Set(customProviders.map((provider) => provider.id))
    const nativeTransparentProviderIds = new Set(customProviders.filter((provider) => customProviderSupportsNativeTransparentBackground(provider)).map((provider) => provider.id))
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
  const family = getImageModelFamily(resolved)
  if (family) {
    return { ...resolved, codexCli: false, streamImages: false, transparentBackgroundMethod: family === 'seedream' && (!customProvider || customProviderSupportsNativeTransparentBackground(customProvider, model)) ? resolved.transparentBackgroundMethod : 'local' }
  }
  return customProvider && !customProviderSupportsNativeTransparentBackground(customProvider, model)
    ? { ...resolved, transparentBackgroundMethod: 'local' }
    : resolved
}

export function getProfileById(settings: AppSettings, profileId: string | null | undefined, model?: string | null): ApiProfile | null {
  if (!profileId) return null
  const normalized = normalizeSettings(settings)
  const profile = normalized.profiles.find((item) => item.id === profileId)
  return profile ? resolveApiProfileModel(profile, model ?? undefined, getCustomProviderDefinition(normalized, profile.provider)) : null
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

export interface ApiProfileModelGroup {
  profileId: string
  name: string
  providerLabel: string
  models: string[]
}

/**
 * 实际使用的配置排在最前；允许跨配置选择时，追加开启展示的配置并保持原有顺序。
 * 模型列表从保存的配置读取，解析后的运行时配置只包含当前选中的模型。
 */
export function getApiProfileModelGroups(
  settings: Partial<AppSettings> | unknown,
  activeProfileId?: string,
  canSwitchProfile = true,
): ApiProfileModelGroup[] {
  const normalized = normalizeSettings(settings)
  const currentId = activeProfileId ?? normalized.activeProfileId
  const groups = normalized.profiles
    .filter((profile) => profile.id === currentId || (canSwitchProfile && profile.showInModelList))
    .map((profile) => ({
      profileId: profile.id,
      name: profile.name,
      providerLabel: getApiProviderLabel(normalized, profile.provider),
      models: splitModelList(profile.model),
    }))
    .filter((group) => group.models.length > 0)
  const activeIndex = groups.findIndex((group) => group.profileId === currentId)
  if (activeIndex <= 0) return groups
  const [active] = groups.splice(activeIndex, 1)
  groups.unshift(active)
  return groups
}

export function validateApiProfile(profile: ApiProfile): string | null {
  if (!profile.name.trim()) return '缺少名称'
  if (profile.provider !== 'fal' && !profile.baseUrl.trim() && !shouldUseApiProxy(profile.apiProxy)) return '缺少 API URL'
  if (!profile.apiKey.trim()) return '缺少 API Key'
  if (!profile.model.trim()) return '缺少模型 ID'
  return null
}

function isDefaultOpenAIProfile(profile: ApiProfile): boolean {
  return profile.id === DEFAULT_OPENAI_PROFILE_ID &&
    profile.name === '默认' &&
    !profile.showInModelList &&
    profile.provider === 'openai' &&
    profile.baseUrl === DEFAULT_BASE_URL &&
    profile.apiKey === '' &&
    profile.model === DEFAULT_IMAGES_MODEL &&
    profile.imageGenerationModel === DEFAULT_IMAGES_MODEL &&
    profile.timeout === DEFAULT_API_TIMEOUT &&
    profile.apiMode === 'images' &&
    profile.reasoningEffort === undefined &&
    profile.codexCli === false &&
    profile.apiProxy === DEFAULT_OPENAI_API_PROXY &&
    profile.streamImages === false &&
    profile.streamPartialImages === DEFAULT_STREAM_PARTIAL_IMAGES &&
    profile.transparentBackgroundMethod === 'api'
}

function hasOnlyDefaultProfiles(settings: AppSettings): boolean {
  return settings.customProviders.length === 0 &&
    settings.profiles.length === 1 &&
    settings.activeProfileId === DEFAULT_OPENAI_PROFILE_ID &&
    isDefaultOpenAIProfile(settings.profiles[0])
}

function createImportedProfileId(provider: ApiProvider, usedIds: Set<string>): string {
  let id = `${provider}-imported-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  while (usedIds.has(id)) {
    id = `${provider}-imported-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
  }
  usedIds.add(id)
  return id
}

function createPresetProfileId(provider: ApiProvider, record: Record<string, unknown>, usedIds: Set<string>): string {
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
  return JSON.stringify({ ...profile, id: undefined, isDefault: undefined })
}

export function isPristineNewOpenAIProfile(profile: ApiProfile): boolean {
  if (profile.apiKey || profile.isDefault || profile.provider !== 'openai') return false
  const initial = normalizeApiProfile(createDefaultOpenAIProfile({ id: profile.id, name: '新配置' }))
  return getApiProfileContentKey(profile) === getApiProfileContentKey(initial)
}

function getApiProfileDedupKey(profile: ApiProfile): string {
  return JSON.stringify([
    profile.provider,
    profile.baseUrl.trim().toLowerCase(),
    profile.apiKey.trim(),
    profile.model.trim(),
    profile.imageGenerationModel?.trim(),
    profile.apiMode,
    profile.reasoningEffort,
    profile.svgModel?.trim(),
    profile.svgReasoningEffort,
    profile.responseFormatB64Json,
    profile.apiProxy,
    Boolean(profile.showInModelList),
    profile.timeout,
  ])
}

function getApiProfileConnectionKey(profile: ApiProfile): string {
  return JSON.stringify([
    profile.provider,
    profile.baseUrl.trim().toLowerCase(),
    profile.model.trim(),
    profile.imageGenerationModel?.trim(),
    profile.apiMode,
    profile.reasoningEffort,
    profile.svgModel?.trim(),
    profile.svgReasoningEffort,
    profile.responseFormatB64Json,
    profile.apiProxy,
    Boolean(profile.showInModelList),
    profile.timeout,
  ])
}

function getCustomProviderDedupKey({ id, ...config }: CustomProviderDefinition): string {
  return JSON.stringify(config)
}

function mergeImportedCustomProviders(currentProviders: CustomProviderDefinition[], importedProviders: CustomProviderDefinition[]) {
  const providers = [...currentProviders]
  const providerIdMap = new Map<string, string>()
  const usedIds = new Set(providers.map((provider) => provider.id))

  for (const provider of importedProviders) {
    const sameIdIdx = providers.findIndex((item) => item.id === provider.id)
    if (sameIdIdx >= 0) {
      providers[sameIdIdx] = provider
      providerIdMap.set(provider.id, provider.id)
      continue
    }

    const normalized = normalizeCustomProviderDefinition(provider, usedIds)
    if (!normalized) continue
    providerIdMap.set(provider.id, normalized.id)
    providers.push(normalized)
  }

  return { providers, providerIdMap }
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
  const dedupKey = getApiProfileDedupKey(profile)
  const exact = normalized.profiles.find((item) => getApiProfileDedupKey(item) === dedupKey)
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
  const customProviderIds = new Set(normalizedImported.customProviders.map((provider) => provider.id))
  const nativeTransparentProviderIds = new Set(normalizedImported.customProviders.filter((provider) => customProviderSupportsNativeTransparentBackground(provider)).map((provider) => provider.id))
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

export const DEFAULT_SETTINGS: AppSettings = normalizeSettings({
  profiles: [createDefaultOpenAIProfile()],
  baseUrl: DEFAULT_BASE_URL,
  apiKey: DEFAULT_API_URL_PATCH?.apiKey ?? '',
  model: DEFAULT_API_URL_PATCH?.model ?? (DEFAULT_API_URL_PATCH?.apiMode === 'responses' ? DEFAULT_RESPONSES_MODEL : DEFAULT_IMAGES_MODEL),
  timeout: DEFAULT_API_TIMEOUT,
  apiMode: DEFAULT_API_URL_PATCH?.apiMode ?? 'images',
  codexCli: DEFAULT_API_URL_PATCH?.codexCli ?? false,
  apiProxy: DEFAULT_OPENAI_API_PROXY,
  streamImages: DEFAULT_API_URL_PATCH?.streamImages ?? getDefaultStreamImages('openai', DEFAULT_API_URL_PATCH?.apiMode ?? 'images'),
  streamPartialImages: DEFAULT_API_URL_PATCH?.streamPartialImages ?? DEFAULT_STREAM_PARTIAL_IMAGES,
  customProviders: [],
  clearInputAfterSubmit: false,
  persistInputOnRestart: true,
  reuseTaskApiProfileTemporarily: false,
  alwaysShowRetryButton: false,
  saveTasksToActiveFavoriteCollection: true,
  retryMode: 'new',
  allowPromptRewrite: false,
  imagePromptHints: true,
  taskCompletionNotification: false,
  autoCheckUpdate: true,
  writeLogFile: true,
  enterSubmit: false,
  privacyModeShortcut: DEFAULT_PRIVACY_MODE_SHORTCUT,
  showBatchPrompt: false,
  batchPromptEnabled: false,
  batchPromptMode: 'queue',
  batchPromptConcurrencyLimited: true,
  batchPromptConcurrency: DEFAULT_BATCH_PROMPT_CONCURRENCY,
  referenceImageEditAction: 'ask',
  zipDownloadRoutes: DEFAULT_ZIP_DOWNLOAD_ROUTES,
  saveLocationMode: 'ask',
  agentScrollToBottomAfterSubmit: true,
  agentMaxToolRounds: DEFAULT_AGENT_MAX_TOOL_ROUNDS,
  agentWebSearch: false,
  agentMathFormattingPrompt: true,
  agentApiConfigMode: 'off',
  agentTextProfileId: null,
  agentImageProfileId: null,
})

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
