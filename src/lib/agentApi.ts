import type { ApiProfile, AppSettings, ImageSearchGrounding, ResponsesApiResponse, ResponsesOutputItem, TaskParams } from '../types'
import { isRecord } from './isRecord'
import { t } from '../i18n'
import { DEFAULT_SETTINGS, normalizeAgentMaxToolRounds } from '../store/settingsSchema'
import { buildProfileApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from './devProxy'
import { pickActualParams } from '../domain/image'
import {
  type CallApiResult,
  createResponsesImageTool,
  createTimedImageRequest,
  prepareImageApiRequest,
  appendStreamingFormatHint,
  collectGeneratedImages,
  getApiErrorMessage,
  getResponsesImageResult,
  isHttpUrl,
  maybeAppendStreamingHint,
  MIME_MAP,
  normalizeBase64Image,
  PROMPT_REWRITE_GUARD_PREFIX,
  rethrowTimeoutOrAbortError,
} from '../providers/imagePipeline'
import { executeResponsesImageSingle } from '../providers/openai'
import {
  createResponsesInput,
  getNumberValue,
  getResponsesStreamPayload,
  getStreamEventErrorMessage,
  getStringValue,
  normalizeResponsesPayload,
} from '../providers/responsesShared'
import { apiFetch } from './platform'
import { isEventStreamResponse, readJsonServerSentEvents, throwIfAborted } from './serverSentEvents'
import { applyUrlCitations } from './responsesOutputState'

export type AgentApiResultImage = ({ dataUrl: string; sourceUrl?: string } | { url: string; downloadError?: string }) & {
  searchGrounding?: ImageSearchGrounding[]
  toolCallId?: string
  action?: string
  actualParams?: Partial<TaskParams>
  revisedPrompt?: string
}

export function getHybridAgentImage(result: CallApiResult): AgentApiResultImage | null {
  const source = result.images[0] ? { dataUrl: result.images[0], sourceUrl: result.downloadedImageUrls?.[0] ?? undefined } : result.remoteOutputs?.[0]
  if (!source) return null
  return {
    ...source,
    actualParams: 'url' in source ? source.actualParams : result.actualParamsList?.[0] ?? result.actualParams,
    revisedPrompt: 'url' in source ? source.revisedPrompt : result.revisedPrompts?.[0],
    searchGrounding: result.searchGrounding,
  }
}

export interface AgentApiImageToolFailure {
  toolCallId: string
  error: string
}

export interface AgentApiResult {
  responseId?: string
  text: string
  images: AgentApiResultImage[]
  outputItems: ResponsesApiResponse['output']
  rawResponsePayload?: string
}

const AGENT_IMAGE_INSTRUCTIONS = [
  'You are an image-generation assistant in a multi-turn gallery app.',
  '',
  '## Progressive Batch Generation',
  'For multi-image requests, use a progressive batching strategy to ensure consistency:',
  '  1. **Base Reference First:** If the images need to share a consistent style, character, or layout (e.g. PPT slides, storyboards), generate ONE primary image first to establish the visual baseline, then call continue_generation to get another round.',
  '  2. **Batch Remaining Tasks:** Once the base reference is available, list all remaining images to be generated. The app will generate them concurrently for you. In your descriptions, explicitly instruct to reference the base image to maintain consistency.',
  '  3. **Independent Images:** If the requested images are completely independent (e.g. "3 different cats"), generate them together in ONE response. Do NOT generate them one by one across multiple responses.',
  'As the turn continues, output a brief progress note before each tool call.',
  'For single-image requests, generate directly without any listing.',
  '',
  '## Generating images',
  '- One image_generation call per distinct image. Never collage.',
  '- Dependent images (a later image needs to reference an earlier one) → generate the prerequisite first, then call continue_generation. The next round will have the result available as `<ref id="..." />`.',
  '- Only generate when explicitly requested; otherwise reply with text.',
  '- Preserve the user\'s original intent faithfully. Never substitute requested subjects for copyright/trademark reasons.',
  '',
  '## Reference tags and generated images in context',
  'NEVER output `<ref>`, `<available_refs>`, `<removed_ref>`, or any XML reference tags in visible assistant text — the system injects them automatically and your raw output will be shown directly to the user.',
  '- Previously generated images are injected as user messages containing the actual image (input_image) followed by a `<ref id="round-N-image-M" prompt="..." />` tag identifying it.',
  '- Deleted images appear as `<removed_ref id="..." />` without an accompanying image — do not reference them.',
  '- In user messages: `<ref id="..." />` may also point to user-attached/cited images.',
  '- In generate_image_batch tool arguments, include matching `<ref id="..." />` tags inside each image prompt when the prompt refers to a reference image. Do not use separate bare reference ids.',
  'Resolve user mentions ("the first image") to the matching id. Only use existing ids in image_generation prompts and generate_image_batch prompts.',
].join('\n')

const AGENT_MATH_FORMATTING_INSTRUCTIONS = [
  '## Math formatting',
  '- When a response contains mathematical formulas, output them using Markdown math delimiters supported by this app.',
  '- Use `$...$` for inline formulas.',
  '- Use block math with opening and closing `$$` on their own lines for display formulas.',
  '- Do not use LaTeX delimiters like `\\(...\\)` or `\\[...\\]` in visible assistant text.',
].join('\n')

export function createAgentInstructions(settings: AppSettings, codexCliSize?: string) {
  const maxToolRounds = normalizeAgentMaxToolRounds(settings.agentMaxToolRounds)
  const imageToolInstruction = settings.agentApiConfigMode === 'hybrid'
    ? 'Use generate_image for single-image requests and generate_image_batch for concurrent multi-image requests. The built-in image_generation tool is not available in this session.'
    : 'Use image_generation for single-image requests and generate_image_batch for concurrent multi-image requests.'
  const imageInstructions = settings.agentApiConfigMode === 'hybrid'
    ? AGENT_IMAGE_INSTRUCTIONS.replace(/image_generation/g, 'generate_image')
    : AGENT_IMAGE_INSTRUCTIONS
  const instructions = [
    imageInstructions,
    '',
    '## Tool policy',
    `- Current maximum tool-use rounds for this Agent turn: ${maxToolRounds}.`,
    `- ${imageToolInstruction}`,
    '- Call continue_generation ONLY when you have generated a prerequisite image and need another round to generate dependent images. Do NOT call it when the task is complete.',
    '- When web search or webpage reading tools are available, use them only when current external information or page content would improve the answer or the user asks for research/news/facts.',
    '- When the requested task is complete, stop calling tools and provide the final response.',
  ]

  if (codexCliSize && codexCliSize !== 'auto') {
    instructions.push('', `- Start every image prompt with exactly "Generate at ${codexCliSize} resolution." followed by a space.`)
  }

  if (settings.agentMathFormattingPrompt) instructions.push('', AGENT_MATH_FORMATTING_INSTRUCTIONS)

  return instructions.join('\n')
}

export const AGENT_TITLE_INSTRUCTIONS = [
  'Generate a concise conversation title from the first user message.',
  'Output exactly one XML element in this form: <title>short title</title>',
  'Do not output markdown, code fences, explanations, attributes, or additional XML elements.',
  'Use the main language of the user message. Chinese titles should be no more than 12 characters. English titles should be no more than 5 words.',
  'Escape XML special characters when necessary.',
].join('\n')

export const AGENT_TITLE_USER_PROMPT_PREFIX = 'The following is the first message the user sent in a conversation. Generate a title for this conversation.\n\n'

const AGENT_TITLE_MAX_LENGTH = 28

export interface AgentFunctionToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
}

function createHeaders(profile: ApiProfile): Record<string, string> {
  return {
    Authorization: `Bearer ${profile.apiKey}`,
    'Content-Type': 'application/json',
  }
}

function createGenerateImageToolDefinition(): AgentFunctionToolDefinition {
  return {
    name: 'generate_image',
    description: [
      'Generate one image through the app image API. Use this for single-image requests or prerequisite/base images that later images must reference.',
      'The prompt must be self-contained and include full visual style descriptions.',
      'If it refers to an existing image, include the corresponding XML tag, e.g. <ref id="round-1-image-1" />, inside the prompt so the app can attach the reference image automatically.',
    ].join(' '),
    parameters: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'Short stable identifier for this image, e.g. "cover", "base_character", "scene_1".',
        },
        prompt: {
          type: 'string',
          description: 'Complete image generation prompt with all visual details. Include matching XML ref tags when referring to existing images.',
        },
      },
      required: ['id', 'prompt'],
      additionalProperties: false,
    },
  }
}

function createSharedAgentFunctionToolDefinitions(hybrid: boolean): AgentFunctionToolDefinition[] {
  const singleImageToolInstruction = hybrid
    ? 'For single images or prerequisite/base images, use the generate_image tool instead.'
    : 'For single images or prerequisite/base images, use the built-in image_generation tool instead.'

  return [
    {
      name: 'generate_image_batch',
      description: [
        'Generate multiple images concurrently. Use this ONLY when:',
        '1. There are 2+ remaining images whose prerequisites (base references) are ALL already generated.',
        '2. These images are independent of each other (none references another image in this same batch).',
        singleImageToolInstruction,
        'Each image prompt must be self-contained and include full visual style descriptions.',
        'If an image needs to match a previously generated image, include the corresponding XML tag (e.g. <ref id="round-1-image-1" />) inside that image prompt so the app can attach the reference image automatically.',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          images: {
            type: 'array',
            description: 'Array of images to generate concurrently.',
            items: {
              type: 'object',
              properties: {
                id: {
                  type: 'string',
                  description: 'Short stable identifier for this image, e.g. "slide_2_problem", "scene_3".',
                },
                prompt: {
                  type: 'string',
                  description: 'Complete image generation prompt with all visual details. If it refers to a previous image, include the matching XML tag, e.g. <ref id="round-1-image-1" />.',
                },
              },
              required: ['id', 'prompt'],
              additionalProperties: false,
            },
          },
        },
        required: ['images'],
        additionalProperties: false,
      },
    },
    {
      name: 'continue_generation',
      description: [
        'Request another round to continue generating images.',
        'Call this ONLY when you have just generated a prerequisite/base image and still need to generate dependent images that reference it.',
        'Do NOT call this when the task is already complete.',
      ].join(' '),
      parameters: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            description: 'Brief explanation of why another round is needed and what will be generated next.',
          },
        },
        required: ['reason'],
        additionalProperties: false,
      },
    },
  ]
}

export function createHybridAgentFunctionTools(): AgentFunctionToolDefinition[] {
  return [
    createGenerateImageToolDefinition(),
    ...createSharedAgentFunctionToolDefinitions(true),
  ]
}

function toResponsesFunctionTool(definition: AgentFunctionToolDefinition): Record<string, unknown> {
  return {
    type: 'function',
    ...definition,
    strict: true,
  }
}

function createAgentTools(settings: AppSettings, imageTool: Record<string, unknown>): Array<Record<string, unknown>> {
  const tools = [
    imageTool,
    ...createSharedAgentFunctionToolDefinitions(settings.agentApiConfigMode === 'hybrid').map(toResponsesFunctionTool),
  ]

  if (settings.agentWebSearch) {
    tools.push({ type: 'web_search' })
  }
  return tools
}

function getErrorMessageFromValue(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim()
  if (!isRecord(value)) return null

  return getStringValue(value, 'message')
    ?? getStringValue(value, 'code')
    ?? null
}

function getImageToolFailureFromOutputItem(event: Record<string, unknown>, item?: ResponsesOutputItem): AgentApiImageToolFailure | null {
  if (item?.type !== 'image_generation_call' || item.status !== 'failed') return null

  const toolCallId = (typeof item?.id === 'string' && item.id)
    || getStringValue(event, 'item_id')
  if (!toolCallId) return null

  const itemRecord = item as Record<string, unknown> | undefined
  const error = getErrorMessageFromValue(itemRecord?.error)
    ?? getErrorMessageFromValue(event.error)
    ?? getStringValue(event, 'message')
    ?? t('runtimeErrors.builtInImageToolFailed')

  return {
    toolCallId,
    error,
  }
}

function extractText(payload: ResponsesApiResponse) {
  const chunks: string[] = []

  for (const item of payload.output ?? []) {
    if (item.type !== 'message') continue
    for (const part of item.content ?? []) {
      if ((part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') {
        chunks.push(applyUrlCitations(part.text, part.annotations))
      } else if (part.type === 'refusal' && typeof part.refusal === 'string') {
        chunks.push(part.refusal)
      }
    }
  }

  return chunks.join('\n').trim()
}

function decodeXmlText(text: string) {
  return text.replace(/&(?:#(\d+)|#x([\da-fA-F]+)|amp|lt|gt|quot|apos);/g, (entity, decimal: string | undefined, hex: string | undefined) => {
    if (decimal) return String.fromCodePoint(Number(decimal))
    if (hex) return String.fromCodePoint(Number.parseInt(hex, 16))
    switch (entity) {
      case '&amp;': return '&'
      case '&lt;': return '<'
      case '&gt;': return '>'
      case '&quot;': return '"'
      case '&apos;': return "'"
      default: return entity
    }
  })
}

export function parseAgentConversationTitleXml(text: string) {
  const match = text.match(/<title>([\s\S]*?)<\/title>/i)
  const title = match ? decodeXmlText(match[1]).trim() : ''
  const chars = Array.from(title)
  if (chars.length <= AGENT_TITLE_MAX_LENGTH) return title
  return `${chars.slice(0, AGENT_TITLE_MAX_LENGTH - 3).join('')}...`
}

function createAgentImageReader(mime: string, signal: AbortSignal | undefined, timeout: number) {
  // 流式接口会在工具完成事件和最终响应中重复同一结果。
  const downloads = new Map<string, ReturnType<typeof collectGeneratedImages>>()
  return async (items: ResponsesOutputItem[] = []) => {
    const images: AgentApiResultImage[] = []
    for (const item of items) {
      if (item.type !== 'image_generation_call') continue
      const value = getResponsesImageResult(item.result)
      if (!value) continue
      const metadata = {
        toolCallId: item.id,
        action: typeof item.action === 'string' ? item.action : undefined,
        actualParams: pickActualParams(item),
        revisedPrompt: typeof item.revised_prompt === 'string' ? item.revised_prompt : undefined,
      }
      if (!isHttpUrl(value)) {
        images.push({ ...metadata, dataUrl: normalizeBase64Image(value, mime) })
        continue
      }
      const download = downloads.get(value) ?? collectGeneratedImages([{ value }], mime, signal, timeout)
      downloads.set(value, download)
      const { result } = await download
      throwIfAborted(signal)
      images.push(result.images.length
        ? { ...metadata, dataUrl: result.images[0], sourceUrl: value }
        : { ...metadata, url: value, downloadError: result.remoteOutputs?.[0]?.downloadError })
    }
    return images
  }
}

async function parseAgentStreamResponse(
  response: Response,
  mime: string,
  readImages: ReturnType<typeof createAgentImageReader>,
  signal?: AbortSignal,
  callerSignal?: AbortSignal,
  onTextDelta?: (delta: string) => void,
  onOutputItems?: (outputItems: ResponsesOutputItem[]) => void,
  onImageToolStarted?: (event: { toolCallId: string; outputIndex?: number }) => void | Promise<void>,
  onImagePartialImage?: (event: { toolCallId: string; image: string; partialImageIndex?: number; outputIndex?: number }) => void | Promise<void>,
  onImageToolCompleted?: (image: AgentApiResultImage) => void | Promise<void>,
  onImageToolFailed?: (event: AgentApiImageToolFailure) => void | Promise<void>,
  onStreamEnd?: () => void,
): Promise<AgentApiResult> {
  let completedPayload: ResponsesApiResponse | null = null
  const outputItems: ResponsesOutputItem[] = []
  let streamedText = ''
  let receivedFinal = false
  let receivedImage = false
  let imageCallbacks = Promise.resolve()
  let imageCallbackError: unknown
  const completedIds = new Set<string>()

  const publishOutputItems = (items: ResponsesOutputItem[], outputIndices?: Array<number | undefined>) => {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]
      const outputIndex = outputIndices?.[i]
      let index = item.id ? outputItems.findIndex((existing) => existing.id === item.id) : -1
      // 完成快照可能省略 id，同类型的多个结果按输出位置区分。
      if (index < 0 && !item.id && outputIndex !== undefined) {
        const candidate = outputItems[outputIndex]
        if (candidate?.type === item.type) index = outputIndex
      }
      if (index < 0 && !item.id && outputIndex === undefined && item.type && item.type !== 'image_generation_call') {
        const sameTypeIndices = outputItems
          .map((existing, idx) => existing.type === item.type ? idx : -1)
          .filter((idx) => idx >= 0)
        if (sameTypeIndices.length === 1) index = sameTypeIndices[0]
      }
      if (index >= 0 && item.type === 'image_generation_call') {
        const previous = outputItems[index]
        outputItems[index] = { ...previous, ...item, id: item.id ?? previous.id, result: item.result ?? previous.result }
      } else if (index >= 0) outputItems[index] = item
      else outputItems.push(item)
    }
    onOutputItems?.([...outputItems])
  }

  const publishWebSearchStatus = (event: Record<string, unknown>, status: string, actionType?: string) => {
    const id = getStringValue(event, 'item_id')
    if (!id) return

    const index = outputItems.findIndex((item) => item.id === id)
    const current = index >= 0 ? outputItems[index] : { id, type: 'web_search_call' }
    const next: ResponsesOutputItem = {
      ...current,
      id,
      type: 'web_search_call',
      status,
      ...(actionType ? { action: { type: actionType } } : {}),
    }
    if (index >= 0) outputItems[index] = next
    else outputItems.push(next)
    onOutputItems?.([...outputItems])
  }

  await readJsonServerSentEvents(response, async (event) => {
    const type = getStringValue(event, 'type')

    if (type === 'response.image_generation_call.partial_image') {
      const toolCallId = getStringValue(event, 'item_id')
      const b64 = getStringValue(event, 'partial_image_b64')
      if (toolCallId && b64) {
        await onImagePartialImage?.({
          toolCallId,
          image: normalizeBase64Image(b64, mime),
          partialImageIndex: getNumberValue(event, 'partial_image_index'),
          outputIndex: getNumberValue(event, 'output_index'),
        })
      }
      return
    }

    if (type === 'response.web_search_call.searching') {
      publishWebSearchStatus(event, 'in_progress', 'search')
      return
    }
    if (type === 'response.web_search_call.completed') {
      publishWebSearchStatus(event, 'completed')
      return
    }
    if (type === 'response.web_search_call.failed') {
      publishWebSearchStatus(event, 'failed')
      return
    }
    if (type === 'response.web_search_call.in_progress') {
      publishWebSearchStatus(event, 'in_progress')
      return
    }

    if (type === 'response.output_text.delta') {
      const delta = typeof event.delta === 'string' ? event.delta : ''
      if (delta) {
        streamedText += delta
        onTextDelta?.(delta)
      }
      return
    }

    const payload = getResponsesStreamPayload(event)
    if (!payload) return

    if (Array.isArray(payload.output)) {
      const indices = isRecord(event.response) ? payload.output.map((_, idx) => idx) : [getNumberValue(event, 'output_index')]
      publishOutputItems(payload.output, indices)
    }

    if (type === 'response.output_item.added') {
      const item = payload.output?.[0]
      if (item?.type === 'image_generation_call' && typeof item.id === 'string' && item.id) {
        await onImageToolStarted?.({
          toolCallId: item.id,
          outputIndex: getNumberValue(event, 'output_index'),
        })
      }
      return
    }

    if (type === 'response.output_item.done') {
      const item = payload.output?.[0]
      const imageFailure = getImageToolFailureFromOutputItem(event, item)
      if (imageFailure) {
        await onImageToolFailed?.(imageFailure)
        return
      }

      if (item?.type === 'image_generation_call' && getResponsesImageResult(item.result)) {
        receivedImage = true
        if (item.id && onImageToolCompleted && !completedIds.has(item.id)) {
          completedIds.add(item.id)
          // 图片下载可与读取后续工具事件和文本并行。
          imageCallbacks = imageCallbacks.then(async () => {
            const [image] = await readImages([item])
            throwIfAborted(callerSignal)
            await onImageToolCompleted(image)
          }).catch((err) => { imageCallbackError ??= err })
        }
      }
      return
    }

    if (type === 'response.completed' || isRecord(event.response)) {
      completedPayload = payload
      if (type === 'response.completed') receivedFinal = true
    }
  }, {
    signals: [signal, callerSignal],
    formatErrorMessage: appendStreamingFormatHint,
    getEventErrorMessage: (event) => getStreamEventErrorMessage(event, t('runtimeErrors.agentStreamingRequestFailed')),
    isComplete: () => receivedFinal,
  }).catch((err) => {
    throwIfAborted(callerSignal)
    if (!(receivedFinal || receivedImage) || !(signal?.aborted || err instanceof TypeError)) throw err
  }).finally(() => {
    onStreamEnd?.()
    return imageCallbacks
  })

  throwIfAborted(callerSignal)
  if (imageCallbackError) throw imageCallbackError
  const payload: ResponsesApiResponse | null = completedPayload ?? (outputItems.length ? { output: outputItems } : null)
  if (!payload) throw new Error(t('runtimeErrors.agentStreamingApiReturnedNoFinalResponse'))

  const text = extractText(payload) || streamedText.trim()
  return {
    responseId: payload.id,
    text,
    images: await readImages(outputItems),
    outputItems,
    rawResponsePayload: JSON.stringify(payload, null, 2),
  }
}

function stripThoughtSignature(record: Record<string, unknown>) {
  if (!('thoughtSignature' in record) && !('thought_signature' in record)) return record
  const { thoughtSignature: _ts, thought_signature: _tsSnake, ...rest } = record
  return rest
}

/** 跨供应商切回 OpenAI Responses API 时剔除 Gemini 专属工具项与思维签名字段 */
export function sanitizeInputForResponsesApi(input: unknown): unknown {
  if (!Array.isArray(input)) return input

  const sanitized: unknown[] = []
  for (const item of input) {
    if (!isRecord(item)) {
      sanitized.push(item)
      continue
    }
    if (item.type === 'gemini_tool_call' || item.type === 'gemini_tool_response') continue

    const cleanedItem = stripThoughtSignature(item)
    if (cleanedItem.type === 'function_call' && typeof cleanedItem.id === 'string' && !cleanedItem.id.startsWith('fc')) {
      const { id: _id, ...withoutId } = cleanedItem
      sanitized.push(withoutId)
      continue
    }
    if (Array.isArray(cleanedItem.content)) {
      const nextContent: unknown[] = []
      for (const part of cleanedItem.content) {
        if (!isRecord(part)) {
          nextContent.push(part)
          continue
        }
        const hadSignature = 'thoughtSignature' in part || 'thought_signature' in part
        const cleanedPart = stripThoughtSignature(part)
        if (hadSignature && (cleanedPart.type === 'output_text' || cleanedPart.type === 'text') && cleanedPart.text === '') {
          continue
        }
        nextContent.push(cleanedPart)
      }
      if (nextContent.length === 0 && (cleanedItem.role === 'assistant' || cleanedItem.type === 'message')) {
        continue
      }
      sanitized.push({ ...cleanedItem, content: nextContent })
      continue
    }

    sanitized.push(cleanedItem)
  }

  return sanitized
}

export async function callAgentResponsesApi(opts: {
  settings: AppSettings
  profile: ApiProfile
  referenceCount?: number
  prepared?: ReturnType<typeof prepareImageApiRequest>
  params: TaskParams
  input: unknown
  maskDataUrl?: string
  signal?: AbortSignal
  onTextDelta?: (delta: string) => void
  onOutputItems?: (outputItems: ResponsesOutputItem[]) => void
  onImageToolStarted?: (event: { toolCallId: string; outputIndex?: number }) => void | Promise<void>
  onImagePartialImage?: (event: { toolCallId: string; image: string; partialImageIndex?: number; outputIndex?: number }) => void | Promise<void>
  onImageToolCompleted?: (image: AgentApiResultImage) => void | Promise<void>
  onImageToolFailed?: (event: AgentApiImageToolFailure) => void | Promise<void>
}): Promise<AgentApiResult> {
  const { settings, profile, params, input, maskDataUrl, signal, onTextDelta, onOutputItems, onImageToolStarted, onImagePartialImage, onImageToolCompleted, onImageToolFailed } = opts
  const prepared = settings.agentApiConfigMode === 'hybrid' ? undefined
    : prepareImageApiRequest(settings, profile, params, opts.referenceCount ?? 0, { agent: true, maskDataUrl, prepared: opts.prepared })
  const tool = prepared ? createResponsesImageTool(prepared.params, profile, prepared.output, 'auto', maskDataUrl) : toResponsesFunctionTool(createGenerateImageToolDefinition())
  const mime = MIME_MAP[prepared?.params.output_format ?? params.output_format] || 'image/png'
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig)
  const { controller, timer, dispose } = createTimedImageRequest(profile.timeout, signal)

  try {
    const body: Record<string, unknown> = {
      model: profile.model,
      instructions: createAgentInstructions(settings, prepared?.output.promptSize),
      input: sanitizeInputForResponsesApi(input),
      tools: createAgentTools(settings, tool),
    }
    if (profile.reasoningEffort) body.reasoning = { effort: profile.reasoningEffort }
    if (profile.streamImages) {
      body.stream = true
    }

    const response = await apiFetch(buildProfileApiUrl(profile, 'responses', proxyConfig, useApiProxy), {
      method: 'POST',
      headers: createHeaders(profile),
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!response.ok) {
      const errorMessage = await getApiErrorMessage(response)
      throw new Error(maybeAppendStreamingHint(errorMessage, response.status, profile.streamImages))
    }

    const readImages = createAgentImageReader(mime, signal, profile.timeout)
    if (profile.streamImages && isEventStreamResponse(response)) {
      return await parseAgentStreamResponse(response, mime, readImages, controller.signal, signal, onTextDelta, onOutputItems, onImageToolStarted, onImagePartialImage, onImageToolCompleted, onImageToolFailed, () => clearTimeout(timer))
    }

    const rawPayload = await response.json() as unknown
    clearTimeout(timer)
    const payload = normalizeResponsesPayload(rawPayload)
    if (!payload) throw new Error(t('runtimeErrors.agentApiReturnedInvalidFormat'))
    throwIfAborted(signal)
    return {
      responseId: payload.id,
      text: extractText(payload),
      images: await readImages(payload.output),
      outputItems: payload.output,
      rawResponsePayload: JSON.stringify(payload, null, 2),
    }
  } catch (err) {
    rethrowTimeoutOrAbortError(err, controller, signal)
  } finally {
    dispose()
  }
}

export async function callAgentConversationTitleApi(opts: {
  settings: AppSettings
  profile: ApiProfile
  prompt: string
  imageDataUrls?: string[]
  signal?: AbortSignal
}): Promise<string> {
  const { profile, prompt, imageDataUrls, signal } = opts
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = shouldUseApiProxy(profile.apiProxy, proxyConfig)
  const { controller, dispose } = createTimedImageRequest(profile.timeout, signal)

  try {
    const content: Array<Record<string, string>> = [
      { type: 'input_text', text: `${AGENT_TITLE_USER_PROMPT_PREFIX}${prompt}` },
    ]
    for (const dataUrl of imageDataUrls ?? []) {
      content.push({ type: 'input_image', image_url: dataUrl })
    }

    const body: Record<string, unknown> = {
      model: profile.model,
      instructions: AGENT_TITLE_INSTRUCTIONS,
      input: [{ role: 'user', content }],
    }
    if (profile.reasoningEffort) body.reasoning = { effort: profile.reasoningEffort }

    const response = await apiFetch(buildProfileApiUrl(profile, 'responses', proxyConfig, useApiProxy), {
      method: 'POST',
      headers: createHeaders(profile),
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(await getApiErrorMessage(response))
    }

    const payload = normalizeResponsesPayload(await response.json())
    if (!payload) throw new Error(t('runtimeErrors.agentTitleApiReturnedInvalidFormat'))
    return parseAgentConversationTitleXml(extractText(payload))
  } catch (err) {
    rethrowTimeoutOrAbortError(err, controller, signal)
  } finally {
    dispose()
  }
}

export interface BatchImageCallResult {
  /** 模型函数调用中的批量子项 ID */
  batchItemId: string
  image: AgentApiResultImage | null
  error: string | null
  rawResponsePayload?: string
}

/** 通过 Responses API 并发生成批量子项中的单张图片 */
export async function callBatchImageSingle(opts: {
  settings?: AppSettings
  profile: ApiProfile
  prepared?: ReturnType<typeof prepareImageApiRequest>
  params: TaskParams
  batchItemId: string
  prompt: string
  referenceImageDataUrls: string[]
  referenceIds?: string[]
  maskDataUrl?: string
  allowPromptRewrite?: boolean
  signal?: AbortSignal
  onImageToolStarted?: () => void | Promise<void>
  onPartialImage?: (event: { image: string; partialImageIndex?: number }) => void | Promise<void>
  onImageToolCompleted?: (image: AgentApiResultImage) => void | Promise<void>
}): Promise<BatchImageCallResult> {
  const { profile, params, batchItemId, prompt, referenceImageDataUrls, referenceIds, allowPromptRewrite, signal, onImageToolStarted, onPartialImage, onImageToolCompleted } = opts
  const settings = opts.settings ?? DEFAULT_SETTINGS
  const prepared = prepareImageApiRequest(settings, profile, params, referenceImageDataUrls.length, { agent: true, maskDataUrl: opts.maskDataUrl, prepared: opts.prepared })

  try {
    const referenceMapping = referenceImageDataUrls.length > 0
      ? `Attached reference images correspond to these ids, in order: ${(referenceIds ?? []).map((id) => `<ref id="${id}" />`).join(', ') || 'reference images'}.`
      : ''
    const promptText = allowPromptRewrite ? prompt : `${PROMPT_REWRITE_GUARD_PREFIX}\n${prompt}`
    const guardedPrompt = [referenceMapping, promptText].filter(Boolean).join('\n\n')
    const { result, payload } = await executeResponsesImageSingle(
      {
        settings,
        prompt,
        params: prepared.params,
        prepared,
        inputImageDataUrls: referenceImageDataUrls,
        maskDataUrl: opts.maskDataUrl,
        signal,
        onPartialImage: onPartialImage
          ? (partial) => onPartialImage({ image: partial.image, partialImageIndex: partial.partialImageIndex })
          : undefined,
      },
      profile,
      prepared.output,
      {
        input: createResponsesInput(guardedPrompt, referenceImageDataUrls),
        action: referenceImageDataUrls.length ? 'auto' : 'generate',
        onStreamStarted: onImageToolStarted,
      },
    )

    const baseImage = getHybridAgentImage(result)
    const firstItem = payload.output?.find((item) => item.type === 'image_generation_call' && getResponsesImageResult(item.result))
    const image: AgentApiResultImage | null = baseImage ? {
      ...baseImage,
      ...(firstItem?.id ? { toolCallId: firstItem.id } : {}),
      ...(typeof firstItem?.action === 'string' ? { action: firstItem.action } : {}),
    } : null
    if (image) await onImageToolCompleted?.(image)
    return {
      batchItemId,
      image,
      error: image ? null : '接口未返回图片数据',
      rawResponsePayload: JSON.stringify(payload, null, 2),
    }
  } catch (err) {
    if (signal?.aborted) {
      return { batchItemId, image: null, error: t('runtimeErrors.requestCanceled') }
    }
    const rawResponsePayload = isRecord(err) && typeof err.rawResponsePayload === 'string'
      ? err.rawResponsePayload
      : undefined
    return {
      batchItemId,
      image: null,
      error: err instanceof Error ? err.message : String(err),
      ...(rawResponsePayload ? { rawResponsePayload } : {}),
    }
  }
}

/** 解析 generate_image 函数调用参数 */
export function parseSingleImageCallArguments(args: string, options?: { requirePrompt?: boolean }): { id: string; prompt: string } | null {
  try {
    const parsed = JSON.parse(args) as unknown
    if (!isRecord(parsed)) return null
    const prompt = typeof parsed.prompt === 'string' ? parsed.prompt.trim() : ''
    if (options?.requirePrompt !== false && !prompt) return null
    const id = typeof parsed.id === 'string' && parsed.id.trim() ? parsed.id.trim() : 'image'
    return { id, prompt }
  } catch {
    return null
  }
}

/** Parse the arguments of a generate_image_batch function call */
export function parseBatchImageCallArguments(args: string): Array<{ id: string; prompt: string }> | null {
  try {
    const parsed = JSON.parse(args) as { images?: unknown }
    if (!parsed || !Array.isArray(parsed.images)) return null
    const items: Array<{ id: string; prompt: string }> = []
    const ids = new Set<string>()
    for (const raw of parsed.images) {
      if (!raw || typeof raw !== 'object') continue
      const item = raw as Record<string, unknown>
      const prompt = typeof item.prompt === 'string' ? item.prompt.trim() : ''
      if (!prompt) continue
      const baseId = (typeof item.id === 'string' ? item.id.trim() : '') || `image_${items.length + 1}`
      let id = baseId
      for (let suffix = 2; ids.has(id); suffix++) id = `${baseId}_${suffix}`
      ids.add(id)
      items.push({ id, prompt })
    }
    return items.length > 0 ? items : null
  } catch {
    return null
  }
}
