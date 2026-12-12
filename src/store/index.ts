import { continueRecoveredAgentRound } from '../runtime/agentOrchestrator'
import { setAgentRecoveryContinuationHandler } from '../runtime/asyncRecovery'
import { bindAgentConversationPersistence } from './persistence'

bindAgentConversationPersistence()
setAgentRecoveryContinuationHandler(continueRecoveredAgentRound)

export { useStore, deleteImageIfUnreferenced, getPersistedState, getErrorToastMessage, isAgentTask, countSuccessfulOutputImages, type SettingsTab } from './state'
export {
  updateTaskInStore, getCodexCliPromptKey, showCodexCliPrompt,
  taskHasOutputErrors, taskMatchesFilterStatus, taskMatchesSearchQuery, getFilteredGalleryTasks, getTaskApiProfile,
} from './helpers'
export { submitTask, retryTask, reuseConfig, editOutputs, stopBatchPrompts, waitForTaskSettled, type SubmitInput } from '../runtime/taskRunner'
export {
  removeTask, removeMultipleTasks, removeTaskOutput, clearFailedTasks,
  deleteAgentConversation, deleteAgentRoundAndTasks as deleteAgentRound, deleteAgentAssistantMessageAndTasks as deleteAgentAssistantMessage,
} from '../runtime/taskDeletion'
export { submitAgentMessage, retryAgentMessage, editAgentRoundMessage, stopAgentResponse } from '../runtime/agentOrchestrator'
export { createFavoriteCollection, renameFavoriteCollection, updateTasksFavoriteCollections, deleteFavoriteCollection } from '../runtime/favorites'
export {
  initStore, exportData, importData, clearData, setPresetImportedSettings, restoreExplicitPresetConfig, addImageFromFile, createInputImageFromFile, addImageFromUrl,
  type ClearOptions, type ExportOptions, type ImportOptions,
} from '../runtime/dataTransfer'
export {
  syncCloudData, testCloudSyncConnection, cleanupUnusedCloudImages, clearCloudSyncData,
  type CloudSyncOptions, type CloudSyncResult, type CleanupCloudImagesResult, type ClearCloudDataResult,
} from '../runtime/cloudSync'
