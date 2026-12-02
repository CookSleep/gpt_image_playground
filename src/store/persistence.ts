import type { AgentConversation, TaskRecord } from '../types'
import { commitTaskDeletion, putTask as dbPutTask, replaceAgentConversations, updateAgentConversations } from '../lib/db'
import { getPersistableAgentConversations, getPersistableRawResponsePayload } from '../lib/agentResponseState'
import { normalizeTaskImageMetadata } from '../lib/taskState'
import { getAgentConversationPersistenceState, markAgentConversationMigrationPending, setAgentConversationPersistenceReady, useStore } from './state'

let pendingAgentConversations = new Map<string, AgentConversation | null>()
let replaceAllAgentConversations = false
let agentConversationWrite: Promise<void> | null = null

export function flushAgentConversations(replaceAll = false) {
  if (replaceAll) replaceAllAgentConversations = true
  if (agentConversationWrite) return agentConversationWrite
  agentConversationWrite = Promise.resolve().then(async () => {
    try {
      while (replaceAllAgentConversations || pendingAgentConversations.size) {
        const batch = pendingAgentConversations
        const replace = replaceAllAgentConversations
        pendingAgentConversations = new Map()
        replaceAllAgentConversations = false
        try {
          if (replace) {
            await replaceAgentConversations(getPersistableAgentConversations(useStore.getState().agentConversations))
          } else {
            const changed: AgentConversation[] = []
            const deletedIds: string[] = []
            for (const [id, conversation] of batch) {
              if (conversation) changed.push(conversation)
              else deletedIds.push(id)
            }
            await updateAgentConversations(getPersistableAgentConversations(changed), deletedIds)
          }
        } catch (err) {
          // 写入期间到达的更新优先；失败批次留到下一次保存重试。
          const retry = replaceAllAgentConversations || pendingAgentConversations.size > 0
          pendingAgentConversations = new Map([...batch, ...pendingAgentConversations])
          if (replace) replaceAllAgentConversations = true
          if (!retry) throw err
        }
      }
      const { ready, migrationPending } = getAgentConversationPersistenceState()
      if (ready && migrationPending) {
        markAgentConversationMigrationPending(false)
        useStore.setState({})
      }
    } finally {
      agentConversationWrite = null
    }
  })
  return agentConversationWrite
}

let persistenceBound = false

/** 在加载会话前绑定，读取数据库期间的修改也会进入待写队列。 */
export function bindAgentConversationPersistence() {
  if (persistenceBound) return
  persistenceBound = true
  for (const conversation of useStore.getState().agentConversations) {
    pendingAgentConversations.set(conversation.id, conversation)
  }
  useStore.subscribe((state, previous) => {
    if (state.agentConversations !== previous.agentConversations) {
      const current = state.agentConversations
      const before = previous.agentConversations
      // 流式回复只替换原位置的会话，列表增删或重排时才按 ID 匹配。
      const sameOrder = current.length === before.length && current.every((item, i) => item.id === before[i].id)
      const byId = sameOrder ? null : new Map(before.map((item) => [item.id, item]))
      current.forEach((item, i) => {
        if (item !== (byId ? byId.get(item.id) : before[i])) pendingAgentConversations.set(item.id, item)
        byId?.delete(item.id)
      })
      if (byId) for (const id of byId.keys()) pendingAgentConversations.set(id, null)
    }
    if (getAgentConversationPersistenceState().ready && !agentConversationWrite && (replaceAllAgentConversations || pendingAgentConversations.size)) {
      void flushAgentConversations().catch((err) => console.warn('保存 Agent 会话失败', err))
    }
  })
}

export function initAgentConversationPersistence() {
  setAgentConversationPersistenceReady()
  return flushAgentConversations()
}

export function getPersistableTask(task: TaskRecord): TaskRecord {
  const normalized = normalizeTaskImageMetadata(task)
  const rawResponsePayload = getPersistableRawResponsePayload(normalized.rawResponsePayload)
  return rawResponsePayload === normalized.rawResponsePayload ? normalized : { ...normalized, rawResponsePayload }
}

export function putTask(task: TaskRecord): Promise<IDBValidKey> {
  return dbPutTask(getPersistableTask(task))
}

export async function persistMigratedProfileHistory(tasks: TaskRecord[]) {
  await Promise.all([
    tasks.length ? commitTaskDeletion([], tasks.map(getPersistableTask), []) : undefined,
    flushAgentConversations(),
  ])
}
