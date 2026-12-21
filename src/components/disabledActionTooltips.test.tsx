// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { createDefaultFavoriteCollection } from '../lib/favoriteState'
import { useStore } from '../store'
import SearchBar from './SearchBar'
import { FavoriteCollectionListModal } from './favorites/FavoriteCollectionListModal'
import { FavoriteCollectionsView } from './favorites/FavoriteCollectionsView'

it.each([
  ['收藏夹概览', '至少保留一个收藏夹', <FavoriteCollectionsView />],
  ['收藏夹列表', '至少保留一个收藏夹', <FavoriteCollectionListModal open title="收藏夹" description="" onClose={() => {}} />],
  ['清空失败任务', '没有失败记录', <SearchBar />],
] as const)('%s 的禁用按钮点击后仅显示原因', (_, reason, view) => {
  const initial = useStore.getState()
  const collection = createDefaultFavoriteCollection(1000)
  const layer = document.createElement('div')
  layer.id = 'app-dialogs'
  const container = document.createElement('div')
  document.body.append(layer, container)
  const root = createRoot(container)
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  try {
    useStore.setState({
      favoriteCollections: [collection],
      defaultFavoriteCollectionId: collection.id,
      filterStatus: 'error',
      tasks: [],
    })
    act(() => root.render(view))
    const button = document.querySelector<HTMLButtonElement>(`button[aria-label="${reason}"]`)!
    expect(button.getAttribute('aria-disabled')).toBe('true')
    act(() => button.click())
    expect(document.body.querySelector('.fixed.pointer-events-none')?.textContent).toBe(reason)
    expect(useStore.getState().activeFavoriteCollectionId).toBeNull()
    expect(useStore.getState().confirmDialog).toBeNull()
  } finally {
    act(() => root.unmount())
    container.remove()
    layer.remove()
    useStore.setState(initial, true)
    vi.unstubAllGlobals()
  }
})
