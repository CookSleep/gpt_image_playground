// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultOpenAIProfile } from '../../providers/profileConfig'
import { useStore } from '../../store'
import ConfirmDialog from '../ConfirmDialog'
import ModelListModal from './ModelListModal'

describe('ModelListModal', () => {
  let container: HTMLDivElement
  let root: Root
  const tooltip = () => document.body.querySelector('.fixed.pointer-events-none')
  let onSave: ReturnType<typeof vi.fn<(models: string[]) => void>>
  let onClose: ReturnType<typeof vi.fn<() => void>>

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    onSave = vi.fn()
    onClose = vi.fn()
    useStore.setState({ confirmDialog: null })
    for (const id of ['app-dialogs', 'confirm-dialogs']) {
      const layer = document.createElement('div')
      layer.id = id
      document.body.appendChild(layer)
    }
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    for (const id of ['app-dialogs', 'confirm-dialogs']) document.getElementById(id)?.remove()
    vi.clearAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  async function renderModal(models: string[], profile = createDefaultOpenAIProfile({ provider: 'google', baseUrl: 'https://example.com', model: 'gemini-nano-banana-2.1' })) {
    const page = profile.provider === 'google' ? { models: models.map((name) => ({ name })) } : { data: models.map((id) => ({ id })) }
    const fetch = vi.fn().mockResolvedValue(Response.json(page))
    vi.stubGlobal('fetch', fetch)
    await act(async () => {
      root.render(<><ModelListModal profile={profile} onClose={onClose} onSave={onSave} /><ConfirmDialog /></>)
    })
    await act(async () => {
      await Promise.resolve()
    })
    return fetch
  }

  it.each([
    { locked: false, apiProxy: true, url: 'https://example.com/v1/models' },
    { locked: true, apiProxy: false, url: '/api-proxy/models' },
  ])('代理不可用或强制锁定时，忽略配置中的 apiProxy=$apiProxy，请求 $url', async ({ locked, apiProxy, url }) => {
    vi.stubEnv('VITE_API_PROXY_AVAILABLE', String(locked))
    vi.stubEnv('VITE_API_PROXY_LOCKED', String(locked))
    const fetch = await renderModal([], createDefaultOpenAIProfile({ baseUrl: 'https://example.com', apiProxy }))
    expect(fetch.mock.calls[0][0]).toBe(url)
  })

  it('点击禁用卡片只显示原因，点外部关闭后可再次点击或长按查看', async () => {
    await renderModal(['imagen-3.0-generate-002'])
    vi.useFakeTimers()
    const input = document.querySelector<HTMLInputElement>('input[type="checkbox"]:disabled')!
    const label = input.closest('label')!
    const card = label.parentElement!
    expect(label.classList.contains('pointer-events-none')).toBe(true)
    expect(card.classList.contains('cursor-not-allowed')).toBe(true)

    for (let i = 0; i < 2; i++) {
      act(() => card.click())
      expect(tooltip()?.textContent).toContain('Imagen')
      act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
      expect(tooltip()).toBeNull()
    }

    act(() => {
      card.dispatchEvent(new TouchEvent('touchstart', { bubbles: true }))
      vi.advanceTimersByTime(500)
    })
    expect(tooltip()?.textContent).toContain('Imagen')
    expect(input.checked).toBe(false)
    expect(document.body.textContent).toContain('已选 0 个模型')
  })

  it('将不支持的模型排在支持模型下方、置灰禁用，并在悬停时显示原因', async () => {
    await renderModal([
      'imagen-3.0-generate-002',
      'gemini-3.1-flash-image',
      'veo-2.0-generate-001',
      'gemini-3-pro',
    ])

    const labels = Array.from(document.body.querySelectorAll('label input[type="checkbox"]')).map((input) => ({
      text: input.closest('label')?.textContent ?? '',
      checked: (input as HTMLInputElement).checked,
      disabled: (input as HTMLInputElement).disabled,
      className: input.closest('label')?.className ?? '',
    }))

    expect(labels.map((item) => item.text)).toEqual([
      'gemini-3.1-flash-image',
      'gemini-3-pro',
      'imagen-3.0-generate-002',
      'veo-2.0-generate-001',
    ])
    expect(labels.map((item) => item.checked)).toEqual([true, true, false, false])
    expect(labels.map((item) => item.disabled)).toEqual([false, false, true, true])
    expect(labels[2].className).toContain('opacity-50')
    expect(labels[2].className).toContain('cursor-not-allowed')

    // 悬停不支持的模型时展示 ViewportTooltip 原因
    const unsupportedWrapper = document.body.querySelectorAll('label input[type="checkbox"]')[2].closest('label')!.parentElement!
    act(() => {
      unsupportedWrapper.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(tooltip()?.textContent).toContain('Imagen')

    // 搜索过滤后仍然保持支持模型在前、不支持模型在后
    const search = document.body.querySelector<HTMLInputElement>('input[type="search"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '0')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const filtered = Array.from(document.body.querySelectorAll('label input[type="checkbox"]')).map((input) => input.closest('label')?.textContent)
    expect(filtered).toEqual(['imagen-3.0-generate-002', 'veo-2.0-generate-001'])

    // 清空搜索后点「清除」再点「全选」，只勾选受支持的模型
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent === text)!
    act(() => button('清除').click())
    expect(Array.from(document.body.querySelectorAll<HTMLInputElement>('label input[type="checkbox"]')).map((el) => el.checked)).toEqual([false, false, false, false])
    act(() => button('全选').click())
    expect(Array.from(document.body.querySelectorAll<HTMLInputElement>('label input[type="checkbox"]')).map((el) => el.checked)).toEqual([true, true, false, false])
  })

  it('文本列表默认只填入支持模型，粘贴不支持模型时弹窗拦截并支持清理后保存', async () => {
    await renderModal(['imagen-3.0-generate-002', 'gemini-3.1-flash-image'])

    const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent === text)!
    act(() => button('文本列表').click())
    const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="模型列表"]')!
    expect(textarea.value).toBe('gemini-3.1-flash-image')

    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'gemini-3.1-flash-image\nimagen-3.0-generate-002\nveo-2.0-generate-001')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('保存').click())
    expect(onSave).not.toHaveBeenCalled()
    expect(useStore.getState().confirmDialog?.title).toBe('包含不支持的模型')
    expect(document.body.textContent).toContain('imagen-3.0-generate-002')
    expect(document.body.textContent).toContain('veo-2.0-generate-001')

    // 点击「返回修改」不保存
    act(() => button('返回修改').click())
    expect(onSave).not.toHaveBeenCalled()
    expect(useStore.getState().confirmDialog).toBeNull()

    // 再次保存并点击「移除不支持的模型并保存」
    act(() => button('保存').click())
    act(() => button('移除不支持的模型并保存').click())
    expect(onSave).toHaveBeenCalledExactlyOnceWith(['gemini-3.1-flash-image'])
  })

  it('文本列表粘贴不支持模型后切回卡片列表同步过滤已选，全不支持确认框按 ESC 仅关确认框', async () => {
    await renderModal(['gemini-3.1-flash-image'])
    const button = (text: string) => Array.from(document.body.querySelectorAll('button')).find((el) => el.textContent === text)

    // 切到文本列表粘贴一个受支持 + 一个不支持模型，再切回卡片列表
    act(() => button('文本列表')!.click())
    const textarea = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="模型列表"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea, 'gemini-3.1-flash-image\nimagen-3.0-generate-002')
      textarea.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('卡片列表')!.click())
    expect(document.body.textContent).toContain('已选 1 个模型')
    const checkboxes = Array.from(document.body.querySelectorAll<HTMLInputElement>('label input[type="checkbox"]'))
    expect(checkboxes.map((el) => [el.closest('label')?.textContent, el.checked, el.disabled])).toEqual([
      ['gemini-3.1-flash-image', true, false],
      ['imagen-3.0-generate-002', false, true],
    ])

    // 切回文本列表只留不支持模型，点击保存只显示「返回修改」，按 ESC 只关确认框不关 ModelListModal
    act(() => button('文本列表')!.click())
    const textarea2 = document.body.querySelector<HTMLTextAreaElement>('textarea[aria-label="模型列表"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(textarea2, 'imagen-3.0-generate-002')
      textarea2.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('保存')!.click())
    expect(useStore.getState().confirmDialog?.title).toBe('包含不支持的模型')
    expect(button('移除不支持的模型并保存')).toBeUndefined()
    expect(button('返回修改')).toBeDefined()

    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(useStore.getState().confirmDialog).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(document.body.querySelector('[aria-label="获取模型列表"]')).not.toBeNull()
  })
})
