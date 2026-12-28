// @vitest-environment jsdom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/imageCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/imageCache')>()
  return {
    ...actual,
    ensureImageCached: vi.fn(actual.ensureImageCached),
    ensureImageDimensionsCached: vi.fn(async () => undefined),
  }
})

import { useStore } from '../store'
import { useGlobalClickSuppression } from '../lib/clickSuppression'
import { cacheImage, deleteCachedImage, ensureImageCached } from '../lib/imageCache'
import { normalizeSettings } from '../store/settingsSchema'
import { agentConversation, deferred, task } from '../test/storeTestHarness'
import DetailModal from './DetailModal'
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
    document.getElementById('app-dialogs')?.remove()
    useStore.setState({ lightboxImageId: null, lightboxImageList: [], detailTaskId: null, detailTaskSource: null, tasks: [], searchQuery: '' })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function openGalleryDetail() {
    const dialogs = document.createElement('div')
    dialogs.id = 'app-dialogs'
    document.body.append(dialogs)
    const search = document.createElement('input')
    search.value = 'prompt'
    appLayer.append(search)
    search.focus()
    act(() => {
      useStore.setState({
        searchQuery: search.value,
        tasks: [
          task({ id: 'task-1', outputImages: [imageId, 'second'], createdAt: 2 }),
          task({ id: 'task-2', outputImages: ['third'] }),
        ],
        detailTaskSource: { type: 'gallery' },
        lightboxImageId: null,
      })
      cacheImage('second', imageUrl)
      cacheImage('third', imageUrl)
      root.render(<><DetailModal /><TestHost /></>)
    })
    return dialogs.querySelector<HTMLImageElement>(`img[data-image-id="${imageId}"]`)!
  }

  it('从搜索框进入详情再打开全屏，焦点跟随全屏，方向键可切图和切任务', () => {
    const img = openGalleryDetail()
    act(() => img.click())
    const lightboxEl = document.querySelector('[data-lightbox-root]')
    expect(lightboxEl).not.toBeNull()
    expect(document.activeElement?.contains(lightboxEl)).toBe(true)
    expect(appLayer.hasAttribute('inert')).toBe(true)
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('second')
    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('third')
  })

  it('详情页按方向键切换任务时关闭上一张图片的菜单', () => {
    const img = openGalleryDetail()
    act(() => {
      img.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    })
    const menuButton = () => Array.from(document.querySelectorAll('button')).find((btn) => btn.textContent === '复制')
    expect(menuButton()).toBeDefined()
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    })
    expect(useStore.getState().detailTaskId).toBe('task-2')
    expect(menuButton()).toBeUndefined()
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
      const start = createTouchEvent('touchstart', [{ clientX: 20, clientY: 20 }])
      const onStart = vi.fn()
      lightboxRoot.addEventListener('touchstart', onStart)
      lightboxRoot.dispatchEvent(start)
      expect(onStart).not.toHaveBeenCalled()
      expect(start.defaultPrevented).toBe(true)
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

describe('Lightbox 跨任务与组内导航', () => {
  let root: Root
  let appLayer: HTMLDivElement
  let container: HTMLDivElement
  const sampleUrl = 'data:image/png;base64,aW1hZ2U='

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(Date.now() + 60_000)
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

    for (const id of ['img-1a', 'img-1b', 'img-2a', 'img-3a', 'img-3b', 'img-4a']) {
      cacheImage(id, sampleUrl)
    }

    const baseSettings = useStore.getState().settings
    useStore.setState({
      settings: { ...baseSettings, showTaskNavigationBar: true },
      tasks: [],
      agentConversations: [],
      searchQuery: '',
      filterStatus: 'all',
      filterFavorite: false,
      privacyMode: null,
      detailTaskId: null,
      detailTaskSource: null,
      detailTaskImageIndex: 0,
      lightboxImageId: null,
      lightboxImageList: [],
      lightboxCommentPrompt: null,
      lightboxMarkupIds: {},
      lightboxContext: null,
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
    const baseSettings = useStore.getState().settings
    useStore.setState({
      settings: { ...baseSettings, showTaskNavigationBar: true },
      tasks: [],
      inputImages: [],
      confirmDialog: null,
      agentConversations: [],
      detailTaskId: null,
      detailTaskSource: null,
      detailTaskImageIndex: 0,
      lightboxImageId: null,
      lightboxImageList: [],
      lightboxContext: null,
    })
    vi.mocked(ensureImageCached).mockReset()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  function setupGalleryTasks() {
    const multiTask = task({
      id: 'task-multi',
      createdAt: 300,
      outputImages: ['img-1a', 'img-1b'],
      outputErrors: [{ requestIndex: 0, error: '第一张失败' }],
    })
    const failedTask = task({
      id: 'task-failed',
      createdAt: 200,
      status: 'error',
      error: '请求失败',
      outputImages: [],
    })
    const singleTask = task({
      id: 'task-single',
      createdAt: 100,
      outputImages: ['img-2a'],
    })

    act(() => {
      useStore.setState({
        tasks: [multiTask, failedTask, singleTask],
        detailTaskId: multiTask.id,
        detailTaskSource: { type: 'gallery' },
        detailTaskImageIndex: 1,
      })
      useStore.getState().setLightboxImageId('img-1a', multiTask.outputImages, null, {}, {
        type: 'task-output',
        taskId: multiTask.id,
      })
    })
    return { multiTask, failedTask, singleTask }
  }

  it('画廊多任务全屏按当前任务图数显隐组内计数，底部浮条只计入有图任务并跳过失败任务', () => {
    setupGalleryTasks()

    const nav = container.querySelector('nav[aria-label="跨任务切换"]')!
    expect(nav).not.toBeNull()
    expect(nav.querySelector('output')?.textContent).toBe('1 / 2')
    expect(container.querySelector('button[aria-label="上一张图片"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="下一张图片"]')).not.toBeNull()
    expect(container.textContent).toContain('1 / 2')

    // 切换到单图任务：隐藏顶部组内计数与左右按钮，但保留底部跨任务切换条
    const nextTaskBtn = nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!
    act(() => nextTaskBtn.click())

    expect(useStore.getState().lightboxImageId).toBe('img-2a')
    expect(useStore.getState().lightboxContext).toEqual({ type: 'task-output', taskId: 'task-single' })
    expect(nav.querySelector('output')?.textContent).toBe('2 / 2')
    expect(container.querySelector('button[aria-label="上一张图片"]')).toBeNull()
    expect(container.querySelector('button[aria-label="下一张图片"]')).toBeNull()
  })

  it('点击底部浮条与组内切换同步更新 detailTaskId 和 detailTaskImageIndex', () => {
    setupGalleryTasks()

    // 组内按钮切换（任务第 0 槽位是错误槽位，img-1b 对应槽位索引 2）
    const nextImgBtn = container.querySelector<HTMLButtonElement>('button[aria-label="下一张图片"]')!
    act(() => nextImgBtn.click())
    expect(useStore.getState().lightboxImageId).toBe('img-1b')
    expect(useStore.getState().detailTaskId).toBe('task-multi')
    expect(useStore.getState().detailTaskImageIndex).toBe(2)

    // 普通 ArrowLeft 切回组内第一张图（对应槽位索引 1）
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-1a')
    expect(useStore.getState().detailTaskImageIndex).toBe(1)

    // 点击底部浮条切换到下一任务（跳过失败任务，落到单图任务槽位 0）
    const nav = container.querySelector('nav[aria-label="跨任务切换"]')!
    act(() => nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!.click())
    expect(useStore.getState().detailTaskId).toBe('task-single')
    expect(useStore.getState().detailTaskImageIndex).toBe(0)

    // 点击上一任务回到 task-multi，槽位同步到其首张本地图对应的槽位 1
    act(() => nav.querySelector<HTMLButtonElement>('button[aria-label="上一个任务"]')!.click())
    expect(useStore.getState().detailTaskId).toBe('task-multi')
    expect(useStore.getState().detailTaskImageIndex).toBe(1)
    expect(useStore.getState().lightboxImageId).toBe('img-1a')
  })

  it('Ctrl/Shift 方向键跨任务切换（含单图任务），普通左右键仅切组内图片', () => {
    setupGalleryTasks()

    // 普通 ArrowRight 仅切组内图片
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-1b')
    expect(useStore.getState().detailTaskId).toBe('task-multi')

    // Ctrl + ArrowRight 切到下一任务（单图任务）
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-2a')
    expect(useStore.getState().detailTaskId).toBe('task-single')

    // 单图任务下普通左右键不切任务
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-2a')

    // 单图任务下 Shift + ArrowUp 切回上一任务
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-1a')
    expect(useStore.getState().detailTaskId).toBe('task-multi')

    // Shift + ArrowDown 切到下一任务
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-2a')

    // Ctrl + ArrowLeft 切回上一任务
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-1a')

    // 即使前后图片共享同一 dataUrl，切换图片时仍会重置缩放
    const img = container.querySelector('img')!
    act(() => {
      vi.advanceTimersByTime(400)
      img.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
    })
    expect(container.textContent).toContain('300%')
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-2a')
    expect(container.textContent).not.toContain('300%')
  })

  it('Agent 模式下单回合多任务全屏仅在本回合有图任务间切换', () => {
    const roundTaskA = task({ id: 'round-a', createdAt: 100, outputImages: ['img-1a'] })
    const roundTaskFailed = task({ id: 'round-failed', createdAt: 150, status: 'error', error: '失败', outputImages: [] })
    const roundTaskB = task({ id: 'round-b', createdAt: 200, outputImages: ['img-3a', 'img-3b'] })
    const otherRoundTask = task({ id: 'other-round', createdAt: 300, outputImages: ['img-4a'] })
    const conv = agentConversation({
      id: 'conv-1',
      rounds: [
        {
          id: 'round-1',
          index: 0,
          userMessageId: 'u1',
          prompt: 'p1',
          inputImageIds: [],
          outputTaskIds: [roundTaskA.id, roundTaskFailed.id, roundTaskB.id],
          status: 'done',
          error: null,
          createdAt: 100,
          finishedAt: 200,
        },
        {
          id: 'round-2',
          index: 1,
          userMessageId: 'u2',
          prompt: 'p2',
          inputImageIds: [],
          outputTaskIds: [otherRoundTask.id],
          status: 'done',
          error: null,
          createdAt: 300,
          finishedAt: 350,
        },
      ],
    })

    act(() => {
      useStore.setState({
        tasks: [roundTaskA, roundTaskFailed, roundTaskB, otherRoundTask],
        agentConversations: [conv],
        detailTaskId: roundTaskA.id,
        detailTaskSource: { type: 'agent-round', conversationId: 'conv-1', roundId: 'round-1' },
        detailTaskImageIndex: 0,
      })
      useStore.getState().setLightboxImageId('img-1a', roundTaskA.outputImages, null, {}, {
        type: 'task-output',
        taskId: roundTaskA.id,
      })
    })

    const nav = container.querySelector('nav[aria-label="跨任务切换"]')!
    expect(nav.querySelector('output')?.textContent).toBe('1 / 2')

    act(() => nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!.click())
    expect(useStore.getState().lightboxImageId).toBe('img-3a')
    expect(useStore.getState().detailTaskId).toBe('round-b')
    expect(nav.querySelector('output')?.textContent).toBe('2 / 2')

    // 再次点击下一任务循环回到本回合第一项，不会跳到其他回合任务
    act(() => nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!.click())
    expect(useStore.getState().lightboxImageId).toBe('img-1a')
    expect(useStore.getState().detailTaskId).toBe('round-a')
  })

  it('关闭 showTaskNavigationBar 后隐藏底部浮条且禁用 Ctrl/Shift 方向键跨任务切换', () => {
    setupGalleryTasks()

    act(() => {
      useStore.setState((s) => ({
        settings: { ...s.settings, showTaskNavigationBar: false },
      }))
    })

    expect(container.querySelector('nav[aria-label="跨任务切换"]')).toBeNull()

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-1a')
    expect(useStore.getState().detailTaskId).toBe('task-multi')

    // 组内普通左右键仍正常工作
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().lightboxImageId).toBe('img-1b')
  })

  it('移动端轻点底部浮条计数区域不关闭 Lightbox，轻点按钮正常切换任务', () => {
    setupGalleryTasks()

    const nav = container.querySelector('nav[aria-label="跨任务切换"]')!
    const counter = nav.querySelector('output')!

    // 轻点计数区域（非 button）
    act(() => {
      counter.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 200, clientY: 600 }]))
      vi.advanceTimersByTime(60)
      counter.dispatchEvent(createTouchEvent('touchend', [{ clientX: 200, clientY: 600 }]))
      counter.click()
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(useStore.getState().lightboxImageId).toBe('img-1a')

    // 轻点下一个任务按钮
    const nextBtn = nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!
    act(() => {
      nextBtn.dispatchEvent(createTouchEvent('touchstart', [{ clientX: 240, clientY: 600 }]))
      vi.advanceTimersByTime(60)
      nextBtn.dispatchEvent(createTouchEvent('touchend', [{ clientX: 240, clientY: 600 }]))
      nextBtn.click()
    })
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(useStore.getState().lightboxImageId).toBe('img-2a')
    expect(useStore.getState().detailTaskId).toBe('task-single')
  })

  it('缓存命中切换（参考图与任务图）不会卸载 LightboxInner 重挂载', () => {
    // 非 task-output 参考图预览
    act(() => {
      useStore.setState({
        inputImages: [
          { id: 'img-1a', dataUrl: sampleUrl },
          { id: 'img-1b', dataUrl: sampleUrl },
        ],
      })
      useStore.getState().setLightboxImageId('img-1a', ['img-1a', 'img-1b'], null, {}, { type: 'input' })
    })
    const inputRootEl = container.querySelector('[data-lightbox-root]')!
    expect(inputRootEl).not.toBeNull()

    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="下一张图片"]')!.click()
    })
    expect(container.querySelector('[data-lightbox-root]')).toBe(inputRootEl)
    expect(container.querySelector('img')?.getAttribute('data-image-id')).toBe('img-1b')

    // task-output 跨任务切换
    setupGalleryTasks()
    const taskRootEl = container.querySelector('[data-lightbox-root]')!
    const nav = container.querySelector('nav[aria-label="跨任务切换"]')!

    act(() => {
      nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!.click()
    })
    expect(container.querySelector('[data-lightbox-root]')).toBe(taskRootEl)
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(container.querySelector('img')?.getAttribute('data-image-id')).toBe('img-2a')
  })

  it('参考图加载中和加载失败时仅禁用编辑，加载完成后可以打开编辑选项', async () => {
    const pending = deferred<string | undefined>()
    vi.mocked(ensureImageCached).mockReturnValueOnce(pending.promise)
    act(() => {
      useStore.setState({ inputImages: [{ id: 'ref', dataUrl: sampleUrl }] })
      useStore.getState().setLightboxImageId('ref', ['ref'], null, {}, { type: 'input' })
    })
    const button = (label: string) => Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === label)!
    const expectEditDisabled = () => {
      expect(button('替换图片').disabled).toBe(false)
      expect(button('编辑图片').disabled).toBe(true)
      act(() => button('编辑图片').click())
      expect(useStore.getState().confirmDialog).toBeNull()
    }

    expectEditDisabled()
    await act(async () => {
      pending.resolve(sampleUrl)
      await pending.promise
    })
    expect(button('编辑图片').disabled).toBe(false)
    act(() => button('编辑图片').click())
    expect(useStore.getState().confirmDialog?.title).toBe('编辑图片')

    act(() => {
      useStore.getState().setConfirmDialog(null)
      container.querySelector('img')!.dispatchEvent(new Event('error'))
    })
    expectEditDisabled()
  })

  it('参考图读取失败时仍可移除当前模型不支持的遮罩', async ({ onTestFinished }) => {
    const settings = useStore.getState().settings
    onTestFinished(() => {
      useStore.setState({ settings, maskDraft: null, toast: null })
    })
    const profile = { id: 'example', provider: 'openai', model: 'seedream-5-5-example' }
    vi.mocked(ensureImageCached).mockResolvedValueOnce(undefined)
    await act(async () => {
      useStore.setState({
        settings: normalizeSettings({ profiles: [profile], activeProfileId: profile.id }),
        inputImages: [{ id: 'missing-ref', dataUrl: '' }],
        maskDraft: { targetImageId: 'missing-ref', maskDataUrl: sampleUrl, updatedAt: 1 },
      })
      useStore.getState().setLightboxImageId('missing-ref', ['missing-ref'], null, {}, { type: 'input' })
    })
    expect(container.textContent).toContain('图片加载失败')
    const remove = Array.from(container.querySelectorAll('button')).find((btn) => btn.textContent === '移除遮罩')!
    act(() => remove.click())
    expect(useStore.getState().maskDraft).toBeNull()
    expect(container.querySelector('button:disabled')?.textContent).toBe('编辑图片')
  })

  it('缓存未命中时展示加载态与失败占位，期间禁用缩放且仍可切换任务与关闭', async () => {
    deleteCachedImage('img-async')
    deleteCachedImage('img-missing')

    const readyTask = task({ id: 'task-ready', createdAt: 300, outputImages: ['img-1a'] })
    const asyncTask = task({ id: 'task-async', createdAt: 200, outputImages: ['img-async'] })
    const missingTask = task({ id: 'task-missing', createdAt: 100, outputImages: ['img-missing'] })

    const pendingLoad = deferred<string | undefined>()
    vi.mocked(ensureImageCached).mockImplementation((id) => {
      if (id === 'img-async') return pendingLoad.promise
      if (id === 'img-missing') return Promise.resolve(undefined)
      return Promise.resolve(sampleUrl)
    })

    act(() => {
      useStore.setState({
        tasks: [readyTask, asyncTask, missingTask],
        detailTaskId: readyTask.id,
        detailTaskSource: { type: 'gallery' },
        detailTaskImageIndex: 0,
      })
      useStore.getState().setLightboxImageId('img-1a', readyTask.outputImages, null, {}, {
        type: 'task-output',
        taskId: readyTask.id,
      })
    })

    const rootEl = container.querySelector<HTMLElement>('[data-lightbox-root]')!
    const nav = container.querySelector('nav[aria-label="跨任务切换"]')!

    // 切到未缓存任务：保持 LightboxInner 挂载并显示加载态
    act(() => {
      nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!.click()
    })
    expect(container.querySelector('[data-lightbox-root]')).toBe(rootEl)
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[role="status"][aria-busy="true"]')).not.toBeNull()
    expect(container.querySelector('nav[aria-label="跨任务切换"]')).not.toBeNull()

    // 加载中尝试滚轮、双击、双指缩放均不会触发缩放或隐藏浮条
    act(() => {
      vi.advanceTimersByTime(400)
      rootEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }))
      rootEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
      rootEl.dispatchEvent(createTouchEvent('touchstart', [
        { clientX: 100, clientY: 100 },
        { clientX: 200, clientY: 100 },
      ]))
    })
    expect(container.querySelector('nav[aria-label="跨任务切换"]')).not.toBeNull()
    expect(container.textContent).not.toContain('300%')

    // 异步加载完成后平滑渲染图片
    await act(async () => {
      pendingLoad.resolve(sampleUrl)
      await pendingLoad.promise
    })
    expect(container.querySelector('[aria-busy="true"]')).toBeNull()
    expect(container.querySelector('img')?.getAttribute('data-image-id')).toBe('img-async')

    // 切到缺失图片任务：显示失败提示，禁用缩放，仍可切任务与点击背景关闭
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!.click()
      await Promise.resolve()
    })
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toContain('图片加载失败')
    expect(container.querySelector('nav[aria-label="跨任务切换"]')).not.toBeNull()

    act(() => {
      vi.advanceTimersByTime(400)
      rootEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true, cancelable: true }))
      rootEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 }))
    })
    expect(container.querySelector('nav[aria-label="跨任务切换"]')).not.toBeNull()

    // 失败态下仍可切回有效任务
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!.click()
    })
    expect(container.querySelector('img')?.getAttribute('data-image-id')).toBe('img-1a')

    // img onError 触发失败态，点击背景仍可关闭
    act(() => {
      container.querySelector('img')!.dispatchEvent(new Event('error'))
    })
    expect(container.querySelector('img')).toBeNull()
    expect(container.querySelector('[role="status"]')?.textContent).toContain('图片加载失败')

    act(() => {
      rootEl.click()
    })
    expect(useStore.getState().lightboxImageId).toBeNull()
  })

  it('存在 #app-dialogs 时全屏接入弹窗层，未缓存图片加载中按 Escape 只关闭全屏不关详情', async () => {
    const existingAppLayer = document.getElementById('app-layer')
    const appLayer = existingAppLayer ?? document.createElement('div')
    if (!existingAppLayer) {
      appLayer.id = 'app-layer'
      document.body.append(appLayer)
    }
    const appDialogs = document.createElement('div')
    appDialogs.id = 'app-dialogs'
    document.body.append(appDialogs)

    const pendingLoad = deferred<string | undefined>()
    vi.mocked(ensureImageCached).mockImplementationOnce(() => pendingLoad.promise)

    const targetTask = task({
      id: 'task-dialog-esc',
      createdAt: 1000,
      inputImageIds: ['img-uncached-ref'],
      outputImages: ['img-1a'],
    })

    try {
      act(() => {
        useStore.setState({
          tasks: [targetTask],
          detailTaskId: targetTask.id,
          detailTaskSource: { type: 'gallery' },
          detailTaskImageIndex: 0,
        })
        root.render(
          <>
            <DetailModal />
            <Lightbox />
          </>,
        )
      })

      // 打开未缓存参考图，Lightbox 立即占位顶层弹窗层并将详情置为 inert
      act(() => {
        useStore.getState().setLightboxImageId('img-uncached-ref')
      })
      expect(appLayer.hasAttribute('inert')).toBe(true)
      expect(appDialogs.children.length).toBe(2)
      expect(appDialogs.children[0].hasAttribute('inert')).toBe(true)

      // 加载期间按 Escape 只关闭 Lightbox，详情弹窗保持打开并解除 inert
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
      })
      expect(useStore.getState().lightboxImageId).toBeNull()
      expect(useStore.getState().detailTaskId).toBe(targetTask.id)
      expect(appDialogs.children.length).toBe(1)
      expect(appDialogs.children[0].hasAttribute('inert')).toBe(false)

      pendingLoad.resolve(sampleUrl)
      await pendingLoad.promise

      // 非任务输出参考图加载失败时，仍渲染失败占位且可点击背景关闭（不残留空 inert 弹窗层）
      vi.mocked(ensureImageCached).mockResolvedValueOnce(undefined)
      await act(async () => {
        useStore.getState().setLightboxImageId('img-missing-ref')
        await Promise.resolve()
      })
      const failedLightbox = appDialogs.querySelector<HTMLElement>('[data-lightbox-root]')
      expect(failedLightbox).not.toBeNull()
      expect(failedLightbox!.textContent).toContain('图片加载失败')
      act(() => {
        vi.advanceTimersByTime(400)
        failedLightbox!.click()
      })
      expect(useStore.getState().lightboxImageId).toBeNull()
      expect(appDialogs.children.length).toBe(1)
    } finally {
      act(() => root.unmount())
      if (!existingAppLayer) appLayer.remove()
      appDialogs.remove()
    }
  })

  it('放大预览容器不设置 will-change: transform，避免高分原图缩放被锁定在 1x 纹理', () => {
    act(() => {
      useStore.setState({ lightboxImageId: 'img-1a', lightboxImageList: ['img-1a'], lightboxContext: null })
      root.render(<Lightbox />)
    })

    const rootEl = container.querySelector<HTMLElement>('[data-lightbox-root]')!
    const img = container.querySelector<HTMLImageElement>('img[data-image-id="img-1a"]')!
    const zoomWrapper = img.parentElement as HTMLElement

    expect(zoomWrapper.style.willChange).toBe('')
    expect(zoomWrapper.style.transform).toContain('scale(1)')

    act(() => {
      rootEl.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }))
    })
    expect(zoomWrapper.style.willChange).toBe('')
    expect(zoomWrapper.style.transform).toContain('scale(1.15)')
  })
})
