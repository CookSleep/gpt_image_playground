// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setLanguage } from '../../lib/i18n'
import { createDefaultOpenAIProfile, getApiProfileModelGroups } from '../../providers/profileConfig'
import ModelPicker from './ModelPicker'

describe('模型列表交互', () => {
  let container: HTMLDivElement
  let root: Root
  const tooltip = () => document.body.querySelector('.fixed.pointer-events-none')
  let trigger: HTMLButtonElement
  let option: HTMLButtonElement
  const onChange = vi.fn()

  const dispatch = (el: HTMLElement, type: string) => {
    act(() => { el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })) })
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    onChange.mockClear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root.render(<ModelPicker
        value="m1"
        activeProfileId="a"
        canSwitchProfile
        groups={[
          { profileId: 'a', name: 'A', provider: 'openai', providerLabel: 'OpenAI', models: ['m1'] },
          { profileId: 'b', name: 'B', provider: 'openai', providerLabel: 'OpenAI', models: ['m2', 'm3'] },
        ]}
        getUnsupportedReason={(_, model) => model === 'm3' ? '当前配置不支持该模型' : null}
        onChange={onChange}
        onOpenSettings={vi.fn()}
      />)
    })
    trigger = container.querySelector('button')!
    dispatch(trigger, 'click')
    option = Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'm2')!
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    setLanguage('zh-CN')
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('Escape 关闭模型列表并将焦点归还按钮，忽略输入法组合和已处理的按键', () => {
    const input = container.querySelector('input')!
    expect(document.activeElement).toBe(input)
    const options = { key: 'Escape', bubbles: true, cancelable: true }
    const handled = new KeyboardEvent('keydown', options)
    handled.preventDefault()
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { ...options, isComposing: true }))
      input.dispatchEvent(handled)
    })
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    const escape = new KeyboardEvent('keydown', options)
    act(() => { input.dispatchEvent(escape) })
    expect(escape.defaultPrevented).toBe(true)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  })

  it('点击或聚焦禁用项显示模型名和原因，点外部关闭后可再次点击或长按查看', () => {
    const disabled = container.querySelector<HTMLButtonElement>('button[aria-disabled="true"]')!
    const reason = 'm3\n当前配置不支持该模型'
    act(() => disabled.focus())
    expect(tooltip()?.textContent).toBe(reason)
    act(() => disabled.blur())
    expect(tooltip()).toBeNull()

    for (let i = 0; i < 2; i++) {
      act(() => disabled.click())
      expect(tooltip()?.textContent).toBe(reason)
      dispatch(option, 'pointerdown')
      expect(tooltip()).toBeNull()
    }

    dispatch(disabled, 'touchstart')
    act(() => { vi.advanceTimersByTime(500) })
    expect(tooltip()?.textContent).toBe(reason)
    dispatch(disabled, 'touchend')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('长按后即使收到兼容点击也不切换配置，下一次轻触仍可选择', () => {
    dispatch(option, 'touchstart')
    act(() => { vi.advanceTimersByTime(500) })
    expect(tooltip()?.textContent).toBe('m2')
    dispatch(option, 'touchend')
    dispatch(option, 'click')
    expect(onChange).not.toHaveBeenCalled()
    expect(trigger.getAttribute('aria-expanded')).toBe('true')

    dispatch(option, 'touchstart')
    dispatch(option, 'touchend')
    dispatch(option, 'click')
    expect(onChange).toHaveBeenCalledExactlyOnceWith('b', 'm2')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)
  })

  it('长按后没有兼容点击时，下一次鼠标点击仍可选择', () => {
    dispatch(option, 'touchstart')
    act(() => { vi.advanceTimersByTime(500) })
    dispatch(option, 'touchend')
    dispatch(option, 'pointerdown')
    dispatch(option, 'click')
    expect(onChange).toHaveBeenCalledExactlyOnceWith('b', 'm2')
  })

  it.each(['touchcancel', 'touchmove'])('%s 取消尚未显示的长按提示', (type) => {
    dispatch(option, 'touchstart')
    act(() => { vi.advanceTimersByTime(200) })
    dispatch(option, type)
    act(() => { vi.advanceTimersByTime(500) })
    expect(tooltip()).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('关闭后重新打开菜单不会显示上一次触摸的提示', () => {
    dispatch(option, 'touchstart')
    dispatch(trigger, 'click')
    act(() => { vi.advanceTimersByTime(500) })
    dispatch(trigger, 'click')
    expect(tooltip()).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('updates built-in provider labels and search when the language changes', () => {
    act(() => root.render(<ModelPicker
      value="m1" activeProfileId="a" canSwitchProfile onChange={onChange} onOpenSettings={vi.fn()}
      groups={[
        { profileId: 'a', name: 'A', provider: 'bytedance', providerLabel: '字节跳动', models: ['m1'] },
        { profileId: 'b', name: 'B', provider: 'custom', providerLabel: '字节跳动', models: ['m2'] },
      ]}
    />))
    const input = container.querySelector('input')!
    const search = (query: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const options = () => Array.from(container.querySelectorAll('button')).slice(1, -1).map((button) => button.textContent)

    search('ByteDance')
    expect(options()).toEqual([])
    act(() => setLanguage('en'))
    expect(options()).toEqual(['m1'])
    expect(container.textContent).toContain('ByteDance')
    search('字节跳动')
    expect(options()).toEqual(['m1', 'm2'])
    expect(container.textContent).toContain('字节跳动')
  })

  it('localizes configured generated group names after reload and retains raw-name search', () => {
    const stock = createDefaultOpenAIProfile({ apiKey: 'test-key', model: 'stock-model', baseUrl: 'https://default.example.com/v1' })
    const fresh = createDefaultOpenAIProfile({ id: 'openai-m42gt5-abc12', name: '新配置', model: 'new-model', showInModelList: true })
    const custom = createDefaultOpenAIProfile({ id: 'custom-named-profile', name: '新配置', model: 'custom-model', showInModelList: true })
    const other = createDefaultOpenAIProfile({ id: 'custom-profile', name: '默认', model: 'other-model', showInModelList: true })
    const groups = getApiProfileModelGroups(JSON.parse(JSON.stringify({ profiles: [stock, fresh, custom, other], activeProfileId: stock.id })))
    act(() => root.render(<ModelPicker
      value={stock.model} activeProfileId={stock.id} canSwitchProfile groups={groups} onChange={onChange} onOpenSettings={vi.fn()}
    />))
    expect(trigger.textContent).toContain('· 默认')
    const input = container.querySelector('input')!
    const search = (query: string) => act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, query)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const options = () => Array.from(container.querySelectorAll('button')).slice(1, -1).map((button) => button.textContent)
    search('Default')
    expect(options()).toEqual([])
    act(() => setLanguage('en'))
    expect(trigger.textContent).toContain('· Default')
    expect(options()).toEqual([stock.model])
    search('默认')
    expect(options()).toEqual([stock.model, other.model])
    expect(container.textContent).toContain('默认OpenAI')
    expect(container.textContent).toContain('DefaultOpenAI')
    search('New configuration')
    expect(options()).toEqual([fresh.model])
    search('新配置')
    expect(options()).toEqual([fresh.model, custom.model])
    expect(container.textContent).toContain('新配置OpenAI')
  })

  it('分组内将不支持的模型排在支持模型下方、置灰禁用并在悬停时展示模型名与原因', () => {
    act(() => {
      root.render(<ModelPicker
        value="bad-current"
        activeProfileId="a"
        canSwitchProfile
        groups={[
          { profileId: 'a', name: 'A', provider: 'google', providerLabel: 'Google', models: ['bad-current', 'good-1', 'bad-2', 'good-2'] },
        ]}
        getUnsupportedReason={(_profileId, model) => model.startsWith('bad') ? `不支持 ${model}` : null}
        onChange={onChange}
        onOpenSettings={vi.fn()}
      />)
    })
    const buttons = Array.from(container.querySelectorAll('button')).slice(1, 5)
    expect(buttons.map((el) => el.textContent)).toEqual(['good-1', 'good-2', 'bad-current', 'bad-2'])

    const disabledBtn = buttons[3]
    expect(disabledBtn.getAttribute('aria-disabled')).toBe('true')
    expect(disabledBtn.className).toContain('opacity-50')
    expect(disabledBtn.className).toContain('cursor-not-allowed')
    act(() => { disabledBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(tooltip()?.textContent).toBe('bad-2\n不支持 bad-2')
    act(() => { disabledBtn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })

    // 搜索过滤后组内仍保持支持模型在前、不支持模型在后
    const search = container.querySelector<HTMLInputElement>('input[placeholder="搜索模型"]')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '2')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const filteredButtons = Array.from(container.querySelectorAll('button')).slice(1, 3)
    expect(filteredButtons.map((el) => el.querySelector('span')?.textContent)).toEqual(['good-2', 'bad-2'])

    // 清空搜索后点击受支持模型正常切换
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, '')
      search.dispatchEvent(new Event('input', { bubbles: true }))
    })
    dispatch(Array.from(container.querySelectorAll('button'))[1], 'click')
    expect(onChange).toHaveBeenCalledExactlyOnceWith('a', 'good-1')
  })
})
