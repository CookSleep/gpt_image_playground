// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import type { AgentConversation, AgentMessage, AgentRound } from '../types'
import { setLanguage } from '../lib/i18n'
import { useStore } from '../store'
import { agentConversation, task } from '../test/storeTestHarness'
import AgentWorkspace from './AgentWorkspace'
import { AgentMessageItem } from './agent/AgentMessageItem'
import HistoryModal from './HistoryModal'

it.each(['waiting', 'streaming', 'empty'])('keeps reply navigation reachable for a %s branch', (phase) => {
  const conversation: AgentConversation = {
    id: 'test', title: '测试', activeRoundId: 'first', createdAt: 1, updatedAt: 1,
    rounds: ['first', 'second'].map((id) => ({
      id, index: 1, userMessageId: `user-${id}`, userBranchId: 'input', prompt: '用户消息',
      inputImageIds: [], outputTaskIds: [], status: id === 'first' || phase === 'empty' ? 'done' : 'running',
      error: null, createdAt: 1, finishedAt: null,
    })),
    messages: [
      { id: 'user-first', roundId: 'first', role: 'user', content: '用户消息', createdAt: 1 },
      { id: 'reply-first', roundId: 'first', role: 'assistant', content: '已完成', createdAt: 1 },
      { id: 'user-second', roundId: 'second', role: 'user', content: '用户消息', createdAt: 1 },
    ],
  }
  if (phase === 'streaming') {
    conversation.messages.push({ id: 'reply-second', roundId: 'second', role: 'assistant', content: '正在输出', createdAt: 1 })
  }

  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = useStore.getState()
  const container = document.createElement('div')
  const root = createRoot(container)
  const scroll = vi.fn()
  try {
    useStore.setState({
      appMode: 'agent', agentConversations: [conversation], activeAgentConversationId: conversation.id,
      settings: { ...initial.settings, agentScrollToBottomAfterSubmit: false },
    })
    act(() => root.render(<AgentWorkspace />))
    const next = container.querySelector<HTMLButtonElement>('button[aria-label="下一分支"]')!
    act(() => next.click())

    const previous = container.querySelector<HTMLButtonElement>('button[aria-label="上一分支"]')!
    expect(previous).toBeTruthy()
    const controls = previous.parentElement!.parentElement!
    controls.scrollIntoView = scroll
    act(() => vi.advanceTimersByTime(20))
    expect(scroll).toHaveBeenCalledWith({ block: 'center' })
    if (phase !== 'empty') expect(container.querySelector('button[aria-label="重新生成"]')).toBeNull()

    act(() => previous.click())
    expect(useStore.getState().agentConversations[0].activeRoundId).toBe('first')
    expect(useStore.getState().agentConversations[0].rounds[1].status).toBe(phase === 'empty' ? 'done' : 'running')
  } finally {
    act(() => root.unmount())
    useStore.setState(initial, true)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('移动端长按侧边栏会话显示操作按钮后，松手的兼容点击不会切会话并收起侧边栏', () => {
  const conversations: AgentConversation[] = [
    { id: 'c1', title: '会话一', activeRoundId: null, createdAt: 1, updatedAt: 2, rounds: [], messages: [] },
    { id: 'c2', title: '会话二', activeRoundId: null, createdAt: 1, updatedAt: 1, rounds: [], messages: [] },
  ]
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const initial = useStore.getState()
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    useStore.setState({
      appMode: 'agent',
      agentConversations: conversations,
      activeAgentConversationId: 'c1',
      agentSidebarCollapsed: false,
      settings: { ...initial.settings, agentScrollToBottomAfterSubmit: false },
    })
    act(() => root.render(<AgentWorkspace />))

    const items = Array.from(container.querySelectorAll<HTMLElement>('[data-agent-conversation-item]'))
    const secondItem = items.find((el) => el.textContent?.includes('会话二'))!
    const selectButton = secondItem.querySelector<HTMLButtonElement>('button')!

    const start = new Event('touchstart', { bubbles: true, cancelable: true })
    Object.defineProperty(start, 'touches', { value: [{ clientX: 40, clientY: 80 }] })
    act(() => { selectButton.dispatchEvent(start) })
    act(() => { vi.advanceTimersByTime(450) })

    const end = new Event('touchend', { bubbles: true, cancelable: false })
    act(() => {
      selectButton.dispatchEvent(end)
      vi.advanceTimersByTime(50)
      selectButton.click()
    })

    expect(useStore.getState().activeAgentConversationId).toBe('c1')
    expect(useStore.getState().agentSidebarCollapsed).toBe(false)

    // 下一次轻点正常切换并收起侧边栏
    const nextStart = new Event('touchstart', { bubbles: true, cancelable: true })
    Object.defineProperty(nextStart, 'touches', { value: [{ clientX: 40, clientY: 80 }] })
    act(() => {
      selectButton.dispatchEvent(nextStart)
      selectButton.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true }))
      selectButton.click()
    })
    expect(useStore.getState().activeAgentConversationId).toBe('c2')
    expect(useStore.getState().agentSidebarCollapsed).toBe(true)
  } finally {
    act(() => root.unmount())
    container.remove()
    useStore.setState(initial, true)
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})

it('localizes read-only stock titles, rename input, and search without mutating the saved title', () => {
  const initial = useStore.getState()
  const fresh = agentConversation({ id: 'fresh' })
  const named = agentConversation({ id: 'named', updatedAt: 2 })
  const container = document.createElement('div')
  const root = createRoot(container)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    setLanguage('en')
    useStore.setState({ appMode: 'agent', activeAgentConversationId: fresh.id, agentSidebarCollapsed: false,
      agentConversations: [fresh, named], agentEditingConversationId: null })
    act(() => root.render(<><AgentWorkspace /><section data-history><HistoryModal onClose={() => {}} /></section></>))

    const items = Array.from(container.querySelectorAll<HTMLElement>('[data-agent-conversation-item]'))
    const stock = items.find((item) => item.querySelector('.truncate')?.textContent === 'New chat')!
    expect(items.map((item) => item.querySelector('.truncate')?.textContent)).toEqual(['新对话', 'New chat'])
    expect(container.querySelector('[data-history]')?.textContent).toContain('New chat')
    expect(Array.from(container.querySelectorAll('button')).some((button) => button.textContent === 'New chat')).toBe(true)
    act(() => stock.querySelector<HTMLButtonElement>('[aria-label="Edit title"]')!.click())
    const input = stock.querySelector('input')!
    expect(input.value).toBe('New chat')
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(useStore.getState().agentEditingConversationId).toBeNull()
    expect(useStore.getState().agentConversations.map((conversation) => conversation.title)).toEqual(['新对话', '新对话'])

    const searchInput = container.querySelector<HTMLInputElement>('[data-history] input[placeholder="Search chats…"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, 'new chat')
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(container.querySelector('[data-history]')?.textContent).toContain('New chat')
    expect(container.querySelector('[data-history]')?.textContent).not.toContain('新对话')
  } finally {
    act(() => root.unmount())
    setLanguage('zh-CN')
    useStore.setState(initial, true)
    vi.unstubAllGlobals()
  }
})

it('localizes the image-only assistant fallback and preserves the same provider-authored text', () => {
  const result = task({ remoteOutputs: [{ requestIndex: 0, url: 'https://example.test/image.png' }] })
  const round: AgentRound = {
    id: 'round', index: 1, userMessageId: 'user', assistantMessageId: 'reply', prompt: 'draw',
    inputImageIds: [], outputTaskIds: [result.id], status: 'done', error: null, createdAt: 1, finishedAt: 2,
    responseOutput: [{ type: 'image_generation_call', id: 'image' }],
  }
  const message: AgentMessage = { id: 'reply', role: 'assistant', roundId: round.id, content: '图像已生成。', createdAt: 2 }
  const conversation = agentConversation({ rounds: [round], messages: [message] })
  const container = document.createElement('div')
  const root = createRoot(container)
  const renderReply = (displayRound: AgentRound) => act(() => root.render(<AgentMessageItem
    conversation={conversation} message={message} round={displayRound} tasks={[result]} hasNextSameRound={false} renderBranchControls={() => null} />))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    setLanguage('en')
    renderReply(round)
    expect(container.querySelector('.markdown-renderer')?.textContent).toBe('Image generated.')
    renderReply({ ...round, responseOutput: [...round.responseOutput!, { type: 'message', content: [{ type: 'output_text', text: message.content }] }] })
    expect(container.querySelector('.markdown-renderer')?.textContent).toBe('图像已生成。')
    renderReply({ ...round, responseOutput: undefined })
    expect(container.querySelector('.markdown-renderer')?.textContent).toBe('图像已生成。')
    expect(message.content).toBe('图像已生成。')
  } finally {
    act(() => root.unmount())
    setLanguage('zh-CN')
    vi.unstubAllGlobals()
  }
})

it('localizes stopped Agent generation bubbles and copied text in English without mutating saved content', async () => {
  const initial = useStore.getState()
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  const stoppedRound: AgentRound = {
    id: 'round-stopped', index: 1, userMessageId: 'user-stopped', assistantMessageId: 'reply-stopped', prompt: 'draw',
    inputImageIds: [], outputTaskIds: [], status: 'error', error: '已停止生成。', createdAt: 1, finishedAt: 2,
  }
  const standalone: AgentMessage = { id: 'reply-stopped', role: 'assistant', roundId: stoppedRound.id, content: '已停止生成。', createdAt: 2 }
  const partial: AgentMessage = { id: 'reply-partial', role: 'assistant', roundId: stoppedRound.id, content: 'Partial answer\n\n已停止生成。', createdAt: 2 }
  const conversation = agentConversation({ rounds: [stoppedRound], messages: [standalone] })
  const container = document.createElement('div')
  const root = createRoot(container)
  const renderItem = (msg: AgentMessage, round: AgentRound) => act(() => root.render(<AgentMessageItem
    conversation={conversation} message={msg} round={round} tasks={[]} hasNextSameRound={false} renderBranchControls={() => null} />))
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    setLanguage('en')
    renderItem(standalone, stoppedRound)
    expect(container.querySelector('.markdown-renderer')?.textContent?.trim()).toBe('Generation stopped.')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Copy response text"]')!.click()
    })
    expect(writeText).toHaveBeenLastCalledWith('Generation stopped.')
    expect(standalone.content).toBe('已停止生成。')

    renderItem(partial, stoppedRound)
    expect(container.querySelector('.markdown-renderer')?.textContent).toContain('Partial answer')
    expect(container.querySelector('.markdown-renderer')?.textContent).toContain('Generation stopped.')
    expect(container.querySelector('.markdown-renderer')?.textContent).not.toContain('已停止生成。')
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[aria-label="Copy response text"]')!.click()
    })
    expect(writeText).toHaveBeenLastCalledWith('Partial answer\n\nGeneration stopped.')
    expect(partial.content).toBe('Partial answer\n\n已停止生成。')

    // 正常完成的回复中如果包含相同字面文案，不应被改写
    renderItem(standalone, { ...stoppedRound, status: 'done', error: null })
    expect(container.querySelector('.markdown-renderer')?.textContent?.trim()).toBe('已停止生成。')

    // 切回中文实时恢复中文文案
    setLanguage('zh-CN')
    renderItem(standalone, stoppedRound)
    expect(container.querySelector('.markdown-renderer')?.textContent?.trim()).toBe('已停止生成。')
  } finally {
    act(() => root.unmount())
    setLanguage('zh-CN')
    useStore.setState(initial, true)
    vi.unstubAllGlobals()
  }
})
