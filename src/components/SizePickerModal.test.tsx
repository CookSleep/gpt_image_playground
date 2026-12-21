// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getImageModelOptions, resolveSizePolicy } from '../domain/image'
import { t } from '../lib/i18n'
import { dismissAllTooltips } from '../lib/tooltipDismiss'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import SizePickerModal from './SizePickerModal'

describe('SizePickerModal', () => {
  let container: HTMLDivElement
  let root: Root
  const onSelect = vi.fn()
  const tooltip = () => document.body.querySelector('.fixed.pointer-events-none')
  const button = (label: string) => Array.from(container.querySelectorAll('button')).find((el) => el.textContent === label)!

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.useFakeTimers()
    onSelect.mockClear()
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

  function renderModal(currentSize = '1024x1024') {
    const tiered = currentSize === '2K'
    const profile = createDefaultOpenAIProfile({ model: tiered ? 'seedream-5.5' : 'example-image' })
    const sizePolicy = resolveSizePolicy(profile, tiered ? 'seedream' : 'pixels', {
      ...getImageModelOptions(profile), hasCustomImageSize: false, codexCliSize: false,
    })
    const allowedSize = tiered ? currentSize : sizePolicy.normalizePixels(currentSize)
    act(() => root.render(
      <SizePickerModal
        currentSize={currentSize}
        onSelect={onSelect}
        onClose={vi.fn()}
        autoDisabledReason={tiered ? undefined : '不支持自动尺寸'}
        sizePolicy={sizePolicy}
        resolveSizeSelection={(params) => ({
          params,
          error: params.size === allowedSize ? undefined : '不支持该尺寸',
        })}
      />,
    ))
  }

  function dispatch(el: HTMLElement, type: string) {
    act(() => { el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })) })
  }

  it.each([
    ['1024x1024', '自动', '不支持自动尺寸'],
    ['1024x1024', '4K', '不支持该尺寸'],
    ['1024x1024', '16:9', '不支持该尺寸'],
    ['2K', '4K', '不支持该尺寸'],
  ])('当前尺寸为 %s 时，禁用的 %s 可点击、长按和重复查看原因，保留原选择', (size, label, reason) => {
    renderModal(size)
    const target = button(label)
    expect(target.getAttribute('aria-disabled')).toBe('true')
    act(() => target.click())
    expect(tooltip()?.textContent).toBe(reason)
    dispatch(container, 'pointerdown')
    expect(tooltip()).toBeNull()

    dispatch(target, 'touchstart')
    act(() => { vi.advanceTimersByTime(499) })
    expect(tooltip()).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(tooltip()?.textContent).toBe(reason)
    dispatch(target, 'touchend')
    dispatch(container, 'touchstart')
    expect(tooltip()).toBeNull()

    dispatch(target, 'pointerdown')
    dispatch(target, 'touchstart')
    dispatch(target, 'touchend')
    act(() => target.click())
    expect(tooltip()?.textContent).toBe(reason)
    expect(onSelect).not.toHaveBeenCalled()
    act(() => button('确定').click())
    expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ size }))
  })

  it('滑动经过禁用按钮不显示气泡，悬停或聚焦显示原因，移出或失焦关闭', () => {
    renderModal()
    const target = button('16:9')
    act(() => {
      for (const [type, y] of [['touchstart', 10], ['touchmove', 60]] as const) {
        const event = new Event(type, { bubbles: true })
        Object.defineProperty(event, 'touches', { value: [{ clientX: 10, clientY: y }] })
        target.dispatchEvent(event)
      }
      vi.advanceTimersByTime(500)
    })
    dispatch(target, 'touchend')
    expect(tooltip()).toBeNull()
    dispatch(target, 'mouseover')
    expect(tooltip()?.textContent).toBe('不支持该尺寸')
    dispatch(target, 'pointerout')
    expect(tooltip()).toBeNull()
    act(() => target.focus())
    expect(tooltip()?.textContent).toBe('不支持该尺寸')
    act(() => target.blur())
    expect(tooltip()).toBeNull()
  })

  it('规整提示可点击、长按查看，点外部或全局关闭后可重弹', () => {
    renderModal('1234x987')
    const reason = t('sizePickerModal.theImageSizeWasAdjustedToFit')
    const icon = container.querySelector<HTMLButtonElement>(`button[aria-label="${reason}"]`)!
    act(() => icon.click())
    expect(tooltip()?.textContent).toBe(reason)
    dispatch(container, 'pointerdown')
    expect(tooltip()).toBeNull()
    act(() => icon.click())
    expect(tooltip()?.textContent).toBe(reason)
    act(() => dismissAllTooltips())
    expect(tooltip()).toBeNull()

    dispatch(icon, 'touchstart')
    act(() => { vi.advanceTimersByTime(499) })
    expect(tooltip()).toBeNull()
    act(() => { vi.advanceTimersByTime(1) })
    expect(tooltip()?.textContent).toBe(reason)
  })
})
