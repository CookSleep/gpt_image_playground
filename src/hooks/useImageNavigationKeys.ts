import { useEffect, useRef } from 'react'
import { getTopDialog } from '../lib/dialogLayers'

const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]'

export interface UseImageNavigationKeysOptions {
  layer?: HTMLElement | null
  mode?: 'plain-horizontal' | 'modified-all'
}

function getNavigationStep(e: KeyboardEvent, mode: 'plain-horizontal' | 'modified-all'): -1 | 1 | null {
  if (mode === 'plain-horizontal') {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null
    if (e.key === 'ArrowLeft') return -1
    if (e.key === 'ArrowRight') return 1
    return null
  }
  if (!(e.ctrlKey || e.shiftKey) || e.altKey || e.metaKey) return null
  if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') return -1
  if (e.key === 'ArrowRight' || e.key === 'ArrowDown') return 1
  return null
}

export function useImageNavigationKeys(
  active: boolean,
  navigate: (step: -1 | 1) => void,
  options?: UseImageNavigationKeysOptions,
) {
  const layer = options?.layer ?? null
  const mode = options?.mode ?? 'plain-horizontal'
  const navigateRef = useRef(navigate)
  navigateRef.current = navigate

  useEffect(() => {
    if (!active) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return
      if ((getTopDialog() ?? null) !== layer) return
      if (e.target instanceof Element && e.target.closest(EDITABLE_SELECTOR)) return

      const step = getNavigationStep(e, mode)
      if (!step) return
      e.preventDefault()
      navigateRef.current(step)
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [active, layer, mode])
}
