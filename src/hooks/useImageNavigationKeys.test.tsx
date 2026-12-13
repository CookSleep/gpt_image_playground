// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useImageNavigationKeys, type UseImageNavigationKeysOptions } from './useImageNavigationKeys'

function KeyHarness({
  active,
  navigate,
  options,
}: {
  active: boolean
  navigate: (step: -1 | 1) => void
  options?: UseImageNavigationKeysOptions
}) {
  useImageNavigationKeys(active, navigate, options)
  return null
}

describe('useImageNavigationKeys', () => {
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    document.body.innerHTML = '<div id="app-layer"></div><div id="app-dialogs"></div><div id="confirm-dialogs"></div>'
    root = createRoot(document.getElementById('app-layer')!)
  })

  afterEach(() => {
    act(() => root.unmount())
    document.body.replaceChildren()
    vi.unstubAllGlobals()
  })

  function renderHarness(active: boolean, navigate: (step: -1 | 1) => void, options?: UseImageNavigationKeysOptions) {
    act(() => {
      root.render(<KeyHarness active={active} navigate={navigate} options={options} />)
    })
  }

  it('handles unmodified horizontal arrows in plain-horizontal mode', () => {
    const navigate = vi.fn()
    renderHarness(true, navigate)

    const leftEvent = new KeyboardEvent('keydown', { key: 'ArrowLeft', cancelable: true })
    window.dispatchEvent(leftEvent)
    expect(navigate).toHaveBeenLastCalledWith(-1)
    expect(leftEvent.defaultPrevented).toBe(true)

    const rightEvent = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true })
    window.dispatchEvent(rightEvent)
    expect(navigate).toHaveBeenLastCalledWith(1)
    expect(rightEvent.defaultPrevented).toBe(true)

    // 忽略上下键和带修饰键的组合
    for (const init of [
      { key: 'ArrowUp' },
      { key: 'ArrowDown' },
      { key: 'ArrowLeft', ctrlKey: true },
      { key: 'ArrowRight', shiftKey: true },
      { key: 'ArrowLeft', altKey: true },
      { key: 'ArrowRight', metaKey: true },
    ]) {
      window.dispatchEvent(new KeyboardEvent('keydown', init))
    }
    expect(navigate).toHaveBeenCalledTimes(2)
  })

  it('handles Ctrl/Shift with all four arrows in modified-all mode', () => {
    const navigate = vi.fn()
    renderHarness(true, navigate, { mode: 'modified-all' })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', ctrlKey: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, cancelable: true }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', ctrlKey: true, cancelable: true }))
    expect(navigate.mock.calls).toEqual([[-1], [-1], [1], [1]])

    // 忽略无修饰键或含 Alt / Meta 的组合
    for (const init of [
      { key: 'ArrowLeft' },
      { key: 'ArrowRight' },
      { key: 'ArrowLeft', ctrlKey: true, altKey: true },
      { key: 'ArrowRight', shiftKey: true, metaKey: true },
    ]) {
      window.dispatchEvent(new KeyboardEvent('keydown', init))
    }
    expect(navigate).toHaveBeenCalledTimes(4)
  })

  it('only responds when active and matching the top dialog layer', () => {
    const navigate = vi.fn()
    const appDialogs = document.getElementById('app-dialogs')!
    const confirmDialogs = document.getElementById('confirm-dialogs')!
    const detailLayer = document.createElement('div')
    appDialogs.appendChild(detailLayer)

    renderHarness(false, navigate, { layer: detailLayer })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    expect(navigate).not.toHaveBeenCalled()

    renderHarness(true, navigate, { layer: detailLayer })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    expect(navigate).toHaveBeenCalledTimes(1)

    // 顶层弹出确认框后不再响应下层弹窗的方向键
    const confirmLayer = document.createElement('div')
    confirmDialogs.appendChild(confirmLayer)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(navigate).toHaveBeenCalledTimes(1)

    confirmLayer.remove()
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }))
    expect(navigate).toHaveBeenCalledTimes(2)
  })

  it('ignores editable targets, composing events, and defaultPrevented events', () => {
    const navigate = vi.fn()
    renderHarness(true, navigate)

    const input = document.createElement('input')
    const textarea = document.createElement('textarea')
    const select = document.createElement('select')
    const editableTrue = document.createElement('div')
    editableTrue.setAttribute('contenteditable', 'true')
    const editableEmpty = document.createElement('div')
    editableEmpty.setAttribute('contenteditable', '')
    const editablePlain = document.createElement('div')
    editablePlain.setAttribute('contenteditable', 'plaintext-only')
    const editableFalse = document.createElement('div')
    editableFalse.setAttribute('contenteditable', 'false')
    document.body.append(input, textarea, select, editableTrue, editableEmpty, editablePlain, editableFalse)

    for (const el of [input, textarea, select, editableTrue, editableEmpty, editablePlain]) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    }
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', isComposing: true }))
    const prevented = new KeyboardEvent('keydown', { key: 'ArrowRight', cancelable: true })
    prevented.preventDefault()
    window.dispatchEvent(prevented)
    expect(navigate).not.toHaveBeenCalled()

    editableFalse.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    expect(navigate).toHaveBeenCalledWith(1)
  })
})
