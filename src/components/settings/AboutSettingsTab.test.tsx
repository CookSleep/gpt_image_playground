// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkForUpdates, useReleaseUpdates } from '../../hooks/useReleaseUpdates'
import { setLanguage } from '../../lib/i18n'
import AboutSettingsTab from './AboutSettingsTab'

describe('AboutSettingsTab update check error localization', () => {
  afterEach(() => {
    setLanguage('zh-CN')
    useReleaseUpdates.setState({ releases: [], pages: 0, hasMore: false, checkError: '' })
    localStorage.clear()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('dynamically updates app-generated update check errors on language switch while keeping external errors raw', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const fetchMock = vi.spyOn(globalThis, 'fetch')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)

    try {
      setLanguage('en')
      fetchMock.mockResolvedValueOnce(new Response('{}', { status: 429 }))
      await expect(checkForUpdates(0)).rejects.toThrow('GitHub 请求过于频繁，请稍后再试')

      act(() => root.render(<AboutSettingsTab onOpenFontLicenses={vi.fn()} />))
      expect(container.textContent).toContain('Too many requests to GitHub. Try again later.')

      act(() => setLanguage('zh-CN'))
      expect(container.textContent).toContain('GitHub 请求过于频繁，请稍后再试')

      // 无效发布数据格式同样随语言切换动态更新
      fetchMock.mockResolvedValueOnce(Response.json({ message: 'not array' }))
      await act(async () => {
        await expect(checkForUpdates(0)).rejects.toThrow('Release 数据格式不正确')
      })
      expect(container.textContent).toContain('Release 数据格式不正确')

      act(() => setLanguage('en'))
      expect(container.textContent).toContain('Invalid release data format')

      // 外部原始错误在切换语言后保持原样
      fetchMock.mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      await act(async () => {
        await expect(checkForUpdates(0)).rejects.toThrow('HTTP 502')
      })
      expect(container.textContent).toContain('HTTP 502')

      act(() => setLanguage('zh-CN'))
      expect(container.textContent).toContain('HTTP 502')
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })
})
