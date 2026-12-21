// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTooltip, type UseTooltipOptions } from '../hooks/useTooltip'
import { dismissAllTooltips } from '../lib/tooltipDismiss'
import ViewportTooltip from './ViewportTooltip'
import { TooltipButton } from './TooltipButton'
import TruncatedText from './TruncatedText'
import Select from './Select'

function TooltipTrigger({ options }: { options: UseTooltipOptions }) {
  const tooltip = useTooltip(options)
  return (
    <button {...tooltip.handlers}>
      查看
      <ViewportTooltip {...tooltip.tooltipProps}>提示内容</ViewportTooltip>
    </button>
  )
}

describe('ViewportTooltip', () => {
  let root: Root
  let container: HTMLDivElement
  const getTip = () => document.body.querySelector<HTMLDivElement>('.fixed.pointer-events-none')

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
    return getTip()
  }

  function tap(el: HTMLElement) {
    act(() => {
      el.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      el.dispatchEvent(new Event('touchstart', { bubbles: true }))
      el.dispatchEvent(new Event('touchend', { bubbles: true }))
      el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      el.click()
    })
  }

  it.each([undefined, null, false, '', '   '])('内容为空时不渲染气泡：%s', (content) => {
    expect(renderTooltip(content)).toBeNull()
  })

  it.each(['提示内容', 0])('有有效内容时渲染气泡：%s', (content) => {
    const tooltip = renderTooltip(content)
    expect(tooltip).not.toBeNull()
    expect(tooltip?.textContent).toBe(String(content))
  })

  it('useTooltip 按当前配置判断是否响应点击，点击外部关闭后可再次显示', () => {
    act(() => root.render(<TooltipTrigger options={{ showOnClick: true, enabled: () => false }} />))
    const button = container.querySelector('button')!
    act(() => { button.focus() })
    expect(getTip()).toBeNull()
    act(() => { button.click() })
    expect(getTip()).toBeNull()

    act(() => root.render(<TooltipTrigger options={{ showOnClick: false, enabled: () => true }} />))
    act(() => { button.click() })
    expect(getTip()).toBeNull()

    act(() => root.render(<TooltipTrigger options={{ showOnClick: true }} />))
    act(() => { button.click() })
    expect(getTip()?.textContent).toBe('提示内容')
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(getTip()).toBeNull()
    act(() => { button.click() })
    expect(getTip()?.textContent).toBe('提示内容')
  })

  it('useTooltip 重复显示时重置自动隐藏计时，移出、关闭和卸载时清理计时器', () => {
    vi.useFakeTimers()
    act(() => root.render(<TooltipTrigger options={{ showOnClick: true, autoHideMs: 1000 }} />))
    const button = container.querySelector('button')!
    act(() => { button.click() })
    act(() => { vi.advanceTimersByTime(600) })
    act(() => { button.click() })
    act(() => { vi.advanceTimersByTime(999) })
    expect(getTip()).not.toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(getTip()).toBeNull()

    act(() => { button.click() })
    act(() => { button.dispatchEvent(new MouseEvent('mouseout', { bubbles: true })) })
    expect(vi.getTimerCount()).toBe(0)
    act(() => { button.click() })
    act(() => { dismissAllTooltips() })
    expect(vi.getTimerCount()).toBe(0)
    act(() => { button.click() })
    expect(vi.getTimerCount()).toBe(1)
    act(() => root.render(null))
    expect(vi.getTimerCount()).toBe(0)
  })

  it('useTooltip 禁用时长按不启动计时器，松手后仍可点击', () => {
    vi.useFakeTimers()
    const onClick = vi.fn()
    act(() => root.render(
      <div onClick={onClick}>
        <TooltipTrigger options={{ enabled: () => false }} />
      </div>,
    ))
    const button = container.querySelector('button')!
    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    expect(vi.getTimerCount()).toBe(0)
    act(() => { vi.advanceTimersByTime(550) })
    act(() => {
      button.dispatchEvent(new Event('touchend', { bubbles: true }))
      button.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)
    expect(getTip()).toBeNull()
  })

  it('useTooltip 长按显示气泡后，滑动超过 10px 或取消触摸时收起', () => {
    vi.useFakeTimers()
    act(() => root.render(<TooltipTrigger options={{}} />))
    const button = container.querySelector('button')!
    const touch = (type: string, clientY: number) => Object.assign(new Event(type, { bubbles: true }), {
      touches: [{ clientX: 0, clientY }],
    })

    for (const event of [touch('touchmove', 20), new Event('touchcancel', { bubbles: true })]) {
      act(() => {
        button.dispatchEvent(touch('touchstart', 0))
        vi.advanceTimersByTime(500)
      })
      expect(getTip()?.textContent).toBe('提示内容')
      act(() => { button.dispatchEvent(event) })
      expect(getTip()).toBeNull()
    }
  })

  it('useTooltip 未开启点击提示时，轻点收起兼容 mouseenter 触发的气泡', () => {
    act(() => root.render(<TooltipTrigger options={{ showOnClick: false }} />))
    const button = container.querySelector('button')!
    act(() => {
      button.dispatchEvent(new Event('touchstart', { bubbles: true }))
      button.dispatchEvent(new Event('touchend', { bubbles: true }))
      button.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    expect(getTip()?.textContent).toBe('提示内容')
    act(() => button.click())
    expect(getTip()).toBeNull()
  })

  it('useTooltip 支持自定义长按延时，失焦保留长按计时，全局关闭取消长按', () => {
    vi.useFakeTimers()
    act(() => root.render(<TooltipTrigger options={{ delay: 300 }} />))
    const button = container.querySelector('button')!
    act(() => { button.focus() })
    expect(getTip()).not.toBeNull()
    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    act(() => { button.blur() })
    act(() => { vi.advanceTimersByTime(299) })
    expect(getTip()).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(getTip()).not.toBeNull()
    act(() => { button.dispatchEvent(new Event('touchend', { bubbles: true })) })
    act(() => button.click())
    expect(getTip()).not.toBeNull()
    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    act(() => { dismissAllTooltips() })
    act(() => { vi.advanceTimersByTime(300) })
    expect(getTip()).toBeNull()
  })

  it('TooltipButton 禁用时允许点击和长按显示提示，点外部关闭后可轻点重弹', () => {
    vi.useFakeTimers()
    const onClick = vi.fn()
    const onMouseDown = vi.fn()
    act(() => root.render(
      <TooltipButton tooltip="无法删除" className="btn" disabled showOnClick stopPropagation onClick={onClick} onMouseDown={onMouseDown}>
        删除
      </TooltipButton>,
    ))
    const button = container.querySelector('button')!
    act(() => { button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    act(() => { button.click() })
    expect(getTip()?.textContent).toBe('无法删除')
    act(() => { button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(getTip()).not.toBeNull()
    act(() => { button.click() })
    tap(document.body)
    expect(getTip()).toBeNull()

    act(() => { button.dispatchEvent(new Event('touchstart', { bubbles: true })) })
    act(() => { vi.advanceTimersByTime(500) })
    expect(getTip()?.textContent).toBe('无法删除')
    act(() => {
      button.dispatchEvent(new Event('touchend', { bubbles: true }))
      button.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      button.click()
    })
    expect(getTip()).not.toBeNull()
    tap(document.body)
    expect(getTip()).toBeNull()
    tap(button)
    expect(getTip()?.textContent).toBe('无法删除')
    expect(onClick).not.toHaveBeenCalled()
    expect(onMouseDown).not.toHaveBeenCalled()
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

  it('TruncatedText 开启点击提示时仅在截断时展开，点外部关闭后可再次轻点展开', () => {
    act(() => root.render(<TruncatedText text="静态长文本" className="truncate" showOnClick />))
    const el = container.querySelector<HTMLElement>('.truncate')!
    tap(el)
    expect(getTip()).toBeNull()

    Object.defineProperty(el, 'scrollHeight', { value: 80 })
    Object.defineProperty(el, 'clientHeight', { value: 40 })
    tap(el)
    expect(getTip()?.textContent).toBe('静态长文本')
    tap(document.body)
    expect(getTip()).toBeNull()
    tap(el)
    expect(getTip()?.textContent).toBe('静态长文本')
  })

  it('TruncatedText 可选中文本时，划词点击收起提示，清空选区后点击可展开', () => {
    act(() => root.render(<TruncatedText text="可以复制的长文本" className="truncate" selectable showOnClick />))
    const el = container.querySelector<HTMLElement>('.truncate')!
    Object.defineProperty(el, 'scrollWidth', { value: 200 })
    Object.defineProperty(el, 'clientWidth', { value: 100 })
    act(() => { el.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
    expect(getTip()).not.toBeNull()

    const selection = window.getSelection()!
    selection.selectAllChildren(el)
    act(() => { el.click() })
    expect(getTip()).toBeNull()
    expect(selection.toString()).toBe('可以复制的长文本')
    selection.removeAllRanges()
    act(() => { el.click() })
    expect(getTip()?.textContent).toBe('可以复制的长文本')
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
