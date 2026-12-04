import { useEffect, useRef, useState } from 'react'
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react'

export type DropPosition = 'before' | 'after'

const DRAG_THRESHOLD_PX = 5
const EDGE_SCROLL_ZONE_PX = 30
const EDGE_SCROLL_MAX_STEP_PX = 10

let nextListId = 0

interface DragSession {
  id: string
  pointerId: number
  startX: number
  startY: number
  clientX: number
  clientY: number
  moved: boolean
  overId: string | null
  dropPosition: DropPosition | null
  scrollContainer: HTMLElement | null
}

export interface UseVerticalDragReorderOptions {
  disabled?: boolean
  onReorder: (sourceId: string, targetId: string, position: DropPosition) => void
}

export function reorderById<T>(
  items: readonly T[],
  getId: (item: T) => string,
  sourceId: string,
  targetId: string,
  position: DropPosition,
): T[] | null {
  if (sourceId === targetId) return null
  const sourceIndex = items.findIndex((item) => getId(item) === sourceId)
  const targetIndex = items.findIndex((item) => getId(item) === targetId)
  if (sourceIndex < 0 || targetIndex < 0) return null

  let insertIndex = targetIndex
  if (position === 'after') insertIndex += 1
  if (sourceIndex < targetIndex) insertIndex -= 1
  if (insertIndex === sourceIndex) return null

  const next = [...items]
  const [removed] = next.splice(sourceIndex, 1)
  next.splice(insertIndex, 0, removed)
  return next
}

export function useVerticalDragReorder(options: UseVerticalDragReorderOptions) {
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [overId, setOverId] = useState<string | null>(null)
  const [dropPosition, setDropPosition] = useState<DropPosition | null>(null)

  const listIdRef = useRef<string | null>(null)
  if (listIdRef.current === null) listIdRef.current = String(++nextListId)
  const listId = listIdRef.current

  const optionsRef = useRef(options)
  optionsRef.current = options

  const sessionRef = useRef<DragSession | null>(null)
  const autoScrollFrameRef = useRef<number | null>(null)
  const cleanupClickSuppressionRef = useRef<(() => void) | null>(null)

  const clearClickSuppression = () => {
    cleanupClickSuppressionRef.current?.()
    cleanupClickSuppressionRef.current = null
  }

  const suppressTrailingClick = () => {
    clearClickSuppression()
    const stopClick = (event: MouseEvent) => {
      clearClickSuppression()
      if (event.cancelable) event.preventDefault()
      event.stopPropagation()
      event.stopImmediatePropagation()
    }
    const timer = window.setTimeout(clearClickSuppression, 0)
    document.addEventListener('click', stopClick, true)
    cleanupClickSuppressionRef.current = () => {
      window.clearTimeout(timer)
      document.removeEventListener('click', stopClick, true)
    }
  }

  const stopAutoScroll = () => {
    if (autoScrollFrameRef.current === null) return
    window.cancelAnimationFrame(autoScrollFrameRef.current)
    autoScrollFrameRef.current = null
  }

  const resetDrag = () => {
    stopAutoScroll()
    sessionRef.current = null
    setDraggedId(null)
    setOverId(null)
    setDropPosition(null)
  }

  const updateDropTarget = (session: DragSession) => {
    const hit = document.elementFromPoint(session.clientX, session.clientY)
    const targetEl = hit?.closest(`[data-reorder-list="${listId}"][data-reorder-item]`) as HTMLElement | null
    if (!targetEl) return

    const targetId = targetEl.getAttribute('data-reorder-item')
    if (!targetId) return

    if (targetId === session.id) {
      if (session.overId !== null || session.dropPosition !== null) {
        session.overId = null
        session.dropPosition = null
        setOverId(null)
        setDropPosition(null)
      }
      return
    }

    const rect = targetEl.getBoundingClientRect()
    const position: DropPosition = session.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
    if (session.overId !== targetId || session.dropPosition !== position) {
      session.overId = targetId
      session.dropPosition = position
      setOverId(targetId)
      setDropPosition(position)
    }
  }

  const getEdgeScrollDelta = (session: DragSession) => {
    const container = session.scrollContainer
    if (!container || container.scrollHeight <= container.clientHeight) return 0
    const bounds = container.getBoundingClientRect()
    const topDistance = session.clientY - bounds.top
    if (topDistance < EDGE_SCROLL_ZONE_PX) {
      const ratio = Math.min(1, Math.max(0.2, (EDGE_SCROLL_ZONE_PX - topDistance) / EDGE_SCROLL_ZONE_PX))
      return -Math.round(EDGE_SCROLL_MAX_STEP_PX * ratio)
    }
    const bottomDistance = bounds.bottom - session.clientY
    if (bottomDistance < EDGE_SCROLL_ZONE_PX) {
      const ratio = Math.min(1, Math.max(0.2, (EDGE_SCROLL_ZONE_PX - bottomDistance) / EDGE_SCROLL_ZONE_PX))
      return Math.round(EDGE_SCROLL_MAX_STEP_PX * ratio)
    }
    return 0
  }

  const syncAutoScroll = () => {
    const session = sessionRef.current
    if (!session || !session.moved || getEdgeScrollDelta(session) === 0) {
      stopAutoScroll()
      return
    }
    if (autoScrollFrameRef.current !== null) return

    const step = () => {
      autoScrollFrameRef.current = null
      const current = sessionRef.current
      if (!current || !current.moved || !current.scrollContainer) return
      const delta = getEdgeScrollDelta(current)
      if (delta === 0) return

      const previousTop = current.scrollContainer.scrollTop
      current.scrollContainer.scrollTop += delta
      if (current.scrollContainer.scrollTop !== previousTop) {
        updateDropTarget(current)
      }
      autoScrollFrameRef.current = window.requestAnimationFrame(step)
    }

    autoScrollFrameRef.current = window.requestAnimationFrame(step)
  }

  useEffect(() => {
    if (options.disabled && sessionRef.current) resetDrag()
  }, [options.disabled])

  useEffect(() => () => {
    stopAutoScroll()
    clearClickSuppression()
  }, [])

  const getItemProps = (id: string) => ({
    'data-reorder-list': listId,
    'data-reorder-item': id,
  })

  const getHandleProps = (id: string, itemDisabled = false) => ({
    'data-drag-handle': '',
    onClick: (e: ReactMouseEvent) => {
      e.stopPropagation()
    },
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (optionsRef.current.disabled || itemDisabled) return
      if (e.pointerType === 'mouse' && e.button !== 0) return
      e.stopPropagation()
      if (e.pointerType === 'mouse') e.preventDefault()

      const handleEl = e.currentTarget
      handleEl.setPointerCapture?.(e.pointerId)
      const scrollContainer = handleEl.closest('.custom-scrollbar') as HTMLElement | null

      sessionRef.current = {
        id,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        clientX: e.clientX,
        clientY: e.clientY,
        moved: false,
        overId: null,
        dropPosition: null,
        scrollContainer,
      }
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current
      if (!session || session.pointerId !== e.pointerId) return

      session.clientX = e.clientX
      session.clientY = e.clientY

      if (!session.moved) {
        if (Math.abs(e.clientX - session.startX) <= DRAG_THRESHOLD_PX && Math.abs(e.clientY - session.startY) <= DRAG_THRESHOLD_PX) {
          return
        }
        session.moved = true
        setDraggedId(session.id)
      }

      updateDropTarget(session)
      syncAutoScroll()
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current
      if (!session || session.pointerId !== e.pointerId) return

      const shouldReorder = session.moved && session.overId && session.dropPosition && session.overId !== session.id
      const sourceId = session.id
      const targetId = session.overId
      const position = session.dropPosition

      resetDrag()
      // 阻止手柄交互松手后浏览器在公共祖先上派发的尾随 click（避免误关弹窗或误选行）
      suppressTrailingClick()
      if (shouldReorder && targetId && position) {
        optionsRef.current.onReorder(sourceId, targetId, position)
      }
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current
      if (!session || session.pointerId !== e.pointerId) return
      resetDrag()
    },
    onLostPointerCapture: (e: ReactPointerEvent<HTMLElement>) => {
      const session = sessionRef.current
      if (!session || session.pointerId !== e.pointerId) return
      resetDrag()
    },
  })

  return {
    draggedId,
    overId,
    dropPosition,
    getItemProps,
    getHandleProps,
  }
}
