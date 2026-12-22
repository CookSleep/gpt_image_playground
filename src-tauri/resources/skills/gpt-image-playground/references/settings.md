# 设置项说明

`settings --json` 输出的各部分及其修改方式。修改时只需给出要改的项。

## 生图参数（params）

首页输入框下方的参数，`generate` 给出的参数也会存到这里。修改：`settings set params.<键> <值>`。

先用 `parameters --json` 查询当前配置的可选值、范围和禁用原因；要比较其他配置，用 `parameters --all --json`。`settings --json` 中的 `params` 是保存的值。

| 键 | 含义与应用取值 |
|---|---|
| `size` | 具体宽高，如 `1536x1024`；自动尺寸和档位取值见 `parameters.size.options`。适用方式见下方尺寸模式表，宽高会按应用规则规整 |
| `aspect_ratio` | 图片比例，可选值见 `parameters.aspect_ratio.options`，如 `auto`、`16:9` |
| `resolution` | 分辨率档位，可选值见 `parameters.resolution.options`，输入时大小写均可 |
| `google_search`、`image_search` | Google Search、Image Search 开关（布尔值），用于支持搜索的 Google 图像模型或已映射搜索参数的自定义服务商 |
| `thinking_level` | Gemini 思考等级：`auto` 使用模型默认值，其他可选值随模型和接口能力变化 |
| `quality` | 质量档位，可选值见查询结果的 `parameters.quality.options` |
| `complexity` | 渲染前的规划程度，是否可用和可选值见 `parameters.complexity` |
| `output_format` | 输出格式，可选值见 `parameters.output_format.options` |
| `frame_count`、`frame_duration_ms` | GIF 的帧数（2–16，默认 9）和每帧毫秒数（20–2000，默认 200） |
| `output_compression` | 0–100，jpeg、webp 的压缩质量；`null` 为不指定 |
| `moderation` | `auto`、`low` |
| `safety_tolerance` | fal.ai Nano Banana 系列的安全容忍度，`1`–`6`（`1` 最严格，`6` 最宽松，默认 `4`） |
| `n` | 每个任务生成的张数，上限取决于当前配置 |
| `background` | GPT Image、Seedream 5.5 和 Nano Banana 3 的背景选项，可选值见 `parameters.background.options` |
| `watermark` | Seedream 的水印开关，布尔值，默认 `false` |
| `transparent_output` | 透明背景，不支持 jpeg；自定义供应商未映射 `$params.background` 时 svg、gif 也不支持 |

尺寸设置方式由 `parameters` 返回的 `size_mode` 决定：

| `size_mode` | 设置方式 |
|---|---|
| `pixels` | 设置 `size`，如 `1536x1024`；支持自动尺寸时可填 `auto` |
| `aspect-ratio` | 分别设置 `aspect_ratio` 和 `resolution`，从查询返回的选项中取值 |
| `seedream` | 固定比例时设置 `aspect_ratio` 和 `resolution`，应用据此计算宽高；让模型决定比例时将 `aspect_ratio` 设为 `auto`；自定义宽高时直接设置 `size` |

**尺寸设置示例**：某配置返回 `size_mode: "seedream"`，可选比例包含 `16:9`，档位包含 `2K`。此时设置 `aspect_ratio: "16:9"`、`resolution: "2K"` 会计算出固定宽高；设置 `size: "2K"` 则使用自动比例，由模型决定图片形状。自定义宽高后单独设置 `resolution`，也会切回自动比例。同一次命令中，`size` 不能与 `aspect_ratio` 或 `resolution` 一起传入。

## 偏好设置（settings）

修改：`settings set <键> <值>`。

| 键 | 含义 |
|---|---|
| `showAllProfilesInModelList` | 在首页输入框的模型列表中显示全部 API 配置及其模型（默认 `false`） |
| `showBatchPrompt` | 在首页提供多提示词批量提交 |
| `batchPromptEnabled` | 开启批量提交：输入框中以空两行分隔的提示词拆成多个任务 |
| `batchPromptMode` | `queue` 逐条提交、`concurrent` 同时提交 |
| `batchPromptConcurrencyLimited`、`batchPromptConcurrency` | 同时提交时是否限制并发数、并发数 |
| `clearInputAfterSubmit` | 提交任务后清空输入框 |
| `persistInputOnRestart` | 重启后加载上次的输入框 |
| `enterSubmit` | 为真时按 Enter 提交，否则 Ctrl+Enter |
| `reuseTaskApiProfileTemporarily` | 复用某个任务的配置时，临时使用该任务的 API 配置 |
| `saveTasksToActiveFavoriteCollection` | 在收藏夹页新建或重试出的任务自动加入当前收藏夹，重试出的任务同时沿用原任务的收藏夹（总览和“全部收藏”中新建的任务加入默认收藏夹） |
| `alwaysShowRetryButton` | 成功的任务也显示重试按钮 |
| `retryMode` | 重试时 `new` 新建任务、`overwriteFailed` 覆盖失败的任务、`overwriteAll` 覆盖任何任务（需开启 `alwaysShowRetryButton`） |
| `allowPromptRewrite` | 允许模型改写优化提示词 |
| `imagePromptHints` | 附加图像生成提示词：为 Gemini 原生图像请求添加“生成图像：”前缀，启用 Google Search 或 Image Search 时附加搜索提示词；关闭后仍保留搜索工具 |
| `referenceImageEditAction` | 参考图预览中“编辑图片”的默认行为：`ask` 每次询问、`sketch` 画板、`mask` 遮罩 |
| `taskCompletionNotification` | 任务完成或失败时发送系统通知 |
| `autoCheckUpdate` | 启动时检查新版本 |
| `writeLogFile` | 把警告和错误写入日志文件 |
| `saveLocationMode` | 下载时 `ask` 每次询问保存位置、`default` 直接保存到默认保存地址 |
| `zipDownloadRoutes` | 用压缩包批量下载的途径：`task-selection`（任务多选）、`favorite-collection-selection`（收藏夹多选）、`image-context-menu-all`（图片右键“下载全部”）、`task-detail-all`（任务详情“下载全部”）、`task-detail-partial`（任务详情中间步骤图）、`agent-round-all`（Agent 对话一轮的全部图片） |
| `privacyModeShortcut` | 切换隐私模式的快捷键，如 `Ctrl+Shift+H`；空字符串为禁用 |
| `colorMode` | `system`、`light`、`dark` |
| `language` | 界面语言：`auto` 跟随系统、`zh-CN` 简体中文、`en` English |
| `uiFont`、`monoFont` | 界面、代码字体：`default`、`builtin`、`system`、`custom`；`custom` 时字体名写在 `uiFontName`、`monoFontName` |
| `providerOrder` | 服务商下拉列表的顺序（服务商 id 数组） |
| `agentApiConfigMode` | 应用内 Agent 对话使用的 API 配置：`off` 用当前配置、`native` 用独立的 Responses API 配置、`hybrid` 文本模型与图像模型分开（文本模型支持 Responses API、Google 或 New API 文本模型配置） |
| `agentTextProfileId`、`agentImageProfileId` | Agent 对话的文本模型、图像模型所用的 API 配置 id |
| `agentWebSearch` | Agent 对话允许网络搜索（需模型和接口支持） |
| `agentMaxToolRounds` | Agent 对话每轮最多调用工具的次数 |
| `agentMathFormattingPrompt` | Agent 对话附带公式输出提示 |
| `agentScrollToBottomAfterSubmit` | Agent 对话发送后滚动到底部 |

## API 配置（profiles）

修改：`profile save <JSON> --id <配置 ID>`，只写要改的字段。

| 字段 | 含义 |
|---|---|
| `name` | 配置名称 |
| `provider` | `openai`（OpenAI 兼容接口）、`google`（Google）、`xai`（xAI）、`bytedance`（字节跳动）、`new-api`（New API，New API 渠道优先使用）、`sb2api-async`（sub2api 异步）、`fal`（fal.ai）、`imagineart`（ImagineArt），或自定义服务商的 id。改服务商时，应用会恢复该配置在这个服务商下保存过的地址和模型 |
| `baseUrl` | API 地址，如 `https://api.openai.com/v1`。末尾带 `/` 时直接在该地址后拼接口路径，不补 `/v1`。New API 填站点地址（末尾 `/v1`、`/v1beta` 等后缀会自动去除） |
| `apiProxy` | 使用部署端的 API 代理（网页版功能，客户端不使用） |
| `apiKey` | API Key，只能写入 |
| `apiMode` | `images`（Images API）或 `responses`（Responses API，需要支持 `image_generation` 工具的文本模型） |
| `model` | 模型 ID 列表，多个以 `, ` 分隔 |
| `selectedModel` | 该配置当前选中的模型，启用配置后用于生成，值须在 `model` 列表中 |
| `showInModelList` | 在首页输入框的模型列表中展示此配置及其模型，默认 `false`；当前启用的配置始终可见，开启 `showAllProfilesInModelList` 时所有配置都会显示 |
| `reasoningEffort` | 文本模型推理强度：`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max` |
| `imageGenerationModel` | Responses API 下 `image_generation` 工具使用的图像模型；留空时使用接口默认值 |
| `svgModel` | SVG 编写模型；Images API 留空使用 `gpt-6.2-sol`，Responses API 留空由接口使用外层 Responses 模型或默认编写模型；原生支持 SVG 的模型无需填写 |
| `svgReasoningEffort` | SVG 编写模型的独立推理强度：`none`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`；省略时使用编写模型自身默认值 |
| `streamImages`、`streamPartialImages` | 流式传输（适用于 OpenAI 兼容、New API 与 Google；Google 及 Responses 模式默认开启），及请求的中间步骤图数（0–3，仅 OpenAI 兼容和 New API 的 GPT Image 请求）；Responses API 的 GIF 可流式返回任务状态和最终结果，不请求中间图 |
| `transparentBackgroundMethod` | 透明背景：`api` 接口原生、`local` 本地后处理 |
| `responseFormatB64Json` | 要求接口返回 Base64 图片数据；未设置时，客户端默认关闭，网页版仅对 `x.ai`、`volces.com`、`bytepluses.com` 及其子域名默认开启；明确设置后不随地址变化 |
| `codexCli` | Codex CLI 兼容模式 |
| `timeout` | 请求超时（秒） |

输出中每个配置另有只读的 `id`、`apiKeySet`（是否已填 API Key）、`models`（模型列表）、`active`（是否启用）、`preset`（是否预置）、`locked`（预置且锁定）。

## 网络代理（proxy）

- `mode`：`system` 跟随系统、`none` 不使用、`custom` 自定义。
- `url`：自定义时的代理地址，如 `http://127.0.0.1:7890`。

改为自定义时先 `settings set proxy.url <地址>`，再 `settings set proxy.mode custom`。

## 自定义服务商（custom_providers）

用 `provider save`、`provider delete` 修改，格式见 [custom-provider.md](custom-provider.md)。
