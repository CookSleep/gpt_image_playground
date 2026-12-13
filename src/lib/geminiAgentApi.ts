import type { ApiProfile, AppSettings, ResponsesOutputItem } from '../types'
import { isGeminiTextModel } from '../domain/image'
import { isPlainRecord, isRecord } from './isRecord'
import { t } from '../i18n'
import { stripGeminiInlineData } from './agentResponseState'
import { createTimedImageRequest, getApiErrorMessage, maybeAppendStreamingHint, rethrowTimeoutOrAbortError } from '../providers/imagePipeline'
import {
  buildGeminiEndpointUrl,
  consumeGeminiResponse,
  createGeminiHeaders,
  getGeminiErrorMessage,
  parseImageDataUrl,
} from '../providers/googleShared'
import { apiFetch } from './platform'
import { throwIfAborted } from './serverSentEvents'
import {
  AGENT_TITLE_INSTRUCTIONS,
  AGENT_TITLE_USER_PROMPT_PREFIX,
  createAgentInstructions,
  createHybridAgentFunctionTools,
  parseAgentConversationTitleXml,
  type AgentApiResult,
} from './agentApi'
import {
  applyGroundingCitationsToOutputItems,
  extractGroundingChunkSources,
  extractUrlContextSources,
  getStringField,
  mergeGroundingMetadata,
  mergeUrlContextMetadata,
  utf8ByteLength,
  type CandidatePartRange,
  type MergedGroundingMetadata,
  type MergedUrlContextMetadata,
} from './geminiGrounding'

const SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator'
const NORMAL_FINISH_REASONS = new Set(['STOP', 'MAX_TOKENS', 'FINISH_REASON_UNSPECIFIED'])

let turnSequence = 0

export interface GeminiPart {
  text?: string
  inlineData?: { mimeType: string; data: string }
  functionCall?: { id?: string; name: string; args: Record<string, unknown> }
  functionResponse?: { id?: string; name: string; response: Record<string, unknown> }
  toolCall?: { id?: string; toolType?: string; args?: Record<string, unknown> }
  toolResponse?: { id?: string; toolType?: string; response?: Record<string, unknown> }
  thoughtSignature?: string
}

export interface GeminiContent {
  role: 'user' | 'model'
  parts: GeminiPart[]
}

function safeJsonParseObject(value: unknown): Record<string, unknown> {
  if (isPlainRecord(value)) return value
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const parsed = JSON.parse(value) as unknown
    return isPlainRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function wrapFunctionResponse(output: unknown): Record<string, unknown> {
  if (isPlainRecord(output)) return output
  if (typeof output === 'string') {
    try {
      const parsed = JSON.parse(output) as unknown
      return isPlainRecord(parsed) ? parsed : { result: parsed }
    } catch {
      return { result: output }
    }
  }
  return { result: output ?? null }
}

function stripAdditionalProperties(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(stripAdditionalProperties)
  if (!isPlainRecord(schema)) return schema
  const cleaned: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(schema)) {
    if (key === 'additionalProperties') continue
    cleaned[key] = stripAdditionalProperties(value)
  }
  return cleaned
}

function createGeminiFunctionDeclarations() {
  return createHybridAgentFunctionTools().map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: stripAdditionalProperties(tool.parameters),
  }))
}

function isPlainUserContent(content: GeminiContent) {
  return content.role === 'user'
    && !content.parts.some((part) => 'functionResponse' in part)
    && content.parts.some((part) => 'text' in part || 'inlineData' in part)
}

function extractUserParts(content: unknown): GeminiPart[] {
  if (typeof content === 'string') return content ? [{ text: content }] : []
  if (!Array.isArray(content)) return []
  const parts: GeminiPart[] = []
  for (const item of content) {
    if (!isRecord(item)) continue
    if ((item.type === 'input_text' || item.type === 'text') && typeof item.text === 'string') {
      parts.push({ text: item.text })
      continue
    }
    if (item.type === 'input_image' && typeof item.image_url === 'string') {
      const inlineData = parseImageDataUrl(item.image_url)
      if (inlineData) parts.push({ inlineData })
    }
  }
  return parts
}

function extractModelMessageParts(item: Record<string, unknown>): GeminiPart[] {
  const itemSignature = getStringField(item, 'thoughtSignature', 'thought_signature')
  const content = item.content
  if (typeof content === 'string') {
    if (!content && !itemSignature) return []
    return [{ text: content, ...(itemSignature ? { thoughtSignature: itemSignature } : {}) }]
  }
  if (!Array.isArray(content)) return []

  const parts: GeminiPart[] = []
  for (const part of content) {
    if (!isRecord(part)) continue
    const partSignature = getStringField(part, 'thoughtSignature', 'thought_signature')
    if ((part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') {
      if (!part.text && !partSignature) continue
      parts.push({ text: part.text, ...(partSignature ? { thoughtSignature: partSignature } : {}) })
      continue
    }
    if (part.type === 'refusal' && typeof part.refusal === 'string') {
      if (!part.refusal && !partSignature) continue
      parts.push({ text: part.refusal, ...(partSignature ? { thoughtSignature: partSignature } : {}) })
    }
  }

  if (itemSignature && parts.length > 0 && !parts.some((part) => part.thoughtSignature)) {
    parts[parts.length - 1] = { ...parts[parts.length - 1], thoughtSignature: itemSignature }
  }
  return parts
}

/** 将 Agent 统一历史 input 转换为 Gemini contents，合并相邻同 role 并为当前回合缺失签名的函数调用兜底 */
export function buildGeminiAgentContents(
  input: unknown,
  options?: { includeServerSideTools?: boolean },
): GeminiContent[] {
  if (typeof input === 'string') {
    return input ? [{ role: 'user', parts: [{ text: input }] }] : []
  }
  if (!Array.isArray(input)) return []

  const includeServerSideTools = options?.includeServerSideTools !== false
  const raw: GeminiContent[] = []
  const callNamesById = new Map<string, string>()

  for (const item of input) {
    if (!isRecord(item)) continue

    if (item.role === 'user') {
      const parts = extractUserParts(item.content)
      if (parts.length > 0) raw.push({ role: 'user', parts })
      continue
    }

    if (item.role === 'assistant' || item.type === 'message') {
      const parts = extractModelMessageParts(item)
      if (parts.length > 0) raw.push({ role: 'model', parts })
      continue
    }

    if (item.type === 'function_call') {
      const name = getStringField(item, 'name')
      if (!name) continue
      const callId = getStringField(item, 'call_id')
      if (callId) callNamesById.set(callId, name)
      const thoughtSignature = getStringField(item, 'thoughtSignature', 'thought_signature')
      raw.push({
        role: 'model',
        parts: [{
          functionCall: {
            ...(callId ? { id: callId } : {}),
            name,
            args: safeJsonParseObject(item.arguments),
          },
          ...(thoughtSignature ? { thoughtSignature } : {}),
        }],
      })
      continue
    }

    if (item.type === 'gemini_tool_call') {
      if (!includeServerSideTools) continue
      const callId = getStringField(item, 'call_id')
      const toolType = getStringField(item, 'toolType', 'tool_type')
      const toolArgs = isPlainRecord(item.toolArgs) ? item.toolArgs : undefined
      const thoughtSignature = getStringField(item, 'thoughtSignature', 'thought_signature')
      raw.push({
        role: 'model',
        parts: [{
          toolCall: {
            ...(callId ? { id: callId } : {}),
            ...(toolType ? { toolType } : {}),
            ...(toolArgs ? { args: toolArgs } : {}),
          },
          ...(thoughtSignature ? { thoughtSignature } : {}),
        }],
      })
      continue
    }

    if (item.type === 'gemini_tool_response') {
      if (!includeServerSideTools) continue
      const callId = getStringField(item, 'call_id')
      const toolType = getStringField(item, 'toolType', 'tool_type')
      const toolResponse = isPlainRecord(item.toolResponse) ? item.toolResponse : undefined
      const thoughtSignature = getStringField(item, 'thoughtSignature', 'thought_signature')
      raw.push({
        role: 'model',
        parts: [{
          toolResponse: {
            ...(callId ? { id: callId } : {}),
            ...(toolType ? { toolType } : {}),
            ...(toolResponse ? { response: toolResponse } : {}),
          },
          ...(thoughtSignature ? { thoughtSignature } : {}),
        }],
      })
      continue
    }

    if (item.type === 'function_call_output') {
      const callId = getStringField(item, 'call_id')
      const name = (callId ? callNamesById.get(callId) : undefined) || getStringField(item, 'name') || 'unknown_tool'
      raw.push({
        role: 'user',
        parts: [{
          functionResponse: {
            ...(callId ? { id: callId } : {}),
            name,
            response: wrapFunctionResponse(item.output),
          },
        }],
      })
    }
  }

  // 合并相邻同 role 的 parts，保证严格 user / model 交替
  const merged: GeminiContent[] = []
  for (const content of raw) {
    const previous = merged[merged.length - 1]
    if (previous && previous.role === content.role) {
      previous.parts.push(...content.parts)
    } else {
      merged.push({ role: content.role, parts: [...content.parts] })
    }
  }

  // 当前回合（最后一个非 functionResponse 的普通 user 消息之后）若 model step 的首个 functionCall 缺签名，补哨兵值
  let currentTurnStart = -1
  for (let i = merged.length - 1; i >= 0; i -= 1) {
    if (isPlainUserContent(merged[i])) {
      currentTurnStart = i
      break
    }
  }

  for (let i = currentTurnStart + 1; i < merged.length; i += 1) {
    const content = merged[i]
    if (content.role !== 'model') continue
    const firstFunctionCall = content.parts.find((part) => 'functionCall' in part)
    if (firstFunctionCall && !firstFunctionCall.thoughtSignature) {
      firstFunctionCall.thoughtSignature = SKIP_THOUGHT_SIGNATURE
    }
  }

  return merged
}

function getGeminiWebSearchActionType(toolType: string): 'search' | 'open_page' | null {
  const upper = toolType.toUpperCase()
  if (upper === 'GOOGLE_SEARCH_WEB' || upper.includes('SEARCH')) return 'search'
  if (upper === 'URL_CONTEXT' || upper.includes('URL')) return 'open_page'
  return null
}

export function collectVisibleMessageText(outputItems: ResponsesOutputItem[]) {
  const messages: string[] = []
  for (const item of outputItems) {
    if (item.type !== 'message' || !item.content?.length) continue
    const text = item.content
      .filter((part) => typeof part.text === 'string' && part.text.length > 0)
      .map((part) => part.text as string)
      .join('')
    if (text) messages.push(text)
  }
  return messages.join('\n\n').trim()
}

function createGeminiAgentResponseCollector(opts: {
  onTextDelta?: (delta: string) => void
  onOutputItems?: (outputItems: ResponsesOutputItem[]) => void
}) {
  const turnPrefix = `gemini_${Date.now().toString(36)}_${++turnSequence}`
  let itemSeq = 0
  let responseId: string | undefined
  let hasCandidate = false
  let blockReason: string | undefined
  let finishReason: string | undefined
  let activeMessageIndex = -1
  let groundingMetadata: MergedGroundingMetadata | null = null
  let urlContextMetadata: MergedUrlContextMetadata | null = null
  const outputItems: ResponsesOutputItem[] = []
  const rawChunks: unknown[] = []
  const candidatePartRanges = new Map<number, CandidatePartRange>()
  const toolCallIndexByRawId = new Map<string, number>()
  const toolResponseIndexByRawId = new Map<string, number>()
  const functionCallIndexByRawId = new Map<string, number>()

  const emitOutputItems = () => {
    opts.onOutputItems?.([...outputItems])
  }

  const appendTextPart = (text: string, thoughtSignature?: string, candidatePartIndex?: number): boolean => {
    if (text.length > 0) {
      opts.onTextDelta?.(text)
    } else if (!thoughtSignature) {
      return false
    }

    if (activeMessageIndex < 0) {
      outputItems.push({
        id: `${turnPrefix}_msg_${++itemSeq}`,
        type: 'message',
        content: [],
      })
      activeMessageIndex = outputItems.length - 1
    }

    const message = outputItems[activeMessageIndex]
    const content = [...(message.content ?? [])]
    const lastIndex = content.length - 1
    const lastPart = lastIndex >= 0 ? content[lastIndex] : undefined
    let targetContentIndex: number
    let byteOffset = 0

    if (text.length === 0 && thoughtSignature) {
      if (lastPart && lastPart.type === 'output_text' && !lastPart.thoughtSignature) {
        content[lastIndex] = { ...lastPart, thoughtSignature }
        targetContentIndex = lastIndex
      } else {
        content.push({ type: 'output_text', text: '', thoughtSignature })
        targetContentIndex = content.length - 1
      }
    } else if (lastPart && lastPart.type === 'output_text' && !lastPart.thoughtSignature) {
      byteOffset = utf8ByteLength(lastPart.text ?? '')
      content[lastIndex] = {
        ...lastPart,
        text: `${lastPart.text ?? ''}${text}`,
        ...(thoughtSignature ? { thoughtSignature } : {}),
      }
      targetContentIndex = lastIndex
    } else {
      content.push({
        type: 'output_text',
        text,
        ...(thoughtSignature ? { thoughtSignature } : {}),
      })
      targetContentIndex = content.length - 1
    }

    if (candidatePartIndex !== undefined && text.length > 0 && message.id) {
      candidatePartRanges.set(candidatePartIndex, {
        itemId: message.id,
        partIndex: targetContentIndex,
        byteOffset,
        byteLength: utf8ByteLength(text),
      })
    }

    outputItems[activeMessageIndex] = { ...message, content }
    return true
  }

  const ensureWebSearchCall = (toolCallId: string, actionType: 'search' | 'open_page') => {
    const id = `${turnPrefix}_ws_${toolCallId}`
    if (outputItems.some((item) => item.id === id && item.type === 'web_search_call')) return
    outputItems.push({
      id,
      type: 'web_search_call',
      status: 'in_progress',
      action: { type: actionType },
    })
  }

  const completeWebSearchCall = (toolResponseId: string | undefined, actionType: 'search' | 'open_page' | null) => {
    const targetId = toolResponseId ? `${turnPrefix}_ws_${toolResponseId}` : undefined
    let index = targetId
      ? outputItems.findIndex((item) => item.id === targetId && item.type === 'web_search_call')
      : -1
    if (index < 0) {
      index = outputItems.findIndex((item) =>
        item.type === 'web_search_call'
        && item.status !== 'completed'
        && (!actionType || (isRecord(item.action) && item.action.type === actionType)),
      )
    }
    if (index >= 0) {
      outputItems[index] = { ...outputItems[index], status: 'completed' }
    }
  }

  const consumeChunk = (payload: Record<string, unknown>) => {
    rawChunks.push(stripGeminiInlineData(payload))
    const id = getStringField(payload, 'responseId', 'response_id')
    if (id) responseId = id

    const promptFeedback = payload.promptFeedback ?? payload.prompt_feedback
    if (isRecord(promptFeedback)) {
      const reason = getStringField(promptFeedback, 'blockReason', 'block_reason')
      if (reason) blockReason = reason
    }

    const candidates = Array.isArray(payload.candidates) ? payload.candidates : []
    const candidate = candidates[0]
    if (!isRecord(candidate)) return
    hasCandidate = true

    const candidateFinishReason = getStringField(candidate, 'finishReason', 'finish_reason')
    if (candidateFinishReason && (!finishReason || candidateFinishReason !== 'FINISH_REASON_UNSPECIFIED')) {
      finishReason = candidateFinishReason
    }

    const candidateGrounding = candidate.groundingMetadata ?? candidate.grounding_metadata
    if (isRecord(candidateGrounding)) {
      groundingMetadata = mergeGroundingMetadata(groundingMetadata, candidateGrounding)
    }

    const candidateUrlContext = candidate.urlContextMetadata ?? candidate.url_context_metadata
    if (isRecord(candidateUrlContext)) {
      urlContextMetadata = mergeUrlContextMetadata(urlContextMetadata, candidateUrlContext)
    }

    const content = isRecord(candidate.content) ? candidate.content : null
    const parts = content && Array.isArray(content.parts) ? content.parts : []
    let outputChanged = false

    for (let candidatePartIndex = 0; candidatePartIndex < parts.length; candidatePartIndex += 1) {
      const part = parts[candidatePartIndex]
      if (!isRecord(part) || part.thought === true) continue

      const thoughtSignature = getStringField(part, 'thoughtSignature', 'thought_signature')

      if (typeof part.text === 'string') {
        if (appendTextPart(part.text, thoughtSignature, candidatePartIndex)) outputChanged = true
        continue
      }

      const toolCall = part.toolCall ?? part.tool_call
      if (isRecord(toolCall)) {
        activeMessageIndex = -1
        const rawId = getStringField(toolCall, 'id')
        const toolType = getStringField(toolCall, 'toolType', 'tool_type') ?? ''
        const toolArgs = isPlainRecord(toolCall.args) ? toolCall.args : undefined
        const actionType = getGeminiWebSearchActionType(toolType)

        if (rawId && toolCallIndexByRawId.has(rawId)) {
          const existingIndex = toolCallIndexByRawId.get(rawId)!
          const prev = outputItems[existingIndex]
          if (actionType) ensureWebSearchCall(rawId, actionType)
          outputItems[existingIndex] = {
            ...prev,
            ...(toolType ? { toolType } : {}),
            ...(toolArgs && Object.keys(toolArgs).length > 0 ? { toolArgs } : {}),
            ...(thoughtSignature ? { thoughtSignature } : {}),
          }
        } else {
          const toolCallId = rawId || `${turnPrefix}_tc_${++itemSeq}`
          if (actionType) ensureWebSearchCall(toolCallId, actionType)
          outputItems.push({
            id: `${turnPrefix}_gtc_${++itemSeq}`,
            type: 'gemini_tool_call',
            ...(rawId ? { call_id: rawId } : {}),
            ...(toolType ? { toolType } : {}),
            ...(toolArgs ? { toolArgs } : {}),
            ...(thoughtSignature ? { thoughtSignature } : {}),
          })
          if (rawId) toolCallIndexByRawId.set(rawId, outputItems.length - 1)
        }
        outputChanged = true
        continue
      }

      const toolResponse = part.toolResponse ?? part.tool_response
      if (isRecord(toolResponse)) {
        activeMessageIndex = -1
        const rawId = getStringField(toolResponse, 'id')
        const toolType = getStringField(toolResponse, 'toolType', 'tool_type') ?? ''
        const responseData = isPlainRecord(toolResponse.response) ? toolResponse.response : undefined

        if (rawId && toolResponseIndexByRawId.has(rawId)) {
          const existingIndex = toolResponseIndexByRawId.get(rawId)!
          const prev = outputItems[existingIndex]
          outputItems[existingIndex] = {
            ...prev,
            ...(toolType ? { toolType } : {}),
            ...(responseData && Object.keys(responseData).length > 0 ? { toolResponse: responseData } : {}),
            ...(thoughtSignature ? { thoughtSignature } : {}),
          }
        } else {
          outputItems.push({
            id: `${turnPrefix}_gtr_${++itemSeq}`,
            type: 'gemini_tool_response',
            ...(rawId ? { call_id: rawId } : {}),
            ...(toolType ? { toolType } : {}),
            ...(responseData ? { toolResponse: responseData } : {}),
            ...(thoughtSignature ? { thoughtSignature } : {}),
          })
          if (rawId) toolResponseIndexByRawId.set(rawId, outputItems.length - 1)
        }
        completeWebSearchCall(rawId, getGeminiWebSearchActionType(toolType))
        outputChanged = true
        continue
      }

      const functionCall = part.functionCall ?? part.function_call
      if (isRecord(functionCall)) {
        activeMessageIndex = -1
        const name = getStringField(functionCall, 'name')
        if (!name) continue
        const rawId = getStringField(functionCall, 'id')
        const args = isPlainRecord(functionCall.args) ? functionCall.args : {}

        if (rawId && functionCallIndexByRawId.has(rawId)) {
          const existingIndex = functionCallIndexByRawId.get(rawId)!
          const prev = outputItems[existingIndex]
          const hasArgs = Object.keys(args).length > 0
          outputItems[existingIndex] = {
            ...prev,
            name,
            ...(hasArgs ? { arguments: JSON.stringify(args) } : {}),
            ...(thoughtSignature ? { thoughtSignature } : {}),
          }
        } else {
          const callId = rawId || `${turnPrefix}_fc_${++itemSeq}`
          outputItems.push({
            id: `${turnPrefix}_fc_${++itemSeq}`,
            type: 'function_call',
            call_id: callId,
            name,
            arguments: JSON.stringify(args),
            ...(thoughtSignature ? { thoughtSignature } : {}),
          })
          if (rawId) functionCallIndexByRawId.set(rawId, outputItems.length - 1)
        }
        outputChanged = true
        continue
      }

      if (thoughtSignature && appendTextPart('', thoughtSignature)) {
        outputChanged = true
      }
    }

    if (outputChanged) emitOutputItems()
  }

  const finalize = (): AgentApiResult => {
    if (!hasCandidate && outputItems.length === 0) {
      if (blockReason) throw new Error(t('runtimeErrors.geminiRequestBlocked', { reason: blockReason }))
      throw new Error(t('runtimeErrors.agentApiReturnedInvalidFormat'))
    }

    let finalChanged = false
    for (let i = 0; i < outputItems.length; i += 1) {
      const item = outputItems[i]
      if (item.type === 'web_search_call' && item.status !== 'completed') {
        outputItems[i] = { ...item, status: 'completed' }
        finalChanged = true
      }
    }

    const hasSearchCall = outputItems.some((item) => item.type === 'web_search_call' && isRecord(item.action) && item.action.type === 'search')
    const hasSearchGrounding = Boolean(groundingMetadata && (
      groundingMetadata.webSearchQueries.length > 0
      || extractGroundingChunkSources(groundingMetadata).some(Boolean)
    ))
    if (!hasSearchCall && hasSearchGrounding) {
      outputItems.unshift({
        id: `${turnPrefix}_ws_grounding`,
        type: 'web_search_call',
        status: 'completed',
        action: { type: 'search' },
      })
      finalChanged = true
    }

    const hasUrlCall = outputItems.some((item) => item.type === 'web_search_call' && isRecord(item.action) && item.action.type === 'open_page')
    const hasUrlContext = Boolean(urlContextMetadata && extractUrlContextSources(urlContextMetadata).length > 0)
    if (!hasUrlCall && hasUrlContext) {
      outputItems.unshift({
        id: `${turnPrefix}_ws_url_context`,
        type: 'web_search_call',
        status: 'completed',
        action: { type: 'open_page' },
      })
      finalChanged = true
    }

    const citationResult = applyGroundingCitationsToOutputItems(
      outputItems,
      groundingMetadata,
      urlContextMetadata,
      rawChunks.length === 1 ? candidatePartRanges : undefined,
    )
    if (citationResult.changed) finalChanged = true
    if (citationResult.appendedSuffix) opts.onTextDelta?.(citationResult.appendedSuffix)

    const visibleText = collectVisibleMessageText(outputItems)
    const hasFunctionCall = outputItems.some((item) => item.type === 'function_call')
    if (!visibleText && !hasFunctionCall) {
      if (blockReason) throw new Error(t('runtimeErrors.geminiRequestBlocked', { reason: blockReason }))
      if (finishReason && !NORMAL_FINISH_REASONS.has(finishReason)) {
        throw new Error(t('runtimeErrors.geminiGenerationStopped', { reason: finishReason }))
      }
    }

    if (finalChanged) emitOutputItems()

    const rawSnapshot = rawChunks.length === 1 ? rawChunks[0] : { chunks: rawChunks }
    return {
      ...(responseId ? { responseId } : {}),
      text: visibleText,
      images: [],
      outputItems,
      rawResponsePayload: JSON.stringify(rawSnapshot, null, 2),
    }
  }

  return { consumeChunk, finalize }
}

export async function callGeminiAgentApi(opts: {
  settings: AppSettings
  profile: ApiProfile
  input: unknown
  signal?: AbortSignal
  onTextDelta?: (delta: string) => void
  onOutputItems?: (outputItems: ResponsesOutputItem[]) => void
}): Promise<AgentApiResult> {
  const { settings, profile, input, signal, onTextDelta, onOutputItems } = opts
  const stream = profile.streamImages === true
  const url = buildGeminiEndpointUrl(profile, stream)
  const { controller, timer, dispose } = createTimedImageRequest(profile.timeout, signal)

  const hybridSettings: AppSettings = settings.agentApiConfigMode === 'hybrid'
    ? settings
    : { ...settings, agentApiConfigMode: 'hybrid' }
  const enableWebTools = settings.agentWebSearch === true && isGeminiTextModel(profile.model)
  const tools: Array<Record<string, unknown>> = [{ functionDeclarations: createGeminiFunctionDeclarations() }]
  if (enableWebTools) {
    tools.push({ googleSearch: {} }, { urlContext: {} })
  }

  const thinkingConfig = profile.reasoningEffort ? { thinkingLevel: profile.reasoningEffort.toUpperCase() } : undefined
  const body: Record<string, unknown> = {
    systemInstruction: {
      parts: [{ text: createAgentInstructions(hybridSettings) }],
    },
    contents: buildGeminiAgentContents(input, { includeServerSideTools: enableWebTools }),
    tools,
    ...(enableWebTools ? { toolConfig: { includeServerSideToolInvocations: true } } : {}),
    ...(thinkingConfig ? { generationConfig: { thinkingConfig } } : {}),
  }

  try {
    const response = await apiFetch(url, {
      method: 'POST',
      headers: createGeminiHeaders(profile),
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!response.ok) {
      const errorMessage = await getApiErrorMessage(response)
      throw new Error(maybeAppendStreamingHint(errorMessage, response.status, stream))
    }

    const collector = createGeminiAgentResponseCollector({ onTextDelta, onOutputItems })
    await consumeGeminiResponse(response, (chunk) => {
      collector.consumeChunk(chunk)
    }, {
      stream,
      signals: [controller.signal, signal],
      onComplete: () => clearTimeout(timer),
    })
    throwIfAborted(signal)
    return collector.finalize()
  } catch (err) {
    rethrowTimeoutOrAbortError(err, controller, signal)
  } finally {
    dispose()
  }
}

export async function callGeminiAgentTitleApi(opts: {
  profile: ApiProfile
  prompt: string
  imageDataUrls?: string[]
  signal?: AbortSignal
}): Promise<string> {
  const { profile, prompt, imageDataUrls, signal } = opts
  const url = buildGeminiEndpointUrl(profile, false)
  const { controller, dispose } = createTimedImageRequest(profile.timeout, signal)

  const parts: GeminiPart[] = [
    { text: `${AGENT_TITLE_USER_PROMPT_PREFIX}${prompt}` },
  ]
  for (const dataUrl of imageDataUrls ?? []) {
    const inlineData = parseImageDataUrl(dataUrl)
    if (inlineData) parts.push({ inlineData })
  }

  const thinkingConfig = profile.reasoningEffort ? { thinkingLevel: profile.reasoningEffort.toUpperCase() } : undefined
  const body: Record<string, unknown> = {
    systemInstruction: {
      parts: [{ text: AGENT_TITLE_INSTRUCTIONS }],
    },
    contents: [{ role: 'user', parts }],
    ...(thinkingConfig ? { generationConfig: { thinkingConfig } } : {}),
  }

  try {
    const response = await apiFetch(url, {
      method: 'POST',
      headers: createGeminiHeaders(profile),
      cache: 'no-store',
      body: JSON.stringify(body),
      signal: controller.signal,
    })

    if (!response.ok) {
      throw new Error(await getApiErrorMessage(response))
    }

    const payload = await response.json() as unknown
    if (!isRecord(payload)) throw new Error(t('runtimeErrors.agentTitleApiReturnedInvalidFormat'))
    const errorMessage = getGeminiErrorMessage(payload)
    if (errorMessage) throw new Error(errorMessage)

    const candidates = Array.isArray(payload.candidates) ? payload.candidates : []
    const candidate = candidates[0]
    if (!isRecord(candidate) || !isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) {
      throw new Error(t('runtimeErrors.agentTitleApiReturnedInvalidFormat'))
    }

    const text = candidate.content.parts
      .filter((part): part is Record<string, unknown> => isRecord(part) && part.thought !== true && typeof part.text === 'string')
      .map((part) => part.text as string)
      .join('')
      .trim()

    return parseAgentConversationTitleXml(text)
  } catch (err) {
    rethrowTimeoutOrAbortError(err, controller, signal)
  } finally {
    dispose()
  }
}
