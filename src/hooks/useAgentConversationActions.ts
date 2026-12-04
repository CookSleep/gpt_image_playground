import { useEffect, useMemo, useState, type KeyboardEvent, type MouseEvent, type TouchEvent } from 'react'
import { deleteAgentConversation, useStore } from '../store'
import { getAgentConversationTaskIds, getConversationSearchText } from '../lib/agentConversationState'
import { useVisibleAgentConversations } from './usePrivacyMode'

interface UseAgentConversationActionsOptions {
  toastWhenGeneratingTitle?: boolean
  onAfterDelete?: (previousCount: number) => void
}

export function useAgentConversationActions(opts: UseAgentConversationActionsOptions = {}) {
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
    if (convo) setEditingTitle(convo.title)
  }, [editingId, conversations])

  const sortedConversations = useMemo(
    () => [...conversations].sort((a, b) => b.updatedAt - a.updatedAt),
    [conversations],
  )

  const filteredConversations = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase()
    if (!query) return sortedConversations
    return sortedConversations.filter((item) => getConversationSearchText(item).includes(query))
  }, [searchQuery, sortedConversations])

  const startRename = (e: MouseEvent | TouchEvent, id: string, currentTitle: string) => {
    e.stopPropagation()
    if (agentGeneratingTitleIds[id]) {
      if (opts.toastWhenGeneratingTitle) showToast('标题生成中，暂不能修改标题', 'info')
      return
    }
    setEditingId(id)
    setEditingTitle(currentTitle)
  }

  const confirmRename = () => {
    if (editingId && editingTitle.trim() && !agentGeneratingTitleIds[editingId]) {
      renameConversation(editingId, editingTitle.trim())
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
      title: '删除对话',
      message: '确定要删除这个 Agent 对话吗？',
      checkbox: relatedTaskIds.length > 0
        ? {
            label: generatedImageCount > 0
              ? `同时删除对话中生成的图片（${generatedImageCount} 张）和关联任务`
              : `同时删除对话关联任务（${relatedTaskIds.length} 个）`,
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
