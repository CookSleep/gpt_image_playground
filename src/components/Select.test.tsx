// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Select from './Select'

describe('Select', () => {
  let root: Root
  let container: HTMLDivElement

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('renders and invokes a text action without an icon kind', () => {
    const onChange = vi.fn()
    const onClick = vi.fn()
    act(() => root.render(<Select value="example" onChange={onChange} options={[
      { value: 'example', label: 'Example', actions: [{ label: 'Run', onClick }] },
    ]} />))

    act(() => container.querySelector<HTMLElement>('.cursor-pointer')!.click())
    const action = container.querySelector<HTMLButtonElement>('button[aria-label="Run"]')!
    expect(action.textContent).toBe('Run')
    act(() => action.click())
    expect(onClick).toHaveBeenCalledOnce()
    expect(onChange).not.toHaveBeenCalled()
  })

  it('未开启 showValueTooltips 时，带 disabledReason 的禁用项支持长按查看原因，且外部点关后可再次弹出', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    act(() => root.render(
      <Select
        value="enabled"
        onChange={onChange}
        options={[
          { value: 'enabled', label: '可用选项' },
          { value: 'locked', label: '不可用选项', disabledReason: '当前模型不支持此选项' },
        ]}
      />,
    ))

    const trigger = container.querySelector<HTMLElement>('.cursor-pointer')!
    act(() => { trigger.click() })

    const enabledOption = container.querySelector<HTMLElement>('[data-option-value="enabled"]')!
    const disabledOption = container.querySelector<HTMLElement>('[data-option-value="locked"]')!

    // 普通选项在未开启 showValueTooltips 时长按不弹出气泡
    act(() => { enabledOption.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.querySelector('.fixed.pointer-events-none')).toBeNull()
    act(() => { enabledOption.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true })) })

    // 禁用项即使未开启 showValueTooltips，长按也显示禁用原因，且不触发选择或收起菜单
    act(() => { disabledOption.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe('当前模型不支持此选项')
    act(() => {
      disabledOption.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: false }))
      vi.advanceTimersByTime(50)
      disabledOption.click()
    })
    expect(onChange).not.toHaveBeenCalled()
    expect(container.querySelector('[data-option-value="locked"]')).not.toBeNull()

    // 移动端在气泡外触摸关闭后，内部状态应同步清空，再次点击或长按同一禁用项可重新弹出
    act(() => {
      enabledOption.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.fixed.pointer-events-none')).toBeNull()

    act(() => {
      disabledOption.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
      disabledOption.click()
    })
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe('当前模型不支持此选项')

    // 再次外部点关后通过长按重新弹出
    act(() => {
      enabledOption.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
    })
    expect(document.body.querySelector('.fixed.pointer-events-none')).toBeNull()

    act(() => { disabledOption.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe('当前模型不支持此选项')

    // 长按弹出气泡后取消触摸或滑动时同步收起气泡
    act(() => { disabledOption.dispatchEvent(new Event('touchcancel', { bubbles: true })) })
    expect(document.body.querySelector('.fixed.pointer-events-none')).toBeNull()
  })

  it('开启 fitOptions 时通过隐藏 data-sizer 占位元素自适应宽度且不污染触发器文本', () => {
    const onChange = vi.fn()
    act(() => root.render(
      <Select
        fitOptions
        value="short"
        onChange={onChange}
        options={[
          { value: 'short', label: '短选项' },
          { value: 'long', label: '一个明显更长的自适应选项文案' },
        ]}
      />,
    ))

    const trigger = container.querySelector<HTMLElement>('.cursor-pointer')!
    expect(trigger.textContent).toBe('短选项')
    expect(trigger.className).toContain('gap-2')

    const sizers = Array.from(trigger.querySelectorAll<HTMLElement>('[data-sizer]'))
    expect(sizers.map((el) => el.getAttribute('data-sizer'))).toEqual([
      '短选项',
      '一个明显更长的自适应选项文案',
    ])
    for (const sizer of sizers) {
      expect(sizer.getAttribute('aria-hidden')).toBe('true')
      expect(sizer.textContent).toBe('')
    }

    // 点击展开菜单并选中长选项
    act(() => { trigger.click() })
    const longOption = container.querySelector<HTMLElement>('[data-option-value="long"]')!
    expect(longOption).not.toBeNull()
    act(() => { longOption.click() })
    expect(onChange).toHaveBeenCalledWith('long')
    expect(container.querySelector('[data-option-value="long"]')).toBeNull()
  })
})
