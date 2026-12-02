import type { ApiProfile, TaskParams } from '../types'
import type { getCustomRequestCapabilities } from './customProviderCapabilities'
import { evaluateImageCapabilities, type ImageModelRule } from './imageCapabilityRules'
import { getImageModelFamily } from './imageModels'

type ExecutionOptions = {
  request: ReturnType<typeof getCustomRequestCapabilities>
  maxOutputImages?: number
  requestData: Record<string, unknown>
  rules: ImageModelRule[]
}

export function canSplitImageRequest(profile: ApiProfile, format: TaskParams['output_format'], output: ExecutionOptions) {
  const family = getImageModelFamily(profile)
  // 自定义渠道以请求模板和异步协议为准。
  const split = output.request
    ? output.maxOutputImages === undefined && !output.request.submit.taskIdPath && (profile.codexCli || format === 'svg')
    : profile.provider !== 'fal' && (
      profile.provider === 'google' || profile.provider === 'bytedance'
      || (!family && (profile.apiMode === 'responses' || profile.codexCli || format === 'svg'
        || (profile.streamImages === true && format !== 'gif')))
    )
  return split && !evaluateImageCapabilities(output.rules, { ...output.requestData, n: 1 }).validate()
}
