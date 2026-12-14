import type { ApiProfile, CustomProviderDefinition } from '../types'
import { supportsResponsesApi } from '../domain/image/modelCatalog'
import { DEFAULT_IMAGES_MODEL, DEFAULT_OPENAI_API_PROXY, getApiProfileNameKey, normalizeApiProfile } from '../providers/profileConfig'
import { BUILT_IN_PROFILE_OPTIONS, getNativeImageProvider, isBuiltInProvider } from '../providers/providerOptions'
import { normalizeProfileBaseUrl, normalizeStreamPartialImages } from './defaultApiUrl'

interface ProfileImportUrlOptions {
  includeApiKey: boolean
  useNewApiAddress: boolean
  useNewApiKey: boolean
  useNewApiModel: boolean
}

export function createProfileImportUrl(
  pageUrl: string,
  profile: ApiProfile,
  customProvider: CustomProviderDefinition | undefined,
  options: ProfileImportUrlOptions,
) {
  const url = new URL(pageUrl)
  url.search = ''
  url.hash = ''
  const variables = !options.includeApiKey
  const baseUrl = variables && options.useNewApiAddress ? '{address}' : profile.baseUrl
  const apiKey = options.includeApiKey ? profile.apiKey.trim() : options.useNewApiKey ? '{key}' : ''
  const model = variables && options.useNewApiModel ? '{model}' : profile.model.trim()
  const provider = profile.provider
  const explicitName = getApiProfileNameKey(profile) ? '' : profile.name.trim()
  const proxyDefault = DEFAULT_OPENAI_API_PROXY && supportsResponsesApi(provider)
  if (!isBuiltInProvider(provider) || customProvider || profile.description || profile.selectedModel || profile.providerDrafts || profile.apiProxy || proxyDefault) {
    url.searchParams.set('settings', JSON.stringify({
      ...(customProvider ? { customProviders: [customProvider] } : {}),
      profiles: [{
        ...profile,
        id: undefined,
        isDefault: undefined,
        name: explicitName || undefined,
        showInModelList: Boolean(profile.showInModelList),
        baseUrl,
        apiKey: apiKey || undefined,
        model,
      }],
    }))
  } else {
    const params = url.searchParams
    const features = BUILT_IN_PROFILE_OPTIONS[provider]
    if (provider !== 'openai' || !baseUrl) params.set('provider', provider)
    // 部署默认配置也接受分享链接，显式 apiUrl 可区分分享页和 API 的地址。
    params.set('apiUrl', variables && options.useNewApiAddress ? baseUrl : normalizeProfileBaseUrl(provider, baseUrl))
    if (apiKey) params.set('apiKey', apiKey)
    params.set('model', model || normalizeApiProfile(profile).model)
    if (explicitName) params.set('profileName', explicitName)
    params.set('showInModelList', String(Boolean(profile.showInModelList)))
    params.set('timeout', String(profile.timeout))

    const responses = features.apiModes.includes('responses')
    if (responses) {
      params.set('apiMode', profile.apiMode)
      if (profile.apiMode === 'responses' || profile.imageGenerationModel !== DEFAULT_IMAGES_MODEL) {
        params.set('imageGenerationModel', profile.imageGenerationModel?.trim() ?? '')
      }
    }
    if (features.reasoningEffort) params.set('reasoningEffort', profile.reasoningEffort ?? '')
    if (features.supportsSvgModel && (responses || profile.svgModel)) params.set('svgModel', profile.svgModel?.trim() ?? '')
    if (features.supportsSvgOptions && (responses || profile.svgReasoningEffort)) params.set('svgReasoningEffort', profile.svgReasoningEffort ?? '')
    if (features.responseFormatB64Json) params.set('responseFormatB64Json', String(profile.responseFormatB64Json ?? ''))
    if (features.codexCli) params.set('codexCli', String(profile.codexCli))
    if (features.streaming) params.set('streamImages', String(Boolean(profile.streamImages)))
    if (features.streamPartialImages) params.set('streamPartialImages', String(normalizeStreamPartialImages(profile.streamPartialImages)))
    if (getNativeImageProvider(provider)?.nativeTransparent !== false) params.set('transparentBackgroundMethod', profile.transparentBackgroundMethod)
  }

  let result = url.toString()
  if (variables) {
    if (options.useNewApiAddress) result = result.replace(/%7Baddress%7D/g, '{address}')
    if (options.useNewApiKey) result = result.replace(/%7Bkey%7D/g, '{key}')
    if (options.useNewApiModel) result = result.replace(/%7Bmodel%7D/g, '{model}')
  }
  return result
}
