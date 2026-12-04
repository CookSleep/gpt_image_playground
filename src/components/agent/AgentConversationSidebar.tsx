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
        <div className="fixed inset-0 z-40 bg-backdrop lg:hidden" onClick={() => setSidebarCollapsed(true)} />
      )}

      <aside className={`fixed inset-y-0 left-0 z-50 flex w-4/5 max-w-[320px] flex-col border-r border-line bg-white/95 shadow-2xl backdrop-blur transition-transform duration-300 dark:bg-gray-950/95 lg:hidden ${!sidebarCollapsed ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="pl-[max(1rem,env(safe-area-inset-left))] flex h-full min-h-0 w-full flex-col">
          <div className="safe-area-top shrink-0">
            <div className="flex h-14 items-center justify-between gap-2 px-4">
              <AgentActionButton tooltip="折叠左侧边栏" onClick={() => setSidebarCollapsed(true)} wrapperClassName="relative inline-flex lg:hidden" className="p-2 -ml-2 text-fg-muted hover:text-fg rounded-lg transition-colors">
                <SidebarLeftIcon className="w-5 h-5" />
              </AgentActionButton>
              <AgentActionButton tooltip="新对话" onClick={createConversation} className="p-2 -mr-2 text-fg-muted hover:text-fg lg:hover:bg-fill rounded-lg transition-colors">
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
              className="w-full rounded-xl border border-transparent bg-fill px-3 py-2 text-sm text-fg outline-none transition-colors placeholder:text-fg-faint focus:border-blue-300 focus:bg-white dark:focus:border-blue-500/50 dark:focus:bg-white/[0.07]"
            />
          </div>
          <div className="space-y-1 overflow-y-auto flex-1 px-4 pb-4">
            {filteredConversations.length === 0 && (
              <div className="px-2 py-8 text-center text-sm text-fg-faint">没有找到匹配的聊天</div>
            )}
            {filteredConversations.map((item) => {
              const isGeneratingTitle = Boolean(agentGeneratingTitleIds[item.id])
              return (
                <div
                  key={item.id}
                  data-agent-conversation-item
                  className="group flex h-14 items-center gap-2 rounded-lg px-2 hover:bg-fill"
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
                        className="h-7 flex-1 input-inline text-sm leading-7 min-w-0"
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
                      <div className={`truncate ${item.id === activeConversationId ? 'font-semibold text-fg' : 'text-fg-body'}`}>{item.title}</div>
                      <div className="text-xs text-fg-faint">{formatTime(item.updatedAt)}</div>
                    </button>
                  )}
                  <div className={`flex shrink-0 items-center gap-1 overflow-hidden transition-all duration-150 ${editingId === item.id ? 'w-6 opacity-100' : `group-hover:w-[4.5rem] group-hover:opacity-100 group-focus-within:w-[4.5rem] group-focus-within:opacity-100 ${conversationActionsId === item.id ? 'w-[4.5rem] opacity-100' : 'w-0 opacity-0'}`}`}>
                    {editingId === item.id ? (
                      <AgentActionButton
                        tooltip="确认"
                        onClick={(e) => e.stopPropagation()}
                        onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); confirmRename() }}
                        className="p-1.5 hover:bg-fill-hover rounded-md text-green-500 hover:text-green-600 transition-colors"
                      >
                        <CheckIcon className="w-4 h-4" />
                      </AgentActionButton>
                    ) : (
                      <>
                        <AgentActionButton tooltip="编辑标题" className="p-1.5 text-fg-faint hover:text-fg-body disabled:text-fg-disabled disabled:hover:text-fg-disabled disabled:cursor-not-allowed" onClick={(e) => startRename(e, item.id, item.title)} disabled={isGeneratingTitle}>
                          <EditIcon className="w-4 h-4" />
                        </AgentActionButton>
                        <AgentActionButton tooltip="删除" className="p-1.5 text-fg-faint hover:text-red-600" onClick={(e) => { e.stopPropagation(); requestDelete(item.id) }}>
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
