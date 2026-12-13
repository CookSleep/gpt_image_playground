import { useEffect } from 'react'
import { getTopDialog } from '../lib/dialogLayers'

export function useImageNavigationKeys(active: boolean, navigate: (step: -1 | 1) => void, layer: HTMLElement | null = null) {
  useEffect(() => {
    if (!active) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      if (e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
      if ((getTopDialog() ?? null) !== layer) return
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]')) return
      e.preventDefault()
      navigate(e.key === 'ArrowLeft' ? -1 : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [active, navigate, layer])
}
