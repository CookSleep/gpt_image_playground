import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { useStore } from '../../store'
import { useAgentConversationActions } from '../../hooks/useAgentConversationActions'
import { TooltipButton as AgentActionButton } from '../TooltipButton'
import { CheckIcon, EditIcon, SidebarLeftIcon, TrashIcon } from '../icons'

function formatTime(value: number) {
  return new Date(value).toLocaleString()
}

export function AgentConversationSidebar() {
  const sidebarCollapsed = useStore((s) => s.agentSidebarCollapsed)
  const setSidebarCollapsed = useStore((s) => s.setAgentSidebarCollapsed)
  const createConversation = useStore((s) => s.createAgentConversation)
  const {
    activeConversationId,
    setActiveConversationId,
    agentGeneratingTitleIds,
    editingId,
    setEditingId,
    editingTitle,
    setEditingTitle,
    searchQuery,
    setSearchQuery,
    filteredConversations,
    startRename,
    confirmRename,
    handleRenameKeyDown,
    requestDelete,
  } = useAgentConversationActions({ toastWhenGeneratingTitle: true })

  const [conversationActionsId, setConversationActionsId] = useState<string | null>(null)
  const longPressTimerRef = useRef<number | null>(null)

  useEffect(() => {
    if (sidebarCollapsed) setEditingId(null)
  }, [sidebarCollapsed, setEditingId])

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current == null) return
    window.clearTimeout(longPressTimerRef.current)
    longPressTimerRef.current = null
  }

  useEffect(() => clearLongPressTimer, [])

  const handlePointerDown = (id: string, e: ReactPointerEvent) => {
    if (e.pointerType === 'mouse') return
    clearLongPressTimer()
    longPressTimerRef.current = window.setTimeout(() => {
      setConversationActionsId(id)
      longPressTimerRef.current = null
    }, 450)
  }

  const handleSelect = (id: string) => {
    setActiveConversationId(id)
    if (conversationActionsId && conversationActionsId !== id) setConversationActionsId(null)
  }

  useEffect(() => {
    if (!conversationActionsId) return

    const handleDocumentPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (target?.closest('[data-agent-conversation-item]')) return
      setConversationActionsId(null)
    }

    document.addEventListener('pointerdown', handleDocumentPointerDown, { capture: true })
    return () => document.removeEventListener('pointerdown', handleDocumentPointerDown, { capture: true })
  }, [conversationActionsId])

  return (
    <>
      {!sidebarCollapsed && (
        <div className="fixed inset-0 z-40 bg-black/50 lg:hidden" onClick={() => setSidebarCollapsed(true)} />
      )}

      <aside className={`fixed inset-y-0 left-0 z-50 flex w-4/5 max-w-[320px] flex-col border-r border-gray-200 bg-white/95 shadow-2xl backdrop-blur transition-transform duration-300 dark:border-white/[0.08] dark:bg-gray-950/95 lg:hidden ${!sidebarCollapsed ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="pl-[max(1rem,env(safe-area-inset-left))] flex h-full min-h-0 w-full flex-col">
          <div className="safe-area-top shrink-0">
            <div className="flex h-14 items-center justify-between gap-2 px-4">
              <AgentActionButton tooltip="折叠左侧边栏" onClick={() => setSidebarCollapsed(true)} wrapperClassName="relative inline-flex lg:hidden" className="p-2 -ml-2 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 rounded-lg transition-colors">
                <SidebarLeftIcon className="w-5 h-5" />
              </AgentActionButton>
              <AgentActionButton tooltip="新对话" onClick={createConversation} className="p-2 -mr-2 text-gray-500 hover:text-gray-800 dark:hover:text-gray-200 lg:hover:bg-gray-100 lg:dark:hover:bg-white/[0.04] rounded-lg transition-colors">
                <EditIcon className="w-5 h-5" />
              </AgentActionButton>
            </div>
          </div>
          <div className="shrink-0 px-4 pb-3">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索聊天..."
              className="w-full rounded-xl border border-transparent bg-black/[0.04] px-3 py-2 text-sm text-gray-900 outline-none transition-colors placeholder:text-gray-400 focus:border-blue-400 focus:bg-white dark:bg-white/[0.06] dark:text-white dark:focus:border-blue-400 dark:focus:bg-white/[0.07]"
            />
          </div>
          <div className="space-y-1 overflow-y-auto flex-1 px-4 pb-4">
            {filteredConversations.length === 0 && (
              <div className="px-2 py-8 text-center text-sm text-gray-400">没有找到匹配的聊天</div>
            )}
            {filteredConversations.map((item) => {
              const isGeneratingTitle = Boolean(agentGeneratingTitleIds[item.id])
              return (
                <div
                  key={item.id}
                  data-agent-conversation-item
                  className="group flex h-14 items-center gap-2 rounded-lg px-2 hover:bg-gray-100 dark:hover:bg-white/[0.04]"
                  onPointerDown={(e) => handlePointerDown(item.id, e)}
                  onPointerUp={clearLongPressTimer}
                  onPointerCancel={clearLongPressTimer}
                  onPointerLeave={clearLongPressTimer}
                  onContextMenu={(e) => {
                    if (conversationActionsId === item.id) e.preventDefault()
                  }}
                >
                  {editingId === item.id ? (
                    <div className="min-w-0 flex-1 flex flex-col justify-center h-[38px]">
                      <input
                        type="text"
                        className="h-7 flex-1 bg-white dark:bg-black/20 border border-blue-400/50 dark:border-white/20 rounded px-1.5 py-0 text-sm leading-7 outline-none text-gray-900 dark:text-white focus:border-blue-500 dark:focus:border-white/40 shadow-sm min-w-0"
                        value={editingTitle}
                        onChange={(e) => setEditingTitle(e.target.value)}
                        onKeyDown={handleRenameKeyDown}
                        onClick={(e) => e.stopPropagation()}
                        autoFocus
                        onBlur={confirmRename}
                      />
                    </div>
                  ) : (
                    <button type="button" className="min-w-0 flex-1 text-left" onClick={() => handleSelect(item.id)}>
                      <div className={`truncate ${item.id === activeConversationId ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-300'}`}>{item.title}</div>
                      <div className="text-xs text-gray-400">{formatTime(item.updatedAt)}</div>
                    </button>
                  )}
                  <div className={`flex shrink-0 items-center gap-1 overflow-hidden transition-all duration-150 ${editingId === item.id ? 'w-6 opacity-100' : `group-hover:w-[4.5rem] group-hover:opacity-100 group-focus-within:w-[4.5rem] group-focus-within:opacity-100 ${conversationActionsId === item.id ? 'w-[4.5rem] opacity-100' : 'w-0 opacity-0'}`}`}>
                    {editingId === item.id ? (
                      <AgentActionButton
                        tooltip="确认"
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); confirmRename() }}
                        className="p-1.5 hover:bg-gray-200 dark:hover:bg-white/10 rounded-md text-green-500 hover:text-green-600 transition-colors"
                      >
                        <CheckIcon className="w-4 h-4" />
                      </AgentActionButton>
                    ) : (
                      <>
                        <AgentActionButton tooltip="编辑标题" className="p-1.5 text-gray-400 hover:text-gray-700 disabled:text-gray-300 disabled:hover:text-gray-300 disabled:cursor-not-allowed dark:hover:text-gray-200 dark:disabled:text-gray-600 dark:disabled:hover:text-gray-600" onClick={(e) => startRename(e, item.id, item.title)} disabled={isGeneratingTitle}>
                          <EditIcon className="w-4 h-4" />
                        </AgentActionButton>
                        <AgentActionButton tooltip="删除" className="p-1.5 text-gray-400 hover:text-red-600" onClick={(e) => { e.stopPropagation(); requestDelete(item.id) }}>
                          <TrashIcon className="w-4 h-4" />
                        </AgentActionButton>
                      </>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      </aside>
    </>
  )
}
