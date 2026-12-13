// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { createDefaultFavoriteCollection, getFavoriteCollectionDisplayName } from '../../lib/favoriteState'
import { setLanguage } from '../../lib/i18n'
import { useStore } from '../../store'
import { FavoriteCollectionListModal } from './FavoriteCollectionListModal'

it('keeps the stock default collection localized when renaming in English and blurring or confirming unchanged', () => {
  const initial = useStore.getState()
  const now = 1_000
  const stock = createDefaultFavoriteCollection(now)
  const showToast = vi.fn()
  const layer = document.createElement('div')
  layer.id = 'app-dialogs'
  const container = document.createElement('div')
  document.body.append(layer, container)
  const root = createRoot(container)
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 100)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)

  try {
    setLanguage('en')
    useStore.setState({
      favoriteCollections: [stock],
      defaultFavoriteCollectionId: stock.id,
      showToast,
    })
    act(() => root.render(
      <FavoriteCollectionListModal
        open={true}
        onClose={() => {}}
        title="Collections"
        description="Manage collections"
      />,
    ))

    const row = document.body.querySelector<HTMLElement>(`[data-collection-id="${stock.id}"]`)!
    expect(row.textContent).toContain('Default')

    act(() => row.querySelector<HTMLButtonElement>('[aria-label="Rename"]')!.click())
    const input = row.querySelector<HTMLInputElement>('input[type="text"]')!
    expect(input.value).toBe('Default')

    // 未修改直接失焦，不写入变更也不破坏默认收藏夹标记
    act(() => {
      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    })
    expect(row.querySelector('input[type="text"]')).toBeNull()
    expect(showToast).not.toHaveBeenCalled()
    expect(useStore.getState().favoriteCollections[0]).toEqual(stock)
    expect(getFavoriteCollectionDisplayName(useStore.getState().favoriteCollections[0])).toBe('Default')

    // 再次打开重命名并直接按 Enter 确认，同样保持本地化显示
    act(() => row.querySelector<HTMLButtonElement>('[aria-label="Rename"]')!.click())
    const secondInput = row.querySelector<HTMLInputElement>('input[type="text"]')!
    expect(secondInput.value).toBe('Default')
    act(() => {
      secondInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(showToast).not.toHaveBeenCalled()
    expect(useStore.getState().favoriteCollections[0]).toEqual(stock)

    setLanguage('zh-CN')
    expect(getFavoriteCollectionDisplayName(useStore.getState().favoriteCollections[0])).toBe('默认')
  } finally {
    act(() => root.unmount())
    container.remove()
    layer.remove()
    clock.mockRestore()
    setLanguage('zh-CN')
    useStore.setState(initial, true)
    vi.unstubAllGlobals()
  }
})
