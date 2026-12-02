import { getActiveApiProfile, normalizeSettings } from './apiProfiles'
import { composeMarkupDataUrl, toApiInputImageDataUrl } from './canvasImage'
import { callFalAiImageApi } from './falAiImageApi'
import { callGoogleImageApi } from './googleImageApi'
import { supportsImageMarkup } from '../domain/image'
import { callOpenAICompatibleImageApi } from './openaiCompatibleImageApi'
import { prepareImageApiRequest, type CallApiOptions, type CallApiResult } from './imageApiShared'

export type { CallApiOptions, CallApiResult } from './imageApiShared'
export { normalizeBaseUrl } from './devProxy'

export async function callImageApi(opts: CallApiOptions): Promise<CallApiResult> {
  const settings = normalizeSettings(opts.settings)
  const profile = getActiveApiProfile(opts.settings, settings)
  const prepared = prepareImageApiRequest(settings, profile, opts.params, opts.inputImageDataUrls.length, opts)
  const inputImageDataUrls = await Promise.all(opts.inputImageDataUrls.map(toApiInputImageDataUrl))
  const inputImageUrls = opts.inputImageUrls ? [...opts.inputImageUrls] : undefined
  let markupDataUrl = opts.markupDataUrl
  // 接口不支持 markup，或已有遮罩（两者不能同时使用）时，把标注直接画进第一张图
  if (markupDataUrl && inputImageDataUrls.length && (opts.maskDataUrl || !supportsImageMarkup(profile))) {
    inputImageDataUrls[0] = await composeMarkupDataUrl(inputImageDataUrls[0], markupDataUrl)
    if (inputImageUrls) inputImageUrls[0] = null
    markupDataUrl = undefined
  }
  const prefix = settings.imagePromptHints && profile.provider === 'google' ? '生成图像：' : ''
  const suffix = settings.imagePromptHints ? [
    prepared.params.google_search ? '请使用 google:search 搜索相关信息。' : '',
    prepared.params.image_search ? '请使用 google:image_search 搜索图片，作为生成图像的参考。' : '',
  ].filter(Boolean).join('\n') : ''
  opts.onPromptHintsPrepared?.(prefix || suffix ? { prefix, suffix } : undefined)
  const prompt = `${prefix ? `${prefix}\n` : ''}${opts.prompt}${suffix ? `\n${suffix}` : ''}`
  const requestOpts = { ...opts, settings, params: prepared.params, prompt, inputImageDataUrls, inputImageUrls, markupDataUrl }
  if (profile.provider === 'fal') return callFalAiImageApi(requestOpts, profile, prepared)
  if (profile.provider === 'google') return callGoogleImageApi(requestOpts, profile, prepared)

  return callOpenAICompatibleImageApi(requestOpts, profile, prepared.output)
}
