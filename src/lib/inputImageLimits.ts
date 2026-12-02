import { type AppMode, type AppSettings } from '../types'
import { getActiveApiProfile, getAgentImageApiProfile, getCustomProviderDefinition, resolveApiProfileModel } from './apiProfiles'

export function getInputImageLimitError(count: number, limit: number) {
  if (count > 0 && limit === 0) return '当前模型的此输出格式不支持参考图，请移除参考图或切换格式'
  return count > limit ? `当前模型最多支持 ${limit} 张参考图，请移除超限图片或切换模型` : null
}

export function getInputImageProfile(state: {
  settings: AppSettings
  appMode: AppMode
  reusedTaskApiProfileId: string | null
  reusedTaskApiModel: string | null
}) {
  if (state.appMode === 'agent') return getAgentImageApiProfile(state.settings) ?? getActiveApiProfile(state.settings)
  const reused = state.settings.reuseTaskApiProfileTemporarily && state.reusedTaskApiProfileId
    ? state.settings.profiles.find((profile) => profile.id === state.reusedTaskApiProfileId)
    : undefined
  return reused
    ? resolveApiProfileModel(reused, state.reusedTaskApiModel ?? undefined, getCustomProviderDefinition(state.settings, reused.provider))
    : getActiveApiProfile(state.settings)
}
