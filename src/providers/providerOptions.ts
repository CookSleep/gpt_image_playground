import type { BuiltInApiProvider } from '../types'
import type { ProviderFeatures } from './types'

export const DEFAULT_FAL_BASE_URL = 'https://fal.run'
export const DEFAULT_IMAGINEART_BASE_URL = 'https://api.imagine.art/v1'

export const NATIVE_IMAGE_PROVIDERS = {
  google: { name: 'Google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiVersion: 'v1beta', nativeTransparent: true, model: 'gemini-nano-banana-3' },
  bytedance: { name: '字节跳动', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3/', apiVersion: 'v3', nativeTransparent: true, model: 'doubao-seedream-5-5-261028' },
  xai: { name: 'xAI', baseUrl: 'https://api.x.ai/v1', apiVersion: 'v1', nativeTransparent: false, model: 'grok-imagine-image-2.0' },
} as const

export function getNativeImageProvider(provider: string) {
  return provider === 'google' || provider === 'bytedance' || provider === 'xai' ? NATIVE_IMAGE_PROVIDERS[provider] : undefined
}

type ProfileOptions = Pick<ProviderFeatures, 'apiModes' | 'streaming' | 'codexCli' | 'responseFormatB64Json' | 'supportsSvgOptions' | 'optionalBaseUrl'> & {
  reasoningEffort: boolean
  streamPartialImages: boolean
  supportsSvgModel: boolean
}

const IMAGE_OPTIONS: ProfileOptions = {
  apiModes: ['images'], streaming: false, codexCli: false, responseFormatB64Json: false,
  supportsSvgModel: false, supportsSvgOptions: false, optionalBaseUrl: false,
  reasoningEffort: false, streamPartialImages: false,
}
export const CUSTOM_PROFILE_OPTIONS: ProfileOptions = {
  ...IMAGE_OPTIONS, codexCli: true, responseFormatB64Json: true, supportsSvgModel: true, supportsSvgOptions: true,
}
const OPENAI_OPTIONS: ProfileOptions = {
  ...CUSTOM_PROFILE_OPTIONS, apiModes: ['images', 'responses'], streaming: true, reasoningEffort: true, streamPartialImages: true,
}

export const BUILT_IN_PROFILE_OPTIONS: Record<BuiltInApiProvider, ProfileOptions> = {
  openai: OPENAI_OPTIONS,
  google: { ...IMAGE_OPTIONS, streaming: true, reasoningEffort: true },
  xai: { ...IMAGE_OPTIONS, responseFormatB64Json: true },
  bytedance: { ...IMAGE_OPTIONS, responseFormatB64Json: true },
  'new-api': OPENAI_OPTIONS,
  'sb2api-async': CUSTOM_PROFILE_OPTIONS,
  fal: { ...IMAGE_OPTIONS, supportsSvgModel: true, optionalBaseUrl: true },
  imagineart: IMAGE_OPTIONS,
}

export const BUILT_IN_PROVIDER_IDS: ReadonlySet<string> = new Set(Object.keys(BUILT_IN_PROFILE_OPTIONS))

export function isBuiltInProvider(provider: string | null): provider is BuiltInApiProvider {
  return provider !== null && BUILT_IN_PROVIDER_IDS.has(provider)
}

export function getProfileOptions(provider: string) {
  return isBuiltInProvider(provider) ? BUILT_IN_PROFILE_OPTIONS[provider] : CUSTOM_PROFILE_OPTIONS
}
