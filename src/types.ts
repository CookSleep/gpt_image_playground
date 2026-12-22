import type { IMAGE_BACKGROUNDS, IMAGE_COMPLEXITIES, IMAGE_PARAMETER_VALUES, IMAGE_SAFETY_TOLERANCES, IMAGE_THINKING_LEVELS, OUTPUT_FORMATS } from './domain/image/parameterSchema'

export {
  GIF_FRAME_COUNT_RANGE, GIF_FRAME_DURATION_RANGE, IMAGE_BACKGROUNDS, IMAGE_COMPLEXITIES, IMAGE_PARAMETER_VALUES,
  IMAGE_SAFETY_TOLERANCES, IMAGE_THINKING_LEVELS, OUTPUT_COMPRESSION_RANGE, OUTPUT_FORMATS, OUTPUT_IMAGE_COUNT_RANGE,
} from './domain/image/parameterSchema'

// ===== 设置 =====

export type ApiMode = 'images' | 'responses'
export const REASONING_EFFORT_VALUES = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type ReasoningEffort = typeof REASONING_EFFORT_VALUES[number]
export type AppMode = 'gallery' | 'agent'
export type AgentApiConfigMode = 'off' | 'native' | 'hybrid'
export const ZIP_DOWNLOAD_ROUTE_VALUES = [
  'task-selection',
  'favorite-collection-selection',
  'image-context-menu-all',
  'task-detail-all',
  'task-detail-partial',
  'agent-round-all',
] as const
export type ZipDownloadRoute = typeof ZIP_DOWNLOAD_ROUTE_VALUES[number]
export const DEFAULT_ZIP_DOWNLOAD_ROUTES: ZipDownloadRoute[] = ['task-selection', 'favorite-collection-selection']
export type BuiltInApiProvider = 'openai' | 'google' | 'xai' | 'bytedance' | 'new-api' | 'sb2api-async' | 'fal' | 'imagineart'
export type ApiProvider = BuiltInApiProvider | string
export type CustomProviderTemplate = 'http-image'
export const DEFAULT_STREAM_PARTIAL_IMAGES = 1
export const DEFAULT_AGENT_MAX_TOOL_ROUNDS = 15
/** 未配置更低模型限制时的应用参考图数量上限 */
export const MAX_INPUT_IMAGES = 16

export type CustomProviderRequestMethod = 'GET' | 'POST'
export type CustomProviderContentType = 'json' | 'multipart'
export type CustomProviderFileSource = 'inputImages' | 'mask'

export interface CustomProviderFileMapping {
  field: string
  source: CustomProviderFileSource
  array?: boolean
}

export interface CustomProviderResultMapping {
  imageUrlPaths?: string[]
  b64JsonPaths?: string[]
}

export interface CustomProviderSubmitMapping {
  path: string
  method?: CustomProviderRequestMethod
  contentType?: CustomProviderContentType
  query?: Record<string, string>
  body?: Record<string, unknown>
  disabledParameterValues?: DisabledParameterValues
  omitValues?: Record<string, Array<string | number | boolean>>
  files?: CustomProviderFileMapping[]
  taskIdPath?: string
  result?: CustomProviderResultMapping
}

export interface CustomProviderPollMapping {
  path: string
  method?: CustomProviderRequestMethod
  query?: Record<string, string>
  intervalSeconds?: number
  statusPath: string
  successValues: string[]
  failureValues: string[]
  errorPath?: string
  result: CustomProviderResultMapping
}

export type CustomProviderImageSize = { mode: 'pixels' } | {
  mode: 'aspect-ratio'
  ratios: string[]
  resolutions: string[]
}

export type ImageCapabilityValue = string | number | boolean
export type ImageCapabilityParameter = keyof TaskParams | 'input_image_count' | 'mask'
export type ImageCapabilityRange = { min?: number; max?: number }
export interface ImageParameterLimit extends ImageCapabilityRange {
  allowed?: readonly ImageCapabilityValue[]
  excluded?: readonly ImageCapabilityValue[]
  required?: true
}

export interface ImageCapabilityRule {
  when?: Partial<Record<ImageCapabilityParameter | 'mode', ImageCapabilityValue | readonly ImageCapabilityValue[] | ImageCapabilityRange>>
  params: Partial<Record<ImageCapabilityParameter, false | ImageParameterLimit>>
  reason?: string
}

export interface CustomProviderModelMapping {
  capabilityRules?: ImageCapabilityRule[]
  imageSize?: CustomProviderImageSize
  disabledParameterValues?: DisabledParameterValues
  submit: CustomProviderSubmitMapping
  editSubmit?: CustomProviderSubmitMapping
  poll?: CustomProviderPollMapping
}

export interface CustomProviderDefinition extends CustomProviderModelMapping {
  id: string
  name: string
  modelList?: {
    path: string
    listPath?: string
    idPath?: string
    nextCursorPath?: string
    cursorParam?: string
  }
  template?: CustomProviderTemplate
  /** 按顺序匹配模型 ID，支持 * 通配符；匹配后使用整套接口映射 */
  modelOverrides?: Array<CustomProviderModelMapping & { models: string[] }>
}

export interface ApiProfile {
  id: string
  /** 当前部署指定的默认预置配置。 */
  isDefault?: boolean
  name: string
  /** 预置配置的 Markdown 说明。 */
  description?: string
  provider: ApiProvider
  baseUrl: string
  apiKey: string
  /** 模型 ID 列表，多个模型以 `, ` 分隔 */
  model: string
  /** 首页选中的模型；不在列表中时回退到第一个 */
  selectedModel?: string
  /** 在首页输入框的模型列表中展示此配置 */
  showInModelList?: boolean
  imageGenerationModel?: string
  timeout: number
  apiMode: ApiMode
  reasoningEffort?: ReasoningEffort
  codexCli: boolean
  apiProxy: boolean
  responseFormatB64Json?: boolean
  streamImages?: boolean
  streamPartialImages?: number
  transparentBackgroundMethod: 'api' | 'local'
  /** 生成 SVG 时负责编写 SVG 的文本模型，留空使用默认值 */
  svgModel?: string
  svgReasoningEffort?: ReasoningEffort
  providerDrafts?: Partial<Record<ApiProvider, Partial<Pick<ApiProfile, 'baseUrl' | 'model' | 'imageGenerationModel' | 'apiMode' | 'reasoningEffort' | 'codexCli' | 'apiProxy' | 'responseFormatB64Json' | 'streamImages' | 'streamPartialImages' | 'transparentBackgroundMethod'>>>>
}

export interface PresetAgentConfig {
  apiConfigMode?: AgentApiConfigMode
  textProfileId?: string
  imageProfileId?: string
}

export interface PresetConfig {
  customProviders: CustomProviderDefinition[]
  profiles: ApiProfile[]
  agent?: PresetAgentConfig
}

/** 参考图预览中“编辑图片”按钮的默认行为 */
export type ReferenceImageEditAction = 'ask' | 'sketch' | 'mask'

/** 仅客户端：下载和导出时每次询问保存位置，还是直接保存到默认保存地址 */
export type SaveLocationMode = 'ask' | 'default'

/** 重试任务时新建任务，还是覆盖原任务 */
export type RetryMode = 'new' | 'overwriteFailed' | 'overwriteAll'

/** 字体选择：default 表示使用部署默认（VITE_DEFAULT_UI_FONT / VITE_DEFAULT_MONO_FONT）；builtin 为内置字体，加载来源由 VITE_BUILTIN_FONT_SOURCE 决定 */
export type FontMode = 'default' | 'builtin' | 'system' | 'custom'
export type ColorMode = 'system' | 'light' | 'dark'
export type Language = 'zh-CN' | 'en'
export type LanguageMode = 'auto' | Language

/** 打开画板的请求：baseImageSrc 为空时是空白画板，replaceImageId 表示完成后替换该参考图 */
export interface SketchBoardRequest {
  baseImageSrc: string | null
  replaceImageId?: string
}

/** 正在进行的批量提交进度 */
export interface BatchProgress {
  total: number
  started: number
  finished: number
}

/** 批量提交模式：排队逐条执行，或按并发数同时执行 */
export type BatchPromptMode = 'queue' | 'concurrent'

export interface AppSettings {
  /** 旧版单配置字段：保留用于导入/查询参数兼容，实际请求以 active profile 为准 */
  baseUrl: string
  apiKey: string
  model: string
  timeout: number
  apiMode: ApiMode
  codexCli: boolean
  apiProxy: boolean
  streamImages?: boolean
  streamPartialImages?: number
  customProviders: CustomProviderDefinition[]
  providerOrder?: string[]
  clearInputAfterSubmit: boolean
  persistInputOnRestart: boolean
  reuseTaskApiProfileTemporarily: boolean
  alwaysShowRetryButton: boolean
  /** 在任务详情和全屏预览底部显示跨任务切换条 */
  showTaskNavigationBar: boolean
  /** 在收藏夹页新建的任务自动加入当前收藏夹 */
  saveTasksToActiveFavoriteCollection: boolean
  retryMode: RetryMode
  allowPromptRewrite: boolean
  imagePromptHints: boolean
  taskCompletionNotification: boolean
  /** 启动时检查 GitHub 上的新版本 */
  autoCheckUpdate: boolean
  /** 仅客户端：把警告和错误写入日志文件 */
  writeLogFile: boolean
  enterSubmit: boolean
  /** 切换隐私模式的快捷键，如 Ctrl+Shift+H；空字符串表示禁用 */
  privacyModeShortcut: string
  colorMode: ColorMode
  language: LanguageMode
  uiFont: FontMode
  /** uiFont 为 custom 时使用的本机字体名称 */
  uiFontName: string
  monoFont: FontMode
  /** monoFont 为 custom 时使用的本机字体名称 */
  monoFontName: string
  showAllProfilesInModelList: boolean
  /** 偏好设置：是否在首页提供多提示词批量提交 */
  showBatchPrompt: boolean
  /** 多提示词批量提交，提示词之间空两行分隔 */
  batchPromptEnabled: boolean
  batchPromptMode: BatchPromptMode
  /** 并发模式下是否限制并发数（默认开启），关闭时全部同时提交 */
  batchPromptConcurrencyLimited: boolean
  batchPromptConcurrency: number
  referenceImageEditAction: ReferenceImageEditAction
  zipDownloadRoutes: ZipDownloadRoute[]
  /** 仅客户端：默认保存地址本身由 Rust 侧保存，不在设置中 */
  saveLocationMode: SaveLocationMode
  agentScrollToBottomAfterSubmit: boolean
  agentMaxToolRounds: number
  agentWebSearch: boolean
  agentMathFormattingPrompt: boolean
  agentApiConfigMode: AgentApiConfigMode
  agentTextProfileId?: string | null
  agentImageProfileId?: string | null
  profiles: ApiProfile[]
  activeProfileId: string
}

// ===== 任务参数 =====

export type ImageChoiceParameter = keyof typeof IMAGE_PARAMETER_VALUES
export type DisabledParameterValues = { [K in ImageChoiceParameter]?: Array<typeof IMAGE_PARAMETER_VALUES[K][number]> }
export interface TaskParams {
  size: string
  aspect_ratio?: string
  resolution?: string
  google_search?: boolean
  image_search?: boolean
  thinking_level?: typeof IMAGE_THINKING_LEVELS[number]
  quality: typeof IMAGE_PARAMETER_VALUES.quality[number]
  /** auto 表示不发送，由模型使用默认值 */
  complexity: typeof IMAGE_COMPLEXITIES[number]
  output_format: typeof OUTPUT_FORMATS[number]
  output_compression: number | null
  moderation: typeof IMAGE_PARAMETER_VALUES.moderation[number]
  safety_tolerance?: typeof IMAGE_SAFETY_TOLERANCES[number]
  n: number
  transparent_output: boolean
  background?: typeof IMAGE_BACKGROUNDS[number]
  watermark?: boolean
  /** 仅 GIF 输出 */
  frame_count: number
  frame_duration_ms: number
}

export interface ImageParameterControl {
  type: 'string' | 'enum' | 'boolean' | 'integer'
  visible: boolean
  disabledReason?: string
  options?: Array<{ label: string; value: string; disabledReason?: string }>
  min?: number
  max?: number
  allowedValues?: number[]
  nullable?: boolean
  hint?: string
}

export const DEFAULT_PARAMS: TaskParams = {
  size: 'auto',
  quality: 'auto',
  complexity: 'auto',
  output_format: 'png',
  output_compression: null,
  moderation: 'auto',
  n: 1,
  transparent_output: false,
  background: 'auto',
  google_search: false,
  image_search: false,
  frame_count: 9,
  frame_duration_ms: 200,
}

// ===== 输入图片（UI 层面） =====

export interface InputImage {
  /** IndexedDB image store 的 id（SHA-256 hash） */
  id: string
  /** data URL，用于预览 */
  dataUrl: string
  /** 草图板画在这张图上的透明标注层（image store id），尺寸与原图一致 */
  markupImageId?: string
}

/** 参考图上的评论标注，x / y 为相对原图宽高的比例（0~1） */
export interface ImageComment {
  x: number
  y: number
  text: string
}

export interface MaskDraft {
  targetImageId: string
  maskDataUrl: string
  updatedAt: number
}

export interface AgentInputDraft {
  prompt: string
  inputImages: InputImage[]
  maskDraft: MaskDraft | null
  maskEditorImageId: string | null
  updatedAt?: number
}

// ===== 任务记录 =====

export type TaskStatus = 'running' | 'done' | 'error'

export interface ImageSearchGrounding {
  renderedContent?: string
  sources: Array<{ uri: string; title: string; imageUri?: string; domain?: string }>
}

export interface RemoteImageOutput {
  requestIndex: number
  url: string
  downloadError?: string
  actualParams?: Partial<TaskParams>
  revisedPrompt?: string
}

export interface TaskAsyncJob {
  kind: 'fal' | 'custom'
  jobId: string
  endpoint?: string
  recoverable: boolean
}

export interface TaskRecord {
  searchGrounding?: ImageSearchGrounding[]
  /** 请求中附加的图像生成和搜索提示词 */
  promptHints?: { prefix: string; suffix: string }
  id: string
  prompt: string
  params: TaskParams
  /** 接口强制搜索开关时保留复用和重试所需的原始偏好。 */
  searchPreferences?: Pick<TaskParams, 'google_search' | 'image_search'>
  /** 请求配置支持的可选参数，用于展示默认值 */
  paramSupport?: { thinking: boolean; complexity: boolean; disabled?: Array<keyof TaskParams> }
  /** 生成时使用的 Provider 类型 */
  apiProvider?: ApiProvider
  /** 生成时使用的 API 配置 ID */
  apiProfileId?: string
  /** 生成时使用的 Provider 名称 */
  apiProfileName?: string
  /** 生成时使用的 API 模式 */
  apiMode?: ApiMode
  /** 生成时使用的模型 ID */
  apiModel?: string
  asyncJob?: TaskAsyncJob
  /** 旧版 fal.ai 队列请求 ID */
  falRequestId?: string
  /** fal.ai 队列 endpoint，用于连接断开后的状态和结果查询 */
  falEndpoint?: string
  /** fal.ai 任务连接断开后是否等待自动恢复 */
  falRecoverable?: boolean
  /** 自定义异步服务商任务 ID，用于重启后继续查询结果 */
  customTaskId?: string
  /** 自定义异步任务是否等待自动恢复 */
  customRecoverable?: boolean
  /** API 返回的实际生效参数，用于标记与请求值不一致的情况 */
  actualParams?: Partial<TaskParams>
  /** 输出图片对应的实际生效参数，key 为 outputImages 中的图片 id */
  actualParamsByImage?: Record<string, Partial<TaskParams>>
  /** 输出图片对应的 API 改写提示词，key 为 outputImages 中的图片 id */
  revisedPromptByImage?: Record<string, string>
  /** 是否启用透明背景后处理 */
  transparentOutput?: boolean
  /** 实际发送给 API 的透明背景辅助提示词 */
  transparentPrompt?: string
  /** 透明背景后处理前的原始输出图片 id，顺序对应 outputImages */
  transparentOriginalImages?: string[]
  /** 输入图片的 image store id 列表 */
  inputImageIds: string[]
  maskTargetImageId?: string | null
  maskImageId?: string | null
  /** 随第一张参考图发送的 markup 标注层 image store id */
  markupImageId?: string | null
  /** 输出图片的 image store id 列表 */
  outputImages: string[]
  /** 已删除图片在原始成功输出中的下标，保留历史会话图号 */
  removedOutputImageIndices?: number[]
  /** 并发多图中失败的输出槽位，requestIndex 为从 0 开始的请求序号 */
  outputErrors?: Array<{ requestIndex: number; error: string }>
  /** 已生成但未下载的输出，按结果序号排列 */
  remoteOutputs?: RemoteImageOutput[]
  /** 已下载结果对应的原始链接，与 outputImages 对齐 */
  downloadedImageUrls?: (string | null)[]
  /** 流式生成的中间步骤图片 id 列表，仅失败时保留供排查/下载 */
  streamPartialImageIds?: string[]
  /** API 返回的原始图片 HTTP URL（非 base64 时记录） */
  rawImageUrls?: string[]
  /** 发生解析错误时的原始响应 JSON */
  rawResponsePayload?: string
  status: TaskStatus
  error: string | null
  createdAt: number
  /** 本次生成开始时间，重试时不改变原始创建时间 */
  startedAt?: number
  finishedAt: number | null
  /** 总耗时毫秒 */
  elapsed: number | null
  /** 是否收藏 */
  isFavorite?: boolean
  /** 所属收藏夹 ID 列表 */
  favoriteCollectionIds?: string[]
  /** 来源模式：画廊 / Agent */
  sourceMode?: AppMode
  /** Agent 对话 ID */
  agentConversationId?: string
  /** Agent 轮次 ID */
  agentRoundId?: string
  /** Agent 消息 ID */
  agentMessageId?: string
  /** Agent 图像工具调用 ID */
  agentToolCallId?: string
  /** Agent 批量图像工具调用 ID */
  agentBatchCallId?: string
  /** Agent 批量图像工具中的稳定条目 ID */
  agentBatchItemId?: string
  /** Agent 图像工具实际动作 */
  agentToolAction?: 'generate' | 'edit' | 'auto' | string
}

export interface FavoriteCollection {
  id: string
  name: string
  createdAt: number
  updatedAt: number
}

// ===== Agent 模式 =====

export type AgentMessageRole = 'user' | 'assistant'
export type AgentRoundStatus = 'running' | 'done' | 'error'

export interface AgentMessage {
  id: string
  role: AgentMessageRole
  content: string
  roundId: string
  inputImageIds?: string[]
  maskTargetImageId?: string | null
  maskImageId?: string | null
  outputTaskIds?: string[]
  createdAt: number
}

export type DetailTaskSource =
  | { type: 'gallery' }
  | { type: 'agent-round'; conversationId: string; roundId: string }

export type LightboxContext =
  | { type: 'input' }
  | { type: 'task-output'; taskId: string }
  | {
      type: 'history'
      maskTargetImageId?: string | null
      maskImageId?: string | null
    }

export interface AgentRound {
  id: string
  index: number
  parentRoundId?: string | null
  userMessageId: string
  /** 同一条用户输入的多个回复共享此标识，默认使用 userMessageId */
  userBranchId?: string
  assistantMessageId?: string
  prompt: string
  inputImageIds: string[]
  maskTargetImageId?: string | null
  maskImageId?: string | null
  outputTaskIds: string[]
  /** 混合 Agent 恢复时沿用的文本配置，图像配置由对应任务记录。 */
  textProfile?: { id: string; model: string }
  /** 混合 Agent 按每个工具调用的实际输入计算图像参数。 */
  requestedParams?: TaskParams
  /** 仅保存了搜索偏好的回合使用此字段恢复。 */
  searchPreferences?: { google_search: boolean; image_search: boolean }
  /** 共用任务在本轮历史中的提示词，图像引用按当前分支编号 */
  outputTaskPrompts?: Record<string, string>
  /** 已删除任务在本轮历史中占用的图号数量 */
  deletedOutputTaskWidths?: Record<string, number>
  responseId?: string
  responseOutput?: ResponsesOutputItem[]
  status: AgentRoundStatus
  error: string | null
  createdAt: number
  finishedAt: number | null
}

export interface AgentConversation {
  id: string
  title: string
  activeRoundId?: string | null
  visitedRoundIds?: string[]
  createdAt: number
  updatedAt: number
  rounds: AgentRound[]
  messages: AgentMessage[]
}

// ===== IndexedDB 存储的图片 =====

export interface StoredImage {
  id: string
  dataUrl: string
  /** 图片首次存储时间（ms） */
  createdAt?: number
  /** 图片来源：用户上传 / API 生成 / 遮罩 */
  source?: 'upload' | 'generated' | 'mask'
  /** 原图宽度 */
  width?: number
  /** 原图高度 */
  height?: number
}

export interface StoredImageThumbnail {
  id: string
  /** 列表缩略图，用于避免卡片页解码完整 4K 原图 */
  thumbnailDataUrl: string
  /** 原图宽度 */
  width?: number
  /** 原图高度 */
  height?: number
  /** 缩略图生成参数版本 */
  thumbnailVersion?: number
}

// ===== API 响应 =====

export interface ImageResponseItem {
  b64_json?: string
  url?: string
  revised_prompt?: string
  size?: string
  quality?: string
  output_format?: string
  output_compression?: number
  moderation?: string
}

export interface ImageApiResponse {
  data: ImageResponseItem[]
  size?: string
  quality?: string
  output_format?: string
  output_compression?: number
  moderation?: string
  n?: number
}

export interface ResponsesInputContentItem {
  type?: string
  text?: string
  image_url?: string
  file_id?: string
  file_url?: string
  file_data?: string
  filename?: string
  detail?: string
}

export interface ResponsesOutputItem {
  id?: string
  type?: string
  status?: string
  action?: string | Record<string, unknown>
  /** function_call: unique call id for sending back function_call_output */
  call_id?: string
  /** function_call: function name */
  name?: string
  /** function_call: JSON-encoded arguments string */
  arguments?: string
  /** function_call_output: JSON/text string or Responses input content */
  output?: string | ResponsesInputContentItem[]
  /** Gemini 思维签名，回放工具调用及消息时透传 */
  thoughtSignature?: string
  /** Gemini 服务端内置工具类型（如 GOOGLE_SEARCH_WEB / URL_CONTEXT） */
  toolType?: string
  /** Gemini 服务端内置工具调用参数 */
  toolArgs?: Record<string, unknown>
  /** Gemini 服务端内置工具响应载荷 */
  toolResponse?: Record<string, unknown>
  annotations?: Array<{
    type?: string
    start_index?: number
    end_index?: number
    url?: string
    title?: string
  }>
  content?: Array<{
    type?: string
    text?: string
    refusal?: string
    thoughtSignature?: string
    annotations?: Array<{
      type?: string
      start_index?: number
      end_index?: number
      url?: string
      title?: string
    }>
  }>
  result?: string | null | {
    url?: string
    b64_json?: string
    base64?: string
    image?: string
    data?: string
  }
  size?: string
  quality?: string
  output_format?: string
  output_compression?: number
  moderation?: string
  revised_prompt?: string
}

export interface ResponsesApiResponse {
  id?: string
  output?: ResponsesOutputItem[]
  tools?: Array<{
    type?: string
    size?: string
    quality?: string
    output_format?: string
    output_compression?: number
    moderation?: string
    n?: number
  }>
}

export interface FalImageFile {
  url?: string
  content_type?: string
  file_name?: string
  width?: number
  height?: number
  b64_json?: string
  base64?: string
  data?: string
}

export interface FalApiResponse {
  grounding_metadata?: unknown[]
  images?: FalImageFile[]
  image?: FalImageFile | string
  svg?: FalImageFile | string
  preview_image?: FalImageFile | null
  url?: string
  seed?: number
}

// ===== 云同步配置 =====

export type SyncProtocol = 'webdav' | 's3'

export interface WebDavSyncConfig {
  url: string
  username: string
  password: string
}

export interface S3SyncConfig {
  endpoint: string
  region: string
  bucket: string
  accessKeyId: string
  secretAccessKey: string
  prefix: string
  forcePathStyle: boolean
}

export interface SyncConfig {
  enabled: boolean
  protocol: SyncProtocol
  autoSyncOnStartup: boolean
  syncTasks: boolean
  syncSettings: boolean
  concurrency: number
  webdav: WebDavSyncConfig
  s3: S3SyncConfig
}

// ===== 导出数据 =====

/** ZIP manifest.json 格式 */
export interface ExportData {
  version: number
  exportedAt: string
  backupPart?: {
    id: string
    index: number
    total: number
  }
  settings?: Omit<AppSettings, 'customProviders'> & { customProviders?: CustomProviderDefinition[] }
  tasks?: TaskRecord[]
  favoriteCollections?: FavoriteCollection[]
  defaultFavoriteCollectionId?: string | null
  agentConversations?: AgentConversation[]
  /** imageId → 图片信息 */
  imageFiles?: Record<string, {
    path: string
    createdAt?: number
    source?: 'upload' | 'generated' | 'mask'
    width?: number
    height?: number
    /** 通过链接添加时的原链接 */
    sourceUrl?: string
  }>
  /** imageId → 缩略图信息 */
  thumbnailFiles?: Record<string, {
    path: string
    width?: number
    height?: number
    thumbnailVersion?: number
  }>
}

// ===== Skill（仅客户端） =====

/** 对应 Rust `src-tauri/src/cli/skill.rs` 的 `SkillTarget`：`~/.claude/skills` 或 `~/.agents/skills` */
export type SkillTarget = 'claude' | 'agents'
/** 对应 Rust `State`：找不到用户文件夹、未安装、已安装、已安装但与当前版本不同、同名文件夹不是本应用的 Skill */
export type SkillState = 'notFound' | 'absent' | 'added' | 'outdated' | 'invalid'

export interface SkillInfo {
  /** 随安装包附带的 Skill 文件夹 */
  skillDir: string
  /** `path` 为安装后的 Skill 文件夹 */
  skills: { id: SkillTarget; path: string; state: SkillState }[]
}
