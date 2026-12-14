// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ViewportTooltip from './ViewportTooltip'
import { TooltipButton } from './TooltipButton'
import Select from './Select'

describe('ViewportTooltip', () => {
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

  function renderTooltip(children: ReactNode) {
    act(() => root.render(
      <div>
        <ViewportTooltip visible>{children}</ViewportTooltip>
      </div>,
    ))
    return document.body.querySelector<HTMLDivElement>('.fixed.pointer-events-none')
  }

  it.each([undefined, null, false, '', '   '])('内容为空时不渲染气泡：%s', (content) => {
    expect(renderTooltip(content)).toBeNull()
  })

  it.each(['提示内容', 0])('有有效内容时渲染气泡：%s', (content) => {
    const tooltip = renderTooltip(content)
    expect(tooltip).not.toBeNull()
    expect(tooltip?.textContent).toBe(String(content))
  })

  it('TooltipButton 长按显示提示后，兼容 mousedown/click 不触发按钮点击也不关闭提示', () => {
    vi.useFakeTimers()
    const onClick = vi.fn()
    act(() => root.render(
      <TooltipButton tooltip="删除任务" className="btn" onClick={onClick}>
        删除
      </TooltipButton>,
    ))
    const button = container.querySelector('button')!

    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.textContent).toContain('删除任务')

    act(() => {
      button.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: false }))
      vi.advanceTimersByTime(50)
      button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      button.click()
    })
    expect(onClick).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('删除任务')

    // 下一次真实点按恢复正常触发
    act(() => {
      button.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
      button.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['TooltipButton', 'button', <TooltipButton tooltip="删除任务" className="btn">删除</TooltipButton>],
    ['Select', '.cursor-pointer', <Select value="a" onChange={vi.fn()} showValueTooltips options={[{ value: 'a', label: '删除任务' }]} />],
  ] as const)('%s 触屏点击外部关闭提示后，再次长按可重新弹出', (_, selector, element) => {
    vi.useFakeTimers()
    act(() => root.render(element))
    const button = container.querySelector(selector)!

    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe('删除任务')

    act(() => { document.body.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    expect(document.body.querySelector('.fixed.pointer-events-none')).toBeNull()

    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe('删除任务')
  })

  it('Select 触发器与选项长按显示完整名称后，兼容点击不会误展开或误选', () => {
    vi.useFakeTimers()
    const onChange = vi.fn()
    act(() => root.render(
      <Select
        value="a"
        onChange={onChange}
        showValueTooltips
        options={[
          { value: 'a', label: '选项 A 很长的完整名称' },
          { value: 'b', label: '选项 B 很长的完整名称' },
        ]}
      />,
    ))

    const trigger = container.querySelector<HTMLElement>('.cursor-pointer')!
    // 触发器长按看完整名称，不展开菜单
    act(() => { trigger.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe('选项 A 很长的完整名称')
    act(() => {
      trigger.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: false }))
      vi.advanceTimersByTime(50)
      trigger.click()
    })
    expect(container.querySelector('[data-option-value="b"]')).toBeNull()

    // 正常点击展开菜单
    act(() => {
      trigger.dispatchEvent(new Event('pointerdown', { bubbles: true, cancelable: true }))
      trigger.click()
    })
    const optionB = container.querySelector<HTMLElement>('[data-option-value="b"]')!

    // 选项长按看完整名称，不误选
    act(() => { optionB.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe('选项 B 很长的完整名称')

    act(() => {
      optionB.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: false }))
      vi.advanceTimersByTime(50)
      optionB.click()
    })
    expect(onChange).not.toHaveBeenCalled()
    expect(container.querySelector('[data-option-value="b"]')).not.toBeNull()

    // 下一次轻触正常选择
    act(() => {
      optionB.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
      optionB.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true }))
      optionB.click()
    })
    expect(onChange).toHaveBeenCalledExactlyOnceWith('b')
  })
})
