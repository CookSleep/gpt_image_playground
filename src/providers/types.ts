import type { ApiMode, ApiProfile, CustomProviderDefinition, TaskParams } from '../types'
import type { prepareImageRequest } from '../domain/image'
import type { CallApiOptions, CallApiResult } from './imagePipeline'

export type ProviderApiVersion = 'v1' | 'v1beta' | 'v3'

export interface ProviderDefaults {
  baseUrl: string
  apiVersion: ProviderApiVersion
  apiKeyPlaceholder?: string
  defaultModel: string | ((apiMode: ApiMode) => string)
  defaultStreamImages?: (apiMode: ApiMode) => boolean
}

export interface ProviderFeatures {
  apiModes: readonly ApiMode[]
  optionalBaseUrl: boolean
  streaming: boolean
  codexCli: boolean
  apiProxy: boolean
  responseFormatB64Json: boolean
  supportsSvgOptions: boolean
  modelList: boolean
  asyncRecovery: boolean
  openAICompatible: boolean
  nativeTransparent: (model: string, apiMode?: ApiMode) => boolean
}

export interface FetchModelsOptions {
  mapping?: CustomProviderDefinition['modelList']
  useProxy: boolean
  signal: AbortSignal
}

export interface ProviderAdapter {
  id: string
  label: string
  kind: 'builtin' | 'custom'
  defaults: ProviderDefaults
  features: ProviderFeatures
  customProvider?: CustomProviderDefinition
  fetchModels?: (profile: ApiProfile, opts: FetchModelsOptions) => Promise<string[]>
  generate: (
    opts: CallApiOptions,
    profile: ApiProfile,
    prepared: ReturnType<typeof prepareImageRequest>,
  ) => Promise<CallApiResult>
  pollAsyncJob?: (
    profile: ApiProfile,
    job: { jobId: string; endpoint?: string },
    params: TaskParams,
    signal?: AbortSignal,
  ) => Promise<CallApiResult>
}
