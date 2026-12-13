// @vitest-environment jsdom

import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { setLanguage } from '../lib/i18n'
import { useStore } from '../store'
import ConfirmDialog, { renderMessage } from './ConfirmDialog'
import HistoryModal from './HistoryModal'
import { AgentConversationSidebar } from './agent/AgentConversationSidebar'
import ReferenceImageStrip from './input/ReferenceImageStrip'
import DataSettingsTab, { DEFAULT_DATA_OPTIONS } from './settings/DataSettingsTab'

it.each([
  ['en', 'Clear selected data', 'Clear all reference images', 'Clear reference images', 'Confirm deletion', 'Cancel'],
  ['zh-CN', '清空所选数据', '清空全部参考图', '清空参考图', '确认删除', '取消'],
] as const)('renders danger confirmations for local data and reference images in %s', (language, clearData, clearImages, imageTitle, confirm, cancel) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const confirmLayer = document.createElement('div')
  confirmLayer.id = 'confirm-dialogs'
  document.body.append(container, confirmLayer)
  const root = createRoot(container)
  const initial = useStore.getState()

  try {
    setLanguage(language)
    useStore.setState({ inputImages: [{ id: 'image', dataUrl: 'data:image/png;base64,a' }] })
    act(() => root.render(<>
      <DataSettingsTab draft={initial.settings} options={DEFAULT_DATA_OPTIONS} onOptionsChange={vi.fn()} onReloadSettings={vi.fn()} />
      <ReferenceImageStrip imagesRef={createRef<HTMLDivElement>()} isMobile={false} mobileCollapsed={false}
        inputImageLimit={4} inputLimitHint="" onInsertMention={vi.fn()} />
      <ConfirmDialog />
    </>))

    const buttonWithText = (parent: ParentNode, label: string) => Array.from(parent.querySelectorAll('button')).find((button) => button.textContent === label)
    act(() => buttonWithText(container, clearData)!.click())
    expect(confirmLayer.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(clearData)
    expect(buttonWithText(confirmLayer, confirm)?.classList.contains('btn-danger')).toBe(true)
    act(() => buttonWithText(confirmLayer, cancel)!.click())

    act(() => container.querySelector<HTMLButtonElement>(`button[aria-label="${clearImages}"]`)!.click())
    expect(confirmLayer.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe(imageTitle)
    expect(buttonWithText(confirmLayer, confirm)?.classList.contains('btn-danger')).toBe(true)
  } finally {
    act(() => root.unmount())
    container.remove()
    confirmLayer.remove()
    useStore.setState({ inputImages: initial.inputImages, confirmDialog: initial.confirmDialog })
    setLanguage('zh-CN')
    vi.unstubAllGlobals()
  }
})

it.each(['history', 'sidebar'])('renders a danger confirmation when deleting a chat from the %s', (entryPoint) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  const confirmLayer = document.createElement('div')
  confirmLayer.id = 'confirm-dialogs'
  document.body.append(container, confirmLayer)
  const root = createRoot(container)
  const initial = useStore.getState()
  const chat = { id: 'chat', title: 'Example chat', activeRoundId: null, createdAt: 1, updatedAt: 1, rounds: [], messages: [] }

  try {
    setLanguage('en')
    useStore.setState({ agentConversations: [chat], agentSidebarCollapsed: false })
    act(() => root.render(<>
      {entryPoint === 'history' ? <HistoryModal onClose={vi.fn()} /> : <AgentConversationSidebar />}
      <ConfirmDialog />
    </>))

    act(() => container.querySelector<HTMLButtonElement>('button[aria-label="Delete"]')!.click())
    const dialog = confirmLayer.querySelector('[role="dialog"]')!
    expect(dialog.getAttribute('aria-label')).toBe('Delete chat')
    expect(dialog.querySelector('button.btn-danger')?.textContent).toBe('Confirm deletion')
  } finally {
    act(() => root.unmount())
    container.remove()
    confirmLayer.remove()
    useStore.setState(initial, true)
    setLanguage('zh-CN')
    vi.unstubAllGlobals()
  }
})

it('bolds 「…」, “…” and **…** segments in renderMessage', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  try {
    act(() => root.render(<p>{renderMessage('配置「默认」与 “Default” 以及 **Settings → API**')}</p>))
    const strongTexts = Array.from(container.querySelectorAll('strong')).map((el) => el.textContent)
    expect(strongTexts).toEqual(['「默认」', '“Default”', 'Settings → API'])
  } finally {
    act(() => root.unmount())
    container.remove()
    vi.unstubAllGlobals()
  }
})
