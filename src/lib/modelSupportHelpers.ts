import type { AgentApiConfigMode, ApiProfile, CustomProviderDefinition, TaskParams } from '../types'
import { isAgentTextModel, isGeminiTextModel, supportsGptImage26Params, supportsResponsesApi, usesNativeGeminiTextApi, usesResponsesApi } from '../domain/image/modelCatalog'
import { getUnsupportedModelReason, partitionSupportedModels } from '../domain/image/modelSupport'
import { getProfileOptions } from '../providers/providerOptions'
import { isAgentTextApiProfile, splitModelList } from '../providers/profileConfig'

export interface UnsupportedProfileModelWarning {
  field: 'model' | 'imageGenerationModel' | 'svgModel'
  label: string
  model: string
  reason: string
}

export type AgentTextModelIssueKind = 'unsupported-model' | 'unsupported-profile' | 'image-model' | 'native-gemini-text'

export interface AgentTextModelIssue {
  kind: AgentTextModelIssueKind
  reason: string
}

/** 统一判断某配置在指定 Agent 模式下使用 model 作为文本模型是否受支持，返回问题类型与中文原因 */
export function getAgentTextModelIssue(
  profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>,
  model: string,
  mode: AgentApiConfigMode = 'native',
  customProvider?: CustomProviderDefinition | null,
): AgentTextModelIssue | null {
  const isResponses = supportsResponsesApi(profile.provider) && profile.apiMode === 'responses'
  const supportsGeminiText = profile.provider === 'google' || profile.provider === 'new-api'
  const canUseMode = mode === 'hybrid' ? isResponses || supportsGeminiText : isResponses
  if (!canUseMode) {
    const modelReason = getUnsupportedModelReason(profile, model, { customProvider })
    if (modelReason) return { kind: 'unsupported-model', reason: modelReason }
    return {
      kind: 'unsupported-profile',
      reason: mode === 'hybrid'
        ? '混合 Agent 模式需要选择支持 Responses API、Google 或 New API 的文本模型配置'
        : '原生 Agent 模式需要使用支持 Responses API 的文本模型配置，或在「设置 → Agent 配置」中切换为「混合」模式',
    }
  }
  const textReason = getUnsupportedModelReason(profile, model, { role: 'text', customProvider })
  if (textReason) {
    const isSupportedImageModel = !isAgentTextModel(model) && !getUnsupportedModelReason(profile, model, { customProvider })
    return { kind: isSupportedImageModel ? 'image-model' : 'unsupported-model', reason: textReason }
  }
  if (!isAgentTextModel(model)) {
    return { kind: 'image-model', reason: '此模型为图像模型，不支持作为文本模型使用' }
  }
  if (mode === 'hybrid') {
    return !isResponses && !isGeminiTextModel(model)
      ? { kind: 'unsupported-profile', reason: '当前配置为 Images API，混合模式仅支持 Gemini 文本模型' }
      : null
  }
  if (isGeminiTextModel(model)) {
    return {
      kind: 'native-gemini-text',
      reason: '原生 Agent 模式仅支持 Responses API 文本模型，请切换为 Responses API 文本模型，或将 Agent 模式设为「混合」',
    }
  }
  return null
}

/** 统一判断某配置在指定 Agent 模式下使用 model 作为文本模型是否受支持；返回 null 表示支持 */
export function getAgentTextModelUnsupportedReason(
  profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>,
  model: string,
  mode: AgentApiConfigMode = 'native',
  customProvider?: CustomProviderDefinition | null,
): string | null {
  return getAgentTextModelIssue(profile, model, mode, customProvider)?.reason ?? null
}

/** 判断配置中是否至少包含一个当前 Agent 模式可用的文本模型 */
export function hasSupportedAgentTextModel(
  profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>,
  mode: AgentApiConfigMode = 'native',
  customProvider?: CustomProviderDefinition | null,
): boolean {
  return splitModelList(profile.model).some((model) => !getAgentTextModelUnsupportedReason(profile, model, mode, customProvider))
}

/** 判断模型是否为受支持且非文本模型的专用图像模型 */
export function isDedicatedImageModel(
  profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>,
  model: string,
  customProvider?: CustomProviderDefinition | null,
): boolean {
  return !getUnsupportedModelReason(profile, model, { role: 'image', customProvider }) && !isAgentTextModel(model)
}

/** 混合模式下，当配置同时具备 Agent 文本能力且包含专用图像模型时，返回应优先使用的图像模型 */
export function getHybridPreferredImageModel(
  profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>,
  customProvider?: CustomProviderDefinition | null,
): string | undefined {
  if (!isAgentTextApiProfile(profile, 'hybrid')) return undefined
  return splitModelList(profile.model).find((model) => isDedicatedImageModel(profile, model, customProvider))
}

/** 图像生成路径下模型校验的角色；new-api 在 Responses 模式下选中 Gemini 文本模型时不能直接生图，需按 image 校验 */
export function getImageModelCheckRole(profile: Pick<ApiProfile, 'provider' | 'apiMode' | 'model'>): 'any' | 'image' {
  return usesResponsesApi(profile) && !usesNativeGeminiTextApi(profile) ? 'any' : 'image'
}

/** 配置、拉取和导入模型列表时用于校验 profile.model 的角色；仅支持文本 Agent 的配置允许混填文本模型 */
export function getProfileModelListCheckRole(profile: Pick<ApiProfile, 'provider' | 'apiMode'>): 'any' | 'image' {
  return profile.provider === 'google'
    || profile.provider === 'new-api'
    || (supportsResponsesApi(profile.provider) && profile.apiMode === 'responses')
    ? 'any'
    : 'image'
}

/** 校验生图/画廊路径的目标配置：检查当前模型、Responses 图像工具模型，以及输出 SVG 时的 SVG 编写模型 */
export function getImageProfileUnsupportedReason(
  profile: ApiProfile,
  options: { customProvider?: CustomProviderDefinition | null; outputFormat?: TaskParams['output_format'] } = {},
): string | null {
  const customProvider = options.customProvider ?? null
  const role = getImageModelCheckRole(profile)
  const modelReason = getUnsupportedModelReason(profile, profile.model, { role, customProvider })
  if (modelReason) return modelReason
  if (role === 'any' && profile.imageGenerationModel?.trim()) {
    const toolImageReason = getUnsupportedModelReason(profile, profile.imageGenerationModel, { role: 'image', customProvider })
    if (toolImageReason) return toolImageReason
  }
  if (options.outputFormat === 'svg' && supportsGptImage26Params(profile) && profile.svgModel?.trim()) {
    const svgReason = getUnsupportedModelReason(profile, profile.svgModel, { role: 'text', customProvider })
    if (svgReason) return svgReason
  }
  return null
}

/** 检查配置中的模型 ID、图像模型 ID（仅 Responses 模式）和 SVG 编写模型 ID 是否存在不支持的模型 */
export function getProfileUnsupportedModelWarnings(
  profile: ApiProfile,
  customProvider: CustomProviderDefinition | null,
  options: { checkImageGenerationModel?: boolean } = {},
): UnsupportedProfileModelWarning[] {
  const checkImageGenerationModel = supportsResponsesApi(profile.provider)
    && (options.checkImageGenerationModel ?? profile.apiMode === 'responses')
  const checks: Array<{ field: UnsupportedProfileModelWarning['field']; label: string; models: string[]; role: 'any' | 'image' | 'text' }> = [
    { field: 'model', label: '模型 ID', models: splitModelList(profile.model), role: getProfileModelListCheckRole(profile) },
    ...(checkImageGenerationModel && profile.imageGenerationModel?.trim()
      ? [{ field: 'imageGenerationModel' as const, label: '图像模型 ID', models: [profile.imageGenerationModel.trim()], role: 'image' as const }]
      : []),
    ...(getProfileOptions(profile.provider).supportsSvgModel && profile.svgModel?.trim()
      ? [{ field: 'svgModel' as const, label: 'SVG 编写模型 ID', models: [profile.svgModel.trim()], role: 'text' as const }]
      : []),
  ]
  const warnings: UnsupportedProfileModelWarning[] = []
  for (const check of checks) {
    const { unsupported } = partitionSupportedModels(profile, check.models, { role: check.role, customProvider })
    for (const item of unsupported) {
      warnings.push({ field: check.field, label: check.label, model: item.model, reason: item.reason })
    }
  }
  return warnings
}
