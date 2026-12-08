// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStore } from '../store'
import { useGlobalClickSuppression } from '../lib/clickSuppression'
import { cacheImage } from '../lib/imageCache'
import Lightbox from './Lightbox'
import ImageContextMenu from './ImageContextMenu'

function TestHost() {
  useGlobalClickSuppression()
  return (
    <>
      <Lightbox />
      <ImageContextMenu />
    </>
  )
}

function createTouchEvent(type: 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel', points: Array<{ clientX: number; clientY: number }>) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const active = type === 'touchend' || type === 'touchcancel' ? [] : points
  Object.defineProperty(event, 'touches', { value: active })
  Object.defineProperty(event, 'changedTouches', { value: points })
  return event
}

describe('Lightbox 移动端触控与长按菜单交互', () => {
  let root: Root
  let appLayer: HTMLDivElement
  let container: HTMLDivElement
  const imageId = 'lightbox-test-image'
  const imageUrl = 'data:image/png;base64,aW1hZ2U='

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('isSecureContext', true)
    vi.stubGlobal('ClipboardItem', class {})
    vi.stubGlobal('matchMedia', vi.fn(() => ({
      matches: true,
      media: '(pointer: coarse)',
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })))
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { write: vi.fn(async () => {}) },
    })

    cacheImage(imageId, imageUrl)
    useStore.setState({
      lightboxImageId: imageId,
      lightboxImageList: [imageId],
      lightboxCommentPrompt: null,
      lightboxMarkupIds: {},
      lightboxContext: null,
      detailTaskId: 'task-1',
    })

    appLayer = document.createElement('div')
    appLayer.id = 'app-layer'
    container = document.createElement('div')
    appLayer.appendChild(container)
    document.body.appendChild(appLayer)

    root = createRoot(container)
    act(() => root.render(<TestHost />))
  })

  afterEach(() => {
    act(() => root.unmount())
    appLayer.remove()
    useStore.setState({ lightboxImageId: null, lightboxImageList: [], detailTaskId: null })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('长按图片弹出上下文菜单后松手不关闭全屏预览', () => {
    const img = container.querySelector('img')!
    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(500)
      img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }))
    })
    expect(appLayer.textContent).toContain('下载')

    act(() => {
      vi.advanceTimersByTime(100)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(useStore.getState().lightboxImageId).toBe(imageId)
    expect(appLayer.textContent).toContain('下载')
  })

  it('长按弹出上下文菜单松手后立即点击菜单按钮不被全局点击抑制吞掉', () => {
    const img = container.querySelector('img')!
    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(500)
      img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }))
    })
    act(() => {
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(50)
    })

    const copyButton = Array.from(appLayer.querySelectorAll('button')).find((btn) => btn.textContent?.includes('复制'))!
    act(() => {
      copyButton.click()
    })
    expect(appLayer.textContent).not.toContain('下载')
    expect(useStore.getState().lightboxImageId).toBe(imageId)
  })

  it('系统较短长按触发 contextmenu 时松手也不关闭全屏预览', () => {
    const img = container.querySelector('img')!
    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(180)
      img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }))
    })
    act(() => {
      vi.advanceTimersByTime(40)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(useStore.getState().lightboxImageId).toBe(imageId)
    expect(appLayer.textContent).toContain('下载')
  })

  it('未派发 contextmenu 的长按松手也不关闭全屏预览', () => {
    const img = container.querySelector('img')!
    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(450)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(500)
    })

    expect(useStore.getState().lightboxImageId).toBe(imageId)
  })

  it('长按弹出菜单后点按预览区域先收起菜单而不退出全屏，再次轻点才退出', () => {
    const img = container.querySelector('img')!
    const lightboxRoot = container.querySelector<HTMLElement>('[data-lightbox-root]')!

    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(500)
      img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 120, clientY: 160 }))
    })
    act(() => {
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    expect(appLayer.textContent).toContain('下载')

    // 第一次点按背景：只关闭菜单，保留全屏预览
    act(() => {
      lightboxRoot.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 20, clientY: 20 }]))
      lightboxRoot.dispatchEvent(createTouchEvent('touchend', [{ clientX: 20, clientY: 20 }]))
    })
    act(() => {
      vi.advanceTimersByTime(500)
    })
    expect(appLayer.textContent).not.toContain('下载')
    expect(useStore.getState().lightboxImageId).toBe(imageId)

    // 再次轻点图片：正常退出全屏预览
    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(60)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(useStore.getState().lightboxImageId).toBeNull()
  })

  it('短按图片仍可关闭，双击图片仍可放大', () => {
    const img = container.querySelector('img')!

    // 双击放大
    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(50)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(100)
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(50)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(useStore.getState().lightboxImageId).toBe(imageId)
    expect(container.textContent).toContain('300%')

    // 再次双击还原
    act(() => {
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(50)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(100)
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(50)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    expect(container.textContent).not.toContain('300%')

    // 单击退出
    act(() => {
      vi.advanceTimersByTime(400)
      img.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 120, clientY: 160 }]))
      vi.advanceTimersByTime(80)
      img.dispatchEvent(createTouchEvent('touchend', [{ clientX: 120, clientY: 160 }]))
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(useStore.getState().lightboxImageId).toBeNull()
  })
})
