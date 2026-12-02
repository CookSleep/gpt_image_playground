import type { AgentConversation, TaskRecord } from '../types'

/** 任务保存图像配置，Agent 回合另存恢复回复所需的文本配置。 */
export function remapProfileHistory(
  tasks: TaskRecord[],
  agentConversations: AgentConversation[],
  resolve: (profileId: string, ...recordIds: string[]) => string | undefined,
) {
  return {
    tasks: tasks.map((task) => {
      const id = task.apiProfileId && resolve(task.apiProfileId, task.id)
      return id && id !== task.apiProfileId ? { ...task, apiProfileId: id } : task
    }),
    agentConversations: agentConversations.map((conversation) => {
      const rounds = conversation.rounds.map((round) => {
        if (!round.textProfile) return round
        const id = resolve(round.textProfile.id, conversation.id, round.id)
        return id && id !== round.textProfile.id ? { ...round, textProfile: { ...round.textProfile, id } } : round
      })
      return rounds.some((round, index) => round !== conversation.rounds[index]) ? { ...conversation, rounds } : conversation
    }),
  }
}
