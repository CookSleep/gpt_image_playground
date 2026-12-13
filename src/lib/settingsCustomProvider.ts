import type { CustomProviderDefinition, Language } from '../types'
import { getLanguage } from './i18n'

export function serializeCustomProviderManifest({ id, template, ...manifest }: CustomProviderDefinition) {
  return JSON.stringify(manifest, null, 2)
}

function createDefaultCustomProviderJson(name: string) {
  return JSON.stringify({
    name,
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
}

export const DEFAULT_CUSTOM_PROVIDER_JSON = createDefaultCustomProviderJson('自定义服务商')

export const DEFAULT_CUSTOM_PROVIDER_JSON_EN = createDefaultCustomProviderJson('Custom Provider')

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

export const CUSTOM_PROVIDER_MANIFEST_SPEC_EN = `Top-level fields of each item: id, name, modelList, imageSize, capabilityRules, disabledParameterValues, submit, editSubmit, poll, modelOverrides.
id is the unique identifier of the provider, referenced by provider in profiles. Use an ID that does not conflict with any built-in provider; custom-{short-name} is recommended.
modelList is an optional model list mapping. Include it when the provider documentation specifies a GET endpoint for listing models, e.g. {"path":"models","listPath":"data","idPath":"id"}. path is relative to the API Base URL and follows the same rules as submit.path. listPath points to the model array in the response and idPath points to the model ID in each item; both support dot-separated paths. Omit listPath if the response itself is an array, and omit idPath if array elements are ID strings. Once configured, Settings shows "Fetch model list", and the CLI can fetch models with profile fetch-models.
For cursor-paginated endpoints, also specify nextCursorPath and cursorParam, e.g. {"path":"models","listPath":"data","idPath":"id","nextCursorPath":"meta.next","cursorParam":"after"}. The app reads meta.next from the response and passes it as the after query parameter on the next request until the cursor is missing, an empty string, or null.
submit is the text-to-image submission configuration (required).
editSubmit is the submission configuration used when reference images or a mask are provided. When omitted, submit is used instead; if a single endpoint handles both, map reference image and mask parameters directly in submit.
poll is the optional asynchronous task polling configuration; omit poll for synchronous endpoints.
disabledParameterValues lists disabled parameter values. Supported keys: output_format, quality, complexity, moderation. For example, {"output_format":["svg"],"quality":["max"]} disables SVG output and max quality.
capabilityRules defines conditional constraints. For example, [{"when":{"mode":"edit","resolution":"2K"},"params":{"n":{"max":1},"quality":{"allowed":["high"]}}}] limits 2K edits to at most 1 image and restricts quality to high.
- All conditions in when must match; omitting when makes the rule always apply. Each condition accepts a single value, an array of values (any match), or an inclusive numeric range with min and/or max. Field names use the app's generation parameter names: mode is generate or edit, input_image_count is the number of reference images, n is the number of generated images, and mask indicates whether a mask is used.
- params specifies the constrained fields, separate from the condition fields in the same rule. Set a field to false to disable it; allowed and excluded list permitted or disallowed values; min and max bound numeric ranges; when required is true, the app must supply a value for that parameter. API request fields are still sent according to the request template and omitValues. You may also add reason on a rule as a hint shown in the UI and CLI.
- Use params.input_image_count.max to set the maximum number of reference images (0 disables reference images). When unspecified, the model's default limit is used. Edit templates can send multiple reference images via an array or a multipart image field; when referencing images by index, only contiguous indices starting from 0 are supported.
- Use params.n.max to set the per-request image count limit (up to 10). For example, {"when":{"output_format":"gif"},"params":{"input_image_count":{"max":1},"n":{"max":1}}} limits GIF output to at most 1 reference image and 1 output image. Omit when to apply to all formats.
- When an image count cap applies, only a single request is sent, including in Codex CLI compatibility mode. Map $params.n if the endpoint supports generating multiple images per request; otherwise each request generates one image. Without a count cap, synchronous Codex CLI or SVG endpoints may split into multiple single-image requests. Retries respect the cap, and explicitly specifying a count above the limit in the CLI produces an error.
- Disabling n generates one image per request; disabling output_format uses the endpoint's fixed format. The request template omits the disabled variable, while other rules can still match against the effective count or format. When thinking level or complexity is required, a concrete level must be chosen; for both parameters, auto means omitting the field.
- For example, {"when":{"output_format":["jpeg","webp"],"input_image_count":{"min":2}},"params":{"output_compression":{"required":true,"min":20,"max":80}}} requires output_compression as an integer from 20 to 80 when at least 2 reference images are used with JPEG or WebP.
- Simultaneously matched rules and simple restrictions are intersected. For example, if another rule caps output_compression at 60, matching both allows 20 to 60. Rule order does not affect the resulting allowed values.
modelOverrides overrides endpoints, sizing, and parameter constraints per model. Each entry contains models (an array of model IDs supporting * wildcards) and submit.
- The first matching entry in order is used; if none match, the top-level configuration is used.
- A matching entry's submit and editSubmit replace the top-level submission configs. If editSubmit is omitted in that entry, reference-image edits also use that entry's submit.
- poll, imageSize, capabilityRules, and disabledParameterValues can each be overridden independently and inherit from the top level when omitted. Set capabilityRules to [] to clear inherited conditional rules.

imageSize controls how users choose image dimensions in the generation parameters bar. It can be set at the provider top level or per model in modelOverrides. When omitted, the model's built-in sizing mode is preserved. Fill in ratio and resolution options according to the API documentation.
- {"mode":"pixels"}: lets users pick or enter explicit pixel dimensions, e.g. 1536x1024.
- {"mode":"aspect-ratio","ratios":["auto","1:1","16:9"],"resolutions":["1K","2K","4K"]}: selects size by aspect ratio and resolution tier. ratios must contain at least one item and may include API-specific special values such as match_input_image. The first item of each array is the default. If the endpoint only accepts aspect ratios, set resolutions to an empty array.
- When the user selects 16:9 and 2K, $params.aspect_ratio is "16:9" and $params.resolution is "2K". Map them to the API's field names in body; for example, {"aspect_ratio":"$params.aspect_ratio","resolution":"$resolution.lower"} sends {"aspect_ratio":"16:9","resolution":"2k"}.
- Resolution tier names are stored in uppercase; when switching profiles, if the previous value is not in the new options, the first option is used. Pixel dimensions should be mapped via $params.size or $size.pixels. Codex CLI compatibility mode passes pixel dimensions through $prompt.

submit/editSubmit fields:
- path: endpoint path without a leading slash or /v1/ prefix; supports the {model} placeholder, e.g. images/generations or generateTask/{model}. Configure task polling paths such as tasks/{task_id} in poll.path.
- method: GET or POST (defaults to POST).
- contentType: json or multipart (defaults to json for submit and multipart for editSubmit).
- query: optional query parameter object for submission, e.g. {"async":"true"}.
- body: request body template object.
- disabledParameterValues: additional disabled parameter values for this endpoint. For example, to disable SVG only during edits, set "disabledParameterValues":{"output_format":["svg"]} on editSubmit.
- omitValues: maps template variable names to lists of values to omit; when a variable matches an entry in its list, the field or array element referencing it is omitted. For example, with body {"quality":"$params.quality"} and omitValues {"$params.quality":["auto"]}, selecting auto omits the quality field so the API default applies, while selecting high sends {"quality":"high"}. Capability rules still evaluate against the selected quality.
- omitValues applies only to body and query within the same submit or editSubmit, for both JSON and multipart requests. Matching checks both value and type (for instance, number 0 differs from string "0"); literal values written directly in the template are unaffected. Without omitValues, values are sent as templated.
- files: array of multipart file field definitions; used only when contentType=multipart.
- taskIdPath: JSON path to the task ID in the submission response; omit for synchronous endpoints.
- result: image extraction rules for synchronous responses.

poll fields:
- path: endpoint path without a leading slash or /v1/ prefix; supports {task_id}, {taskId}, and {model} placeholders, e.g. images/tasks/{task_id}, tasks/{task_id}, or statusTask/{model}.
- method: GET or POST (defaults to GET).
- query: optional query parameter object for polling; values support {task_id}, {taskId}, and {model} placeholders.
- intervalSeconds: polling interval in seconds.
- statusPath: JSON path to the status field in the poll response.
- successValues: array of status values indicating success.
- failureValues: array of status values indicating failure.
- errorPath: optional JSON path to the failure reason.
- result: image extraction rules once the task succeeds.

result fields:
- imageUrlPaths: array of JSON paths to image URLs, supporting * array wildcards, e.g. data.*.url, data.result.images.*.url.*.
- b64JsonPaths: array of JSON paths to base64-encoded images, supporting * array wildcards, e.g. data.*.b64_json.
- JSON-encoded strings encountered along a path are parsed automatically, e.g. data.resultJson.resultUrls.*.

Template variables available in body and submission query:
- $profile.model: the model ID configured by the user in Settings.
- $prompt: the current prompt text.
- $mode: text-to-image when no reference images are attached, or image-to-image when reference images are present.
- $params.aspect_ratio: the selected aspect ratio, e.g. "16:9" or "auto", for models supporting aspect-ratio selection or custom imageSize configurations.
- $params.resolution: the selected resolution tier, e.g. "2K".
- $params.size: the model's native size parameter. In pixel mode this is "1536x1024" or "auto"; in aspect-ratio modes such as Gemini or Grok it may be "16:9"; for Seedream 5.5 it is a tier like "2K" or explicit dimensions like "2048x1152". Use $size.pixels when the endpoint only accepts explicit width x height.
- $params.watermark: boolean watermark toggle for Seedream 5.5 (defaults to false).
- $params.google_search, $params.image_search: boolean toggles for Gemini Google Search and Image Search (disabled by default). When a rule allows only one value, that value applies only to the current request.
- $params.thinking_level: Gemini thinking level; omitted by default and selectable in the parameters bar once mapped.
- $resolution.upper, $resolution.lower: uppercase and lowercase forms of the selected resolution tier. For 2K, these produce "2K" and "2k" respectively; choose whichever the API expects.
- $size.pixels: resolved pixel dimensions in "WIDTHxHEIGHT" format. A template {"size":"$size.pixels"} sends {"size":"2048x1152"} when the size is 2048x1152, and omits the size field when only a tier or aspect ratio is selected without concrete pixel dimensions. Dimensions computed from fixed Seedream aspect ratios are also sent through this variable, while other mapped parameters are sent as usual.
- $params.quality: the app-normalized quality value, e.g. "auto" or "high". The app provides auto, low, or medium for Grok Imagine Image 2.0, and omits this value for Gemini, Seedream 5.5, and other Grok image models.
- $params.output_format, $params.output_compression, $params.moderation: user-selected output format, compression quality, and moderation level.
- $params.n: user-selected number of images to generate.
- $params.complexity, $params.frame_count, $params.frame_duration_ms, $params.svg: GPT Image 2.6 parameters, available only for GPT Image 2.6 and newer model IDs. complexity is omitted when set to auto; frame parameters are passed only for GIF output; svg is passed only for SVG output as {"model":"<SVG authoring model ID>"}, plus "reasoning":{"effort":"<effort>"} when SVG reasoning effort is configured.
- $params.background: GPT Image, Seedream 5.5, and Nano Banana 3 support auto, transparent, or opaque. Local transparent-background processing prefers opaque and falls back to auto if the endpoint does not accept opaque.
- $inputImages.dataUrls: array of reference image data URLs; omitted automatically when there are no reference images.
- $inputImages.base64: array of reference image base64 strings without the \`data:image/png;base64,\` prefix; omitted automatically when there are no reference images.
- $inputImages.urls: array of reference image URLs containing only images added via "+ → Add links" in the input box; omitted automatically when none exist. If a configuration relies solely on this variable for reference images, submitting with non-URL reference images produces an error.
- $mask.dataUrl: mask image data URL; omitted when no mask is provided. An edit endpoint must map this variable or define a multipart file field with source set to mask to support masks.

multipart files examples:
- {"field":"image[]","source":"inputImages","array":true}
- {"field":"mask","source":"mask"}`

export const CUSTOM_PROVIDER_EXAMPLES_EN = `## Sync Endpoint Example
{"customProviders":[{"id":"custom-example-sync","name":"Example Sync Provider","submit":{"path":"images/generations","method":"POST","contentType":"json","body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","quality":"$params.quality","output_format":"$params.output_format","moderation":"$params.moderation","output_compression":"$params.output_compression","n":"$params.n","background":"$params.background"},"result":{"imageUrlPaths":["data.*.url"],"b64JsonPaths":["data.*.b64_json"]}},"editSubmit":{"path":"images/edits","method":"POST","contentType":"multipart","body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","quality":"$params.quality","output_format":"$params.output_format","moderation":"$params.moderation","output_compression":"$params.output_compression","n":"$params.n","background":"$params.background"},"files":[{"field":"image[]","source":"inputImages","array":true},{"field":"mask","source":"mask"}],"result":{"imageUrlPaths":["data.*.url"],"b64JsonPaths":["data.*.b64_json"]}}}],"profiles":[{"id":"custom-example-sync-profile","name":"Example Sync Provider","provider":"custom-example-sync","baseUrl":"https://api.example.com/v1","apiMode":"images","model":"gpt-image-2.6-sunburst"}]}

## Async Endpoint Example
{"customProviders":[{"id":"custom-example-async","name":"Example Async Provider","submit":{"path":"images/generations","method":"POST","contentType":"json","query":{"async":"true"},"body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","n":"$params.n","background":"$params.background"},"taskIdPath":"data"},"editSubmit":{"path":"images/edits","method":"POST","contentType":"multipart","query":{"async":"true"},"body":{"model":"$profile.model","prompt":"$prompt","size":"$params.size","n":"$params.n","background":"$params.background"},"files":[{"field":"image[]","source":"inputImages","array":true}],"taskIdPath":"data"},"poll":{"path":"images/tasks/{task_id}","method":"GET","intervalSeconds":5,"statusPath":"data.status","successValues":["SUCCESS"],"failureValues":["FAILURE"],"errorPath":"data.fail_reason","result":{"imageUrlPaths":["data.data.data.*.url"],"b64JsonPaths":["data.data.data.*.b64_json"]}}}],"profiles":[{"id":"custom-example-async-profile","name":"Example Async Provider","provider":"custom-example-async","baseUrl":"","apiMode":"images","model":"gpt-image-2.6-sunburst"}]}

## Unified Task Endpoint Example
{"customProviders":[{"id":"custom-example-task","name":"Example Task Provider","submit":{"path":"images/generations","method":"POST","contentType":"json","body":{"model":"$profile.model","prompt":"$prompt","n":"$params.n","size":"$params.size","resolution":"2k","quality":"$params.quality","image_urls":"$inputImages.dataUrls"},"taskIdPath":"data.0.task_id"},"poll":{"path":"tasks/{task_id}","method":"GET","query":{"language":"en"},"intervalSeconds":5,"statusPath":"data.status","successValues":["completed"],"failureValues":["failed","cancelled"],"errorPath":"data.error.message","result":{"imageUrlPaths":["data.result.images.*.url.*"],"b64JsonPaths":[]}}}],"profiles":[{"id":"custom-example-task-profile","name":"Example Task Provider","provider":"custom-example-task","baseUrl":"","apiMode":"images","model":"gpt-image-2.6-sunburst"}]}`

export const CUSTOM_PROVIDER_LLM_PROMPT_EN = `# Role
You are an API documentation parser assistant. Your job is to generate an importable custom provider configuration JSON for this app based on the image generation API documentation provided by the user. If the documentation is for a New API channel and only needs GPT Image, Gemini, Grok, or Seedream 5.5, output a JSON containing only profiles ("provider": "new-api") without customProviders.

# Workflow
1. First ask the user for the API documentation URL or the full documentation text.
2. If your environment can fetch URLs, read the link directly; otherwise ask the user to paste the documentation content.
3. Extract the submission endpoint, image-to-image edit endpoint, async task polling endpoint, status values, result image paths, and allowed parameter values from the documentation.
4. If the documentation specifies a default model ID or API Base URL, fill them into profiles. If the endpoints are not under a /v1 path, baseUrl must end with / (for example https://api.example.com/ with path=api/image-tasks) so requests resolve directly against that URL without appending /v1. If no model ID is specified, set model to "gpt-image-2.6-sunburst". If no API Base URL is specified, leave baseUrl as an empty string "" for the user to fill in after importing.
5. Output the final JSON; the user will enter the API key after importing.

# Output Structure
A custom provider output JSON has two top-level fields:
- customProviders: an array of custom provider manifests, each describing the API mapping rules for a provider.
- profiles: an array of API profiles, each describing a ready-to-use connection configuration referencing a provider in customProviders.

## customProviders Items (Manifest)
${CUSTOM_PROVIDER_MANIFEST_SPEC_EN}

## profiles Items
Fields for each item in a custom provider configuration:
- id: unique identifier of the profile. Generate it automatically in the JSON; {provider-id}-profile or another unique English ID is recommended.
- isDefault: only when profiles contains multiple entries, set true on the default preset profile and omit it on all other entries; at most one entry may be true. Do not include this field when there is only one profile. New users automatically start with the default profile selected.
- showInModelList: optional, defaults to false. When true, displays this profile and its model in the model list of the home input box.
- name: display name of the profile for easy identification.
- provider: matches the id of an item in customProviders.
- baseUrl: API base URL. Fill in the full URL if specified in the documentation; if endpoints are not under /v1, it must end with / (for example https://api.example.com/ with path=api/image-tasks); otherwise leave it as an empty string "".
- apiProxy: optional. May be set to true only for synchronous custom providers to hide the real upstream URL behind a deployment API proxy. Do not enable this on asynchronous configurations that define taskIdPath or poll; the app does not support proxying async custom providers.
- apiMode: always "images".
- model: model ID. Use the default model from the API documentation if specified; otherwise use "gpt-image-2.6-sunburst". When imageSize is not overridden and built-in model detection is used, discontinued legacy models are rejected.
- transparentBackgroundMethod: optional, \`"api"\` (default) or \`"local"\`. Set \`"local"\` if the endpoint does not support native transparent backgrounds.

Deployment flag boundaries: LOCK_PRESET_CONFIG_PARAMS locks all preset profile fields except the API key and prevents editing preset provider manifests; a provider referenced by a locked preset profile cannot be deleted until unreferenced. PREVENT_PRESET_CONFIG_DELETION prevents deleting preset profiles and providers. SHOW_PRESET_CONFIG_ONLY restricts usage to the deployed preset profiles and disables creating, duplicating, deleting, reordering, switching providers, and managing custom providers. The API key always remains editable.

Do not include apiKey in profiles (the user fills it in after importing).

# Output Requirements
- Your final reply must contain only a single \`\`\`json code block holding the JSON object.
- Custom provider output must include both top-level fields customProviders and profiles; built-in New API output includes only profiles.
- Do not include any explanatory text outside the code block.
- Do not output an API key or Authorization header.
- If the documentation returns a task_id, you must configure both taskIdPath and poll.
- If result URLs are stored in an array, write the path all the way to the array elements, e.g. data.result.images.*.url.*.
- When profiles contains multiple entries, output isDefault: true only for the default preset profile and omit it from other preset profiles; omit isDefault entirely when there is only one profile.

${CUSTOM_PROVIDER_EXAMPLES_EN}`

export function getCustomProviderLlmPrompt(language: Language = getLanguage()) {
  return language === 'en' ? CUSTOM_PROVIDER_LLM_PROMPT_EN : CUSTOM_PROVIDER_LLM_PROMPT
}

export function getDefaultCustomProviderJson(language: Language = getLanguage()) {
  return language === 'en' ? DEFAULT_CUSTOM_PROVIDER_JSON_EN : DEFAULT_CUSTOM_PROVIDER_JSON
}
