import type { ApiProfile, ApiProvider, AppSettings, BuiltInApiProvider, CustomProviderDefinition, TaskParams } from '../types'
import { shouldUseApiProxy } from '../lib/devProxy'
import { localizeApiProviderLabel, t } from '../lib/i18n'
import { supportsNativeTransparentBackground } from '../domain/image/modelCatalog'
import { getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { callModelCompatImageApi, fetchOpenAICompatModels, fetchXaiModels } from './compatAdapters'
import { IMAGINEART_PROVIDER, OPENAI_IMAGE_TASK_PROVIDER, SUB2API_PROVIDER } from './customProviderSchema'
import { callFalAiImageApi, fetchFalModels, getFalQueuedImageResult } from './fal'
import { callGoogleImageApi, fetchGoogleModels } from './google'
import { callCustomHttpImageApi, getCustomQueuedImageResult, pollCustomTaskResult } from './httpTemplate'
import { callConcurrentImageRequests, prepareImageApiRequest, prepareImagePipelineRequest, type CallApiOptions, type CallApiResult } from './imagePipeline'
import { callOpenAIImageApi } from './openai'
import { DEFAULT_BASE_URL, DEFAULT_FAL_BASE_URL, DEFAULT_FAL_MODEL_LIST, DEFAULT_IMAGINEART_BASE_URL, DEFAULT_IMAGINEART_MODEL_LIST, getDefaultModelForMode, getDefaultStreamImages, NATIVE_IMAGE_PROVIDERS } from './profileConfig'
import { BUILT_IN_PROFILE_OPTIONS, CUSTOM_PROFILE_OPTIONS } from './providerOptions'
import type { ProviderAdapter } from './types'

const COMPATIBLE_DEFAULTS = {
  baseUrl: DEFAULT_BASE_URL,
  apiVersion: 'v1' as const,
  defaultModel: getDefaultModelForMode,
}

const IMAGE_FEATURES = {
  apiProxy: false,
  modelList: true,
  asyncRecovery: false,
  openAICompatible: false,
  nativeTransparent: () => false,
}

const generateCompatible: ProviderAdapter['generate'] = (opts, profile, prepared) =>
  callModelCompatImageApi(opts, profile, prepared.output, pollCustomTaskResult, builtinAdapters.get(profile.provider)!.defaults.apiVersion)
const pollCompatible: ProviderAdapter['pollAsyncJob'] = (profile, job, params, signal) =>
  getCustomQueuedImageResult(profile, OPENAI_IMAGE_TASK_PROVIDER, job.jobId, params, signal, builtinAdapters.get(profile.provider)!.defaults.apiVersion)

const fetchCompatible: ProviderAdapter['fetchModels'] = (profile, opts) =>
  fetchOpenAICompatModels(profile, opts.useProxy, opts.signal, opts.mapping)

function customAdapter(provider: CustomProviderDefinition): ProviderAdapter {
  const mappings = [provider, ...(provider.modelOverrides ?? [])]
  const canPoll = mappings.some((item) => item.poll)
  const usesQueue = canPoll || mappings.some((item) => item.submit.taskIdPath || item.editSubmit?.taskIdPath)
  return {
    id: provider.id,
    label: provider.name,
    kind: 'custom',
    customProvider: provider,
    defaults: COMPATIBLE_DEFAULTS,
    features: {
      ...IMAGE_FEATURES, ...CUSTOM_PROFILE_OPTIONS, apiProxy: !usesQueue, openAICompatible: true,
      modelList: Boolean(provider.modelList), asyncRecovery: canPoll,
      nativeTransparent: (model) => supportsNativeTransparentBackground({ provider: provider.id, model, apiMode: 'images' }, provider),
    },
    fetchModels: provider.modelList ? (profile, opts) => fetchOpenAICompatModels(profile, opts.useProxy, opts.signal, provider.modelList) : undefined,
    generate(opts, profile, { output }) {
      const request = output.request
      if (!request) throw new Error(t('runtimeErrors.missingCustomProviderRequestMapping'))
      const callSingle = (options: CallApiOptions) => callCustomHttpImageApi(options, profile, request, output)
      return output.concurrent ? callConcurrentImageRequests(opts, callSingle) : callSingle(opts)
    },
    pollAsyncJob: canPoll ? (profile, job, params, signal) => getCustomQueuedImageResult(profile, provider, job.jobId, params, signal) : undefined,
  }
}

const sub2api = customAdapter(SUB2API_PROVIDER)
const imagineart = customAdapter(IMAGINEART_PROVIDER)
const openai: ProviderAdapter = {
  id: 'openai', label: 'OpenAI 兼容接口', kind: 'builtin',
  defaults: { ...COMPATIBLE_DEFAULTS, defaultStreamImages: (mode) => getDefaultStreamImages('openai', mode) },
  features: {
    ...IMAGE_FEATURES, ...BUILT_IN_PROFILE_OPTIONS.openai, apiProxy: true,
    openAICompatible: true, asyncRecovery: true,
    nativeTransparent: (model, apiMode = 'images') => supportsNativeTransparentBackground({ provider: 'openai', model, apiMode }),
  },
  fetchModels: fetchCompatible,
  generate: (opts, profile, prepared) => prepared.output.family
    ? generateCompatible(opts, profile, prepared) : callOpenAIImageApi(opts, profile, prepared.output),
  pollAsyncJob: pollCompatible,
}

const builtins = {
  openai,
  google: {
    id: 'google', label: NATIVE_IMAGE_PROVIDERS.google.name, kind: 'builtin',
    defaults: {
      baseUrl: NATIVE_IMAGE_PROVIDERS.google.baseUrl,
      apiVersion: NATIVE_IMAGE_PROVIDERS.google.apiVersion,
      apiKeyPlaceholder: 'AIza...',
      defaultModel: NATIVE_IMAGE_PROVIDERS.google.model,
      defaultStreamImages: () => getDefaultStreamImages('google', 'images'),
    },
    features: { ...IMAGE_FEATURES, ...BUILT_IN_PROFILE_OPTIONS.google, nativeTransparent: (model, apiMode = 'images') => supportsNativeTransparentBackground({ provider: 'google', model, apiMode }) },
    fetchModels: (profile, opts) => fetchGoogleModels(profile, opts.useProxy, opts.signal, opts.mapping),
    generate: callGoogleImageApi,
  },
  xai: {
    id: 'xai', label: NATIVE_IMAGE_PROVIDERS.xai.name, kind: 'builtin',
    defaults: { baseUrl: NATIVE_IMAGE_PROVIDERS.xai.baseUrl, apiVersion: NATIVE_IMAGE_PROVIDERS.xai.apiVersion, apiKeyPlaceholder: 'xai-...', defaultModel: NATIVE_IMAGE_PROVIDERS.xai.model },
    features: { ...IMAGE_FEATURES, ...BUILT_IN_PROFILE_OPTIONS.xai, asyncRecovery: true },
    fetchModels: (profile, opts) => fetchXaiModels(profile, opts.useProxy, opts.signal, opts.mapping),
    generate: generateCompatible, pollAsyncJob: pollCompatible,
  },
  bytedance: {
    id: 'bytedance', label: NATIVE_IMAGE_PROVIDERS.bytedance.name, kind: 'builtin',
    defaults: { baseUrl: NATIVE_IMAGE_PROVIDERS.bytedance.baseUrl, apiVersion: NATIVE_IMAGE_PROVIDERS.bytedance.apiVersion, defaultModel: NATIVE_IMAGE_PROVIDERS.bytedance.model },
    features: { ...IMAGE_FEATURES, ...BUILT_IN_PROFILE_OPTIONS.bytedance, asyncRecovery: true, nativeTransparent: (model, apiMode = 'images') => supportsNativeTransparentBackground({ provider: 'bytedance', model, apiMode }) },
    fetchModels: fetchCompatible, generate: generateCompatible, pollAsyncJob: pollCompatible,
  },
  'new-api': {
    ...openai,
    id: 'new-api', label: 'New API',
    defaults: { ...openai.defaults, baseUrl: '' },
    features: { ...openai.features, nativeTransparent: (model, apiMode = 'images') => supportsNativeTransparentBackground({ provider: 'new-api', model, apiMode }) },
    generate: (opts, profile, prepared) => prepared.output.family === 'gemini'
      ? callGoogleImageApi(opts, profile, prepared) : openai.generate(opts, profile, prepared),
  },
  'sb2api-async': {
    ...sub2api, kind: 'builtin', features: { ...sub2api.features, modelList: true }, fetchModels: fetchCompatible,
  },
  fal: {
    id: 'fal', label: 'fal.ai', kind: 'builtin',
    defaults: { baseUrl: DEFAULT_FAL_BASE_URL, apiVersion: 'v1', apiKeyPlaceholder: 'FAL_KEY', defaultModel: DEFAULT_FAL_MODEL_LIST },
    features: { ...IMAGE_FEATURES, ...BUILT_IN_PROFILE_OPTIONS.fal, asyncRecovery: true, nativeTransparent: (model) => supportsNativeTransparentBackground({ provider: 'fal', model, apiMode: 'images' }) },
    fetchModels: (profile, opts) => fetchFalModels(profile, opts.signal, opts.mapping),
    generate: callFalAiImageApi,
    async pollAsyncJob(profile, job, params, signal) {
      if (!job.endpoint) throw new Error(t('runtimeErrors.falAsyncTaskMissingEndpoint'))
      return getFalQueuedImageResult(profile, job.endpoint, job.jobId, params, signal)
    },
  },
  imagineart: {
    ...imagineart, kind: 'builtin',
    defaults: { baseUrl: DEFAULT_IMAGINEART_BASE_URL, apiVersion: 'v1', apiKeyPlaceholder: 'IMAGINE_API_KEY', defaultModel: DEFAULT_IMAGINEART_MODEL_LIST },
    features: {
      ...imagineart.features, ...BUILT_IN_PROFILE_OPTIONS.imagineart,
      modelList: false, apiProxy: false, openAICompatible: false, asyncRecovery: true,
      nativeTransparent: () => false,
    },
  },
} satisfies Record<BuiltInApiProvider, ProviderAdapter>

export const builtinAdapters: ReadonlyMap<string, ProviderAdapter> = new Map(Object.entries(builtins))

export function findProviderAdapter(settings: Pick<AppSettings, 'customProviders'>, providerId: ApiProvider): ProviderAdapter | undefined {
  const builtin = builtinAdapters.get(providerId)
  if (builtin) return builtin
  const provider = settings.customProviders.find((item) => item.id === providerId)
  return provider ? customAdapter(provider) : undefined
}

export function getProviderAdapter(settings: Pick<AppSettings, 'customProviders'>, providerId: ApiProvider): ProviderAdapter {
  const adapter = findProviderAdapter(settings, providerId)
  if (!adapter) throw new Error(t('runtimeErrors.providerNotFound', { providerId }))
  return adapter
}

export async function callImageApi(opts: CallApiOptions): Promise<CallApiResult> {
  const settings = normalizeSettings(opts.settings)
  const profile = getActiveApiProfile(opts.settings, settings)
  const adapter = getProviderAdapter(settings, profile.provider)
  const prepared = prepareImageApiRequest(settings, profile, opts.params, opts.inputImageDataUrls.length, opts)
  const request = await prepareImagePipelineRequest(opts, settings, profile, prepared)
  return adapter.generate(request, profile, prepared)
}

export async function fetchProviderModels(profile: ApiProfile, signal: AbortSignal, customProvider?: CustomProviderDefinition | null): Promise<string[]> {
  const adapter = findProviderAdapter({ customProviders: customProvider ? [customProvider] : [] }, profile.provider)
  if (!adapter?.fetchModels) throw new Error(t('settingsMessages.thisCustomProviderHasNoModelList'))
  const useProxy = adapter.features.apiProxy && shouldUseApiProxy(profile.apiProxy)
  return adapter.fetchModels(profile, { useProxy, signal })
}

export async function pollProviderAsyncJob(settings: Pick<AppSettings, 'customProviders'>, profile: ApiProfile, job: { jobId: string; endpoint?: string }, params: TaskParams, signal?: AbortSignal): Promise<CallApiResult> {
  const adapter = getProviderAdapter(settings, profile.provider)
  if (!adapter.pollAsyncJob) throw new Error(t('runtimeErrors.providerDoesNotSupportAsyncRecovery', { provider: localizeApiProviderLabel(profile.provider, adapter.label) }))
  return adapter.pollAsyncJob(profile, job, params, signal)
}
