import type { AgentConversation, AgentInputDraft, InputImage, TaskRecord } from '../types'
import { getPrivacySnapshotImageIds, type PrivacyModeState } from './privacyMode'

type ImageReferenceState = {
  tasks: TaskRecord[]
  inputImages: InputImage[]
  galleryInputDraft: AgentInputDraft | null
  agentInputDrafts: Record<string, AgentInputDraft>
  agentConversations: AgentConversation[]
  privacyMode: PrivacyModeState | null
}

export const TASK_IMAGE_ROLES = ['output', 'orig', 'partial', 'input', 'maskTarget', 'mask', 'markup'] as const
export type TaskImageRole = typeof TASK_IMAGE_ROLES[number]

export function getTaskImageIdsByRole(task: TaskRecord, role: TaskImageRole): string[] {
  switch (role) {
    case 'output': return task.outputImages ?? []
    case 'orig': return task.transparentOriginalImages ?? []
    case 'partial': return task.streamPartialImageIds ?? []
    case 'input': return task.inputImageIds ?? []
    case 'maskTarget': return task.maskTargetImageId ? [task.maskTargetImageId] : []
    case 'mask': return task.maskImageId ? [task.maskImageId] : []
    case 'markup': return task.markupImageId ? [task.markupImageId] : []
  }
}

export function addTaskReferencedImageIds(ids: Set<string>, task: TaskRecord) {
  for (const role of TASK_IMAGE_ROLES) {
    for (const id of getTaskImageIdsByRole(task, role)) {
      if (id) ids.add(id)
    }
  }
}

export function addConversationReferencedImageIds(ids: Set<string>, conversation: AgentConversation) {
  for (const item of [...conversation.rounds, ...conversation.messages]) {
    for (const id of item.inputImageIds ?? []) ids.add(id)
    if (item.maskTargetImageId) ids.add(item.maskTargetImageId)
    if (item.maskImageId) ids.add(item.maskImageId)
  }
}

export function collectReferencedImageIds(tasks: TaskRecord[], conversations: AgentConversation[] = []): Set<string> {
  const ids = new Set<string>()
  for (const task of tasks) addTaskReferencedImageIds(ids, task)
  for (const conversation of conversations) addConversationReferencedImageIds(ids, conversation)
  return ids
}

export function getReferencedImageIds(state: ImageReferenceState) {
  const ids = new Set(getPrivacySnapshotImageIds(state.privacyMode))
  for (const task of state.tasks) addTaskReferencedImageIds(ids, task)
  const inputs = [state.inputImages, state.galleryInputDraft?.inputImages ?? [], ...Object.values(state.agentInputDrafts).map((draft) => draft.inputImages)]
  for (const images of inputs) {
    for (const img of images) {
      ids.add(img.id)
      if (img.markupImageId) ids.add(img.markupImageId)
    }
  }
  for (const conversation of state.agentConversations) {
    addConversationReferencedImageIds(ids, conversation)
  }
  return ids
}
