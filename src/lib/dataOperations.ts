import type { AgentConversation, BatchProgress, TaskRecord } from '../types'
import { useSettingsDataTransfer } from './dataProgress'
import { getTaskRecoveryKind, isTaskActive } from './taskState'

export type DataOperationMode = NonNullable<ReturnType<typeof useSettingsDataTransfer.getState>['mode']>

let dataTransfers = 0

export function hasActiveDataOperations(
  tasks: TaskRecord[],
  agentConversations: AgentConversation[],
  batchProgress?: BatchProgress | null,
) {
  return Boolean(batchProgress)
    || tasks.some(isTaskActive)
    || agentConversations.some((conversation) => conversation.rounds.some((round) => round.status === 'running'))
}

/**
 * 关闭客户端会中断、且重启后无法恢复的操作：无法恢复的运行中任务、运行中的 Agent 轮次、数据操作，
 * 以及批量中尚未开始的提示词（运行中的任务可恢复，但剩余提示词只在内存中，关闭后会丢失）
 */
export function hasInterruptibleOperations(tasks: TaskRecord[], agentConversations: AgentConversation[], batchProgress: BatchProgress | null) {
  return dataTransfers > 0
    || Boolean(batchProgress && batchProgress.started < batchProgress.total)
    || tasks.some((task) => task.status === 'running' && !getTaskRecoveryKind(task))
    || agentConversations.some((conversation) => conversation.rounds.some((round) => round.status === 'running'))
}

/** 记录进行中的数据导入导出、清空、ZIP 打包和图片保存，客户端关闭窗口时据此提示 */
export async function trackDataTransfer<T>(run: () => Promise<T>) {
  dataTransfers++
  try {
    return await run()
  } finally {
    dataTransfers--
  }
}

/** 互斥执行数据导入导出、清空或云同步操作，统一处理占用标记、关窗保护与结束复位 */
export async function runExclusiveDataOperation<T>(
  mode: DataOperationMode,
  run: () => Promise<T>,
  onBusy: () => T,
): Promise<T> {
  if (useSettingsDataTransfer.getState().mode) return onBusy()
  useSettingsDataTransfer.setState({ mode })
  try {
    return await trackDataTransfer(run)
  } finally {
    useSettingsDataTransfer.setState({ mode: null })
  }
}
