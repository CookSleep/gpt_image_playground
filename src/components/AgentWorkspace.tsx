import { useEffect, useMemo, useRef, useState } from 'react'
import type { AgentMessage, AgentRound } from '../types'
import { useStore } from '../store'
import { getActiveAgentRounds, getAgentAssistantMessage, getAgentBranchLeafId, getAgentConversationDisplayTitle } from '../lib/agentConversationState'
import { useVisibleAgentConversations } from '../hooks/usePrivacyMode'
import { TooltipButton as AgentActionButton } from './TooltipButton'
import { AgentConversationSidebar } from './agent/AgentConversationSidebar'
import { AgentMessageItem } from './agent/AgentMessageItem'
import { MOBILE_HEADER_PULL_MAX_OFFSET, useAgentViewport } from './agent/useAgentViewport'
import { ArrowDownIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, EditIcon, SidebarLeftIcon } from './icons'
import { t, useLanguage } from '../lib/i18n'

export default function AgentWorkspace() {
  useLanguage()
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
    const buttonClass = 'p-1 rounded-md hover:bg-fill hover:text-fg transition-colors'
    return (
      <div
        ref={(node) => {
          if (node) branchControls.current.set(key, node)
          else branchControls.current.delete(key)
        }}
        className="inline-flex items-center text-sm font-bold text-fg-faint mr-1"
      >
        <AgentActionButton tooltip={t('agentWorkspace.previousBranch')} className={buttonClass} onClick={() => switchBranch(-1)}>
          <ChevronLeftIcon className="w-4 h-4" />
        </AgentActionButton>
        <span className="px-1 tabular-nums tracking-widest">{index + 1}/{siblings.length}</span>
        <AgentActionButton tooltip={t('agentWorkspace.nextBranch')} className={buttonClass} onClick={() => switchBranch(1)}>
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
          <div className="bg-scrim-strong backdrop-blur-sm text-white rounded-full p-1 mb-2 shadow-lg">
            <ChevronDownIcon className="w-4 h-4" />
          </div>
        </div>
      )}

      <AgentConversationSidebar />

      {/* 对话正文区域 */}
      <section className="min-w-0 flex-1 flex flex-col relative">
        <div className={`sticky top-0 z-20 lg:hidden overflow-hidden transition-all duration-300 ease-in-out ${viewport.mobileTopBarVisible ? 'max-h-16 opacity-100 mb-2' : 'max-h-0 opacity-0 mb-0 pointer-events-none'}`}>
          <div
            className="flex h-14 items-center justify-between border-b border-line bg-chrome/80 px-2 backdrop-blur"
            onTouchStart={viewport.handleHeaderTouchStart}
            onTouchMove={viewport.handleTouchMove}
            onTouchEnd={viewport.handleTouchEnd}
          >
            <AgentActionButton tooltip={t('agentWorkspace.expandConversationList')} onClick={() => setSidebarCollapsed(false)} className="p-2 text-fg-muted hover:text-fg hover:bg-fill rounded-lg transition-colors">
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
              className="text-sm font-semibold text-fg-body truncate flex-1 text-center px-2 hover:bg-fill rounded transition-colors"
            >
              {(conversation && getAgentConversationDisplayTitle(conversation)) || 'Agent'}
            </button>
            <AgentActionButton tooltip={t('common.newChat')} onClick={createConversation} className="p-2 text-fg-muted hover:text-fg hover:bg-fill rounded-lg transition-colors">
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
            <div className="py-20 text-center text-fg-faint">
              <p className="mb-3">{t('agentWorkspace.noAgentChatsYet')}</p>
              <button type="button" onClick={createConversation} className="rounded-lg btn-primary px-4 py-2 transition-colors">{t('agentWorkspace.createChat')}</button>
            </div>
          ) : activeMessages.length === 0 ? (
            <div className="py-20 text-center text-fg-faint">
              <p className="mb-2">{t('agentWorkspace.startANewAgentChat')}</p>
              <p className="text-xs">{t('agentWorkspace.sendAMessageBelowToStartThe')}</p>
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
          className={`fixed bottom-[calc(var(--input-bar-clearance,12rem)+1.5rem)] left-[calc((100%-var(--page-scrollbar-width))/2)] -translate-x-1/2 z-30 flex h-10 w-10 items-center justify-center rounded-full bg-popover backdrop-blur shadow-[0_2px_12px_rgba(0,0,0,0.1)] border border-line text-fg-muted transition-all duration-300 hover:bg-gray-50 hover:text-fg dark:hover:bg-gray-700 ${
            !viewport.isScrolledToBottom && activeMessages.length > 0 ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0 pointer-events-none'
          }`}
          aria-label={t('agentWorkspace.scrollToBottom')}
        >
          <ArrowDownIcon className="h-5 w-5" />
        </button>
      </section>
    </main>
  )
}
