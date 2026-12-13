import { useCallback, useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { TaskRecord } from '../types'
import { getRoundTaskSlots } from '../lib/agentAssistantBlocks'
import { isPrivacyHiddenConversation, isPrivacyHiddenTask } from '../lib/privacyMode'
import { useStore } from '../store'
import { useFilteredGalleryTasks } from './useFilteredGalleryTasks'

const EMPTY_TASKS: TaskRecord[] = []

export interface UseTaskNavigationOptions {
  active: boolean
  currentTaskId: string | null
  onlyWithImages?: boolean
  onSelectTask?: (task: TaskRecord) => void
}

export function useTaskNavigation({
  active,
  currentTaskId,
  onlyWithImages = false,
  onSelectTask,
}: UseTaskNavigationOptions) {
  const showTaskNavigationBar = useStore((s) => s.settings.showTaskNavigationBar)
  const detailTaskSource = useStore((s) => s.detailTaskSource)
  const setDetailTaskId = useStore((s) => s.setDetailTaskId)

  const navActive = Boolean(active && showTaskNavigationBar && detailTaskSource)
  const galleryTasks = useFilteredGalleryTasks(navActive && detailTaskSource?.type === 'gallery')

  const agentRoundActive = navActive && detailTaskSource?.type === 'agent-round'
  const agentState = useStore(useShallow((s) => (agentRoundActive ? {
    tasks: s.tasks,
    privacyMode: s.privacyMode,
    agentConversations: s.agentConversations,
  } : null)))

  const agentRoundTasks = useMemo(() => {
    if (!agentState || detailTaskSource?.type !== 'agent-round') return EMPTY_TASKS
    const conversation = agentState.agentConversations.find((item) => item.id === detailTaskSource.conversationId)
    if (!conversation || isPrivacyHiddenConversation(agentState.privacyMode, conversation)) return EMPTY_TASKS
    const round = conversation.rounds.find((item) => item.id === detailTaskSource.roundId) ?? null
    if (!round) return EMPTY_TASKS

    const visibleTasks = agentState.privacyMode
      ? agentState.tasks.filter((task) => !isPrivacyHiddenTask(agentState.privacyMode, task))
      : agentState.tasks
    const seen = new Set<string>()
    const result: TaskRecord[] = []
    for (const slot of getRoundTaskSlots(round, visibleTasks)) {
      if (!slot.task || seen.has(slot.task.id)) continue
      seen.add(slot.task.id)
      result.push(slot.task)
    }
    return result
  }, [agentState, detailTaskSource])

  const baseTasks = !navActive
    ? EMPTY_TASKS
    : detailTaskSource?.type === 'gallery'
      ? galleryTasks
      : agentRoundTasks

  const tasks = useMemo(
    () => (onlyWithImages ? baseTasks.filter((task) => task.outputImages.length > 0) : baseTasks),
    [baseTasks, onlyWithImages],
  )

  const currentIndex = currentTaskId ? tasks.findIndex((item) => item.id === currentTaskId) : -1
  const enabled = Boolean(navActive && tasks.length > 1 && currentIndex >= 0)

  const navigate = useCallback((step: -1 | 1) => {
    if (!enabled || !detailTaskSource) return
    const next = tasks[(currentIndex + step + tasks.length) % tasks.length]
    if (!next) return
    if (onSelectTask) {
      onSelectTask(next)
      return
    }
    setDetailTaskId(next.id, detailTaskSource, 0)
  }, [enabled, detailTaskSource, tasks, currentIndex, onSelectTask, setDetailTaskId])

  return { enabled, tasks, currentIndex, navigate }
}
