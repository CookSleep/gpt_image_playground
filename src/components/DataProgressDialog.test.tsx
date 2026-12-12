// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { endDataProgress, startDataProgress, updateDataProgress } from '../lib/dataProgress'
import { setLanguage, t } from '../lib/i18n'
import DataProgressDialog from './DataProgressDialog'

it('updates the visible and accessible stage names when the language changes during a transfer', () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.useFakeTimers()
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    act(() => {
      setLanguage('zh-CN')
      startDataProgress('export', true)
      updateDataProgress(() => t('dataProgressDialog.readingImagesPart', { position: 2, itemCount: 3 }), 5, 10, 'image')
      root.render(<DataProgressDialog />)
    })
    act(() => vi.advanceTimersByTime(300))
    const progress = container.querySelector('[role="progressbar"]')!
    expect(progress.getAttribute('aria-label')).toBe('读取图片（第 2 / 3 卷）')
    expect(progress.getAttribute('aria-valuenow')).toBe('50')

    act(() => setLanguage('en'))
    expect(progress.getAttribute('aria-label')).toBe('Reading images (part 2 / 3)')
    expect(container.textContent).toContain('Reading images (part 2 / 3)')
    expect(container.textContent).toContain('Processed 5 of 10 images')
    expect(progress.getAttribute('aria-valuenow')).toBe('50')
  } finally {
    act(() => {
      root.unmount()
      endDataProgress()
      setLanguage('zh-CN')
    })
    vi.useRealTimers()
    vi.unstubAllGlobals()
  }
})
