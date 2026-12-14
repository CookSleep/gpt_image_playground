// @vitest-environment jsdom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BoundedNumberInput, type BoundedNumberInputProps } from './BoundedNumberInput'

vi.mock('./ViewportTooltip', () => ({
  default: ({ visible, children }: { visible: boolean; children: ReactNode }) => visible ? <span data-tooltip>{children}</span> : null,
}))

describe('BoundedNumberInput', () => {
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
    vi.unstubAllGlobals()
  })

  function render(props: Partial<BoundedNumberInputProps> = {}) {
    const onCommit = props.onCommit ?? vi.fn()
    act(() => root.render(
      <BoundedNumberInput
        label="并发数"
        value={4}
        min={1}
        max={16}
        onCommit={onCommit}
        {...props}
      />,
    ))
    return {
      onCommit,
      input: container.querySelector<HTMLInputElement>('input[aria-label="并发数"]')!,
      tooltip: () => container.querySelector('[data-tooltip]')?.textContent ?? null,
    }
  }

  function typeValue(input: HTMLInputElement, value: string) {
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }

  it('越界或非整数输入时聚焦显示气泡，失焦不提交并恢复已保存值', () => {
    const { input, onCommit, tooltip } = render({ value: 4, min: 1, max: 16 })

    act(() => { input.focus() })
    typeValue(input, '0')
    expect(tooltip()).toBe('此值不能小于 1')

    typeValue(input, '99')
    expect(tooltip()).toBe('此值不能大于 16')

    typeValue(input, '2.5')
    expect(tooltip()).toBe('此值须为整数')

    act(() => { input.blur() })
    expect(onCommit).not.toHaveBeenCalled()
    expect(input.value).toBe('4')
    expect(tooltip()).toBeNull()
  })

  it('合法整数在失焦或按回车时提交一次', () => {
    const { input, onCommit } = render({ value: 4, min: 1, max: 16 })

    act(() => { input.focus() })
    typeValue(input, '8')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onCommit).toHaveBeenCalledTimes(1)
    expect(onCommit).toHaveBeenCalledWith(8)
  })

  it('清空输入时按 emptyValue 提交或恢复已保存值', () => {
    const withEmpty = render({ value: 8, min: 1, max: 16, emptyValue: 4 })
    act(() => { withEmpty.input.focus() })
    typeValue(withEmpty.input, '')
    act(() => { withEmpty.input.blur() })
    expect(withEmpty.onCommit).toHaveBeenCalledExactlyOnceWith(4)

    const withoutEmpty = render({ value: 8, min: 1, max: 16, emptyValue: undefined })
    act(() => { withoutEmpty.input.focus() })
    typeValue(withoutEmpty.input, '')
    act(() => { withoutEmpty.input.blur() })
    expect(withoutEmpty.onCommit).not.toHaveBeenCalled()
    expect(withoutEmpty.input.value).toBe('8')
  })

  it('触顶最大值时按上键、加号或向上滚轮显示气泡提示', () => {
    const { input, tooltip } = render({ value: 16, min: 1, max: 16 })

    act(() => { input.focus() })
    expect(tooltip()).toBeNull()

    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(tooltip()).toBe('此值不能大于 16')

    typeValue(input, '15')
    expect(tooltip()).toBeNull()

    typeValue(input, '16')
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }))
    })
    expect(tooltip()).toBe('此值不能大于 16')

    typeValue(input, '15')
    typeValue(input, '16')
    expect(tooltip()).toBeNull()

    act(() => {
      input.dispatchEvent(new WheelEvent('wheel', { deltaY: -10, bubbles: true }))
    })
    expect(tooltip()).toBe('此值不能大于 16')
  })

  it('触顶最大值后未修改直接失焦，再次聚焦不会残留旧上限提示', () => {
    const { input, tooltip } = render({ value: 16, min: 1, max: 16 })

    act(() => { input.focus() })
    act(() => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }))
    })
    expect(tooltip()).toBe('此值不能大于 16')

    act(() => { input.blur() })
    expect(tooltip()).toBeNull()

    act(() => { input.focus() })
    expect(tooltip()).toBeNull()
  })

  it('合法但超过 getWarning 阈值时显示警告气泡', () => {
    const { input, tooltip } = render({
      value: 3,
      min: 1,
      max: undefined,
      getWarning: (next) => next > 4 ? '并发过高' : undefined,
    })

    act(() => { input.focus() })
    expect(tooltip()).toBeNull()

    typeValue(input, '10')
    expect(tooltip()).toBe('并发过高')

    typeValue(input, '0')
    expect(tooltip()).toBe('此值不能小于 1')
  })

  it('未触发 blur 直接卸载时仍会提交合法草稿并忽略非法草稿', () => {
    const onCommitValid = vi.fn()
    const valid = render({ value: 4, min: 1, max: 16, onCommit: onCommitValid })
    act(() => { valid.input.focus() })
    typeValue(valid.input, '12')
    act(() => { root.unmount() })
    expect(onCommitValid).toHaveBeenCalledExactlyOnceWith(12)

    root = createRoot(container)
    const onCommitInvalid = vi.fn()
    const invalid = render({ value: 4, min: 1, max: 16, onCommit: onCommitInvalid })
    act(() => { invalid.input.focus() })
    typeValue(invalid.input, '99')
    act(() => { root.unmount() })
    expect(onCommitInvalid).not.toHaveBeenCalled()

    root = createRoot(container)
  })

  it('外部 value 变更时重置草稿并显示新值', () => {
    const onCommit = vi.fn()
    const { input } = render({ value: 4, min: 1, max: 16, onCommit })

    act(() => { input.focus() })
    typeValue(input, '10')
    expect(input.value).toBe('10')

    render({ value: 6, min: 1, max: 16, onCommit })
    expect(input.value).toBe('6')
  })
})
