import type { ApiProfile } from '../types'
import { buildProfileApiUrl, readClientDevProxyConfig, shouldUseApiProxy } from '../lib/devProxy'
import { isRecord } from '../lib/isRecord'
import { t } from '../i18n'
import { isEventStreamResponse, readJsonServerSentEvents } from '../lib/serverSentEvents'
import { appendStreamingFormatHint } from './imagePipeline'

export function cleanGeminiModel(model: string) {
  return model.trim().replace(/^models\//, '')
}

export function buildGeminiEndpointUrl(profile: ApiProfile, stream = false) {
  const proxyConfig = readClientDevProxyConfig()
  const useApiProxy = profile.provider === 'new-api' && shouldUseApiProxy(profile.apiProxy, proxyConfig)
  const model = cleanGeminiModel(profile.model)
  const action = stream ? ':streamGenerateContent?alt=sse' : ':generateContent'
  return buildProfileApiUrl(profile, `models/${encodeURIComponent(model)}${action}`, proxyConfig, useApiProxy, 'v1beta')
}

export function createGeminiHeaders(profile: ApiProfile): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-goog-api-key': profile.apiKey,
  }
}

export function parseImageDataUrl(dataUrl: string): { mimeType: string; data: string } | null {
  const match = dataUrl.match(/^data:(image\/[\w.+-]+);base64,([\s\S]+)$/)
  return match ? { mimeType: match[1], data: match[2] } : null
}

export function getGeminiErrorMessage(payload: Record<string, unknown>, fallback = t('runtimeErrors.geminiRequestFailed')): string | null {
  if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.trim()
  if (!isRecord(payload.error)) return null
  const message = typeof payload.error.message === 'string' ? payload.error.message.trim() : ''
  if (message) return message
  const status = typeof payload.error.status === 'string' ? payload.error.status.trim() : ''
  return status || fallback
}

export async function consumeGeminiResponse(
  response: Response,
  onChunk: (chunk: Record<string, unknown>, isStream: boolean) => void | Promise<void>,
  options: {
    stream: boolean
    signals?: Array<AbortSignal | undefined>
    errorFallback?: string
    onComplete?: () => void
    acceptInterruptedStream?: () => boolean
  },
): Promise<{ isStream: boolean; rawPayload?: unknown }> {
  const getEventErrorMessage = (event: Record<string, unknown>) =>
    getGeminiErrorMessage(event, options.errorFallback)

  if (options.stream && isEventStreamResponse(response)) {
    await readJsonServerSentEvents(response, (event) => onChunk(event, true), {
      signals: options.signals,
      acceptInterruptedStream: options.acceptInterruptedStream,
      formatErrorMessage: appendStreamingFormatHint,
      getEventErrorMessage,
    }).finally(() => options.onComplete?.())
    return { isStream: true }
  }

  const rawPayload = await response.json() as unknown
  options.onComplete?.()
  const items = Array.isArray(rawPayload) ? rawPayload : [rawPayload]
  for (const item of items) {
    if (!isRecord(item)) continue
    const errorMessage = getEventErrorMessage(item)
    if (errorMessage) throw new Error(errorMessage)
    await onChunk(item, false)
  }
  return { isStream: false, rawPayload }
}
