// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { setLanguage } from '../lib/i18n'
import AnnouncementModal from './AnnouncementModal'

it('localizes announcement controls and preserves fetched content and dismissal', async () => {
  const bundled = JSON.parse(readFileSync('public/announcements.json', 'utf8'))
  const legacy = { id: 'legacy', title: '旧公告', content: '原正文', when: { language: 'zh-CN' } }
  const fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => [...bundled, legacy] })
  const root = createRoot(document.createElement('div'))
  const container = document.createElement('div')
  container.id = 'app-dialogs'
  document.body.append(container)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Windows NT 10.0')
  vi.spyOn(navigator, 'language', 'get').mockReturnValue('zh-CN')

  const clickNext = () => act(() => Array.from(container.querySelectorAll('button')).find((button) => button.textContent === 'Next')!.click())

  try {
    setLanguage('zh-CN')
    await act(async () => root.render(<AnnouncementModal ready />))
    expect(container.querySelector('h3')?.textContent).toBe(bundled[0].title)
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('关闭')

    act(() => setLanguage('en'))
    expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Close')
    expect(container.querySelector('h3')?.textContent).toBe(bundled[0].locales.en.title)
    expect(container.textContent).toContain(bundled[0].locales.en.content)
    const frame = container.querySelector('iframe')!
    expect(frame.title).toBe(bundled[0].locales.en.title)
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts')
    expect(new URL(frame.src).searchParams.get('theme')).toBe('light')

    clickNext()
    expect(container.querySelector('h3')?.textContent).toBe(bundled[1].locales.en.title)
    expect(container.textContent).toContain(bundled[1].locales.en.content)
    const clientFrame = container.querySelector('iframe')!
    expect(new URL(clientFrame.src).pathname).toMatch(/\/announcements\/client-intro\.en\.html$/)
    expect(new URL(clientFrame.src).searchParams.get('theme')).toBe('light')
    expect(container.querySelector('a')?.textContent).toBe(bundled[1].locales.en.actionLabel)
    expect(container.querySelector('a')?.href).toBe(bundled[1].action.url)
    clickNext()
    expect(container.querySelector('h3')?.textContent).toBe(legacy.title)
    expect(localStorage.getItem('dismissed-announcements')).toBe(JSON.stringify([bundled[0].id, bundled[1].id]))
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally {
    act(() => root.unmount())
    container.remove()
    setLanguage('zh-CN')
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
})
