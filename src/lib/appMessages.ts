import { t } from '../i18n'
import { translateImageMessage } from './imageMessages'

// 翻译程序生成的错误和状态文案，保留原始响应和已保存的任务记录。
const messages = new Map([
  ['已停止生成。', () => t('appMessages.generationStopped')],
  ['接口返回的提示词已被改写', () => t('appMessages.theApiReturnedARevisedPrompt')],
  ['接口没有返回官方 API 会返回的部分信息', () => t('appMessages.theProviderOmittedSomeResponseDetailsNormally')],
  ['请求中断', () => t('appMessages.requestInterrupted')],
  ['任务请求超时', () => t('appMessages.theRequestTimedOut')],
  ['请输入提示词', () => t('appMessages.enterAPrompt')],
  ['输入图片已不存在', () => t('appMessages.anInputImageIsMissing')],
  ['遮罩图片已不存在', () => t('appMessages.theMaskImageIsMissing')],
  ['遮罩底图已不存在', () => t('appMessages.theMaskSReferenceImageIsMissing')],
  ['遮罩或底图已不存在，无法编辑此消息', () => t('appMessages.thisMessageCannotBeEditedBecauseIts')],
  ['混合 Agent 模式需要选择支持 Responses API、Google 或 New API 的文本模型配置。', () => t('appMessages.hybridAgentModeRequiresATextModel')],
  ['原生 Agent 模式需要使用支持 Responses API 的文本模型配置，或在「设置 → Agent 配置」中切换为「混合」模式。', () => t('appMessages.nativeAgentModeRequiresATextModel')],
  ['当前配置为 Images API，混合模式仅支持 Gemini 文本模型。', () => t('appMessages.hybridModeOnlySupportsGeminiTextModels')],
  ['原生 Agent 模式仅支持 Responses API 文本模型，请切换为 Responses API 文本模型，或将 Agent 模式设为「混合」。', () => t('appMessages.nativeAgentModeRequiresAResponsesApi')],
  ['图像模型 API 配置不存在，请在「设置 → Agent 配置」中选择可用的图像模型配置。', () => t('appMessages.theImageModelApiConfigurationIsMissing')],
  ['标注图片已不存在', () => t('appMessages.theAnnotatedImageIsMissing')],
  ['流式接口未返回最终图片数据', () => t('appMessages.theStreamingApiReturnedNoFinalImage')],
  ['流式接口未返回可用图片数据', () => t('appMessages.theStreamingApiReturnedNoUsableImage')],
  ['图像接口返回格式无效', () => t('appMessages.theImageApiReturnedAnInvalidResponse')],

  ['接口未返回图片数据', () => t('appMessages.theApiReturnedNoImageData')],
  ['接口没有返回图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。', () => t('appMessages.theApiReturnedNoImagesCheckThe')],
  ['接口没有返回可识别的图片数据，请查看原始响应内容确认服务商实际返回的数据结构。如果使用的是中转或兼容接口，建议创建并使用「自定义服务商」配置。', () => t('appMessages.theApiReturnedNoRecognizableImagesCheck')],
  ['fal.ai 未返回可用图片数据', () => t('appMessages.falAiReturnedNoUsableImageData')],
  ['异步任务失败', () => t('appMessages.asynchronousTaskFailed')],
  ['请求已停止', () => t('appMessages.requestStopped')],
  ['正在读取网页', () => t('appMessages.readingWebPage')],
  ['正在查找内容', () => t('appMessages.searchingPageContent')],
  ['正在搜索网页', () => t('appMessages.searchingTheWeb')],
  ['搜索失败', () => t('appMessages.searchFailed')],
  ['完成搜索', () => t('appMessages.searchComplete')],
  ['正在填写并发图像生成参数', () => t('appMessages.preparingParametersForConcurrentImageGeneration')],
  ['已停止填写并发图像生成参数', () => t('appMessages.imageGenerationSetupStopped')],
  ['已中断填写并发图像生成参数', () => t('appMessages.imageGenerationSetupInterrupted')],
  ['已停止读取网页', () => t('appMessages.pageReadingStopped')],
  ['已中断读取网页', () => t('appMessages.pageReadingInterrupted')],
  ['已停止查找内容', () => t('appMessages.pageSearchStopped')],
  ['已中断查找内容', () => t('appMessages.pageSearchInterrupted')],
  ['已停止搜索网页', () => t('appMessages.webSearchStopped')],
  ['已中断搜索网页', () => t('appMessages.webSearchInterrupted')],
  ['接口未返回有效的模型列表', () => t('appMessages.theApiReturnedNoValidModelList')],
  ['接口没有返回可识别的图片数据，请查看原始响应内容确认接口实际返回的数据结构，并根据 API 文档调整「自定义服务商」配置中的结果提取路径。', () => t('appMessages.theApiReturnedNoRecognizableImagesCheck2')],
  ['图片链接返回了空内容。', () => t('appMessages.theImageLinkReturnedAnEmptyResponse')],
  ['图片链接返回了 HTML 页面。', () => t('appMessages.theImageLinkReturnedAnHtmlPage')],
  ['图片链接下载失败（网络不可用）。', () => t('appMessages.couldNotDownloadTheImageTheNetwork')],
  ['图片链接下载失败（可能因链接过期或网络异常）。', () => t('appMessages.couldNotDownloadTheImageTheLink')],
  ['图片链接下载失败（可能因跨域限制、链接过期或网络异常）。', () => t('appMessages.couldNotDownloadTheImagePossibleCauses')],
  ['缺少名称', () => t('appMessages.nameIsRequired')],
  ['缺少 API URL', () => t('appMessages.apiUrlIsRequired')],
  ['缺少 API Key', () => t('appMessages.apiKeyIsRequired')],
  ['缺少模型 ID', () => t('appMessages.modelIdIsRequired')],
  ['请先填写 API URL', () => t('appMessages.enterAnApiUrlFirst')],
  ['当前浏览器不支持 Canvas', () => t('appMessages.thisBrowserDoesNotSupportCanvas')],
  ['当前浏览器不支持图像剪贴板写入', () => t('appMessages.thisBrowserDoesNotSupportCopyingImages')],
  ['遮罩尺寸与遮罩主图不一致，请重新绘制遮罩', () => t('appMessages.theMaskDimensionsDoNotMatchThe')],
  ['遮罩主图已不存在，请重新选择遮罩区域', () => t('appMessages.theMaskSReferenceImageIsMissing2')],
  ['请先涂抹需要编辑的区域', () => t('appMessages.paintTheAreaYouWantToEdit')],
  ['准备中', () => t('appMessages.preparing')],
  ['统计图片', () => t('appMessages.countingImages')],
  ['选择保存位置', () => t('appMessages.choosingASaveLocation')],
  ['读取图片', () => t('appMessages.readingImages')],
  ['打包', () => t('appMessages.packaging')],
  ['保存文件', () => t('appMessages.savingFiles')],
  ['解析备份', () => t('appMessages.readingBackupMetadata')],
  ['读取备份', () => t('appMessages.readingBackup')],
  ['写入图片和缩略图', () => t('appMessages.savingImagesAndThumbnails')],
  ['写入任务和会话', () => t('appMessages.savingTasksAndConversations')],
  ['上传图片', () => t('appMessages.uploadingImages')],
  ['下载图片', () => t('appMessages.downloadingImages')],
  ['连接同步服务器', () => t('appMessages.connectingToTheSyncServer')],
  ['检查云端更新', () => t('appMessages.checkingForRemoteUpdates')],
  ['对比本地与云端变更', () => t('appMessages.comparingLocalAndRemoteChanges')],
  ['上传变更记录', () => t('appMessages.uploadingChanges')],
  ['应用到本地数据', () => t('appMessages.applyingChangesLocally')],
  ['清理云端未引用图片', () => t('appMessages.cleaningUpUnusedRemoteImages')],
  ['整理云端记录', () => t('appMessages.organizingRemoteRecords')],
  ['检查云端版本', () => t('appMessages.checkingRemoteVersion')],
  ['扫描云端记录', () => t('appMessages.scanningRemoteRecords')],
  ['列出云端图片文件', () => t('appMessages.listingRemoteImages')],
  ['正在清理云端图片', () => t('appMessages.cleaningUpRemoteImages')],
  ['检查云端同步目录', () => t('appMessages.checkingRemoteSyncDirectory')],
  ['列出云端数据文件', () => t('appMessages.listingRemoteDataFiles')],
  ['清空云端数据', () => t('appMessages.clearingRemoteData')],
  ['正在清空云端数据', () => t('appMessages.clearingRemoteData')],
])

const appendedHints = new Map([
  [' 可点链接按钮复制结果链接，或尝试开启「返回 Base64 图片数据」避免此问题。', () => t('appMessages.useTheLinkButtonToCopyThe')],
  ['提示：当前使用的 API 可能未正确转发图像生成工具，请尝试更换支持该工具的接口或模型。', () => t('appMessages.theApiMayBeDroppingTheImage')],
  ['提示：当前使用的 API 可能不支持流式传输，请尝试关闭「流式传输」功能。', () => t('appMessages.theApiMayNotSupportStreamingTry')],
  ['提示：API 返回了无法解析的流式数据格式，请尝试关闭「流式传输」功能。', () => t('appMessages.theApiReturnedAnUnreadableStreamingResponse')],
  ['提示：当前使用的 API 不支持为该模型使用原生透明背景，请将「透明背景实现方式」切换为「本地后处理」。', () => t('appMessages.theApiDoesNotSupportNativeTransparency')],
  ['也可尝试打开「流式传输」，并提高「请求中间步骤图像数」来维持连接。', () => t('appMessages.tryEnablingStreamingAndIncreasingTheNumber')],
  ['官方流式接口不发送心跳，当前「请求中间步骤图像数」为 0，连接可能因无数据传输而断开。建议提高到 2 或 3。', () => t('appMessages.theOfficialStreamingApiSendsNoHeartbeat')],
  ['也可尝试提高「请求中间步骤图像数」来维持连接，避免长时间无数据传输导致断开。', () => t('appMessages.tryIncreasingTheNumberOfIntermediateImages')],
  ['提示：请求立即失败，请检查 API 代理服务是否正常运行。', () => t('appMessages.theRequestFailedImmediatelyCheckThatThe')],
  ['提示：请求等待约 60 秒后被断开，这通常是 Nginx 等反向代理的默认超时，而非接口本身报错。可调大代理的超时时间（如 proxy_read_timeout），或降低图片尺寸/质量后重试。', () => t('appMessages.theRequestDisconnectedAfterAbout60Seconds')],
  ['提示：请求等待约 120 秒后被断开，这通常是 Cloudflare 等 CDN/网关的超时限制，而非接口本身报错。如果使用 Cloudflare，可考虑升级套餐或使用不经过 CDN 的直连地址。', () => t('appMessages.theRequestDisconnectedAfterAbout120Seconds')],
  ['提示：请求等待较长时间后被断开，通常是反向代理或网关的超时限制，而非接口本身报错。可检查代理超时设置，或降低图片尺寸/质量后重试。', () => t('appMessages.theConnectionDroppedAfterALongWait')],
])

const patterns: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
  [/^第 (\d+) 张参考图已不存在，无法编辑此消息$/, (match) => t('appMessages.thisMessageCannotBeEditedBecauseReference', { imageNumber: match[1] })],
  [/^「([\s\S]+)」当前使用图像模型。请选择文本模型，或在「设置 → API 配置」中添加文本模型。$/, (match) => t('appMessages.usesAnImageModelSelectAText', { profile: match[1] })],
  [/^「([\s\S]+)」当前使用文本模型，无法用于生成图像。请选择图像模型，或在「设置 → API 配置」中添加图像模型。$/, (match) => t('appMessages.usesATextModelAndCannotGenerate', { profile: match[1] })],
  [/^请求超时：超过 ([\d.]+) 秒仍未完成，请稍后重试或提高超时时间。$/, (match) => t('appMessages.theRequestTimedOutAfterSecondsTry', { seconds: match[1] })],
  [/^图片 URL 下载失败：HTTP (\d+)$/, (match) => t('appMessages.couldNotDownloadTheImageUrlHttp', { statusCode: match[1] })],
  [/^与 fal\.ai 的连接已断开，之后会继续查询任务结果。$/, () => t('appMessages.connectionToFalAiWasLostThe')],
  [/^与自定义异步任务的连接已断开，之后会继续查询任务结果。$/, () => t('appMessages.connectionToTheCustomAsynchronousJobWas')],
]

const validationPrefixes = new Map([
  ['文本模型不受支持：', () => t('appMessages.unsupportedTextModel')],
  ['图像模型不受支持：', () => t('appMessages.unsupportedImageModel')],
  ['文本模型 API 配置不完整：', () => t('appMessages.incompleteTextModelApiConfiguration')],
  ['图像模型 API 配置不完整：', () => t('appMessages.incompleteImageModelApiConfiguration')],
])

const networkHintPattern = /^提示：请求立即失败，可能原因：\n· API 服务器不可达或地址有误，请检查 API URL 是否正确、服务是否正常运行(?:\n· API 不支持 (Responses API|Image API))?(\n· 接口不支持浏览器跨域请求，可使用 Docker 部署版或本地运行版并配置 API 代理解决)?$/

export function translateAppMessage(message: string): string {
  const exact = messages.get(message)
  if (exact) return exact()

  for (const [zh, translate] of appendedHints) {
    if (message.endsWith(zh)) return translateAppMessage(message.slice(0, -zh.length)) + translate()
  }

  const networkHintStart = message.lastIndexOf('\n提示：请求立即失败，可能原因：')
  if (networkHintStart >= 0) {
    return message.slice(0, networkHintStart + 1) + translateAppMessage(message.slice(networkHintStart + 1))
  }
  const networkHint = message.match(networkHintPattern)
  if (networkHint) {
    const [, unsupportedApi, cors] = networkHint
    return t('appMessages.networkCauses')
      + (unsupportedApi ? t('appMessages.networkUnsupportedApi', { unsupportedApi }) : '')
      + (cors ? t('appMessages.networkCrossOrigin') : '')
  }

  for (const [zh, translate] of validationPrefixes) {
    if (message.startsWith(zh)) return translate() + translateImageMessage(translateAppMessage(message.slice(zh.length)))
  }

  for (const [pattern, format] of patterns) {
    const match = message.match(pattern)
    if (match) return format(match)
  }
  return message
}
