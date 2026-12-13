import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react'
import { deleteAgentConversation, useStore } from '../store'
import { getAgentConversationDisplayTitle, getAgentConversationTaskIds, getConversationSearchText } from '../lib/agentConversationState'
import { useVisibleAgentConversations } from './usePrivacyMode'
import { t, useLanguage } from '../lib/i18n'

interface UseAgentConversationActionsOptions {
  toastWhenGeneratingTitle?: boolean
  onAfterDelete?: (previousCount: number) => void
}

export function useAgentConversationActions(opts: UseAgentConversationActionsOptions = {}) {
  const language = useLanguage()
  const conversations = useVisibleAgentConversations()
  const activeConversationId = useStore((s) => s.activeAgentConversationId)
  const setActiveConversationId = useStore((s) => s.setActiveAgentConversationId)
  const renameConversation = useStore((s) => s.renameAgentConversation)
  const setConfirmDialog = useStore((s) => s.setConfirmDialog)
  const showToast = useStore((s) => s.showToast)
  const tasks = useStore((s) => s.tasks)
  const agentGeneratingTitleIds = useStore((s) => s.agentGeneratingTitleIds)
  const editingId = useStore((s) => s.agentEditingConversationId)
  const setEditingId = useStore((s) => s.setAgentEditingConversationId)

  const [editingTitle, setEditingTitle] = useState('')
  const [searchQuery, setSearchQuery] = useState('')

  useEffect(() => {
    if (!editingId) return
    const convo = conversations.find((c) => c.id === editingId)
    if (convo) setEditingTitle(getAgentConversationDisplayTitle(convo))
  }, [editingId, conversations, language])

  const sortedConversations = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations],
  )

  const filteredConversations = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase()
    if (!query) return sortedConversations
    return sortedConversations.filter((item) =>
      getConversationSearchText(item).includes(query)
      || getAgentConversationDisplayTitle(item).toLocaleLowerCase().includes(query),
    )
  }, [language, searchQuery, sortedConversations])

  const startRename = (e: MouseEvent | TouchEvent, id: string, currentTitle: string) => {
    e.stopPropagation()
    if (agentGeneratingTitleIds[id]) {
      if (opts.toastWhenGeneratingTitle) showToast(t('agentConversationActions.waitForTitleGenerationToFinishBefore'), 'info')
      return
    }
    setEditingId(id)
    setEditingTitle(currentTitle)
  }

  const confirmRename = () => {
    const trimmed = editingTitle.trim()
    if (editingId && trimmed && !agentGeneratingTitleIds[editingId]) {
      const convo = conversations.find((c) => c.id === editingId)
      if (!convo || trimmed !== getAgentConversationDisplayTitle(convo)) {
        renameConversation(editingId, trimmed)
      }
    }
    setEditingId(null)
  }

  const handleRenameKeyDown = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter') {
      e.preventDefault()
      confirmRename()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setEditingId(null)
    }
  }

  const requestDelete = (id: string) => {
    const targetConversation = conversations.find((item) => item.id === id) ?? null
    const relatedTaskIds = getAgentConversationTaskIds(targetConversation, tasks, useStore.getState().agentConversations)
    const relatedTaskIdSet = new Set(relatedTaskIds)
    const generatedImageCount = new Set(
      tasks
        .filter((task) => relatedTaskIdSet.has(task.id))
        .flatMap((task) => task.outputImages || []),
    ).size
    const previousCount = conversations.length

    setConfirmDialog({
      title: t('agentConversationActions.deleteChat'),
      message: t('agentConversationActions.deleteThisAgentChat'),
      tone: 'danger',
      checkbox: relatedTaskIds.length > 0
        ? {
            label: generatedImageCount > 0
              ? t('agentConversationActions.alsoDeleteRelatedTasksAndGeneratedImages', { generatedImageCount })
              : t('agentConversationActions.alsoDeleteRelatedTasks', { relatedTaskIdsCount: relatedTaskIds.length }),
            tone: 'danger',
          }
        : undefined,
      awaitAction: true,
      action: async (deleteGeneratedImages = false) => {
        await deleteAgentConversation(id, deleteGeneratedImages)
        opts.onAfterDelete?.(previousCount)
      },
    })
  }

  return {
    conversations,
    activeConversationId,
    setActiveConversationId,
    agentGeneratingTitleIds,
    editingId,
    setEditingId,
    editingTitle,
    setEditingTitle,
    searchQuery,
    setSearchQuery,
    sortedConversations,
    filteredConversations,
    startRename,
    confirmRename,
    handleRenameKeyDown,
    requestDelete,
  }
}
