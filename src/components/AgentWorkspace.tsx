import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentMessage, AgentRound } from '../types'
import { useStore } from '../store'
import { getActiveAgentRounds, getAgentAssistantMessage, getAgentBranchLeafId } from '../lib/agentConversationState'
import { useVisibleAgentConversations } from '../hooks/usePrivacyMode'
import { TooltipButton as AgentActionButton } from './TooltipButton'
import { AgentConversationSidebar } from './agent/AgentConversationSidebar'
import { AgentMessageItem } from './agent/AgentMessageItem'
import { MOBILE_HEADER_PULL_MAX_OFFSET, useAgentViewport } from './agent/useAgentViewport'
import { ArrowDownIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, EditIcon, SidebarLeftIcon } from './icons'

export default function AgentWorkspace() {
  const conversations = useVisibleAgentConversations()
  const conversationsLoaded = useStore((s) => s.agentConversationsLoaded)
  const activeConversationId = useStore((s) => s.activeAgentConversationId)
  const createConversation = useStore((s) => s.createAgentConversation)
  const setActiveConversationId = useStore((s) => s.setActiveAgentConversationId)
  const setSidebarCollapsed = useStore((s) => s.setAgentSidebarCollapsed)
  const appMode = useStore((s) => s.appMode)
  const tasks = useStore((s) => s.tasks)
  const setActiveAgentRoundId = useStore((s) => s.setActiveAgentRoundId)
  const conversation = conversations.find((item) => item.id === activeConversationId) ?? null

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const branchControls = useRef(new Map<string, HTMLElement>())
  const [scrollTarget, setScrollTarget] = useState<string | null>(null)

  useEffect(() => {
    if (appMode !== 'agent') return
    if (!conversationsLoaded) return

    if (conversations.length === 0) {
      createConversation()
    } else if (!conversation) {
      const latest = [...conversations].sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (latest && latest.messages.length === 0) {
        setActiveConversationId(latest.id)
      } else {
        createConversation()
      }
    }
  }, [appMode, conversationsLoaded, conversations, conversation, createConversation, setActiveConversationId])

  const activeRounds = useMemo(
    () => (conversation ? getActiveAgentRounds(conversation) : []),
    [conversation],
  )

  const activeMessages = useMemo(() => {
    if (!conversation) return []
    const messages: AgentMessage[] = []
    for (const round of activeRounds) {
      const userMessage = conversation.messages.find((message) => message.id === round.userMessageId)
      if (userMessage) messages.push(userMessage)
      const assistantMessage = getAgentAssistantMessage(conversation, round)
      if (assistantMessage) messages.push(assistantMessage)
    }
    return messages
  }, [activeRounds, conversation])

  const viewport = useAgentViewport({
    conversationId: conversation?.id ?? null,
    activeMessages,
    activeRounds,
  })

  useEffect(() => {
    if (!scrollTarget) return
    const id = window.requestAnimationFrame(() => {
      branchControls.current.get(scrollTarget)?.scrollIntoView({ block: 'center' })
      setScrollTarget(null)
    })
    return () => window.cancelAnimationFrame(id)
  }, [activeMessages, scrollTarget])

  const renderBranchControls = (round: AgentRound, role: AgentMessage['role'], siblings: AgentRound[]) => {
    if (!conversation || siblings.length < 2) return null
    const index = siblings.findIndex((item) => item.id === round.id)
    const switchBranch = (direction: -1 | 1) => {
      const next = siblings[(index + direction + siblings.length) % siblings.length]
      setActiveAgentRoundId(conversation.id, getAgentBranchLeafId(conversation, next.id))
      setScrollTarget(`${role}:${next.id}`)
    }
    const key = `${role}:${round.id}`
    const buttonClass = 'p-1 rounded-md hover:bg-gray-200/50 dark:hover:bg-white/10 hover:text-gray-800 dark:hover:text-gray-200 transition-colors'
    return (
      <div
        ref={(node) => {
          if (node) branchControls.current.set(key, node)
          else branchControls.current.delete(key)
        }}
        className="inline-flex items-center text-sm font-bold text-gray-400 dark:text-gray-500 mr-1"
      >
        <AgentActionButton tooltip="上一分支" className={buttonClass} onClick={() => switchBranch(-1)}>
          <ChevronLeftIcon className="w-4 h-4" />
        </AgentActionButton>
        <span className="px-1 tabular-nums tracking-widest">{index + 1}/{siblings.length}</span>
        <AgentActionButton tooltip="下一分支" className={buttonClass} onClick={() => switchBranch(1)}>
          <ChevronRightIcon className="w-4 h-4" />
        </AgentActionButton>
      </div>
    )
  }

  return (
    <main
      data-agent-workspace
      className="safe-area-x mx-auto flex min-h-[calc(100vh-100px)] flex-col lg:flex-row max-w-7xl lg:gap-3 px-3 lg:px-0 relative overflow-visible transition-all duration-300"
    >
      {/* 下拉展示顶栏指示器 */}
      {viewport.pullDownOffset > 0 && !viewport.agentMobileHeaderVisible && (
        <div
          className="fixed top-0 left-0 right-0 z-50 flex justify-center items-end pointer-events-none sm:hidden"
          style={{ height: `${viewport.pullDownOffset + 10}px`, opacity: viewport.pullDownOffset / MOBILE_HEADER_PULL_MAX_OFFSET }}
        >
          <div className="bg-black/60 backdrop-blur-sm text-white rounded-full p-1 mb-2 shadow-lg">
            <ChevronDownIcon className="w-4 h-4" />
          </div>
        </div>
      )}

      <AgentConversationSidebar />

      {/* 对话正文区域 */}
      <section className="min-w-0 flex-1 flex flex-col relative">
        <div className={`sticky top-0 z-20 lg:hidden overflow-hidden transition-all duration-300 ease-in-out ${viewport.mobileTopBarVisible ? 'max-h-16 opacity-100 mb-2' : 'max-h-0 opacity-0 mb-0 pointer-events-none'}`}>
          <div
            className="flex h-14 items-center justify-between border-b border-gray-200 bg-white/80 px-2 backdrop-blur dark:border-white/[0.08] dark:bg-gray-950/80"
            onTouchStart={viewport.handleHeaderTouchStart}
            onTouchMove={viewport.handleTouchMove}
            onTouchEnd={viewport.handleTouchEnd}
          >
            <AgentActionButton tooltip="展开对话列表" onClick={() => setSidebarCollapsed(false)} className="p-2 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/[0.04] rounded-lg transition-colors">
              <SidebarLeftIcon className="w-5 h-5" />
            </AgentActionButton>
            <button
              type="button"
              onClick={() => {
                setSidebarCollapsed(false)
                if (conversation) {
                  useStore.getState().setAgentEditingConversationId(conversation.id)
                }
              }}
              className="text-sm font-semibold text-gray-700 dark:text-gray-300 truncate flex-1 text-center px-2 hover:bg-gray-100 dark:hover:bg-white/[0.04] rounded transition-colors"
            >
              {conversation?.title || 'Agent'}
            </button>
            <AgentActionButton tooltip="新对话" onClick={createConversation} className="p-2 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-white/[0.04] rounded-lg transition-colors">
              <EditIcon className="w-5 h-5" />
            </AgentActionButton>
          </div>
        </div>

        <div
          ref={scrollContainerRef}
          className="flex-1 space-y-4 overflow-visible pb-[calc(var(--input-bar-clearance,12rem)+1.5rem)] px-1 lg:pt-14 lg:px-4"
          onTouchStart={viewport.handleTouchStart}
          onTouchMove={viewport.handleTouchMove}
          onTouchEnd={viewport.handleTouchEnd}
        >
          {!conversation ? (
            <div className="py-20 text-center text-gray-400">
              <p className="mb-3">还没有 Agent 对话</p>
              <button type="button" onClick={createConversation} className="rounded-lg bg-blue-500 px-4 py-2 text-white hover:bg-blue-600 transition-colors">创建对话</button>
            </div>
          ) : activeMessages.length === 0 ? (
            <div className="py-20 text-center text-gray-400">
              <p className="mb-2">开始新的 Agent 对话</p>
              <p className="text-xs">在底部输入框发送消息即可创建第一轮对话。</p>
            </div>
          ) : (
            activeMessages.map((message, index) => {
              const round = conversation.rounds.find((item) => item.id === message.roundId)
              return (
                <AgentMessageItem
                  key={message.id}
                  conversation={conversation}
                  message={message}
                  round={round}
                  hasNextSameRound={Boolean(round && activeMessages[index + 1]?.roundId === round.id)}
                  tasks={tasks}
                  renderBranchControls={renderBranchControls}
                />
              )
            })
          )}
          <div ref={viewport.bottomSentinelRef} aria-hidden="true" />
        </div>

        <button
          onClick={viewport.scrollToAgentBottom}
          className={`fixed bottom-[calc(var(--input-bar-clearance,12rem)+1.5rem)] left-[calc((100%-var(--page-scrollbar-width))/2)] -translate-x-1/2 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-white/90 backdrop-blur shadow-[0_2px_12px_rgba(0,0,0,0.1)] border border-gray-200/50 text-gray-500 transition-all duration-300 hover:bg-gray-50 hover:text-gray-800 dark:border-white/[0.08] dark:bg-gray-800/90 dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-gray-200 ${
            !viewport.isScrolledToBottom && activeMessages.length > 0 ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0 pointer-events-none'
          }`}
          aria-label="滚动到底部"
        >
          <ArrowDownIcon className="h-5 w-5" />
        </button>
      </section>
    </main>
  )
}
