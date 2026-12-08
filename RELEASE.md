## v0.9.11（2026-12-09）

### 新增

- 适配 Nano Banana 3（`gemini-nano-banana-3`）图像模型，补齐新一代分辨率、输出格式与编辑能力。
  - 支持 `1K`、`2K`、`4K`、`8K` 分辨率档位，以及 `minimal`、`medium`、`high` 三档思考等级。
  - 在 Google、New API 与 fal.ai 接口下支持原生透明背景（`PNG`）、原生分层矢量 `SVG` 输出与原生遮罩局部重绘。
  - 支持最多 14 张参考图，以及 Google Search 与 Image Search 联网检索。
- Agent 混合模式新增对 Google 及 New API 文本模型的支持。
  - 可在「设置 → Agent 配置」中将「使用独立的 API 配置」设为「混合」，选用 Google 或 New API 的 Gemini 3+ 文本模型搭配任意图像供应商执行单张生图、批量生图与多轮编辑。
  - 多轮对话支持跨供应商切换，开启「网络搜索」时同时启用联网检索与网页内容读取并展示来源引用。
- Google 原生图像请求新增流式传输与中间图像预览支持，生图过程中可实时查看中间步骤图。
- fal.ai 的 Nano Banana 系列模型新增「安全容忍度」（`safety_tolerance`）参数，可在「更多」中按 `1`–`6` 档位调节（默认 `4`）。

### 变更

- 统一收紧内置供应商及沿用内置判断的自定义供应商的模型支持范围，不再支持过旧的图像模型与需要特殊适配的旧代文本模型（如 GPT Image 2 之前、`DALL·E`、Gemini 3 之前、初代 `nano-banana`、`Imagen`、Seedream 5.5 之前、Grok 2 / Imagine 1.x 及 GPT-4 / o1 / o3 等）。
  - 模型列表弹窗与首页模型选择器将不支持的模型排列在受支持模型下方并置灰禁用，悬停可查看原因，全选时自动跳过。
  - 手动输入模型 ID 失焦时弹窗提示不支持的模型并提供一键移除；保存模型列表、链接导入、配置导入／预置配置与提交生成时均校验并提示。
  - 当前选中不支持的模型时，输入框发送按钮将锁定并提示原因。
  - CLI 执行 `profile fetch-models` 时自动过滤不支持的模型并附带过滤说明，`profile save` 与 `generate` 等命令同步校验。
- Google 供应商默认模型更新为 `gemini-nano-banana-3`，默认开启流式传输并将透明背景方式改为接口原生（已有本地 Google 配置升级后同步切换，非 Nano Banana 3 模型仍自动使用本地后处理）；导入链接与预置配置同步支持 Google 的 `reasoningEffort`、`streamImages` 与 `transparentBackgroundMethod`。
- 优化 Agent 模式配置指引与网络搜索说明，在当前配置不支持原生 Agent 模式时提示可在「设置 → Agent 配置」中切换为「混合」模式并提供直达入口。

### 修复

- 修复云同步在同一 WebDAV 地址下切换不同账号时仍沿用旧账号同步状态的问题，并对 WebDAV 与 S3 地址的协议、域名大小写及默认端口做规范化处理，同时补齐清理云端未引用图片时的远端库校验（Issue #179）。
- 修复移动端在全屏查看图片时，长按图片弹出菜单后松手或点按背景收起菜单会误退出预览的问题，并同步修复按钮提示、下拉框选项、参考图及 Agent 侧边栏会话在长按后松手可能误触发点击的问题。
- 修复通过 OpenAI 兼容接口调用 Gemini / Nano Banana 模型时，携带参考图仍发送非标准 `images/generations` 请求导致参考图失效的问题，改为按标准 `images/edits` 表单上传参考图，并使用 `aspect_ratio` 与 `image_size` 参数（Issue #180）。
