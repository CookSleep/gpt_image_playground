// @vitest-environment jsdom

import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type TaskRecord } from '../types'
import { useStore } from '../store'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { normalizeSettings } from '../store/settingsSchema'
import { normalizeParamsForSettings } from '../domain/image'
import { ensureImageCached } from '../lib/imageCache'
import { createPrivacyModeState } from '../lib/privacyMode'
import { applyTaskDomainState } from '../runtime/dataApply'
import TaskCard from './TaskCard'
import TaskGrid from './TaskGrid'
import DetailModal from './DetailModal'
import Lightbox from './Lightbox'

vi.mock('../lib/imageCache', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/imageCache')>(),
  ensureImageDimensionsCached: async (id: string) => id === 'image-a' ? { width: 2496, height: 1664 } : { width: 1024, height: 1024 },
  getCachedImage: (id: string) => id === 'image-late' ? undefined : 'data:image/png;base64,aW1hZ2U=',
  ensureImageCached: vi.fn(),
  ensureImageThumbnailCached: async () => ({ src: 'data:image/png;base64,aW1hZ2U=', width: 2496, height: 1664 }),
  subscribeImageThumbnail: () => () => {},
}))

vi.mock('./ViewportTooltip', () => ({
  default: ({ visible, children }: { visible: boolean; children: ReactNode }) => visible ? <span role="tooltip">{children}</span> : null,
}))

let el: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})

afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
})

async function renderImages(overrides: Partial<TaskRecord>) {
  const task: TaskRecord = {
    id: 'image-result-task', prompt: 'example',
    params: { ...DEFAULT_PARAMS, aspect_ratio: '16:9', resolution: '1K' },
    apiProvider: 'bytedance', apiModel: 'doubao-seedream-5-0-260128',
    inputImageIds: [], outputImages: ['image-a'], status: 'done', error: null,
    createdAt: 0, finishedAt: 1, elapsed: 1,
    ...overrides,
  }
  useStore.setState({ tasks: [task] })
  useStore.getState().setDetailTaskId(task.id)
  await act(async () => root.render(<>
    <section data-testid="card"><TaskCard task={task} onReuse={() => {}} onEditOutputs={() => {}} onDelete={() => {}} onClick={() => {}} /></section>
    <section data-testid="detail"><DetailModal /></section>
  </>))
  const img = el.querySelector<HTMLImageElement>('[data-testid="detail"] img[data-image-id="image-a"]')!
  if (img) {
    Object.defineProperties(img, { naturalWidth: { value: 2496, configurable: true }, naturalHeight: { value: 1664, configurable: true } })
    await act(async () => img.dispatchEvent(new Event('load')))
  }
  return {
    task,
    card: el.querySelector('[data-testid="card"]')!,
    detail: el.querySelector('[data-testid="detail"] .grid.grid-cols-2')!,
  }
}

it('图库详情按筛选顺序跨任务切换结果，全屏从同一张图开始', async () => {
  const older: TaskRecord = {
    id: 'older', prompt: 'landscape older batch', params: DEFAULT_PARAMS, inputImageIds: [],
    outputImages: ['image-a'], status: 'done', error: null,
    createdAt: 1, finishedAt: 2, elapsed: 1,
  }
  const newer = {
    ...older, id: 'newer', prompt: 'landscape newer batch', createdAt: 3, outputImages: ['image-a', 'image-late'],
    revisedPromptByImage: { 'image-a': 'first image revision', 'image-late': 'last image revision' },
    remoteOutputs: [{ requestIndex: 1, url: 'https://images.example.com/batch.png', downloadError: 'HTTP 404' }],
    outputErrors: [{ requestIndex: 2, error: '生成失败' }],
  }
  const filtered = { ...older, id: 'filtered', prompt: 'portrait', createdAt: 2, outputImages: ['image-b'] }
  const hidden = { ...older, id: 'hidden', createdAt: 4, outputImages: ['image-b'] }
  const remoteOnly = {
    ...older, id: 'remote-only', prompt: 'landscape remote batch', createdAt: 0, outputImages: [],
    remoteOutputs: [{ requestIndex: 0, url: 'https://images.example.com/result.png' }],
  }
  el.id = 'app-layer'
  const dialogs = document.createElement('div')
  dialogs.id = 'app-dialogs'
  document.body.appendChild(dialogs)
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  })
  let resolveLateImage!: (src: string) => void
  vi.mocked(ensureImageCached).mockReturnValue(new Promise((resolve) => { resolveLateImage = resolve }))

  const initial = useStore.getState()
  const privacyMode = createPrivacyModeState({ ...initial, tasks: [] }, 0)
  const tasks = [older, filtered, newer, remoteOnly, hidden]
  const applySync = (hiddenTaskId: string) => applyTaskDomainState({
    tasks,
    tasksToPut: [],
    favoriteCollections: initial.favoriteCollections,
    defaultFavoriteCollectionId: initial.defaultFavoriteCollectionId,
    agentConversations: [],
    hiddenTaskIdsToAdd: [hiddenTaskId],
  })

  try {
    await act(async () => {
      const running = { ...newer, status: 'running' as const, outputImages: [], finishedAt: null, elapsed: null }
      useStore.setState({ tasks: [older, filtered, running, remoteOnly, hidden], searchQuery: 'landscape', filterStatus: 'done', privacyMode })
      root.render(<><TaskGrid /><DetailModal /><Lightbox /></>)
    })
    const card = el.querySelector<HTMLElement>('[data-task-id="older"] .gallery-card')!
    await act(async () => card.click())
    await act(async () => { await applySync(hidden.id) })

    const detail = dialogs.querySelector('.modal-panel')!
    const detailPosition = detail.querySelector('output')!
    const detailShell = detail.parentElement!
    const detailPrevious = detailShell.querySelector<HTMLButtonElement>('[aria-keyshortcuts="ArrowLeft"]')!
    const detailNext = detailShell.querySelector<HTMLButtonElement>('[aria-keyshortcuts="ArrowRight"]')!
    expect(detailPosition.textContent).toBe('5 / 6')
    expect(detailShell.querySelectorAll('[aria-keyshortcuts]')).toHaveLength(2)
    expect(detailPrevious.parentElement).toBe(detailShell)
    expect(detailNext.parentElement).toBe(detailShell)
    expect(detail.textContent).toContain('landscape older batch')

    await act(async () => detailPrevious.click())
    expect(detailPosition.textContent).toBe('4 / 6')
    expect(detail.querySelector('img[data-image-id]')).toBeNull()
    expect(detail.textContent).toContain('landscape newer batch')
    expect(detail.textContent).toContain('last image revision')

    const editable = document.createElement('input')
    detail.append(editable)
    await act(async () => editable.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })))
    editable.remove()
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', shiftKey: true })))
    const topDialog = document.createElement('div')
    dialogs.append(topDialog)
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })))
    topDialog.remove()
    expect(detailPosition.textContent).toBe('4 / 6')

    await act(async () => resolveLateImage('data:image/png;base64,bGF0ZQ=='))
    await act(async () => detail.querySelector<HTMLImageElement>('img[data-image-id="image-late"]')!.click())
    expect(el.querySelector('[data-lightbox-root] output')?.textContent).toBe('第 2 张，共 3 张')
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })))
    expect(el.querySelector('[data-lightbox-root] output')?.textContent).toBe('第 3 张，共 3 张')
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(detailPosition.textContent).toBe('5 / 6')
    expect(useStore.getState().detailTaskId).toBe(older.id)
    expect(dialogs.contains(detail)).toBe(true)

    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })))
    expect(detailPosition.textContent).toBe('4 / 6')
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })))
    expect(detailPosition.textContent).toBe('3 / 6')
    expect(detail.textContent).toContain('第 3 张生成失败')
    await act(async () => detailPrevious.click())
    expect(detailPosition.textContent).toBe('2 / 6')
    expect(detail.textContent).toContain('HTTP 404')
    await act(async () => detailPrevious.click())
    expect(detailPosition.textContent).toBe('1 / 6')
    expect(detail.textContent).toContain('first image revision')

    await act(async () => detailPrevious.click())
    expect(detailPosition.textContent).toBe('6 / 6')
    expect(detail.textContent).toContain('landscape remote batch')
    await act(async () => detailNext.click())
    expect(detailPosition.textContent).toBe('1 / 6')
    await act(async () => detailPrevious.click())
    await act(async () => detailPrevious.click())
    expect(detailPosition.textContent).toBe('5 / 6')
    await act(async () => detail.querySelector<HTMLImageElement>('img[data-image-id="image-a"]')!.click())

    const lightbox = el.querySelector('[data-lightbox-root]')!
    const position = lightbox.querySelector('output')!
    const previous = lightbox.querySelector<HTMLButtonElement>('[aria-keyshortcuts="ArrowLeft"]')!
    const next = lightbox.querySelector<HTMLButtonElement>('[aria-keyshortcuts="ArrowRight"]')!
    expect(position.textContent).toBe('第 3 张，共 3 张')

    await act(async () => next.click())
    expect(position.textContent).toBe('第 1 张，共 3 张')
    expect(lightbox.querySelector('img')?.dataset.imageId).toBe('image-a')

    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })))
    expect(position.textContent).toBe('第 2 张，共 3 张')
    expect(lightbox.querySelector('img')?.dataset.imageId).toBe('image-late')
    expect(lightbox.querySelector('[aria-keyshortcuts="ArrowLeft"]')).toBe(previous)

    await act(async () => previous.click())
    expect(position.textContent).toBe('第 1 张，共 3 张')
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' })))
    expect(position.textContent).toBe('第 3 张，共 3 张')

    await act(async () => next.click())
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(el.querySelector('[data-lightbox-root]')).toBeNull()
    expect(useStore.getState().detailTaskId).toBe(newer.id)
    expect(detail.querySelector('img.saveable-image')?.getAttribute('data-image-id')).toBe('image-a')

    await act(async () => detail.querySelector<HTMLImageElement>('img.saveable-image')!.click())
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })))
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(useStore.getState().detailTaskId).toBe(newer.id)
    expect(detail.querySelector('img.saveable-image')?.getAttribute('data-image-id')).toBe('image-late')

    await act(async () => card.click())
    await act(async () => detail.querySelector<HTMLImageElement>('img.saveable-image')!.click())
    await act(async () => { await applySync(newer.id) })
    expect(el.querySelector('[data-lightbox-root]')).toBeNull()
    expect(useStore.getState().lightboxImageList).toEqual([])
    expect(useStore.getState().detailTaskId).toBe(older.id)

    await act(async () => useStore.getState().setDetailTaskId(older.id))
    expect(detailShell.querySelector('[aria-keyshortcuts]')).toBeNull()
  } finally {
    vi.mocked(ensureImageCached).mockReset()
    await act(async () => {
      useStore.getState().setLightboxImageId(null)
      useStore.getState().setDetailTaskId(null)
      useStore.setState({ tasks: [], searchQuery: '', filterStatus: 'all', privacyMode: null })
    })
    dialogs.remove()
    vi.unstubAllGlobals()
  }
})

it('运行中的流式预览仍按任务内的预览槽位切换', async () => {
  const { task } = await renderImages({ status: 'running', outputImages: [] })
  const detail = el.querySelector('[data-testid="detail"]')!
  const src = 'data:image/png;base64,cHJldmlldw=='
  try {
    await act(async () => {
      useStore.setState({ streamPreviewSlots: { [task.id]: { 1: src } } })
      useStore.getState().setDetailTaskId(task.id, 'gallery')
    })
    expect(detail.querySelector('output')?.textContent).toBe('1 / 2')
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' })))
    expect(detail.querySelector('output')?.textContent).toBe('2 / 2')
    expect(detail.querySelector('img')?.getAttribute('src')).toBe(src)
  } finally {
    await act(async () => {
      useStore.setState({ streamPreviewSlots: {} })
      useStore.getState().setDetailTaskId(null)
    })
  }
})

it('任务失败时保留报错面板并隐藏结果切换按钮', async () => {
  await renderImages({ status: 'error', error: '任务请求失败', outputImages: ['image-a', 'image-b'] })
  const detail = el.querySelector('[data-testid="detail"]')!
  expect(detail.textContent).toContain('任务请求失败')
  expect(detail.querySelector('[aria-keyshortcuts]')).toBeNull()
})

describe('图片结果参数', () => {
  it('跨域下载受限时显示黄色成功提示并可复制原图链接', async () => {
    const url = 'https://images.example.com/image.png'
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }))
    try {
      const { card } = await renderImages({ outputImages: [], remoteOutputs: [{ requestIndex: 0, url }] })
      expect(card.textContent).toContain('已生成，图片未下载')
      const detail = el.querySelector('[data-testid="detail"]')!
      expect(detail.textContent).toContain('图片已生成，未能下载')
      const copy = Array.from(detail.querySelectorAll('button')).find((button) => button.textContent === '复制图片链接')!
      await act(async () => copy.click())
      expect(writeText).toHaveBeenCalledWith(url)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('已下载和未下载的图片混合时居中提示，真正的生成失败显示部分失败', async () => {
    const remoteOutputs = [{ requestIndex: 1, url: 'https://images.example.com/result.png', downloadError: '图片 URL 下载失败：HTTP 404' }]
    const { card } = await renderImages({ remoteOutputs })
    expect(card.textContent).toContain('已生成，部分图片未下载')
    const next = el.querySelector<HTMLButtonElement>('[data-testid="detail"] button[aria-keyshortcuts="ArrowRight"]')!
    await act(async () => next.click())
    expect(el.querySelector('[data-testid="detail"]')?.textContent).toContain('HTTP 404')
    const partial = await renderImages({ outputImages: [], remoteOutputs, outputErrors: [{ requestIndex: 0, error: '生成失败' }] })
    expect(partial.card.textContent).toContain('部分失败')
  })

  it.each([undefined, '2k', '1024x1024'])('卡片和详情均使用实测尺寸，忽略接口 size=%s', async (size) => {
    const params = { size, aspect_ratio: '16:9', resolution: '1K' }
    const result = await renderImages({ actualParams: params, actualParamsByImage: { 'image-a': params } })
    expect(result.card.textContent).toContain('2496×1664')
    expect(result.card.textContent).toContain('比例3:2')
    expect(result.card.textContent).toContain('分辨率2K')
    expect(result.detail.textContent).toContain('比例16:9|3:2')
    expect(result.detail.textContent).toContain('分辨率1K|2K')
    expect(result.task.params).toMatchObject({ aspect_ratio: '16:9', resolution: '1K' })
    const badge = Array.from(result.card.querySelectorAll('[role="button"]')).find((item) => item.textContent === '2K')!
    expect(badge.className).toContain('bg-tint-yellow-strong')
    await act(async () => badge.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(result.card.querySelector('[role="tooltip"]')?.textContent).toBe('图片实际值')
  })

  it('自动比例保留卡片省略和详情灰色对比', async () => {
    const result = await renderImages({ params: { ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution: '2K' } })
    expect(result.card.textContent).not.toContain('比例')
    expect(result.detail.textContent).toContain('比例auto|3:2')
    expect(result.detail.textContent).toContain('分辨率2K')
    expect(result.detail.textContent).not.toContain('2K|2K')
    const badge = Array.from(result.detail.querySelectorAll('[role="button"]')).find((item) => item.textContent === '3:2')!
    expect(badge.className).not.toContain('bg-tint-yellow-strong')
  })

  it.each([
    { apiProvider: 'google', apiModel: 'gemini-3.1-flash-image' },
    { apiProvider: 'xai', apiModel: 'grok-imagine-image' },
    { apiProvider: 'openai', apiModel: 'gemini-3.1-flash-image' },
    { apiProvider: 'fal', apiModel: 'fal-ai/nano-banana-2' },
  ])('不同模型和接口都按图片像素推算：$apiProvider / $apiModel', async (source) => {
    const result = await renderImages({ ...source, actualParams: { size: '4k', aspect_ratio: '1:1', resolution: '4K' } })
    expect(result.card.textContent).toContain('比例3:2')
    expect(result.card.textContent).toContain('分辨率2K')
    expect(result.detail.textContent).toContain('比例16:9|3:2')
    expect(result.detail.textContent).toContain('分辨率1K|2K')
  })

  it('OpenAI 的尺寸按实测像素对比，其他参数继续使用接口响应', async () => {
    const result = await renderImages({
      apiProvider: 'openai', apiModel: 'gpt-image-2',
      params: { ...DEFAULT_PARAMS, size: '1024x1024', quality: 'low' },
      actualParams: { size: '1024x1024', quality: 'high' },
    })
    expect(result.card.textContent).toContain('尺寸2496x1664')
    expect(result.detail.textContent).toContain('尺寸1024x1024|2496x1664')
    expect(result.detail.textContent).toContain('质量low|high')
    const badge = Array.from(result.detail.querySelectorAll('[role="button"]')).find((item) => item.textContent === 'high')!
    await act(async () => badge.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(result.detail.querySelector('[role="tooltip"]')?.textContent).toBe('API 实际响应值')
  })

  it('切换结果图时详情按当前图片计算，卡片仍对应封面图', async () => {
    const result = await renderImages({ outputImages: ['image-a', 'image-b'], actualParams: { size: '2k' } })
    const next = el.querySelector<HTMLButtonElement>('[data-testid="detail"] button[aria-keyshortcuts="ArrowRight"]')!
    await act(async () => next.click())
    const img = el.querySelector<HTMLImageElement>('[data-testid="detail"] img[data-image-id="image-b"]')!
    expect(img).toBeTruthy()
    Object.defineProperties(img, { naturalWidth: { value: 1024 }, naturalHeight: { value: 1024 } })
    await act(async () => img.dispatchEvent(new Event('load')))
    expect(result.detail.textContent).toContain('比例16:9|1:1')
    expect(result.detail.textContent).toContain('分辨率1K')
    expect(result.detail.textContent).not.toContain('1K|2K')
    expect(result.card.textContent).toContain('分辨率2K')
  })

  it.each(['1K', '2K'])('Seedream 档位请求只比较分辨率，不将像素尺寸误标黄：%s', async (resolution) => {
    const profile = createDefaultOpenAIProfile({ provider: 'bytedance', model: 'doubao-seedream-5-5-260825' })
    const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    const params = normalizeParamsForSettings({ ...DEFAULT_PARAMS, aspect_ratio: 'auto', resolution }, settings)
    expect(params.size).toBe(resolution)
    const result = await renderImages({ params, apiModel: profile.model, actualParams: { size: resolution } })
    expect(result.card.textContent).toContain('尺寸2496x1664')
    expect(result.card.textContent).toContain('分辨率2K')
    const highlighted = Array.from(result.card.querySelectorAll('.bg-tint-yellow-strong')).map((item) => item.textContent)
    expect(highlighted).toEqual(resolution === '1K' ? ['2K'] : [])
    expect(result.detail.textContent).toContain(resolution === '1K' ? '分辨率1K|2K' : '分辨率2K')
  })

  it('Seedream 自定义像素尺寸不一致时仍标黄', async () => {
    const profile = createDefaultOpenAIProfile({ provider: 'bytedance', model: 'doubao-seedream-5-5-260825' })
    const settings = normalizeSettings({ profiles: [profile], activeProfileId: profile.id })
    const params = normalizeParamsForSettings({ ...DEFAULT_PARAMS, aspect_ratio: 'custom', size: '1024x1024' }, settings)
    const result = await renderImages({ params, apiModel: profile.model })
    expect(result.card.querySelector('.bg-tint-yellow-strong')?.textContent).toBe('2496x1664')
    expect(result.detail.textContent).toContain('尺寸1024x1024|2496x1664')
    expect(result.detail.textContent).not.toContain('分辨率')
  })
})
