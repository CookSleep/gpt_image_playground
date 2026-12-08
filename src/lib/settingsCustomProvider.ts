import type { CustomProviderDefinition } from '../types'

export function serializeCustomProviderManifest({ id, template, ...manifest }: CustomProviderDefinition) {
  return JSON.stringify(manifest, null, 2)
}

export const DEFAULT_CUSTOM_PROVIDER_JSON = JSON.stringify({
  name: '自定义服务商',
  submit: {
    path: 'images/generations',
    method: 'POST',
    contentType: 'json',
    body: {
      model: '$profile.model',
      prompt: '$prompt',
      size: '$params.size',
      quality: '$params.quality',
      output_format: '$params.output_format',
      moderation: '$params.moderation',
      output_compression: '$params.output_compression',
      n: '$params.n',
      background: '$params.background',
    },
    result: {
      imageUrlPaths: ['data.*.url'],
      b64JsonPaths: ['data.*.b64_json'],
    },
  },
  editSubmit: {
    path: 'images/edits',
    method: 'POST',
    contentType: 'multipart',
    body: {
      model: '$profile.model',
      prompt: '$prompt',
      size: '$params.size',
      quality: '$params.quality',
      output_format: '$params.output_format',
      moderation: '$params.moderation',
      output_compression: '$params.output_compression',
      n: '$params.n',
      background: '$params.background',
    },
    files: [
      { field: 'image[]', source: 'inputImages', array: true },
      { field: 'mask', source: 'mask' },
    ],
    result: {
      imageUrlPaths: ['data.*.url'],
      b64JsonPaths: ['data.*.b64_json'],
    },
  },
}, null, 2)

/** 自定义服务商 Manifest 的格式说明，“复制给 LLM”的提示词与随附 Skill 的 references/custom-provider.md 共用 */
export const CUSTOM_PROVIDER_MANIFEST_SPEC = `每个元素的顶层字段：id、name、modelList、imageSize、capabilityRules、disabledParameterValues、submit、editSubmit、poll、modelOverrides。
id 是服务商的唯一标识，供 profiles 中的 provider 引用。请使用与内置服务商不同的 ID，建议采用 custom-{英文短名} 格式。
modelList 是可选的模型列表映射。供应商文档提供模型列表 GET 接口时填写，例如 {"path":"models","listPath":"data","idPath":"id"}。path 相对于 API Base URL，规则与 submit.path 相同。listPath 指向响应中的模型数组，idPath 指向每项中的模型 ID，两者均支持点分路径。响应本身是数组时省略 listPath，数组元素是 ID 字符串时省略 idPath。配置后，设置页显示「获取模型列表」，CLI 可用 profile fetch-models 拉取。
游标分页接口同时填写 nextCursorPath 和 cursorParam，例如 {"path":"models","listPath":"data","idPath":"id","nextCursorPath":"meta.next","cursorParam":"after"}。应用读取响应中 meta.next 的值，作为下一次请求的 after 参数，直到游标缺失、为空字符串或为 null。
submit 是文生图提交配置，必填。
editSubmit 是带参考图或遮罩时使用的提交配置。省略时仍使用 submit，因此共用一个接口时，应在 submit 中同时映射参考图或遮罩参数。
poll 是异步任务查询配置，可选；同步接口不要写 poll。
disabledParameterValues 列出禁用的参数值，支持 output_format、quality、complexity、moderation。例如 {"output_format":["svg"],"quality":["max"]} 表示禁用 SVG 输出和 max 质量。
capabilityRules 用于组合限制。例如 [{"when":{"mode":"edit","resolution":"2K"},"params":{"n":{"max":1},"quality":{"allowed":["high"]}}}] 表示 2K 编辑最多出一张图，且质量只能选 high。
- when 中的条件须全部满足；省略 when 时始终生效。条件可填单个值、任选其一的值数组，或含 min、max 的数值范围（含端点）。字段使用应用的生图参数名。mode 是 generate 或 edit，input_image_count 是参考图数量，n 是出图数量，mask 表示是否使用遮罩。
- params 指定受限的字段，与同一条规则的条件字段分开。填 false 禁用字段；allowed 和 excluded 列出允许或排除的值，min 和 max 限制数值范围，required 为 true 时，应用必须为该参数提供值。接口字段仍按请求模板和 omitValues 发送。可在规则上填写 reason，作为界面和 CLI 的提示。
- 用 params.input_image_count.max 设置参考图上限，0 表示不支持参考图。未指定上限时沿用模型默认值。编辑模板可通过数组或 multipart 图片字段传入多张参考图，按索引传图时仅支持从 0 开始连续映射的张数。
- 用 params.n.max 设置单次出图上限（最多 10 张）。例如 {"when":{"output_format":"gif"},"params":{"input_image_count":{"max":1},"n":{"max":1}}} 表示 GIF 最多使用一张参考图、生成一张图。省略 when 可限制所有格式。
- 命中出图上限时只发一个请求，包括 Codex CLI 兼容模式。接口支持单次生成多张时映射 $params.n，否则每个请求只生成一张。未限制出图数量时，同步 Codex CLI 或 SVG 接口可拆成多个单张请求。重试按上限提交，CLI 显式指定数量超限时报错。
- 禁用 n 时每次只生成一张图，禁用 output_format 时使用接口的固定格式。请求模板会省略对应变量，其他规则仍可按实际张数或格式匹配。思考等级或复杂度必填时须选择具体等级，这两个参数的 auto 表示省略该字段。
- 例如 {"when":{"output_format":["jpeg","webp"],"input_image_count":{"min":2}},"params":{"output_compression":{"required":true,"min":20,"max":80}}} 表示使用至少两张参考图并选择 JPEG 或 WebP 时，压缩率必填，可填 20 至 80 的整数。
- 同时命中的规则与简单限制取交集。例如另一条规则把压缩率上限设为 60，两条都命中时可填 20 至 60。规则顺序不影响可用值。
modelOverrides 按模型设置接口、尺寸和参数限制。每项包含 models（模型 ID 数组，支持 * 通配符）和 submit。
- 按顺序使用首个匹配项；没有匹配项时使用顶层配置。
- 匹配项的 submit 和 editSubmit 替换顶层提交配置。该项省略 editSubmit 时，参考图编辑也使用该项的 submit。
- poll、imageSize、capabilityRules 和 disabledParameterValues 可分别覆盖，省略时沿用顶层对应字段。capabilityRules 填 [] 可清除继承的组合规则。

imageSize 设置用户在生图参数栏中如何选择图片尺寸，可写在供应商顶层，也可在 modelOverrides 中为不同模型分别设置。不写时保留该模型原有的尺寸选择方式。比例和档位选项按接口文档填写。
- {"mode":"pixels"}：让用户选择或输入具体宽高，例如 1536x1024。
- {"mode":"aspect-ratio","ratios":["auto","1:1","16:9"],"resolutions":["1K","2K","4K"]}：按比例和分辨率档位选择尺寸。ratios 至少填一项，也可列出接口接受的特殊值，如 match_input_image。每个数组的第一项为默认值。接口只接受比例时，resolutions 填空数组。
- 用户选择 16:9 和 2K 后，$params.aspect_ratio 为 "16:9"，$params.resolution 为 "2K"；在 body 中将它们映射到接口要求的字段，例如 {"aspect_ratio":"$params.aspect_ratio","resolution":"$resolution.lower"} 会发送 {"aspect_ratio":"16:9","resolution":"2k"}。
- 档位名称统一保存为大写；切换配置后，原值不在新选项中时使用第一项。像素尺寸需要映射 $params.size 或 $size.pixels。Codex CLI 兼容模式通过 $prompt 传递像素尺寸。

submit/editSubmit 字段：
- path：接口路径，不带开头斜杠，不带 /v1/ 前缀，支持 {model} 占位符，例如 images/generations 或 generateTask/{model}。任务查询路径如 tasks/{task_id} 配置在 poll.path。
- method：GET 或 POST，默认 POST。
- contentType：json 或 multipart，submit 默认 json，editSubmit 默认 multipart。
- query：提交 query 参数对象，可选，例如 {"async":"true"}。
- body：请求体模板对象。
- disabledParameterValues：追加当前接口禁用的参数值。例如仅编辑时禁用 SVG，在 editSubmit 中填 "disabledParameterValues":{"output_format":["svg"]}。
- omitValues：键是模板变量名，值是要省略的取值列表；变量命中列表时，省略引用它的字段或数组元素。例如 body 为 {"quality":"$params.quality"}，omitValues 为 {"$params.quality":["auto"]} 时，选择 auto 不发送 quality 字段，使用接口默认质量；选择 high 则发送 {"quality":"high"}。能力规则仍按所选质量判断。
- 省略规则只作用于同一个 submit 或 editSubmit 的 body 和 query，支持 JSON 和 multipart。只省略与列表中值及类型均相同的变量值（例如数字 0 与字符串 "0" 不同）；直接写在模板里的固定值不受影响。不配置 omitValues 时，按模板原样发送。
- files：multipart 文件字段数组，仅 contentType=multipart 时使用。
- taskIdPath：提交响应里的任务 ID JSON 路径；同步接口不要写。
- result：同步响应图片提取规则。

poll 字段：
- path：接口路径，不带开头斜杠，不带 /v1/ 前缀，支持 {task_id}、{taskId} 和 {model} 占位符，例如 images/tasks/{task_id}、tasks/{task_id} 或 statusTask/{model}。
- method：GET 或 POST，默认 GET。
- query：查询 query 参数对象，可选，值支持 {task_id}、{taskId} 和 {model} 占位符。
- intervalSeconds：轮询间隔秒数。
- statusPath：查询响应状态字段路径。
- successValues：成功状态值数组。
- failureValues：失败状态值数组。
- errorPath：失败原因路径，可选。
- result：成功后图片提取规则。

result 字段：
- imageUrlPaths：图片 URL 路径数组，支持 * 通配数组。例如 data.*.url、data.result.images.*.url.*。
- b64JsonPaths：base64 图片路径数组，支持 * 通配数组。例如 data.*.b64_json。
- 路径经过 JSON 字符串时自动解析，例如 data.resultJson.resultUrls.*。

body 与提交 query 可用的模板变量：
- $profile.model：用户在设置里填写的模型 ID。
- $prompt：当前提示词。
- $mode：没有参考图时为 text-to-image，有参考图时为 image-to-image。
- $params.aspect_ratio：用户选择的比例，例如 "16:9" 或 "auto"，用于支持比例选择的模型或自定义尺寸配置。
- $params.resolution：用户选择的分辨率档位，例如 "2K"。
- $params.size：模型原有的尺寸参数。普通宽高模式下为 "1536x1024" 或 "auto"；Gemini、Grok 等比例模式下可能为 "16:9"；Seedream 5.5 为 "2K" 等档位或 "2048x1152" 等具体宽高。接口只接受具体宽高时使用 $size.pixels。
- $params.watermark：Seedream 5.5 的水印开关，布尔值，默认为 false。
- $params.google_search、$params.image_search：分别对应 Gemini 的 Google Search 和 Image Search 开关（布尔值），默认关闭。规则只允许一个值时，该值仅用于当前请求。
- $params.thinking_level：Gemini 的思考等级，默认不发送；映射后可在参数栏中选择。
- $resolution.upper、$resolution.lower：同一个分辨率档位的大小写形式。用户选择 2K 时，分别得到 "2K"、"2k"，按接口要求选用。
- $size.pixels：请求中已确定的具体宽高，格式为“宽x高”。模板 {"size":"$size.pixels"} 在尺寸为 2048x1152 时发送 {"size":"2048x1152"}；只有档位或比例、尚无具体宽高时，不发送 size 字段。Seedream 固定比例计算出的宽高也可通过此变量发送，其他已映射的参数照常发送。
- $params.quality：应用处理后的质量值，例如 "auto"、"high"；应用对 Grok Imagine Image 2.0 提供 auto、low 或 medium，对 Gemini、Seedream 5.5 和其余 Grok 图像模型省略此值。
- $params.output_format、$params.output_compression、$params.moderation：用户选择的输出格式、压缩质量与审核等级。
- $params.n：用户选择的生成数量。
- $params.complexity、$params.frame_count、$params.frame_duration_ms、$params.svg：GPT Image 2.6 参数，只在模型 ID 为 GPT Image 2.6 及以上时可用；复杂度选 auto 时省略 complexity，帧参数只在输出 GIF 时传入，svg 只在输出 SVG 时传入，值为 {"model":"SVG 编写模型 ID"}；配置了 SVG 推理强度时另含 "reasoning":{"effort":"推理强度"}。
- $params.background：GPT Image、Seedream 5.5 和 Nano Banana 3 支持 auto、transparent 或 opaque。本地处理透明背景时优先传 opaque，接口不接受 opaque 时可传 auto。
- $inputImages.dataUrls：参考图 data URL 数组；没有参考图时会自动省略该字段。
- $inputImages.base64：参考图 base64 数组，不含 \`data:image/png;base64,\` 前缀；没有参考图时会自动省略该字段。
- $inputImages.urls：参考图链接数组，只包含在输入框「+ → 添加链接」中添加的参考图；没有时会自动省略该字段。配置只用它传参考图时，如果有参考图不是通过链接添加的，提交会报错。
- $mask.dataUrl：遮罩图 data URL，没有遮罩时省略。编辑接口需映射此变量或配置 source 为 mask 的 multipart 文件字段，才能使用遮罩。

multipart files 示例：
- {"field":"image[]","source":"inputImages","array":true}
- {"field":"mask","source":"mask"}`

/** 导入格式的示例（customProviders 与 profiles），共用方式同上 */
export const CUSTOM_PROVIDER_EXAMPLES = `## 同步接口示例
{"customProviders":[{"id":"custom-example-sync","name":"示例同步服务商","submit":{"path":"images/generations","method":"POST","contentType":"json","body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","quality":"$params.quality","output_format":"$params.output_format","moderation":"$params.moderation","output_compression":"$params.output_compression","n":"$params.n","background":"$params.background"},"result":{"imageUrlPaths":["data.*.url"],"b64JsonPaths":["data.*.b64_json"]}},"editSubmit":{"path":"images/edits","method":"POST","contentType":"multipart","body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","quality":"$params.quality","output_format":"$params.output_format","moderation":"$params.moderation","output_compression":"$params.output_compression","n":"$params.n","background":"$params.background"},"files":[{"field":"image[]","source":"inputImages","array":true},{"field":"mask","source":"mask"}],"result":{"imageUrlPaths":["data.*.url"],"b64JsonPaths":["data.*.b64_json"]}}}],"profiles":[{"id":"custom-example-sync-profile","name":"示例同步服务商","provider":"custom-example-sync","baseUrl":"https://api.example.com/v1","apiMode":"images","model":"gpt-image-2.6-sunburst"}]}

## 异步接口示例
{"customProviders":[{"id":"custom-example-async","name":"示例异步服务商","submit":{"path":"images/generations","method":"POST","contentType":"json","query":{"async":"true"},"body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","n":"$params.n","background":"$params.background"},"taskIdPath":"data"},"editSubmit":{"path":"images/edits","method":"POST","contentType":"multipart","query":{"async":"true"},"body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","n":"$params.n","background":"$params.background"},"files":[{"field":"image[]","source":"inputImages","array":true}],"taskIdPath":"data"},"poll":{"path":"images/tasks/{task_id}","method":"GET","intervalSeconds":5,"statusPath":"data.status","successValues":["SUCCESS"],"failureValues":["FAILURE"],"errorPath":"data.fail_reason","result":{"imageUrlPaths":["data.data.data.*.url"],"b64JsonPaths":["data.data.data.*.b64_json"]}}}],"profiles":[{"id":"custom-example-async-profile","name":"示例异步服务商","provider":"custom-example-async","baseUrl":"","apiMode":"images","model":"gpt-image-2.6-sunburst"}]}

## 统一任务接口示例
{"customProviders":[{"id":"custom-example-task","name":"示例任务服务商","submit":{"path":"images/generations","method":"POST","contentType":"json","body":{"model":"$profile.model","prompt":"$prompt","n":"$params.n","size":"$params.size","resolution":"2k","quality":"$params.quality","image_urls":"$inputImages.dataUrls"},"taskIdPath":"data.0.task_id"},"poll":{"path":"tasks/{task_id}","method":"GET","query":{"language":"zh"},"intervalSeconds":5,"statusPath":"data.status","successValues":["completed"],"failureValues":["failed","cancelled"],"errorPath":"data.error.message","result":{"imageUrlPaths":["data.result.images.*.url.*"],"b64JsonPaths":[]}}}],"profiles":[{"id":"custom-example-task-profile","name":"示例任务服务商","provider":"custom-example-task","baseUrl":"","apiMode":"images","model":"gpt-image-2.6-sunburst"}]}`

export const CUSTOM_PROVIDER_LLM_PROMPT = `# 角色
你是 API 文档解析助手。你的任务是根据用户提供的图像生成 API 文档，生成本应用可导入的自定义服务商配置 JSON。若文档属于 New API 渠道且只需接入 GPT Image、Gemini、Grok 或 Seedream 5.5，直接输出仅含 profiles（"provider": "new-api"）的 JSON 即可，无需生成 customProviders。

# 工作流程
1. 先向用户索要 API 文档链接或完整文档文本。
2. 如果当前环境支持读取链接，主动读取；否则要求用户粘贴文档内容。
3. 从文档中确定提交接口、图生图接口、异步任务查询接口、状态值、结果图片路径及参数允许值。
4. 若文档中明确了默认模型 ID 或 API Base URL，在 profiles 中填入；若接口不在 /v1 路径下，baseUrl 必须以 / 结尾（如 https://api.example.com/ 配合 path=api/image-tasks），以直接基于该地址请求且不补齐 /v1；若未明确模型 ID，model 填 "gpt-image-2.6-sunburst"；若未明确 API Base URL，baseUrl 留空字符串 "" 由用户导入后填写。
5. 输出最终 JSON；API Key 由用户导入后填写。

# 输出结构
自定义服务商的输出 JSON 包含两个顶层字段：
- customProviders：自定义服务商 Manifest 数组，每项描述一个服务商的接口映射规则。
- profiles：API 配置数组，每项描述一个可直接使用的连接配置，引用 customProviders 中的服务商。

## customProviders 元素（Manifest）
${CUSTOM_PROVIDER_MANIFEST_SPEC}

## profiles 元素
自定义服务商配置中每个元素的字段：
- id：配置的唯一标识。生成 JSON 时自动创建，建议使用 {provider-id}-profile 或其他不重复的英文 ID。
- isDefault：仅 profiles 包含多个配置时，为默认预置配置填写 true，其他配置省略；只能有一个配置为 true。只有一个配置时不要填写。新用户首次使用时自动选中默认项。
- showInModelList：可选，默认 false。设为 true 时，在首页输入框的模型列表中展示此配置及其模型。
- name：配置名称，方便用户识别。
- provider：对应 customProviders 中某个元素的 id。
- baseUrl：API 基础地址。若文档明确给出则填入完整地址；若接口不在 /v1 路径下必须以 / 结尾（如 https://api.example.com/ 配合 path=api/image-tasks）；否则留空字符串 ""。
- apiProxy：可选。仅同步自定义服务商可以设为 true，用于配合部署端 API 代理隐藏真实上游地址；包含 taskIdPath 或 poll 的异步任务配置不要开启，应用不支持异步自定义服务商走代理。
- apiMode：固定为 "images"。
- model：模型 ID。如果 API 文档明确了默认模型，填入该值；否则使用 "gpt-image-2.6-sunburst"。若未覆盖 imageSize 而沿用内置模型判断，不再支持的旧代模型会被拒绝。
- transparentBackgroundMethod：可选，\`"api"\`（默认）或 \`"local"\`。接口不支持原生透明背景时填写 \`"local"\`。

部署开关边界：LOCK_PRESET_CONFIG_PARAMS 锁定预置 profile 除 API Key 外的参数，禁止编辑预置 provider Manifest；provider 被当前锁定预置 profile 引用时不可删除，解除引用后可删除。PREVENT_PRESET_CONFIG_DELETION 禁止删除预置 profile 和 provider；SHOW_PRESET_CONFIG_ONLY 只允许使用当前部署的预置 profile，并禁止创建、复制、删除、拖动、切换 provider 和管理自定义 provider。API Key 始终可编辑。

profiles 中不要包含 apiKey（用户导入后自行填写）。

# 输出要求
- 最终回复只包含一个 \`\`\`json 代码块，代码块内是 JSON 对象。
- 自定义服务商输出需包含 customProviders 和 profiles 两个顶层字段；内置 New API 仅输出 profiles。
- 代码块外不要附加解释文字。
- 不要输出 API Key、Authorization header。
- 如果文档返回 task_id，就必须配置 taskIdPath 和 poll。
- 如果结果 URL 是数组，路径必须写到数组元素，例如 data.result.images.*.url.*。
- profiles 包含多个配置时，只为默认预置配置输出 isDefault: true，其他普通预置配置省略该字段；只有一个配置时不要输出 isDefault。

${CUSTOM_PROVIDER_EXAMPLES}`
