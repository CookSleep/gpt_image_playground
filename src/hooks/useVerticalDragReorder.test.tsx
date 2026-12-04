// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reorderById, useVerticalDragReorder, type DropPosition } from './useVerticalDragReorder'

describe('reorderById', () => {
  const items = [{ id: 'a' }, { id: 'b' }, { id: 'c' }]
  const getId = (item: { id: string }) => item.id

  it('向后移动到目标项之前或之后', () => {
    expect(reorderById(items, getId, 'a', 'b', 'after')?.map(getId)).toEqual(['b', 'a', 'c'])
    expect(reorderById(items, getId, 'a', 'c', 'before')?.map(getId)).toEqual(['b', 'a', 'c'])
    expect(reorderById(items, getId, 'a', 'c', 'after')?.map(getId)).toEqual(['b', 'c', 'a'])
  })

  it('向前移动到目标项之前或之后', () => {
    expect(reorderById(items, getId, 'c', 'a', 'before')?.map(getId)).toEqual(['c', 'a', 'b'])
    expect(reorderById(items, getId, 'c', 'a', 'after')?.map(getId)).toEqual(['a', 'c', 'b'])
    expect(reorderById(items, getId, 'c', 'b', 'before')?.map(getId)).toEqual(['a', 'c', 'b'])
  })

  it('实际顺序不变或标识无效时返回 null', () => {
    expect(reorderById(items, getId, 'a', 'a', 'before')).toBeNull()
    expect(reorderById(items, getId, 'a', 'b', 'before')).toBeNull()
    expect(reorderById(items, getId, 'c', 'b', 'after')).toBeNull()
    expect(reorderById(items, getId, 'missing', 'b', 'after')).toBeNull()
  })
})

function TestList({
  disabled = false,
  onReorder,
  onBackdropClick,
  onItemClick,
}: {
  disabled?: boolean
  onReorder: (sourceId: string, targetId: string, position: DropPosition) => void
  onBackdropClick?: () => void
  onItemClick?: (id: string) => void
}) {
  const reorder = useVerticalDragReorder({ disabled, onReorder })
  return (
    <div data-testid="backdrop" onClick={onBackdropClick}>
      <div
        className="custom-scrollbar"
        data-testid="scroll"
        data-dragged={reorder.draggedId ?? ''}
        data-over={reorder.overId ?? ''}
        data-pos={reorder.dropPosition ?? ''}
      >
        {['a', 'b', 'c'].map((id) => (
          <div key={id} data-testid={`item-${id}`} onClick={() => onItemClick?.(id)} {...reorder.getItemProps(id)}>
            <div data-testid={`handle-${id}`} {...reorder.getHandleProps(id)}>
              {id}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

function createPointerEvent(type: string, init: { pointerId?: number; clientX?: number; clientY?: number; pointerType?: string; button?: number } = {}) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
    button: init.button ?? 0,
  }) as PointerEvent
  Object.defineProperty(event, 'pointerId', { value: init.pointerId ?? 1 })
  Object.defineProperty(event, 'pointerType', { value: init.pointerType ?? 'mouse' })
  return event
}

describe('useVerticalDragReorder', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function mountList(
    onReorder: (s: string, t: string, p: DropPosition) => void,
    disabled = false,
    callbacks: { onBackdropClick?: () => void; onItemClick?: (id: string) => void } = {},
  ) {
    act(() => root.render(<TestList onReorder={onReorder} disabled={disabled} {...callbacks} />))
    const backdrop = container.querySelector('[data-testid="backdrop"]') as HTMLDivElement
    const scroll = container.querySelector('[data-testid="scroll"]') as HTMLDivElement
    const items = {
      a: container.querySelector('[data-testid="item-a"]') as HTMLDivElement,
      b: container.querySelector('[data-testid="item-b"]') as HTMLDivElement,
      c: container.querySelector('[data-testid="item-c"]') as HTMLDivElement,
    }
    const handles = {
      a: container.querySelector('[data-testid="handle-a"]') as HTMLDivElement,
      b: container.querySelector('[data-testid="handle-b"]') as HTMLDivElement,
      c: container.querySelector('[data-testid="handle-c"]') as HTMLDivElement,
    }

    const rectMap = new Map<HTMLElement, DOMRect>([
      [scroll, new DOMRect(0, 0, 200, 120)],
      [items.a, new DOMRect(0, 0, 200, 40)],
      [items.b, new DOMRect(0, 40, 200, 40)],
      [items.c, new DOMRect(0, 80, 200, 40)],
    ])
    for (const [el, rect] of rectMap) {
      vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(rect)
    }

    document.elementFromPoint = vi.fn((_x: number, y: number) => {
      if (y < 40) return items.a
      if (y < 80) return items.b
      return items.c
    })

    return { backdrop, scroll, items, handles }
  }

  it('移动未超过 5px 阈值时不进入拖拽态也不触发重排', () => {
    const onReorder = vi.fn()
    const { scroll, handles } = mountList(onReorder)

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
      handles.a.dispatchEvent(createPointerEvent('pointermove', { clientX: 13, clientY: 14 }))
    })
    expect(scroll.dataset.dragged).toBe('')

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerup', { clientX: 13, clientY: 14 }))
    })
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('拖拽到目标项上半区和下半区并落手时回调对应位置', () => {
    const onReorder = vi.fn()
    const { scroll, handles } = mountList(onReorder)

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
      handles.a.dispatchEvent(createPointerEvent('pointermove', { clientX: 10, clientY: 110 }))
    })
    expect(scroll.dataset.dragged).toBe('a')
    expect(scroll.dataset.over).toBe('c')
    expect(scroll.dataset.pos).toBe('after')

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerup', { clientX: 10, clientY: 110 }))
    })
    expect(onReorder).toHaveBeenCalledWith('a', 'c', 'after')
    expect(scroll.dataset.dragged).toBe('')
    expect(scroll.dataset.over).toBe('')

    act(() => {
      handles.c.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 100 }))
      handles.c.dispatchEvent(createPointerEvent('pointermove', { clientX: 10, clientY: 10 }))
    })
    expect(scroll.dataset.over).toBe('a')
    expect(scroll.dataset.pos).toBe('before')

    act(() => {
      handles.c.dispatchEvent(createPointerEvent('pointerup', { clientX: 10, clientY: 10 }))
    })
    expect(onReorder).toHaveBeenCalledWith('c', 'a', 'before')
  })

  it('拖回自身或触发 pointercancel 时不重排并重置状态', () => {
    const onReorder = vi.fn()
    const { scroll, handles } = mountList(onReorder)

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
      handles.a.dispatchEvent(createPointerEvent('pointermove', { clientX: 10, clientY: 70 }))
      handles.a.dispatchEvent(createPointerEvent('pointermove', { clientX: 10, clientY: 20 }))
    })
    expect(scroll.dataset.over).toBe('')
    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerup', { clientX: 10, clientY: 20 }))
    })
    expect(onReorder).not.toHaveBeenCalled()

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
      handles.a.dispatchEvent(createPointerEvent('pointermove', { clientX: 10, clientY: 110 }))
      handles.a.dispatchEvent(createPointerEvent('pointercancel', { clientX: 10, clientY: 110 }))
    })
    expect(scroll.dataset.dragged).toBe('')
    expect(onReorder).not.toHaveBeenCalled()
  })

  it('拖到可滚动容器底部边缘时触发自动滚动', () => {
    const onReorder = vi.fn()
    let rafCallback: FrameRequestCallback | null = null
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallback = cb
      return 1
    })
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    const { scroll, handles } = mountList(onReorder)
    Object.defineProperty(scroll, 'scrollHeight', { value: 400, configurable: true })
    Object.defineProperty(scroll, 'clientHeight', { value: 120, configurable: true })
    scroll.scrollTop = 0

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
      handles.a.dispatchEvent(createPointerEvent('pointermove', { clientX: 10, clientY: 115 }))
    })
    expect(rafCallback).not.toBeNull()

    act(() => {
      rafCallback?.(16)
    })
    expect(scroll.scrollTop).toBeGreaterThan(0)

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerup', { clientX: 10, clientY: 115 }))
    })
    expect(cancelSpy).toHaveBeenCalled()
  })

  it('手柄拖拽松手后会抑制当次尾随 click，且不影响后续正常点击', async () => {
    const onReorder = vi.fn()
    const onBackdropClick = vi.fn()
    const onItemClick = vi.fn()
    const { backdrop, items, handles } = mountList(onReorder, false, { onBackdropClick, onItemClick })

    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
      handles.a.dispatchEvent(createPointerEvent('pointermove', { clientX: 10, clientY: 110 }))
      handles.a.dispatchEvent(createPointerEvent('pointerup', { clientX: 10, clientY: 110 }))
      // 模拟浏览器在公共祖先（如外层遮罩）上派发的尾随 click
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onReorder).toHaveBeenCalledWith('a', 'c', 'after')
    expect(onBackdropClick).not.toHaveBeenCalled()

    // 紧接着的真实点击行仍应正常触发
    act(() => {
      items.b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onItemClick).toHaveBeenCalledWith('b')

    // 未达到拖拽阈值但从手柄松手时，同样抑制当次滑偏 click，并在下个宏任务自动清理
    onItemClick.mockClear()
    act(() => {
      handles.a.dispatchEvent(createPointerEvent('pointerdown', { clientX: 10, clientY: 10 }))
      handles.a.dispatchEvent(createPointerEvent('pointerup', { clientX: 12, clientY: 10 }))
      items.a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onItemClick).not.toHaveBeenCalled()

    await new Promise((resolve) => window.setTimeout(resolve, 0))
    act(() => {
      items.a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onItemClick).toHaveBeenCalledWith('a')
  })
})
