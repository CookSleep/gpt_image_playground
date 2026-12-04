import { useCallback, useEffect, useRef, useState, type TouchEvent } from 'react'
import type { AgentMessage, AgentRound } from '../../types'
import { useStore } from '../../store'
import { getPageScroller, getPageScrollTop } from '../../lib/pageScroll'

const MOBILE_HEADER_PULL_THRESHOLD = 24
export const MOBILE_HEADER_PULL_MAX_OFFSET = 48
const MOBILE_HEADER_EDGE_GUARD = 24

interface UseAgentViewportOptions {
  conversationId: string | null
  activeMessages: AgentMessage[]
  activeRounds: AgentRound[]
}

export function useAgentViewport({ conversationId, activeMessages, activeRounds }: UseAgentViewportOptions) {
  const appMode = useStore((s) => s.appMode)
  const sidebarCollapsed = useStore((s) => s.agentSidebarCollapsed)
  const agentMobileHeaderVisible = useStore((s) => s.agentMobileHeaderVisible)
  const setAgentMobileHeaderVisible = useStore((s) => s.setAgentMobileHeaderVisible)
  const agentScrollToBottomAfterSubmit = useStore((s) => s.settings.agentScrollToBottomAfterSubmit)

  const bottomSentinelRef = useRef<HTMLDivElement>(null)
  const touchStartY = useRef(-1)
  const autoScrollStateRef = useRef<{ conversationId: string | null; lastUserMessageSignature: string | null }>({
    conversationId: null,
    lastUserMessageSignature: null,
  })
  const [pullDownOffset, setPullDownOffset] = useState(0)
  const [mobileTopBarVisible, setMobileTopBarVisible] = useState(true)
  const [isScrolledToBottom, setIsScrolledToBottom] = useState(true)

  const updateIsScrolledToBottom = useCallback(() => {
    const sentinel = bottomSentinelRef.current
    if (appMode !== 'agent' || !sentinel) {
      setIsScrolledToBottom(true)
      return
    }

    const viewportHeight = window.visualViewport?.height ?? window.innerHeight
    setIsScrolledToBottom(sentinel.getBoundingClientRect().top <= viewportHeight + 24)
  }, [appMode])

  const scrollToAgentBottom = useCallback(() => {
    // 超出可滚动范围时浏览器会停在底部
    getPageScroller().scrollTo({ top: Number.MAX_SAFE_INTEGER, behavior: 'smooth' })
  }, [])

  const handleTouchStart = (e: TouchEvent) => {
    const touchY = e.touches[0]?.clientY ?? -1
    if (
      appMode !== 'agent'
      || agentMobileHeaderVisible
      || getPageScrollTop() > 0
      || touchY < MOBILE_HEADER_EDGE_GUARD
    ) {
      touchStartY.current = -1
      setPullDownOffset(0)
      return
    }

    touchStartY.current = touchY
  }

  const handleHeaderTouchStart = (e: TouchEvent) => {
    touchStartY.current = e.touches[0].clientY
  }

  const handleTouchMove = (e: TouchEvent) => {
    if (touchStartY.current <= 0 || agentMobileHeaderVisible) return

    const diff = e.touches[0].clientY - touchStartY.current
    if (diff <= 0) {
      setPullDownOffset(0)
      return
    }

    if (e.cancelable) e.preventDefault()
    if (diff >= MOBILE_HEADER_PULL_THRESHOLD) {
      setAgentMobileHeaderVisible(true)
      setPullDownOffset(0)
      touchStartY.current = -1
      return
    }

    setPullDownOffset(Math.min(diff, MOBILE_HEADER_PULL_MAX_OFFSET))
  }

  const handleTouchEnd = (e: TouchEvent) => {
    if (touchStartY.current > 0 && !agentMobileHeaderVisible) {
      const touchEndY = e.changedTouches[0].clientY
      if (touchEndY - touchStartY.current >= MOBILE_HEADER_PULL_THRESHOLD) setAgentMobileHeaderVisible(true)
    }
    setPullDownOffset(0)
    touchStartY.current = -1
  }

  useEffect(() => {
    if (appMode !== 'agent') return

    document.documentElement.classList.add('agent-no-pull-refresh')
    return () => document.documentElement.classList.remove('agent-no-pull-refresh')
  }, [appMode])

  useEffect(() => {
    if (!agentMobileHeaderVisible || appMode !== 'agent') return

    const handleInteract = (e: MouseEvent | globalThis.TouchEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('header[data-no-drag-select]')) return
      setAgentMobileHeaderVisible(false)
    }

    document.addEventListener('mousedown', handleInteract, { capture: true })
    document.addEventListener('touchstart', handleInteract, { capture: true })

    return () => {
      document.removeEventListener('mousedown', handleInteract, { capture: true })
      document.removeEventListener('touchstart', handleInteract, { capture: true })
    }
  }, [agentMobileHeaderVisible, appMode, setAgentMobileHeaderVisible])

  // 鼠标没有下拉手势：页面已在顶部时继续向上滚动滚轮展示顶栏，向下滚动收起。
  // 只认页面上的滚动：弹窗、大图和输入栏不在 [data-page-scroll] 里，窄屏的对话列表抽屉在里面，打开时不处理；Ctrl+滚轮与触控板捏合是缩放
  useEffect(() => {
    if (appMode !== 'agent' || !sidebarCollapsed) return

    const handleWheel = (e: WheelEvent) => {
      if (e.ctrlKey || !(e.target instanceof Element) || !e.target.closest('[data-page-scroll]')) return
      if (agentMobileHeaderVisible) {
        if (e.deltaY > 0 && !e.target.closest('header[data-no-drag-select]')) setAgentMobileHeaderVisible(false)
        return
      }
      if (e.deltaY < 0 && getPageScrollTop() <= 0) setAgentMobileHeaderVisible(true)
    }

    window.addEventListener('wheel', handleWheel, { passive: true })
    return () => window.removeEventListener('wheel', handleWheel)
  }, [agentMobileHeaderVisible, appMode, setAgentMobileHeaderVisible, sidebarCollapsed])

  useEffect(() => {
    if (appMode !== 'agent') return

    setMobileTopBarVisible(true)
    let lastScrollY = getPageScrollTop()
    let ticking = false

    const handleScroll = () => {
      if (ticking) return

      window.requestAnimationFrame(() => {
        const currentScrollY = getPageScrollTop()
        if (currentScrollY < 20) {
          setMobileTopBarVisible(true)
        } else if (currentScrollY > lastScrollY + 10) {
          setMobileTopBarVisible(false)
        } else if (currentScrollY < lastScrollY - 10) {
          setMobileTopBarVisible(true)
        }

        updateIsScrolledToBottom()

        lastScrollY = currentScrollY
        ticking = false
      })
      ticking = true
    }

    const initialFrame = window.requestAnimationFrame(updateIsScrolledToBottom)
    const visualViewport = window.visualViewport
    const scroller = getPageScroller()
    scroller.addEventListener('scroll', handleScroll, { passive: true })
    window.addEventListener('resize', updateIsScrolledToBottom)
    visualViewport?.addEventListener('resize', updateIsScrolledToBottom)

    return () => {
      window.cancelAnimationFrame(initialFrame)
      scroller.removeEventListener('scroll', handleScroll)
      window.removeEventListener('resize', updateIsScrolledToBottom)
      visualViewport?.removeEventListener('resize', updateIsScrolledToBottom)
    }
  }, [appMode, updateIsScrolledToBottom])

  useEffect(() => {
    const lastMessage = activeMessages[activeMessages.length - 1] ?? null
    const lastUserMessageSignature = lastMessage?.role === 'user'
      ? `${lastMessage.id}:${lastMessage.createdAt}:${lastMessage.content}`
      : null
    const previous = autoScrollStateRef.current
    const shouldScroll = appMode === 'agent'
      && agentScrollToBottomAfterSubmit
      && previous.conversationId === conversationId
      && lastMessage?.role === 'user'
      && lastUserMessageSignature != null
      && previous.lastUserMessageSignature !== lastUserMessageSignature

    autoScrollStateRef.current = { conversationId, lastUserMessageSignature }
    if (!shouldScroll) return

    const frame = window.requestAnimationFrame(() => {
      scrollToAgentBottom()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [activeMessages, agentScrollToBottomAfterSubmit, appMode, conversationId, scrollToAgentBottom])

  useEffect(() => {
    const frame = window.requestAnimationFrame(updateIsScrolledToBottom)
    return () => window.cancelAnimationFrame(frame)
  }, [activeMessages, activeRounds, updateIsScrolledToBottom])

  return {
    agentMobileHeaderVisible,
    bottomSentinelRef,
    pullDownOffset,
    mobileTopBarVisible,
    isScrolledToBottom,
    scrollToAgentBottom,
    handleTouchStart,
    handleHeaderTouchStart,
    handleTouchMove,
    handleTouchEnd,
  }
}
