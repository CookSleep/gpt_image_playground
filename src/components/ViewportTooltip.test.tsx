// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ViewportTooltip from './ViewportTooltip'
import { TooltipButton } from './TooltipButton'
import TruncatedText from './TruncatedText'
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

  it('TruncatedText 仅在文本截断时响应悬停与长按，轻点不因兼容 mouseenter 误弹气泡', () => {
    vi.useFakeTimers()
    const onCardClick = vi.fn()
    act(() => root.render(
      <div role="button" onClick={onCardClick}>
        <TruncatedText text="这是一段会被截断的长文本" className="truncate" />
      </div>,
    ))
    const textEl = container.querySelector<HTMLElement>('.truncate')!
    const getTip = () => document.body.querySelector<HTMLDivElement>('.fixed.pointer-events-none')

    // 未截断时不弹气泡
    act(() => { textEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()).toBeNull()

    // 模拟横向截断后，桌面悬停弹出气泡、移出关闭
    Object.defineProperty(textEl, 'scrollWidth', { value: 200, configurable: true })
    Object.defineProperty(textEl, 'clientWidth', { value: 100, configurable: true })
    act(() => { textEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()?.textContent).toBe('这是一段会被截断的长文本')
    act(() => { textEl.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    expect(getTip()).toBeNull()

    // 触屏轻点后补发的兼容 mouseenter 不弹气泡，仍触发卡片点击
    act(() => {
      textEl.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
      vi.advanceTimersByTime(100)
      textEl.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true }))
      textEl.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      textEl.click()
    })
    expect(getTip()).toBeNull()
    expect(onCardClick).toHaveBeenCalledTimes(1)

    // 触屏长按 500ms 弹出气泡，且拦截随后的兼容点击
    act(() => { textEl.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(getTip()?.textContent).toBe('这是一段会被截断的长文本')
    act(() => {
      textEl.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: false }))
      vi.advanceTimersByTime(50)
      textEl.click()
    })
    expect(onCardClick).toHaveBeenCalledTimes(1)
    expect(getTip()?.textContent).toBe('这是一段会被截断的长文本')

    // 再次点击/轻触文本自身应收起气泡，并正常触发父级卡片点击
    act(() => {
      textEl.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true }))
      vi.advanceTimersByTime(100)
      textEl.dispatchEvent(new Event('touchend', { bubbles: true, cancelable: true }))
      textEl.click()
    })
    expect(getTip()).toBeNull()
    expect(onCardClick).toHaveBeenCalledTimes(2)

    // 文本变化时自动收起已有气泡
    act(() => { textEl.dispatchEvent(new Event('touchstart', { bubbles: true, cancelable: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(getTip()?.textContent).toBe('这是一段会被截断的长文本')
    act(() => root.render(
      <div role="button" onClick={onCardClick}>
        <TruncatedText text="更新后的新文本" className="truncate" />
      </div>,
    ))
    expect(getTip()).toBeNull()
  })

  it('上下空间均不足时选择空间更大的一侧并将顶部位置钳制在视口内', () => {
    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('innerHeight', 720)
    const originalElementFromPoint = document.elementFromPoint

    try {
      act(() => root.render(
        <div className="anchor">
          <ViewportTooltip visible>超长提示词气泡内容</ViewportTooltip>
        </div>,
      ))
      const anchor = container.querySelector<HTMLDivElement>('.anchor')!
      const tip = document.body.querySelector<HTMLDivElement>('.fixed.pointer-events-none')!
      const makeRect = (left: number, top: number, width: number, height: number): DOMRect => ({
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
      })

      anchor.getClientRects = () => [makeRect(100, 580, 200, 40)] as unknown as DOMRectList
      anchor.getBoundingClientRect = () => makeRect(100, 580, 200, 40)
      tip.getBoundingClientRect = () => makeRect(0, 0, 380, 600)
      document.elementFromPoint = vi.fn(() => anchor)

      act(() => { window.dispatchEvent(new Event('resize')) })
      expect(tip.style.visibility).toBe('visible')
      expect(tip.style.top).toBe('8px')
      expect(tip.querySelector('.top-full')).not.toBeNull()
    } finally {
      document.elementFromPoint = originalElementFromPoint
    }
  })
})
