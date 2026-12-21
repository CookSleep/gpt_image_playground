// @vitest-environment jsdom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS, type AgentConversation, type AgentMessage, type AgentRound, type TaskRecord } from '../types'
import { useStore } from '../store'
import { createDefaultOpenAIProfile } from '../providers/profileConfig'
import { normalizeSettings } from '../store/settingsSchema'
import { normalizeParamsForSettings } from '../domain/image'
import { setLanguage } from '../lib/i18n'
import { createPrivacyModeState } from '../lib/privacyMode'
import TaskCard from './TaskCard'
import DetailModal from './DetailModal'
import TaskGrid from './TaskGrid'
import { AgentMessageItem } from './agent/AgentMessageItem'

const imageSize = (id: string) => id === 'image-4k' ? { width: 3840, height: 2160 }
  : id === 'image-a' ? { width: 2496, height: 1664 } : { width: 1024, height: 1024 }

vi.mock('../lib/imageCache', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/imageCache')>(),
  ensureImageDimensionsCached: async (id: string) => imageSize(id),
  getCachedImage: () => 'data:image/png;base64,aW1hZ2U=',
  ensureImageThumbnailCached: async (id: string) => ({ src: 'data:image/png;base64,aW1hZ2U=', ...imageSize(id) }),
  subscribeImageThumbnail: () => () => {},
}))

let el: HTMLDivElement
let root: ReturnType<typeof createRoot>
const getTooltip = () => document.body.querySelector('.fixed.pointer-events-none')

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  if (typeof globalThis.ResizeObserver === 'undefined') {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    })
  }
  el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
})

afterEach(async () => {
  await act(async () => root.unmount())
  el.remove()
  document.getElementById('app-dialogs')?.remove()
  document.getElementById('confirm-dialogs')?.remove()
  useStore.setState((s) => ({
    tasks: [],
    agentConversations: [],
    detailTaskId: null,
    detailTaskSource: null,
    detailTaskImageIndex: 0,
    lightboxImageId: null,
    lightboxImageList: [],
    lightboxContext: null,
    searchQuery: '',
    filterStatus: 'all',
    filterFavorite: false,
    activeFavoriteCollectionId: null,
    privacyMode: null,
    settings: { ...s.settings, showTaskNavigationBar: true },
  }))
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
  useStore.setState({ tasks: [task], detailTaskId: task.id })
  const onCardClick = vi.fn()
  await act(async () => root.render(<>
    <section data-testid="card"><TaskCard task={task} onReuse={() => {}} onEditOutputs={() => {}} onDelete={() => {}} onClick={onCardClick} /></section>
    <section data-testid="detail"><DetailModal /></section>
  </>))
  const img = el.querySelector<HTMLImageElement>(`[data-testid="detail"] img[data-image-id="${task.outputImages[0]}"]`)
  if (img) {
    const size = imageSize(task.outputImages[0])
    Object.defineProperties(img, { naturalWidth: { value: size.width, configurable: true }, naturalHeight: { value: size.height, configurable: true } })
    await act(async () => img.dispatchEvent(new Event('load')))
  }
  return {
    task,
    onCardClick,
    card: el.querySelector('[data-testid="card"]')!,
    detail: el.querySelector('[data-testid="detail"] .grid.grid-cols-2')!,
  }
}

describe('图片结果参数', () => {
  it('localizes historical stock profile names in the card and detail', async () => {
    const profileId = createDefaultOpenAIProfile().id
    setLanguage('en')
    try {
      for (const [id, name, label] of [
        [profileId, '默认', 'Default'],
        ['custom-profile', '默认', '默认'],
        [profileId, '历史配置', '历史配置'],
        [undefined, '默认', '默认'],
      ] as const) {
        const { card, task } = await renderImages({ apiProfileId: id, apiProfileName: name, apiProvider: 'openai' })
        expect(card.textContent).toContain(label)
        expect(el.querySelector('[data-testid="detail"]')?.textContent).toContain(` · ${label} · `)
        expect(task.apiProfileName).toBe(name)
      }
    } finally {
      await act(async () => setLanguage('zh-CN'))
    }
  })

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
    const next = el.querySelector<HTMLButtonElement>('[data-testid="detail"] button.absolute.right-2')!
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
  })

  it('点击实际值徽章不触发卡片点击，点外部关闭后可再次显示', async () => {
    const { card, onCardClick } = await renderImages({})
    const badge = Array.from(card.querySelectorAll<HTMLElement>('[role="button"]')).find((item) => item.textContent === '2K')!
    act(() => badge.click())
    expect(getTooltip()?.textContent).toBe('图片实际值')
    act(() => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(getTooltip()).toBeNull()
    act(() => badge.click())
    expect(getTooltip()?.textContent).toBe('图片实际值')
    expect(onCardClick).not.toHaveBeenCalled()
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
    expect(getTooltip()?.textContent).toBe('API 实际响应值')
  })

  it('切换结果图时详情按当前图片计算，卡片仍对应封面图', async () => {
    const result = await renderImages({ outputImages: ['image-a', 'image-b'], actualParams: { size: '2k' } })
    const next = el.querySelector<HTMLButtonElement>('[data-testid="detail"] button.absolute.right-2')!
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

  it('Seedream 4K 成图在卡片和详情中显示 4K 且不标黄', async () => {
    const result = await renderImages({
      apiModel: 'doubao-seedream-5-5-261028', outputImages: ['image-4k'],
      params: { ...DEFAULT_PARAMS, size: '3840x2160', aspect_ratio: '16:9', resolution: '4K' },
    })
    for (const view of [result.card, result.detail]) {
      expect(view.textContent).toContain('分辨率4K')
      expect(view.textContent).not.toContain('3K')
      expect(view.querySelector('.bg-tint-yellow-strong')).toBeNull()
    }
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

function makeTask(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id,
    prompt: `prompt-${id}`,
    params: { ...DEFAULT_PARAMS },
    apiProvider: 'openai',
    apiModel: 'gpt-image-1',
    inputImageIds: [],
    outputImages: [`${id}-img-1`],
    status: 'done',
    error: null,
    createdAt: 1000,
    finishedAt: 2000,
    elapsed: 1000,
    ...overrides,
  }
}

function makeAgentConversation(
  id: string,
  rounds: Array<{ id: string; index: number; taskIds: string[] }>,
): { conversation: AgentConversation; messagesByRound: Record<string, AgentMessage> } {
  const messages: AgentMessage[] = []
  const messagesByRound: Record<string, AgentMessage> = {}
  const builtRounds: AgentRound[] = rounds.map((item) => {
    const userMsg: AgentMessage = {
      id: `u-${item.id}`,
      role: 'user',
      content: `user-${item.id}`,
      roundId: item.id,
      createdAt: item.index * 100,
    }
    const assistantMsg: AgentMessage = {
      id: `a-${item.id}`,
      role: 'assistant',
      content: `assistant-${item.id}`,
      roundId: item.id,
      outputTaskIds: item.taskIds,
      createdAt: item.index * 100 + 1,
    }
    messages.push(userMsg, assistantMsg)
    messagesByRound[item.id] = assistantMsg
    return {
      id: item.id,
      index: item.index,
      userMessageId: userMsg.id,
      assistantMessageId: assistantMsg.id,
      prompt: userMsg.content,
      inputImageIds: [],
      outputTaskIds: item.taskIds,
      status: 'done',
      error: null,
      createdAt: item.index * 100,
      finishedAt: item.index * 100 + 2,
    }
  })
  return {
    conversation: {
      id,
      title: 'Agent 测试',
      createdAt: 100,
      updatedAt: 200,
      rounds: builtRounds,
      messages,
    },
    messagesByRound,
  }
}

describe('任务详情跨任务切换与入口上下文', () => {
  it('画廊入口按筛选、搜索和隐私顺序遍历任务（含失败和多图任务），保留独立组内翻页并支持按钮与键盘循环切换', async () => {
    const appDialogs = document.createElement('div')
    appDialogs.id = 'app-dialogs'
    const confirmDialogs = document.createElement('div')
    confirmDialogs.id = 'confirm-dialogs'
    document.body.append(appDialogs, confirmDialogs)

    const hiddenTask = makeTask('task-hidden-privacy', { prompt: 'cat hidden', createdAt: 5000 })
    const tasks: TaskRecord[] = [
      hiddenTask,
      makeTask('task-multi', { prompt: 'cat multi', outputImages: ['multi-1', 'multi-2'], createdAt: 4000 }),
      makeTask('task-failed', { prompt: 'cat failed', status: 'error', error: '上游错误', outputImages: [], rawResponsePayload: '{"err":1}', createdAt: 3000 }),
      makeTask('task-unmatched', { prompt: 'dog only', createdAt: 2500 }),
      makeTask('task-done', { prompt: 'cat done', outputImages: ['done-1'], createdAt: 2000 }),
    ]

    useStore.setState({
      tasks,
      searchQuery: 'cat',
      privacyMode: createPrivacyModeState({ ...useStore.getState(), tasks: [hiddenTask], agentConversations: [], batchProgress: null }, 1500),
    })

    await act(async () => root.render(<>
      <TaskGrid />
      <DetailModal />
    </>))

    // 从画廊点击任务卡片打开详情，写入 gallery 上下文
    const firstCard = el.querySelector<HTMLElement>('.task-card-wrapper[data-task-id="task-multi"] .gallery-card')!
    await act(async () => firstCard.click())

    expect(useStore.getState().detailTaskId).toBe('task-multi')
    expect(useStore.getState().detailTaskSource).toEqual({ type: 'gallery' })

    const nav = appDialogs.querySelector<HTMLElement>('nav[aria-label="跨任务切换"]')!
    expect(nav).toBeTruthy()
    expect(nav.querySelector('output')?.textContent).toBe('1 / 3')

    // 图片区内组内翻页计数独立（1 / 2），切换组内图不改变任务序号
    const groupCounter = () => appDialogs.querySelector('span.absolute.bottom-2')?.textContent
    expect(groupCounter()).toBe('1 / 2')
    const groupNextBtn = appDialogs.querySelector<HTMLButtonElement>('button.absolute.right-2')!
    await act(async () => groupNextBtn.click())
    expect(groupCounter()).toBe('2 / 2')
    expect(useStore.getState().detailTaskImageIndex).toBe(1)
    expect(nav.querySelector('output')?.textContent).toBe('1 / 3')

    // 点击底部浮条“下一个任务”切到失败任务，并重置组内索引
    const nextTaskBtn = nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!
    await act(async () => nextTaskBtn.click())
    expect(useStore.getState().detailTaskId).toBe('task-failed')
    expect(useStore.getState().detailTaskImageIndex).toBe(0)
    expect(nav.querySelector('output')?.textContent).toBe('2 / 3')
    expect(appDialogs.textContent).toContain('上游错误')

    // 打开原始响应弹窗后，作为上层弹窗应屏蔽方向键切任务
    const rawRespBtn = Array.from(appDialogs.querySelectorAll('button')).find((b) => b.querySelector('svg') && b.className.includes('bg-tint-purple'))!
    await act(async () => rawRespBtn.click())
    expect(appDialogs.textContent).toContain('原始响应数据')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().detailTaskId).toBe('task-failed')

    // 关闭上层弹窗后继续验证键盘过滤与切任务
    const closeRawButtons = Array.from(appDialogs.querySelectorAll<HTMLButtonElement>('button.modal-close'))
    const closeRawBtn = closeRawButtons[closeRawButtons.length - 1]!
    await act(async () => closeRawBtn.click())

    // 模拟右侧信息栏滚动，切任务后应回到顶部
    const infoPane = appDialogs.querySelector<HTMLDivElement>('.overflow-y-auto.overscroll-contain')!
    infoPane.scrollTop = 120

    // 按修饰键时不触发方向键切任务
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().detailTaskId).toBe('task-failed')

    // 聚焦输入框时不触发方向键切任务
    const input = document.createElement('input')
    infoPane.appendChild(input)
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().detailTaskId).toBe('task-failed')
    input.remove()

    // 正常按 → 切到第 3 个任务，信息栏滚动重置为 0，再按 → 首尾循环回到第 1 个任务，按 ← 循环回第 3 个任务
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().detailTaskId).toBe('task-done')
    expect(infoPane.scrollTop).toBe(0)
    expect(nav.querySelector('output')?.textContent).toBe('3 / 3')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().detailTaskId).toBe('task-multi')
    expect(nav.querySelector('output')?.textContent).toBe('1 / 3')

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().detailTaskId).toBe('task-done')
    expect(nav.querySelector('output')?.textContent).toBe('3 / 3')

    // 点击浮条本身不关闭弹窗，点击外部壳体关闭弹窗
    await act(async () => nav.click())
    expect(useStore.getState().detailTaskId).toBe('task-done')
    const shell = appDialogs.querySelector<HTMLElement>('.modal-shell')!
    await act(async () => shell.click())
    expect(useStore.getState().detailTaskId).toBeNull()
  })

  it('点击输出图打开全屏时写入 task-output 上下文', async () => {
    const task = makeTask('task-open-lb', { outputImages: ['out-1', 'out-2'] })
    useStore.setState({
      tasks: [task],
      detailTaskId: task.id,
      detailTaskSource: { type: 'gallery' },
      detailTaskImageIndex: 1,
    })

    await act(async () => root.render(<DetailModal />))
    const img = el.querySelector<HTMLImageElement>('img[data-image-id="out-2"]')!
    expect(img).toBeTruthy()
    await act(async () => img.click())

    const state = useStore.getState()
    expect(state.lightboxImageId).toBe('out-2')
    expect(state.lightboxImageList).toEqual(['out-1', 'out-2'])
    expect(state.lightboxContext).toEqual({ type: 'task-output', taskId: 'task-open-lb' })
  })

  it('Agent 模式下仅在当前回合内跨任务切换，单任务回合隐藏底部浮条', async () => {
    const t1 = makeTask('r1-t1', { sourceMode: 'agent', agentConversationId: 'conv-1', agentRoundId: 'round-1', createdAt: 100 })
    const t2 = makeTask('r1-t2', { sourceMode: 'agent', agentConversationId: 'conv-1', agentRoundId: 'round-1', createdAt: 200 })
    const t3 = makeTask('r2-t1', { sourceMode: 'agent', agentConversationId: 'conv-1', agentRoundId: 'round-2', createdAt: 300 })
    const { conversation, messagesByRound } = makeAgentConversation('conv-1', [
      { id: 'round-1', index: 1, taskIds: ['r1-t1', 'r1-t2'] },
      { id: 'round-2', index: 2, taskIds: ['r2-t1'] },
    ])

    useStore.setState({
      tasks: [t1, t2, t3],
      agentConversations: [conversation],
    })

    await act(async () => root.render(<>
      <div data-testid="round-1">
        <AgentMessageItem
          conversation={conversation}
          message={messagesByRound['round-1']}
          round={conversation.rounds[0]}
          hasNextSameRound={false}
          tasks={[t1, t2, t3]}
          renderBranchControls={() => null}
        />
      </div>
      <div data-testid="round-2">
        <AgentMessageItem
          conversation={conversation}
          message={messagesByRound['round-2']}
          round={conversation.rounds[1]}
          hasNextSameRound={false}
          tasks={[t1, t2, t3]}
          renderBranchControls={() => null}
        />
      </div>
      <DetailModal />
    </>))

    // 点击 round-1 的第 1 个任务卡片，仅在 round-1 的 2 个任务间切换（不包含 round-2）
    const r1Card = el.querySelector<HTMLElement>('[data-testid="round-1"] .gallery-card')!
    await act(async () => r1Card.click())

    expect(useStore.getState().detailTaskId).toBe('r1-t1')
    expect(useStore.getState().detailTaskSource).toEqual({
      type: 'agent-round',
      conversationId: 'conv-1',
      roundId: 'round-1',
    })

    const nav = el.querySelector<HTMLElement>('nav[aria-label="跨任务切换"]')!
    expect(nav).toBeTruthy()
    expect(nav.querySelector('output')?.textContent).toBe('1 / 2')

    const nextBtn = nav.querySelector<HTMLButtonElement>('button[aria-label="下一个任务"]')!
    await act(async () => nextBtn.click())
    expect(useStore.getState().detailTaskId).toBe('r1-t2')
    expect(nav.querySelector('output')?.textContent).toBe('2 / 2')

    await act(async () => nextBtn.click())
    expect(useStore.getState().detailTaskId).toBe('r1-t1')

    // 点击单任务回合 round-2 的任务卡片，底部浮条自动隐藏
    const r2Card = el.querySelector<HTMLElement>('[data-testid="round-2"] .gallery-card')!
    await act(async () => r2Card.click())
    expect(useStore.getState().detailTaskId).toBe('r2-t1')
    expect(useStore.getState().detailTaskSource).toEqual({
      type: 'agent-round',
      conversationId: 'conv-1',
      roundId: 'round-2',
    })
    expect(el.querySelector('nav[aria-label="跨任务切换"]')).toBeNull()
  })

  it('关闭 showTaskNavigationBar 设置后隐藏底部浮条且禁用方向键切任务', async () => {
    const t1 = makeTask('nav-off-1', { createdAt: 2000 })
    const t2 = makeTask('nav-off-2', { createdAt: 1000 })
    useStore.setState((s) => ({
      tasks: [t1, t2],
      detailTaskId: t1.id,
      detailTaskSource: { type: 'gallery' },
      settings: { ...s.settings, showTaskNavigationBar: false },
    }))

    await act(async () => root.render(<DetailModal />))
    expect(el.querySelector('nav[aria-label="跨任务切换"]')).toBeNull()

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true }))
    })
    expect(useStore.getState().detailTaskId).toBe('nav-off-1')
  })
})
