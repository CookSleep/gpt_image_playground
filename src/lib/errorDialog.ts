import { isRecord } from './isRecord'

export function createErrorDialog(title: string, error: unknown, fallback = title) {
  const detail = isRecord(error) ? error.message : error
  const message = (typeof detail === 'string' && detail.trim()) || fallback
  return {
    title,
    message: /[！？!?]$/.test(message) ? message : message.replace(/[.。]*$/, '。'),
    icon: 'error' as const,
    confirmText: '我知道了',
    showCancel: false,
  }
}
