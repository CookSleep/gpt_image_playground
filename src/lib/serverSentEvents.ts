import { t } from '../i18n'

export interface ReadJsonServerSentEventsOptions {
  signals?: Array<AbortSignal | undefined>
  isComplete?: () => boolean
  acceptInterruptedStream?: () => boolean
  formatErrorMessage?: (message: string) => string
  getEventErrorMessage?: (event: Record<string, unknown>) => string | null
}

export function isEventStreamResponse(response: Response): boolean {
  return response.headers.get('Content-Type')?.toLowerCase().includes('text/event-stream') ?? false
}

function getServerSentEventData(block: string) {
  const dataLines: string[] = []
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    if (!line.startsWith('data:')) continue
    dataLines.push(line.slice(5).replace(/^ /, ''))
  }

  return dataLines.join('\n').trim()
}

export function parseServerSentEventBlock(block: string): string | null {
  const data = getServerSentEventData(block)
  if (!data || data === '[DONE]') return null
  return data
}

export function throwIfAborted(...signals: Array<AbortSignal | undefined>) {
  const signal = signals.find((signal) => signal?.aborted)
  if (!signal) return
  throw signal.reason instanceof Error ? signal.reason : new DOMException('请求已停止', 'AbortError')
}

export async function readJsonServerSentEvents(
  response: Response,
  onEvent: (event: Record<string, unknown>) => void | Promise<void>,
  options: ReadJsonServerSentEventsOptions = {},
): Promise<void> {
  if (!response.body) throw new Error(t('runtimeErrors.noReadableStreamingResponse'))

  const signals = options.signals ?? []
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let hasDataLine = false
  const cancelReader = () => {
    void reader.cancel().catch(() => undefined)
  }
  throwIfAborted(...signals)
  for (const signal of signals) signal?.addEventListener('abort', cancelReader, { once: true })

  const processBlock = async (block: string) => {
    if (block.split(/\r?\n/).some((line) => line.startsWith('data:'))) hasDataLine = true
    const data = getServerSentEventData(block)
    if (data === '[DONE]') return true
    if (!data) return

    let event: unknown
    try {
      event = JSON.parse(data)
    } catch {
      throw new Error(options.formatErrorMessage?.(data) ?? data)
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) return

    const errorMessage = options.getEventErrorMessage?.(event as Record<string, unknown>)
    if (errorMessage) throw new Error(errorMessage)

    throwIfAborted(...signals)
    await onEvent(event as Record<string, unknown>)
    throwIfAborted(...signals)
    return options.isComplete?.()
  }

  try {
    while (true) {
      throwIfAborted(...signals)
      let chunk: ReadableStreamReadResult<Uint8Array>
      try {
        chunk = await reader.read()
        throwIfAborted(...signals)
      } catch (err) {
        // 仅允许保留断流前已确认的结果，解析和服务端错误仍向上抛出。
        if (options.acceptInterruptedStream?.()) return
        throw err
      }
      const { value, done } = chunk
      if (done) break
      buffer += decoder.decode(value, { stream: true })

      let separatorIndex = buffer.search(/\r?\n\r?\n/)
      while (separatorIndex >= 0) {
        const block = buffer.slice(0, separatorIndex)
        const separator = buffer.match(/\r?\n\r?\n/)?.[0] ?? '\n\n'
        buffer = buffer.slice(separatorIndex + separator.length)
        if (await processBlock(block)) {
          cancelReader()
          return
        }
        separatorIndex = buffer.search(/\r?\n\r?\n/)
      }
    }

    buffer += decoder.decode()
    throwIfAborted(...signals)
    if (buffer.trim()) await processBlock(buffer)
    if (!hasDataLine) {
      const message = t('runtimeErrors.noValidSseDataEvents')
      throw new Error(options.formatErrorMessage?.(message) ?? message)
    }
  } catch (err) {
    cancelReader()
    throw err
  } finally {
    reader.releaseLock()
    for (const signal of signals) signal?.removeEventListener('abort', cancelReader)
  }
}
