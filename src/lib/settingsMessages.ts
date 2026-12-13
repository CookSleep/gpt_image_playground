import { createErrorDialog } from './errorDialog'
import { getLanguage, t, translateMessage } from './i18n'

const SETTINGS_MESSAGES = new Map([
  ['自定义服务商配置无效', () => t('settingsMessages.invalidCustomProviderConfiguration')],
  ['JSON 格式无效', () => t('settingsMessages.invalidJson')],
  ['JSON 根节点必须是对象', () => t('settingsMessages.theTopLevelJsonValueMustBe')],
  ['无法识别该 JSON。请粘贴自定义服务商配置。', () => t('settingsMessages.unrecognizedJsonPasteACustomProviderConfiguration')],
  ['customProviders 必须是数组', () => t('settingsMessages.customprovidersMustBeAnArray')],
  ['customProviders 数组中没有有效的服务商配置', () => t('settingsMessages.customprovidersContainsNoValidProviderConfigurations')],
  ['profiles 必须是数组', () => t('settingsMessages.profilesMustBeAnArray')],
  ['API 配置必须是对象', () => t('settingsMessages.anApiConfigurationMustBeAnObject')],
  ['JSON 包含 Markdown 链接，请粘贴纯文本', () => t('settingsMessages.theJsonContainsAMarkdownLinkPaste')],
  ['apiMode 格式无效，应为 images 或 responses', () => t('settingsMessages.apimodeMustBeImagesOrResponses')],
  ['自定义服务商尚未配置模型列表映射', () => t('settingsMessages.thisCustomProviderHasNoModelList')],
  ['模型列表分页映射需要同时填写 nextCursorPath 和 cursorParam', () => t('settingsMessages.modelListPaginationNeedsBothNextcursorpathAnd')],
  ['未能从列表项中读取模型 ID，请检查模型列表映射的 idPath', () => t('settingsMessages.couldNotReadTheModelIdCheck')],
  ['模型列表分页游标无效', () => t('settingsMessages.invalidModelListPaginationCursor')],
  ['模型列表分页游标重复', () => t('settingsMessages.duplicateModelListPaginationCursor')],
  ['请填写存储桶名称', () => t('settingsMessages.enterABucketName')],
  ['存储桶名称不能包含斜杠', () => t('settingsMessages.theBucketNameCannotContainSlashes')],
  ['请填写区域（如 auto、us-east-1）', () => t('settingsMessages.enterARegionSuchAsAutoOr')],
  ['请填写 Access Key ID', () => t('settingsMessages.enterTheAccessKeyId')],
  ['请填写 Secret Access Key', () => t('settingsMessages.enterTheSecretAccessKey')],
  ['同步目录前缀不能包含 . 或 ..', () => t('settingsMessages.theSyncFolderPrefixCannotContainOr')],
  ['请至少选择一项同步内容', () => t('settingsMessages.selectAtLeastOneTypeOfData')],
  ['有任务正在进行，完成或停止后再导出。', () => t('settingsMessages.finishOrStopRunningTasksBeforeExporting')],
  ['有任务正在进行，完成或停止后再导入', () => t('settingsMessages.finishOrStopRunningTasksBeforeImporting')],
  ['有任务正在进行，完成或停止后再同步', () => t('settingsMessages.finishOrStopRunningTasksBeforeSyncing')],
  ['有任务正在进行，已跳过启动自动同步', () => t('settingsMessages.skippedStartupSyncBecauseTasksAreRunning')],
  ['有任务正在进行，完成或停止后再清理云端图片', () => t('settingsMessages.finishOrStopRunningTasksBeforeCleaning')],
  ['有任务正在进行，完成或停止后再清空云端数据', () => t('settingsMessages.finishOrStopRunningTasksBeforeClearing')],
  ['没有选择备份文件', () => t('settingsMessages.noBackupFilesSelected')],
  ['单个 ZIP 不能超过 2 GB，请使用分卷备份', () => t('settingsMessages.aZipCannotExceed2GbUse')],
  ['不能同时选择分卷备份和普通备份', () => t('settingsMessages.selectEitherASplitBackupOrA')],
  ['所选分卷不属于同一份备份，或有重复', () => t('settingsMessages.theSelectedPartsComeFromDifferentBackups')],
  ['这份备份里没有配置', () => t('settingsMessages.thisBackupContainsNoConfigurations')],
  ['生成的备份文件超过浏览器支持的大小，请重试。', () => t('settingsMessages.theBackupExceedsThisBrowserSFile')],
  ['云端数据正在被另一台设备清空，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。', () => t('settingsMessages.anotherDeviceIsClearingCloudDataTry')],
  ['另一台设备正在清理云端图片，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。', () => t('settingsMessages.anotherDeviceIsCleaningUpCloudImages')],
  ['另一台设备正在同步，请等待完成后再试（异常中断的锁将在 5 分钟后自动失效）。', () => t('settingsMessages.anotherDeviceIsSyncingTryAgainAfter')],
  ['云端 meta.json 已损坏，无法解析。', () => t('settingsMessages.theCloudMetaJsonFileIsCorrupt')],
  ['云端 meta.json 格式无效。', () => t('settingsMessages.theCloudMetaJsonFileHasAn')],
  ['云端同步数据版本高于当前应用，请升级应用后再同步。', () => t('settingsMessages.theCloudDataUsesANewerFormat')],
  ['目标地址未返回有效的 WebDAV 响应，请检查 WebDAV 地址是否正确。', () => t('settingsMessages.invalidWebDavResponse')],
  ['已更新配置', () => t('settingsMessages.updatedConfiguration')],
  ['已同步变更', () => t('settingsMessages.syncedChanges')],
  ['已是最新', () => t('settingsMessages.upToDate')],
])

const SYNC_HTTP_ACTIONS = new Map([
  ['上传文件', () => t('settingsMessages.syncActionUploadFile')],
  ['下载文件', () => t('settingsMessages.syncActionDownloadFile')],
  ['列举文件', () => t('settingsMessages.syncActionListFiles')],
  ['列举目录', () => t('settingsMessages.syncActionListFolder')],
  ['创建目录', () => t('settingsMessages.syncActionCreateFolder')],
  ['删除文件', () => t('settingsMessages.syncActionDeleteFile')],
  ['检查文件', () => t('settingsMessages.syncActionCheckFile')],
  ['移动临时文件', () => t('settingsMessages.syncActionMoveTemporaryFile')],
  ['连接测试', () => t('settingsMessages.syncActionTestConnection')],
])

const SETTINGS_MESSAGE_PATTERNS: Array<[RegExp, (match: RegExpMatchArray) => string]> = [
  [/^自定义服务商的 id「(.+)」与内置服务商冲突，请修改自定义服务商 ID 及其引用，或直接使用对应的内置服务商$/u, (match) => t('settingsMessages.customProviderIdConflictsWithABuilt', { providerId: match[1] })],
  [/^自定义服务商的 id「(.+)」重复$/u, (match) => t('settingsMessages.duplicateCustomProviderId', { providerId: match[1] })],
  [/^自定义服务商「(.+)」配置了 taskIdPath，但缺少 poll$/u, (match) => t('settingsMessages.customProviderHasTaskidpathButIsMissing', { provider: match[1] })],
  [/^API 配置「(.*)」引用了不存在的自定义服务商「(.*)」$/u, (match) => t('settingsMessages.apiConfigurationReferencesUnknownCustomProvider', { profile: match[1], provider: match[2] })],
  [/^API 配置引用了不存在的自定义服务商「(.*)」$/u, (match) => t('settingsMessages.apiConfigurationReferencesUnknownCustomProvider2', { provider: match[1] })],
  [/^API 配置「(.+)」的 id「(.+)」重复$/u, (match) => t('settingsMessages.duplicateApiConfigurationIdWithName', { profile: match[1], profileId: match[2] })],
  [/^API 配置的 id「(.+)」重复$/u, (match) => t('settingsMessages.duplicateApiConfigurationId', { profileId: match[1] })],
  ...(['WebDAV 地址', 'S3 服务端点'] as const).flatMap((label): Array<[RegExp, (match: RegExpMatchArray) => string]> => {
    const address = () => label === 'WebDAV 地址' ? t('settingsMessages.webdavUrl') : t('settingsMessages.s3Endpoint')
    return [
      [new RegExp(`^请填写${label}$`), () => t('settingsMessages.enterThe', { address: address() })],
      [new RegExp(`^${label}格式不正确$`), () => t('settingsMessages.theIsInvalid', { address: address() })],
      [new RegExp(`^${label}仅支持 http 或 https 协议$`), () => t('settingsMessages.theMustUseHttpOrHttps', { address: address() })],
      [new RegExp(`^${label}不要在地址中包含用户名或密码$`), () => t('settingsMessages.removeTheUsernameAndPasswordFromThe', { address: address() })],
      [new RegExp(`^${label}不要包含查询参数或片段$`), () => t('settingsMessages.removeTheQueryOrFragmentFromThe', { address: address() })],
    ]
  }),
  [/^(S3|WebDAV) 认证失败或权限不足（HTTP (\d+)），请检查凭据和存储权限$/u, (match) => t('settingsMessages.syncAuthenticationFailed', { protocol: match[1], status: match[2] })],
  [/^(S3|WebDAV) 目标路径或存储桶不存在（HTTP 404）$/u, (match) => t('settingsMessages.syncTargetMissing', { protocol: match[1] })],
  [/^(S3|WebDAV) 服务器暂时不可用或触发限流（HTTP (\d+)），请稍后重试$/u, (match) => t('settingsMessages.syncTemporarilyUnavailable', { protocol: match[1], status: match[2] })],
  [new RegExp(`^(S3|WebDAV) (${Array.from(SYNC_HTTP_ACTIONS.keys()).join('|')})失败（HTTP (\\d+)）$`, 'u'), (match) =>
    t('settingsMessages.syncActionFailed', { protocol: match[1], action: SYNC_HTTP_ACTIONS.get(match[2])!(), status: match[3] })],
  [/^云端快照文件格式无效：(.+)$/u, (match) => t('settingsMessages.invalidCloudSnapshotFormat', { file: match[1] })],
  [/^云端增量文件格式无效：(.+)$/u, (match) => t('settingsMessages.invalidCloudChangeFileFormat', { file: match[1] })],
  [/^备份中的配置「(.+)」与当前预置配置目标不一致$/u, (match) => t('settingsMessages.backupConfigurationUsesADifferentTargetFrom', { profile: match[1] })],
  [/^云端配置「(.+)」的服务商或接口地址与当前部署锁定的预置配置不一致，无法覆盖$/u, (match) => t('settingsMessages.cloudConfigurationCannotOverwriteTheLockedPreset', { profile: match[1] })],
  [/^ZIP 中缺少 (.+)$/u, (match) => t('settingsMessages.zipIsMissing', { file: match[1] })],
  [/^分卷不全，请一次选择全部 (\d+) 个 ZIP$/u, (match) => t('settingsMessages.theBackupIsIncompleteSelectAllZip', { count: Number(match[1]) })],
  [/^上传 (\d+) 个任务$/u, (match) => t('settingsMessages.uploadedTasks', { count: Number(match[1]) })],
  [/^拉取 (\d+) 个任务$/u, (match) => t('settingsMessages.fetchedTasks', { count: Number(match[1]) })],
  [/^上传 (\d+) 张图片$/u, (match) => t('settingsMessages.uploadedImages', { count: Number(match[1]) })],
  [/^下载 (\d+) 张图片$/u, (match) => t('settingsMessages.downloadedImages', { count: Number(match[1]) })],
]

export function translateSettingsMessage(message: string) {
  if (getLanguage() === 'zh-CN') return message
  const direct = SETTINGS_MESSAGES.get(message)
  if (direct) return direct()

  const source = message.replace(/[.。]$/, '')
  const punctuation = source === message ? '' : '.'
  const english = (SETTINGS_MESSAGES.get(source) ?? SETTINGS_MESSAGES.get(`${source}。`))?.()
  if (english) return /[.!?]$/.test(english) ? english : english + punctuation

  for (const [pattern, format] of SETTINGS_MESSAGE_PATTERNS) {
    const match = source.match(pattern)
    if (match) {
      const translated = format(match)
      return /[.!?]$/.test(translated) ? translated : translated + punctuation
    }
  }

  return translateMessage(message)
}

export function translateSyncSummary(summary: string) {
  return summary.split('，').map(translateSettingsMessage).join(t('common.separator3'))
}

export function createSettingsErrorDialog(title: string, error: unknown) {
  const dialog = createErrorDialog(title, error)
  return { ...dialog, message: translateSettingsMessage(dialog.message) }
}
