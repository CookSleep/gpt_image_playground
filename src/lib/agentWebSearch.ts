import type { ResponsesOutputItem } from '../types'
import { isRecord } from './isRecord'

export interface AgentWebSearchCallSummary {
  id?: string
  status?: string
  actionType: string
}

export interface AgentWebSearchStatus {
  text: string
  completed: boolean
}

function getStringValue(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key]
  return typeof value === 'string' && value.trim() ? value : undefined
}

function getWebSearchActionType(action: unknown) {
  if (typeof action === 'string' && action.trim()) return action
  if (!isRecord(action)) return 'search'
  return getStringValue(action, 'type') ?? 'search'
}

function getRunningStatusText(actionType: string) {
  if (actionType === 'open_page') return '正在读取网页'
  if (actionType === 'find_in_page') return '正在查找内容'
  return '正在搜索网页'
}

export function collectWebSearchCalls(output: ResponsesOutputItem[] | undefined): AgentWebSearchCallSummary[] {
  return (output ?? [])
    .filter((item) => item.type === 'web_search_call')
    .map((item) => ({
      ...(item.id ? { id: item.id } : {}),
      ...(item.status ? { status: item.status } : {}),
      actionType: getWebSearchActionType(item.action),
    }))
}

export function getWebSearchStatusForCalls(calls: AgentWebSearchCallSummary[]): AgentWebSearchStatus | null {
  const latestCall = calls[calls.length - 1]
  if (!latestCall) return null
  if (calls.some((call) => call.status === 'failed')) return { text: '搜索失败', completed: true }
  const completed = calls.every((call) => call.status === 'completed')
  return {
    text: completed ? '完成搜索' : getRunningStatusText(latestCall.actionType),
    completed,
  }
}
