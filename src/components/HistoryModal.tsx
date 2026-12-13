import { useEffect, useRef, type RefObject } from 'react'
import { useStore } from '../store'
import type { AgentConversation } from '../types'
import { useAgentConversationActions } from '../hooks/useAgentConversationActions'
import { getAgentConversationDisplayTitle } from '../lib/agentConversationState'
import { CheckIcon, CloseIcon, EditIcon, TrashIcon } from './icons'
import { TooltipButton } from './TooltipButton'
import { t, useLanguage, type Language } from '../lib/i18n'

function formatTime(value: number) {
  const date = new Date(value)
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000
  const dayOfWeek = now.getDay() || 7
  const startOfWeek = startOfToday - (dayOfWeek - 1) * 24 * 60 * 60 * 1000
  const time = date.getTime()
  if (time >= startOfToday) return t('historyModal.today')
  if (time >= startOfYesterday) return t('historyModal.yesterday')
  if (time >= startOfWeek) return t('historyModal.thisWeek')
  return t('historyModal.earlier')
}

function formatDetailTime(value: number, language: Language) {
  const date = new Date(value)
  const now = new Date()
  const sameYear = date.getFullYear() === now.getFullYear()
  const formatter = new Intl.DateTimeFormat(language, {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
  const formatted = formatter.format(date)
  return language === 'zh-CN' ? formatted.replace(/\//g, '-') : formatted
}

type HistoryModalProps = {
  onClose: () => void
  ignoreOutsideClickRef?: RefObject<HTMLElement | null>
}

export default function HistoryModal({ onClose, ignoreOutsideClickRef }: HistoryModalProps) {
  const language = useLanguage()
  const confirmDialogOpen = useStore((s) => Boolean(s.confirmDialog))
  const setAppMode = useStore((s) => s.setAppMode)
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
  } = useAgentConversationActions({
    onAfterDelete: (previousCount) => {
      if (previousCount <= 1) onClose()
    },
  })

  useEffect(() => () => {
    setEditingId(null)
  }, [setEditingId])

  const handleSelect = (id: string) => {
    if (editingId) return
    setAppMode('agent')
    setActiveConversationId(id)
    onClose()
  }

  const modalRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const handleInteract = (e: MouseEvent | TouchEvent) => {
      if (confirmDialogOpen) return
      if (ignoreOutsideClickRef?.current?.contains(e.target as Node)) return
      if (modalRef.current && !modalRef.current.contains(e.target as Node)) {
        onClose()
      }
    }
    document.addEventListener('mousedown', handleInteract, { capture: true })
    document.addEventListener('touchstart', handleInteract, { capture: true })
    return () => {
      document.removeEventListener('mousedown', handleInteract, { capture: true })
      document.removeEventListener('touchstart', handleInteract, { capture: true })
    }
  }, [confirmDialogOpen, ignoreOutsideClickRef, onClose])

  const groups: Record<string, AgentConversation[]> = {}
  for (const c of filteredConversations) {
    const timeLabel = formatTime(c.updatedAt)
    if (!groups[timeLabel]) groups[timeLabel] = []
    groups[timeLabel].push(c)
  }

  return (
    <div
      ref={modalRef}
      className="absolute top-12 left-0 w-80 sm:w-96 max-w-[calc(100vw-2rem)] max-h-[70vh] bg-popover backdrop-blur-xl rounded-xl shadow-2xl overflow-hidden flex flex-col border border-line z-50 text-fg animate-dropdown-down"
    >
      <div className="flex items-center justify-between p-3 border-b border-line shrink-0">
        <input
          type="text"
          placeholder={t('common.searchChats')}
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          className="flex-1 bg-transparent border-none outline-none text-sm px-2 text-fg placeholder-gray-400"
        />
        <TooltipButton tooltip={t('common.close')} onClick={onClose} className="p-1 hover:bg-fill rounded-lg text-fg-muted transition-colors">
          <CloseIcon className="w-4 h-4" />
        </TooltipButton>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1 overscroll-contain">
        {filteredConversations.length === 0 && (
          <div className="px-3 py-8 text-center text-sm text-fg-muted">{t('common.noMatchingChats')}</div>
        )}

        {Object.entries(groups).map(([label, items]) => (
          <div key={label}>
            <div className="mt-4 mb-1 px-3 text-xs font-medium text-fg-muted">{label}</div>
            {items.map((c) => (
              <div
                key={c.id}
                className="group flex h-14 items-center justify-between gap-2 rounded-lg px-3 hover:bg-fill transition-colors cursor-pointer"
                onClick={() => handleSelect(c.id)}
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <svg className="w-4 h-4 shrink-0 opacity-80" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" />
                  </svg>
                  {editingId === c.id ? (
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
                  ) : (
                    <div className="min-w-0 flex-1">
                      <div className={`text-sm truncate ${c.id === activeConversationId ? 'text-fg font-medium' : 'text-fg-secondary'}`}>
                        {getAgentConversationDisplayTitle(c)}
                      </div>
                      <div className="hidden sm:block mt-0.5 text-[11px] leading-none text-fg-muted">
                        {formatDetailTime(c.updatedAt, language)}
                      </div>
                    </div>
                  )}
                </div>
                <div className={`flex shrink-0 items-center justify-end gap-1 overflow-hidden transition-all duration-150 ${editingId === c.id ? 'w-7 opacity-100' : 'w-0 opacity-0 group-hover:w-16 group-hover:opacity-100 group-focus-within:w-16 group-focus-within:opacity-100'}`}>
                  {editingId === c.id ? (
                    <TooltipButton
                      tooltip={t('common.confirm')}
                      onClick={(e) => e.stopPropagation()}
                      onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); confirmRename() }}
                      className="p-1.5 hover:bg-fill-hover rounded-md text-tone-green hover:text-tone-green-strong transition-colors"
                    >
                      <CheckIcon className="w-4 h-4" />
                    </TooltipButton>
                  ) : (
                    <>
                      <TooltipButton
                        tooltip={t('common.rename')}
                        onClick={(e) => startRename(e, c.id, getAgentConversationDisplayTitle(c))}
                        className="p-1.5 hover:bg-fill-hover rounded-md text-fg-faint hover:text-fg-body disabled:text-fg-disabled disabled:hover:text-fg-disabled disabled:hover:bg-transparent disabled:cursor-not-allowed transition-colors"
                        disabled={Boolean(agentGeneratingTitleIds[c.id])}
                      >
                        <EditIcon className="w-3.5 h-3.5" />
                      </TooltipButton>
                      <TooltipButton
                        tooltip={t('common.delete')}
                        onClick={(e) => {
                          e.stopPropagation()
                          requestDelete(c.id)
                        }}
                        className="p-1.5 hover:bg-fill-hover rounded-md text-fg-faint hover:text-tone-red transition-colors"
                      >
                        <TrashIcon className="w-3.5 h-3.5" />
                      </TooltipButton>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}
