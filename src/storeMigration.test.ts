// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from './types'
import * as db from './lib/db'
import * as cache from './lib/imageCache'
import * as fal from './lib/falAiImageApi'

it('会话首次迁移写入失败时保留本地副本，继续恢复任务，后续保存成功后移除副本', async () => {
  const key = 'gpt-image-playground'
  const legacy = { id: 'legacy', title: '旧对话', rounds: [], messages: [], createdAt: 1, updatedAt: 1 }
  const settings = { profiles: [{ id: 'fal', provider: 'fal', apiKey: 'example-key' }] }
  localStorage.setItem(key, JSON.stringify({ version: 2, state: { settings, agentConversations: [legacy] } }))
  const recoverable: TaskRecord = {
    id: 'recoverable', prompt: '恢复', params: DEFAULT_PARAMS, status: 'running', createdAt: 1,
    error: null, finishedAt: null, elapsed: null, outputImages: [], inputImageIds: [],
    apiProvider: 'fal', apiProfileId: 'fal', falRequestId: 'example-request', falEndpoint: 'example',
  }
  vi.spyOn(db, 'getAllTasks').mockResolvedValue([recoverable])
  vi.spyOn(db, 'putTask').mockResolvedValue(recoverable.id)
  vi.spyOn(db, 'getAllAgentConversations').mockResolvedValue([])
  vi.spyOn(db, 'getAllImageIds').mockResolvedValue([])
  vi.spyOn(cache, 'scheduleMissingThumbnailBackfill').mockResolvedValue(undefined)
  vi.spyOn(fal, 'getFalQueuedImageResult').mockResolvedValue({ images: [], actualParamsList: [], revisedPrompts: [] })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const write = vi.spyOn(db, 'updateAgentConversations').mockRejectedValue(new Error('写入失败'))
  try {
    const { useStore, initStore } = await import('./store')
    await initStore()
    await vi.waitFor(() => expect(useStore.getState().tasks[0].status).toBe('done'))
    expect(JSON.parse(localStorage.getItem(key)!).state.agentConversations[0].id).toBe(legacy.id)
    write.mockResolvedValue(undefined)
    useStore.getState().renameAgentConversation(legacy.id, '新标题')
    await vi.waitFor(() => expect(JSON.parse(localStorage.getItem(key)!).state.agentConversations).toBeUndefined())
    expect(write).toHaveBeenLastCalledWith([expect.objectContaining({ id: legacy.id, title: '新标题' })], [])
  } finally {
    localStorage.removeItem(key)
    vi.restoreAllMocks()
  }
})
