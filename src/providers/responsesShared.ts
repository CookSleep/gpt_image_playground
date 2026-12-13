import type { ResponsesApiResponse } from '../types'
import { t } from '../i18n'
import { isRecord } from '../lib/isRecord'
import { normalizeResponsesOutputItems } from '../lib/responsesOutputState'
import { PROMPT_REWRITE_GUARD_PREFIX } from './imagePipeline'

export function getStringValue(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

export function getNumberValue(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

export function getStreamEventErrorMessage(event: Record<string, unknown>, fallbackMessage = t('runtimeErrors.streamingRequestFailed')): string | null {
  const error = event.error
  if (isRecord(error)) {
    const message = getStringValue(error, 'message')
    if (message) return message
  }
  if (typeof error === 'string' && error.trim()) return error

  const type = getStringValue(event, 'type')
  if (type?.endsWith('.failed')) return getStringValue(event, 'message') ?? fallbackMessage
  return null
}

export function normalizeResponsesPayload(value: unknown): ResponsesApiResponse | null {
  if (!isRecord(value)) return null
  return {
    ...value,
    ...(typeof value.id === 'string' ? { id: value.id } : { id: undefined }),
    output: normalizeResponsesOutputItems(value.output),
  }
}

export function getResponsesStreamPayload(event: Record<string, unknown>): ResponsesApiResponse | null {
  const payload = normalizeResponsesPayload(event.response)
  if (payload) return payload

  const output = normalizeResponsesOutputItems([event.item])
  return output.length ? { output } : null
}

export function createResponsesInput(prompt: string, inputImageDataUrls: string[], allowPromptRewrite = true): unknown {
  const text = allowPromptRewrite ? prompt : `${PROMPT_REWRITE_GUARD_PREFIX}\n${prompt}`
  if (!inputImageDataUrls.length) return text

  return [
    {
      role: 'user',
      content: [
        { type: 'input_text', text },
        ...inputImageDataUrls.map((dataUrl) => ({
          type: 'input_image',
          image_url: dataUrl,
        })),
      ],
    },
  ]
}
