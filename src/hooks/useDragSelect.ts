import { useEffect, useRef, useState } from 'react'
import { getPageScroller, getPageScrollTop } from '../lib/pageScroll'
import { isMac } from '../lib/platform'

export interface DragSelectRect {
  left: number
  right: number
  top: number
  bottom: number
}

interface UseDragSelectOptions {
  containerSelector: string
  itemSelector: string
  getItemId?: (element: Element) => string | null
  getHitIds?: (rect: DragSelectRect) => Iterable<string>
  onSelectionChange: (selectedIds: string[]) => void
  initialSelectedIds?: string[]
  onSuppressClick?: () => void
  onCtrlWheel?: () => void
  ignoreDraggable?: boolean
}

function getDomHitIds(
  containerSelector: string,
  itemSelector: string,
  getItemId: ((element: Element) => string | null) | undefined,
  rect: DragSelectRect,
) {
  if (!getItemId) return []
  const hitIds: string[] = []
  const scrollTop = getPageScrollTop()
  const containers = document.querySelectorAll(containerSelector)

  containers.forEach((container) => {
    const items = container.querySelectorAll(itemSelector)
    items.forEach((item) => {
      const box = item.getBoundingClientRect()
      const id = getItemId(item)
      if (!id) return

      const itemLeft = box.left + window.scrollX
      const itemRight = box.right + window.scrollX
      const itemTop = box.top + scrollTop
      const itemBottom = box.bottom + scrollTop

      if (rect.left < itemRight && rect.right > itemLeft && rect.top < itemBottom && rect.bottom > itemTop) {
        hitIds.push(id)
      }
    })
  })

  return hitIds
}

export function useDragSelect(options: UseDragSelectOptions) {
  const [selectionBox, setSelectionBox] = useState<{ startPageX: number; startPageY: number; currentPageX: number; currentPageY: number } | null>(null)
  const isDragging = useRef(false)
  const dragStart = useRef<{ pageX: number; pageY: number } | null>(null)
  const lastClientPoint = useRef<{ x: number; y: number } | null>(null)
  const hasDragged = useRef(false)
  const dragScrollIntervalRef = useRef<number | null>(null)
  const dragScrollDirectionRef = useRef<-1 | 1 | null>(null)
  const startedOnItem = useRef(false)
  const startedWithCtrl = useRef(false)
  const initialSelection = useRef<string[]>([])
  const optionsRef = useRef(options)
  optionsRef.current = options

  useEffect(() => {
    const getPagePoint = (clientX: number, clientY: number) => ({
      pageX: clientX + window.scrollX,
      pageY: clientY + getPageScrollTop(),
    })

    const stopDragScroll = () => {
      if (dragScrollIntervalRef.current) {
        clearInterval(dragScrollIntervalRef.current)
        dragScrollIntervalRef.current = null
      }
      dragScrollDirectionRef.current = null
    }

    const startDragScroll = (direction: -1 | 1) => {
      if (dragScrollIntervalRef.current && dragScrollDirectionRef.current === direction) return
      stopDragScroll()
      dragScrollDirectionRef.current = direction
      dragScrollIntervalRef.current = window.setInterval(() => {
        getPageScroller().scrollBy({ top: direction * 15, behavior: 'instant' })
      }, 16)
    }

    const beginSelection = (target: Element, clientX: number, clientY: number, isCtrl: boolean) => {
      const opts = optionsRef.current
      const point = getPagePoint(clientX, clientY)

      startedOnItem.current = Boolean(target.closest(opts.itemSelector))
      startedWithCtrl.current = isCtrl
      initialSelection.current = [...(opts.initialSelectedIds ?? [])]

      isDragging.current = true
      hasDragged.current = false
      dragStart.current = point
      lastClientPoint.current = { x: clientX, y: clientY }
      document.body.classList.add('select-none')
      document.body.classList.add('drag-selecting')
      setSelectionBox({
        startPageX: point.pageX,
        startPageY: point.pageY,
        currentPageX: point.pageX,
        currentPageY: point.pageY,
      })
    }

    const updateSelectionFromPoint = (pageX: number, pageY: number) => {
      const start = dragStart.current
      if (!start) return

      const opts = optionsRef.current
      const rect: DragSelectRect = {
        left: Math.min(start.pageX, pageX),
        right: Math.max(start.pageX, pageX),
        top: Math.min(start.pageY, pageY),
        bottom: Math.max(start.pageY, pageY),
      }
      const hitIds = opts.getHitIds
        ? opts.getHitIds(rect)
        : getDomHitIds(opts.containerSelector, opts.itemSelector, opts.getItemId, rect)

      const initialSelected = new Set(initialSelection.current)
      const newSelected = new Set(initialSelection.current)
      for (const id of new Set(hitIds)) {
        if (initialSelected.has(id)) newSelected.delete(id)
        else newSelected.add(id)
      }

      opts.onSelectionChange(Array.from(newSelected))
    }

    const endSelection = (clearEmptySurfaceClick = false, suppressClick = false) => {
      const opts = optionsRef.current
      if (isDragging.current) {
        document.body.classList.remove('select-none')
        document.body.classList.remove('drag-selecting')
      }
      if (isDragging.current && clearEmptySurfaceClick && !hasDragged.current && !startedOnItem.current && !startedWithCtrl.current) {
        opts.onSelectionChange([])
      }
      if (isDragging.current && suppressClick && hasDragged.current) {
        opts.onSuppressClick?.()
      }
      stopDragScroll()
      isDragging.current = false
      hasDragged.current = false
      dragStart.current = null
      lastClientPoint.current = null
      setSelectionBox(null)
    }

    const getEventElement = (e: MouseEvent) => {
      if (e.target instanceof Element) return e.target
      return document.elementFromPoint(e.clientX, e.clientY)
    }

    const handleDocumentMouseDown = (e: MouseEvent) => {
      if (e.button !== 0) return
      const target = getEventElement(e)
      if (!target) return
      const opts = optionsRef.current
      if (!target.closest(opts.containerSelector)) return
      if (target.closest('[data-input-bar]')) return
      if (target.closest('[data-no-drag-select], [data-lightbox-root]')) return

      const interactiveSelector = opts.ignoreDraggable === false
        ? 'button, a, input, textarea, select'
        : 'button, a, input, textarea, select, [draggable="true"]'
      if (target.closest(interactiveSelector)) return

      const isCtrl = isMac ? e.metaKey : e.ctrlKey
      beginSelection(target, e.clientX, e.clientY, isCtrl)
      e.preventDefault()
    }

    const handleDocumentMouseMove = (e: MouseEvent) => {
      if (!isDragging.current || !dragStart.current) return

      const start = dragStart.current
      const point = getPagePoint(e.clientX, e.clientY)
      lastClientPoint.current = { x: e.clientX, y: e.clientY }
      const distance = Math.hypot(point.pageX - start.pageX, point.pageY - start.pageY)
      if (distance < 6 && !hasDragged.current) return

      hasDragged.current = true
      setSelectionBox({
        startPageX: start.pageX,
        startPageY: start.pageY,
        currentPageX: point.pageX,
        currentPageY: point.pageY,
      })
      updateSelectionFromPoint(point.pageX, point.pageY)
      e.preventDefault()

      const scrollThreshold = 40
      if (e.clientY < scrollThreshold) {
        startDragScroll(-1)
      } else if (e.clientY > window.innerHeight - scrollThreshold) {
        startDragScroll(1)
      } else {
        stopDragScroll()
      }
    }

    const handleDocumentScroll = () => {
      if (!isDragging.current || !dragStart.current || !lastClientPoint.current || !hasDragged.current) return

      const point = getPagePoint(lastClientPoint.current.x, lastClientPoint.current.y)
      const start = dragStart.current
      setSelectionBox({
        startPageX: start.pageX,
        startPageY: start.pageY,
        currentPageX: point.pageX,
        currentPageY: point.pageY,
      })
      updateSelectionFromPoint(point.pageX, point.pageY)
    }

    const handleDocumentWheel = (e: WheelEvent) => {
      if (!isDragging.current) return
      if ((e.buttons & 1) === 0) {
        endSelection()
        return
      }
      if (!hasDragged.current) return
      if (!e.ctrlKey && !e.metaKey) return
      e.preventDefault()
      optionsRef.current.onCtrlWheel?.()
    }

    const handleDocumentMouseUp = () => {
      endSelection(true, true)
    }

    document.addEventListener('mousedown', handleDocumentMouseDown, true)
    document.addEventListener('mousemove', handleDocumentMouseMove, true)
    document.addEventListener('mouseup', handleDocumentMouseUp, true)
    document.addEventListener('wheel', handleDocumentWheel, { capture: true, passive: false })
    window.addEventListener('scroll', handleDocumentScroll, true)
    return () => {
      stopDragScroll()
      document.removeEventListener('mousedown', handleDocumentMouseDown, true)
      document.removeEventListener('mousemove', handleDocumentMouseMove, true)
      document.removeEventListener('mouseup', handleDocumentMouseUp, true)
      document.removeEventListener('wheel', handleDocumentWheel, true)
      window.removeEventListener('scroll', handleDocumentScroll, true)
    }
  }, [])

  return { selectionBox, isDragging: isDragging.current }
}
