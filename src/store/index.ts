import { deleteCachedImage } from '../lib/imageCache'
import { agentRuntime, getAgentRoundControllerKey, stopAgentImageTasks } from '../runtime/agentHelpers'
import { continueRecoveredAgentRound } from '../runtime/agentOrchestrator'
import { setAgentRecoveryContinuationHandler } from '../runtime/asyncRecovery'
import { deleteAgentAssistantMessageAndTasks, deleteAgentRoundAndTasks, removeMultipleTasks } from '../runtime/taskDeletion'
import { deleteImageIfUnreferenced, endBatch } from './helpers'
import { bindAgentConversationPersistence, persistMigratedProfileHistory } from './persistence'
import { registerStoreRuntimeHooks } from './state'

bindAgentConversationPersistence()
registerStoreRuntimeHooks({
  persistMigratedProfileHistory,
  deleteAgentRound: deleteAgentRoundAndTasks,
  deleteAgentAssistantMessage: deleteAgentAssistantMessageAndTasks,
  onAgentConversationDeleted(conversation, tasks) {
    agentRuntime.preparingAgentConversations.delete(conversation.id)
    agentRuntime.queuedAgentRecoveries.delete(conversation.id)
    for (const round of conversation.rounds) {
      agentRuntime.agentRoundControllers.get(getAgentRoundControllerKey(conversation.id, round.id))?.abort()
    }
    stopAgentImageTasks(tasks)
  },
  removeMultipleTasks,
  getPreparingConversations: () => agentRuntime.preparingAgentConversations,
  stopActiveBatch: endBatch,
  deleteImageIfUnreferenced,
  deleteCachedImage,
})
setAgentRecoveryContinuationHandler(continueRecoveredAgentRound)

export { useStore, getPersistedState, getErrorToastMessage, isAgentTask, countSuccessfulOutputImages, type SettingsTab } from './state'
export {
  updateTaskInStore, deleteImageIfUnreferenced, getCodexCliPromptKey, showCodexCliPrompt,
  taskHasOutputErrors, taskMatchesFilterStatus, taskMatchesSearchQuery, getTaskApiProfile,
} from './helpers'
export { submitTask, retryTask, reuseConfig, editOutputs, stopBatchPrompts, waitForTaskSettled, type SubmitInput } from '../runtime/taskRunner'
export { removeTask, removeMultipleTasks, removeTaskOutput, clearFailedTasks } from '../runtime/taskDeletion'
export { submitAgentMessage, retryAgentMessage, editAgentRoundMessage, stopAgentResponse } from '../runtime/agentOrchestrator'
export { createFavoriteCollection, renameFavoriteCollection, updateTasksFavoriteCollections, deleteFavoriteCollection } from '../runtime/favorites'
export {
  initStore, exportData, importData, clearData, restoreExplicitPresetConfig, addImageFromFile, createInputImageFromFile, addImageFromUrl,
  type ClearOptions, type ExportOptions, type ImportOptions,
} from '../runtime/dataTransfer'
export {
  syncCloudData, testCloudSyncConnection, cleanupUnusedCloudImages, clearCloudSyncData,
  type CloudSyncOptions, type CloudSyncResult, type CleanupCloudImagesResult, type ClearCloudDataResult,
} from '../runtime/cloudSync'
