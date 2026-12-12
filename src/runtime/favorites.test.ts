import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/db', async () => (await import('../test/storeTestHarness')).dbMock)

import { getAllTasks, putTask as putDbTask } from '../lib/db'
import { createDefaultFavoriteCollection, getFavoriteCollectionDisplayName, normalizeFavoriteCollections } from '../lib/favoriteState'
import { setLanguage } from '../lib/i18n'
import { deleteFavoriteCollection, renameFavoriteCollection, useStore } from '../store'
import { resetStoreTestState, task } from '../test/storeTestHarness'

it('localizes the built-in collection and preserves explicitly named collections after reload', async () => {
  const now = Date.now()
  const stock = createDefaultFavoriteCollection(now)
  const custom = { ...stock, id: 'custom-collection' }
  await resetStoreTestState({ favoriteCollections: [stock, custom], showToast: vi.fn() })
  const readSaved = () => normalizeFavoriteCollections(JSON.parse(JSON.stringify(useStore.getState().favoriteCollections)))
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 1)
  try {
    setLanguage('en')
    expect(readSaved().map(getFavoriteCollectionDisplayName)).toEqual(['Default', '默认'])
    expect(readSaved().map((collection) => collection.name)).toEqual(['默认', '默认'])
    renameFavoriteCollection(stock.id, '默认')
    expect(readSaved().map(getFavoriteCollectionDisplayName)).toEqual(['默认', '默认'])
  } finally {
    clock.mockRestore()
    setLanguage('zh-CN')
  }
})

describe('favorite collection deletion', () => {
  const collectionA = { id: 'collection-a', name: '收藏夹 A', createdAt: 1, updatedAt: 1 }
  const collectionB = { id: 'collection-b', name: '收藏夹 B', createdAt: 1, updatedAt: 1 }

  beforeEach(async () => {
    await resetStoreTestState({
      favoriteCollections: [collectionA, collectionB],
      defaultFavoriteCollectionId: collectionA.id,
      activeFavoriteCollectionId: collectionA.id,
      selectedFavoriteCollectionIds: [collectionA.id],
      showToast: vi.fn(),
    })
  })

  it('keeps tasks that are still referenced by another collection when deleting collection tasks', async () => {
    const sharedTask = task({
      id: 'shared-task',
      isFavorite: true,
      favoriteCollectionIds: [collectionA.id, collectionB.id],
    })
    const collectionOnlyTask = task({
      id: 'collection-only-task',
      isFavorite: true,
      favoriteCollectionIds: [collectionA.id],
    })
    useStore.setState({ tasks: [sharedTask, collectionOnlyTask] })
    await putDbTask(sharedTask)
    await putDbTask(collectionOnlyTask)

    await deleteFavoriteCollection(collectionA.id, true)

    const state = useStore.getState()
    expect(state.favoriteCollections.map((collection) => collection.id)).toEqual([collectionB.id])
    expect(state.activeFavoriteCollectionId).toBeNull()
    expect(state.selectedFavoriteCollectionIds).toEqual([])
    expect(state.tasks).toHaveLength(1)
    expect(state.tasks[0]).toMatchObject({
      id: sharedTask.id,
      isFavorite: true,
      favoriteCollectionIds: [collectionB.id],
    })
    expect((await getAllTasks()).map((item) => item.id)).toEqual([sharedTask.id])
  })
})
