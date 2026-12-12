import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultFalProfile, createDefaultOpenAIProfile, DEFAULT_RESPONSES_MODEL } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, getActiveApiProfile, normalizeSettings } from '../store/settingsSchema'
import { getActiveAgentRounds } from '../lib/agentConversationState'
import { collectAgentRoundOutputImageSlots } from '../lib/agentImageReferences'
import { getTaskOutputSlots } from '../lib/taskState'
import { setLanguage } from '../lib/i18n'

vi.mock('../lib/db', async () => (await import('../test/storeTestHarness')).dbMock)
vi.mock('../providers/registry', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/registry')>(),
  ...(await import('../test/storeTestHarness')).registryMock,
}))
vi.mock('../providers/fal', async (importOriginal) => ({
  ...await importOriginal<typeof import('../providers/fal')>(),
  ...(await import('../test/storeTestHarness')).falMock,
}))
vi.mock('../lib/transparentImage', async () => (await import('../test/storeTestHarness')).transparentImageMock)
vi.mock('../lib/agentApi', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/agentApi')>(),
  ...(await import('../test/storeTestHarness')).agentApiMock,
}))
vi.mock('../lib/browserNotification', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/browserNotification')>(),
  ...(await import('../test/storeTestHarness')).browserNotificationMock,
}))

import { commitTaskDeletion, deleteImage as deleteDbImage, getAllAgentConversations, getAllImageIds, getAllTasks, getImage, putImage, putTask as putDbTask, storeImageWithSize } from '../lib/db'
import { callImageApi } from '../providers/registry'
import { callAgentResponsesApi, callBatchImageSingle } from '../lib/agentApi'
import { showBrowserNotification } from '../lib/browserNotification'
import { clearFailedTasks, deleteAgentAssistantMessage, deleteAgentConversation, deleteAgentRound, editAgentRoundMessage, initStore, removeMultipleTasks, removeTask, removeTaskOutput, retryAgentMessage, stopAgentResponse, submitAgentMessage, taskMatchesFilterStatus, taskMatchesSearchQuery, useStore } from '../store'
import { agentConversation, dbDefaults, deferred, imageA, imageB, resetStoreTestState, task } from '../test/storeTestHarness'

describe('agent context for removed outputs', () => {
  beforeEach(async () => {
    const profile = createDefaultOpenAIProfile({
      id: 'responses-profile',
      apiKey: 'test-key',
      apiMode: 'responses',
      model: DEFAULT_RESPONSES_MODEL,
    })
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        profiles: [profile],
        activeProfileId: profile.id,
      }),
      prompt: '继续',
      appMode: 'agent',
      tasks: [task({
        id: 'task-live',
        outputImages: ['image-live'],
        sourceMode: 'agent',
        agentRoundId: 'round-a',
        agentToolCallId: 'live-call',
      })],
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: 'round-a',
        rounds: [{
          id: 'round-a',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-a',
          assistantMessageId: 'assistant-a',
          prompt: '画两张图',
          inputImageIds: [],
          outputTaskIds: ['task-deleted', 'task-live'],
          responseOutput: [
            { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
            { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
            { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
          ],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
        messages: [
          { id: 'user-a', role: 'user', content: '画两张图', roundId: 'round-a', createdAt: 1 },
          { id: 'assistant-a', role: 'assistant', content: '已生成两张图。', roundId: 'round-a', outputTaskIds: ['task-deleted', 'task-live'], createdAt: 2 },
        ],
      })],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValue({
      text: 'ok',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'ok' }] }],
      responseId: 'response-b',
    })
  })

  it('does not send removed image_generation results back to the model', async () => {
    await putImage({ id: 'image-live', dataUrl: 'data:image/png;base64,live-base64' })
    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).not.toContain('deleted-base64')
    expect(serializedInput).toContain('live-base64')
    expect(serializedInput).not.toContain('deleted-call')
    expect(serializedInput).not.toContain('live-call')
    expect(serializedInput).not.toContain('image_generation_call')
    expect(serializedInput).toContain('removed_ref')
    expect(serializedInput).toContain('round-1-image-1')
    expect(serializedInput).toContain('round-1-image-2')
    expect(serializedInput).toContain('input_image')
  })

  it('restores stripped image_generation results from task payloads when building context', async () => {
    await putImage({ id: 'image-live', dataUrl: 'data:image/png;base64,live-base64' })
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
        { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
      ],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [task({
        id: 'task-live',
        outputImages: ['image-live'],
        rawResponsePayload,
        sourceMode: 'agent',
        agentRoundId: 'round-a',
        agentToolCallId: 'live-call',
      })],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              responseOutput: [
                { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
                { type: 'image_generation_call', id: 'deleted-call' },
                { type: 'image_generation_call', id: 'live-call' },
              ],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('live-base64')
    expect(serializedInput).toContain('input_image')
    expect(serializedInput).not.toContain('deleted-base64')
    expect(serializedInput).not.toContain('live-call')
    expect(serializedInput).not.toContain('image_generation_call')
  })

  it('hydrates stripped task payload image results from stored images when building context', async () => {
    await putImage({ id: 'image-hydrate', dataUrl: 'data:image/png;base64,hydrated-live-base64' })
    const rawResponsePayload = JSON.stringify({
      output: [{ type: 'image_generation_call' }],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [task({
        id: 'task-live',
        outputImages: ['image-hydrate'],
        rawResponsePayload,
        sourceMode: 'agent',
        agentRoundId: 'round-a',
      })],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['task-live'],
              responseOutput: [{ type: 'image_generation_call' }],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('hydrated-live-base64')
  })

  it('restores stripped image results even when legacy tasks lack tool call ids', async () => {
    await putImage({ id: 'image-legacy', dataUrl: 'data:image/png;base64,legacy-live-base64' })
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '已生成图片。' }] },
        { type: 'image_generation_call', result: { base64: 'legacy-live-base64' } },
      ],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [task({
        id: 'legacy-task-live',
        outputImages: ['image-legacy'],
        rawResponsePayload,
        sourceMode: 'agent',
        agentRoundId: 'round-a',
        agentToolCallId: undefined,
      })],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['legacy-task-live'],
              responseOutput: [
                { type: 'message', content: [{ type: 'output_text', text: '已生成图片。' }] },
                { type: 'image_generation_call' },
              ],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('legacy-live-base64')
    expect(serializedInput).toContain('input_image')
    expect(serializedInput).not.toContain('image_generation_call')
    expect(serializedInput.match(/已生成图片。/g)).toHaveLength(1)
  })

  it('restores all stripped batch image results after restart', async () => {
    await putImage({ id: 'image-batch-1', dataUrl: 'data:image/png;base64,batch-base64-1' })
    await putImage({ id: 'image-batch-2', dataUrl: 'data:image/png;base64,batch-base64-2' })
    const batchOnePayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-call-1', result: 'batch-base64-1' }],
    }, null, 2)
    const batchTwoPayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-call-2', result: 'batch-base64-2' }],
    }, null, 2)
    useStore.setState((state) => ({
      tasks: [
        task({
          id: 'task-batch-1',
          outputImages: ['image-batch-1'],
          rawResponsePayload: batchOnePayload,
          sourceMode: 'agent',
          agentRoundId: 'round-a',
          agentToolCallId: 'batch-call-1',
          agentBatchCallId: 'batch-fc-1',
        }),
        task({
          id: 'task-batch-2',
          outputImages: ['image-batch-2'],
          rawResponsePayload: batchTwoPayload,
          sourceMode: 'agent',
          agentRoundId: 'round-a',
          agentToolCallId: 'batch-call-2',
          agentBatchCallId: 'batch-fc-1',
        }),
      ],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['task-batch-1', 'task-batch-2'],
              responseOutput: [
                { type: 'function_call', name: 'generate_image_batch', call_id: 'batch-fc-1', arguments: '{}' },
                { type: 'function_call_output', call_id: 'batch-fc-1', output: '{"images":[{"id":"1","status":"done"},{"id":"2","status":"done"}]}' },
                { type: 'image_generation_call' },
                { type: 'image_generation_call' },
              ],
            }
          : round,
        ),
      })),
    }))

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    const input = vi.mocked(callAgentResponsesApi).mock.calls[0][0].input
    const serializedInput = JSON.stringify(input)
    expect(serializedInput).toContain('batch-base64-1')
    expect(serializedInput).toContain('batch-base64-2')
    expect(serializedInput).toContain('input_image')
    expect(serializedInput).not.toContain('batch-call-1')
    expect(serializedInput).not.toContain('batch-call-2')
    expect(serializedInput).not.toContain('image_generation_call')
  })

  it('scrubs stored agent response payloads when deleting an output task', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'message', content: [{ type: 'output_text', text: '已生成两张图。' }] },
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
        { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
      ],
    }, null, 2)
    const deletedTask = task({
      id: 'task-deleted',
      outputImages: ['image-deleted'],
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'deleted-call',
    })
    const liveTask = task({
      id: 'task-live',
      outputImages: ['image-live'],
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    useStore.setState((state) => ({
      tasks: [deletedTask, liveTask],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? { ...round, outputTaskIds: ['task-deleted', 'task-live'], responseOutput: JSON.parse(rawResponsePayload).output }
          : round,
        ),
      })),
    }))

    await removeTask(deletedTask)

    const state = useStore.getState()
    const serializedConversations = JSON.stringify(state.agentConversations)
    const remainingTaskPayload = state.tasks.find((item) => item.id === 'task-live')?.rawResponsePayload ?? ''
    expect(serializedConversations).not.toContain('deleted-base64')
    expect(remainingTaskPayload).not.toContain('deleted-base64')
    expect(serializedConversations).toContain('live-base64')
    expect(remainingTaskPayload).toContain('live-base64')
  })

  it('does not corrupt batch task payloads when deleting one of the batch tasks', async () => {
    const batchDeletedPayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-deleted-call', result: 'batch-deleted-base64' }],
    }, null, 2)
    const batchLivePayload = JSON.stringify({
      output: [{ type: 'image_generation_call', id: 'batch-live-call', result: 'batch-live-base64' }],
    }, null, 2)
    const batchDeletedTask = task({
      id: 'batch-task-deleted',
      outputImages: ['batch-img-deleted'],
      rawResponsePayload: batchDeletedPayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'batch-deleted-call',
      agentBatchCallId: 'batch-fc-1',
    })
    const batchLiveTask = task({
      id: 'batch-task-live',
      outputImages: ['batch-img-live'],
      rawResponsePayload: batchLivePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'batch-live-call',
      agentBatchCallId: 'batch-fc-1',
    })
    useStore.setState((state) => ({
      tasks: [batchDeletedTask, batchLiveTask],
      agentConversations: state.agentConversations.map((conversation) => ({
        ...conversation,
        rounds: conversation.rounds.map((round) => round.id === 'round-a'
          ? {
              ...round,
              outputTaskIds: ['batch-task-deleted', 'batch-task-live'],
              responseOutput: [
                { type: 'function_call', name: 'generate_image_batch', call_id: 'batch-fc-1', arguments: '{}' },
                { type: 'function_call_output', call_id: 'batch-fc-1', output: '{"images":[{"id":"1","status":"done"},{"id":"2","status":"done"}]}' },
              ],
            }
          : round,
        ),
      })),
    }))

    await removeTask(batchDeletedTask)

    const state = useStore.getState()
    const liveTaskPayload = state.tasks.find((item) => item.id === 'batch-task-live')?.rawResponsePayload ?? ''
    expect(liveTaskPayload).toContain('batch-live-base64')
    expect(liveTaskPayload).not.toContain('batch-deleted-base64')
    const serializedConversations = JSON.stringify(state.agentConversations)
    expect(serializedConversations).toContain('function_call_output')
    expect(serializedConversations).not.toContain('batch-deleted-base64')
  })

  it('clears only failed gallery tasks', async () => {
    const failedA = task({ id: 'failed-a', status: 'error', error: '生成失败', outputImages: ['failed-image-a'] })
    const failedB = task({ id: 'failed-b', status: 'error', error: '生成失败', outputImages: ['failed-image-b'] })
    const done = task({ id: 'done-task', status: 'done', outputImages: ['done-image'] })
    const running = task({ id: 'running-task', status: 'running', finishedAt: null, elapsed: null })
    useStore.setState({
      tasks: [failedA, done, failedB, running],
      selectedTaskIds: ['failed-a', 'done-task', 'failed-b'],
      showToast: vi.fn(),
    })

    await clearFailedTasks()

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual(['done-task', 'running-task'])
    expect(state.selectedTaskIds).toEqual(['done-task'])
    expect(state.showToast).toHaveBeenCalledWith('已删除 2 个任务', 'success')
  })

  it('matches partial failures in failed filters and searches error text', () => {
    const partial = task({
      id: 'partial-task',
      status: 'done',
      outputImages: ['done-image-a', 'done-image-b'],
      outputErrors: [{ requestIndex: 2, error: 'Failed to fetch' }],
    })

    expect(taskMatchesFilterStatus(partial, 'error')).toBe(true)
    expect(taskMatchesFilterStatus(partial, 'done')).toBe(true)
    expect(taskMatchesSearchQuery(partial, 'failed to fetch')).toBe(true)
  })

  it('clears partial failure markers without deleting successful outputs', async () => {
    const partial = task({
      id: 'partial-task',
      status: 'done',
      outputImages: ['done-image-a'],
      outputErrors: [{ requestIndex: 1, error: 'Failed to fetch' }],
    })
    useStore.setState({ tasks: [partial], selectedTaskIds: ['partial-task'], showToast: vi.fn() })

    await clearFailedTasks(['partial-task'])

    const state = useStore.getState()
    expect(state.tasks).toHaveLength(1)
    expect(state.tasks[0]).toMatchObject({ id: 'partial-task', outputImages: ['done-image-a'], outputErrors: undefined })
    expect(state.selectedTaskIds).toEqual([])
    expect(state.showToast).toHaveBeenCalledWith('已清除 1 条部分失败记录', 'success')
  })

  it('删除未下载结果后，链接列表和剩余图片的下载提示一起更新', async () => {
    const urls = ['https://images.example.com/a', 'https://images.example.com/b']
    const outputs = urls.map((url, requestIndex) => ({ url, requestIndex, downloadError: `提示 ${requestIndex}`, revisedPrompt: `提示词 ${requestIndex}` }))
    const source = task({ id: 'remote', outputImages: [], remoteOutputs: outputs, rawImageUrls: urls })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    expect(useStore.getState().tasks[0]).toMatchObject({
      rawImageUrls: [urls[1]], remoteOutputs: [{ ...outputs[1], requestIndex: 0 }],
    })
  })

  it('删除已下载图片只保留其它结果的原始链接', async () => {
    const url = 'https://images.example.com/local.png'
    const remote = { requestIndex: 2, url: 'https://images.example.com/expired.png', downloadError: 'HTTP 404' }
    const source = task({ id: 'mixed', status: 'done', outputImages: ['a', 'inline'], downloadedImageUrls: [url, null], remoteOutputs: [remote] })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    const remaining = useStore.getState().tasks[0]
    expect(remaining.downloadedImageUrls).toEqual([null])
    expect(getTaskOutputSlots(remaining).map((slot) => slot.sourceUrl).filter(Boolean)).toEqual([remote.url])
  })

  it('删除重复链接的末张图片后，原始链接仍与剩余图片一一对应', async () => {
    const urls = ['https://images.example.com/a', 'https://images.example.com/b']
    const source = task({
      outputImages: ['a', 'b'],
      rawImageUrls: [...urls, urls[0]],
      remoteOutputs: [{ requestIndex: 2, url: urls[0] }],
    })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[2])
    expect(getTaskOutputSlots(useStore.getState().tasks[0]).map((slot) => slot.sourceUrl)).toEqual(urls)
  })

  it('keeps failed tasks created after the cleanup snapshot', async () => {
    const failedAtConfirmOpen = task({ id: 'failed-at-confirm-open', status: 'error', error: '生成失败' })
    const failedAfterConfirmOpen = task({ id: 'failed-after-confirm-open', status: 'error', error: '生成失败' })
    useStore.setState({ tasks: [failedAtConfirmOpen] })
    const failedTaskIds = useStore.getState().tasks
      .filter((item) => item.status === 'error')
      .map((item) => item.id)
    useStore.setState({ tasks: [failedAtConfirmOpen, failedAfterConfirmOpen] })

    await clearFailedTasks(failedTaskIds)

    expect(useStore.getState().tasks.map((item) => item.id)).toEqual(['failed-after-confirm-open'])
  })

  afterEach(async () => {
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })
})

describe('agent built-in image tool failure', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
    streamImages: true,
  })

  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        streamImages: true,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      prompt: '画一张图',
      appMode: 'agent',
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: null,
        rounds: [],
        messages: [],
      })],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    }, { agentPersistenceReady: true })
  })

  it.each([
    { language: 'zh-CN', heading: 'Agent 请求失败', detail: 'short' },
    { language: 'en', heading: 'Agent request failed', detail: 'short' },
    { language: 'en', heading: 'Agent request failed', detail: 'long' },
  ] as const)('uses a localized toast heading and preserves error details ($language, $detail)', async ({ language, heading, detail }) => {
    vi.stubGlobal('localStorage', { setItem: vi.fn() })
    try {
      setLanguage(language)
      useStore.setState({ showToast: useStore.getInitialState().showToast })
      const message = detail === 'short' ? 'Provider rejected the prompt' : `Provider rejected the prompt: ${'x'.repeat(90)}`
      const rawResponsePayload = JSON.stringify({ error: message })
      vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
        await opts.onImageToolStarted?.({ toolCallId: 'ig-request-failure' })
        throw Object.assign(new Error(message), { rawResponsePayload })
      })
      await submitAgentMessage()
      await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'error', error: message }))
      const state = useStore.getState()
      expect(state.toast).toEqual({ message: heading, type: 'error' })
      expect(state.tasks[0]).toMatchObject({ status: 'error', error: message, rawResponsePayload })
      expect(state.agentConversations[0].messages.find((item) => item.role === 'assistant')?.content).toBe(`请求失败：${message}`)
    } finally {
      setLanguage('zh-CN')
      vi.unstubAllGlobals()
    }
  })

  it('suppresses failure alerts for a conversation hidden by privacy mode', async () => {
    useStore.getState().setSettings({ taskCompletionNotification: true })
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async () => {
      useStore.getState().togglePrivacyMode()
      throw new Error('Provider rejected the prompt')
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({
      status: 'error', error: 'Provider rejected the prompt',
    }))
    expect(useStore.getState().showToast).not.toHaveBeenCalled()
    expect(showBrowserNotification).not.toHaveBeenCalled()
  })

  it('画廊切换到图像模型后，混合 Agent 仍使用指定配置的文本模型发送请求', async () => {
    const mixed = { ...responsesProfile, id: 'mixed', provider: 'new-api', baseUrl: 'https://example.test',
      model: 'gpt-image-2, gemini-example-image, text-example', selectedModel: 'gemini-example-image' }
    useStore.setState({ settings: normalizeSettings({ profiles: [responsesProfile, mixed], activeProfileId: mixed.id,
      agentApiConfigMode: 'hybrid', agentTextProfileId: mixed.id, agentImageProfileId: mixed.id }) })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledWith(expect.objectContaining({
      profile: expect.objectContaining({ id: 'mixed', model: 'text-example', apiMode: 'responses' }),
    })))
  })

  it('混合 Agent 将仅有链接的结果计入生成张数并提示未下载', async () => {
    const image = createDefaultOpenAIProfile({ id: 'example-image', apiKey: 'example', apiMode: 'images' })
    useStore.setState({ settings: normalizeSettings({
      ...useStore.getState().settings, profiles: [responsesProfile, image],
      agentApiConfigMode: 'hybrid', agentTextProfileId: responsesProfile.id, agentImageProfileId: image.id,
    }) })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: [{
        type: 'function_call', name: 'generate_image', call_id: 'example-call', arguments: JSON.stringify({ id: 'example', prompt: 'example' }),
      }] })
      .mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    const remote = { requestIndex: 0, url: 'https://images.example.com/a.png', downloadError: '图片 URL 下载失败：HTTP 404', revisedPrompt: '改写', actualParams: { quality: 'high' as const } }
    vi.mocked(callImageApi).mockResolvedValueOnce({ images: [], remoteOutputs: [remote] })
    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(useStore.getState().tasks[0]).toMatchObject({ prompt: 'example', status: 'done', remoteOutputs: [remote] })
    expect(useStore.getState().showToast).toHaveBeenCalledWith('Agent 已生成图片，图片未全部下载', 'warning')
  })

  it.each(['generate_image', 'generate_image_batch'])('混合 Agent 的 %s 按每个工具请求实际引用的图片决定搜索选项', async (name) => {
    const image = createDefaultOpenAIProfile({ id: 'example-image', provider: 'custom-example', model: 'gemini-example-image', apiKey: 'example' })
    const submit = { path: 'example', body: { web: '$params.google_search', images: '$params.image_search', references: '$inputImages.dataUrls' } }
    await putImage(imageA)
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings, profiles: [responsesProfile, image],
        agentApiConfigMode: 'hybrid', agentTextProfileId: responsesProfile.id, agentImageProfileId: image.id,
        customProviders: [{ id: 'custom-example', name: 'Example', submit, editSubmit: submit, capabilityRules: [
          { when: { input_image_count: 1 }, params: { google_search: { allowed: [true] }, image_search: { allowed: [false] } } },
        ] }],
      }),
      inputImages: [imageA], params: { ...DEFAULT_PARAMS, google_search: false, image_search: true },
    })
    const first = { id: 'example-generate', prompt: '画猫' }
    const second = { id: 'example-edit', prompt: '修改 <ref id="round-1-reference-1" />' }
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({ text: '', images: [], outputItems: name === 'generate_image'
        ? [first, second].map((item) => ({ type: 'function_call', name, call_id: item.id, arguments: JSON.stringify(item) }))
        : [{ type: 'function_call', name, call_id: 'example-batch', arguments: JSON.stringify({ images: [first, second] }) }],
      })
      .mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    vi.mocked(callImageApi).mockResolvedValue({ images: [imageA.dataUrl] })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'done', error: null }))
    expect(callImageApi).toHaveBeenCalledTimes(2)
    for (const [request] of vi.mocked(callImageApi).mock.calls) {
      const edit = request.inputImageDataUrls.length === 1
      expect(request.params).toMatchObject({ google_search: edit, image_search: !edit })
      expect(useStore.getState().tasks.find((task) => task.prompt === (edit ? second.prompt : first.prompt))?.params).toEqual(request.params)
    }
    expect(useStore.getState().params).toMatchObject({ google_search: false, image_search: true })
  })

  it.each(['切换配置和模型', '删除原文本配置', '移除原图像模型'])('混合 Agent 断线期间%s，恢复沿用此轮的路由和原始参数', async (change) => {
    const text = { ...responsesProfile, model: 'example-text, example-next-text', selectedModel: 'example-text' }
    const otherText = { ...text, id: 'example-other-text' }
    const image = createDefaultOpenAIProfile({ id: 'example-image', provider: 'custom-example', model: 'example-image, example-next-image', selectedModel: 'example-image', apiKey: 'example', baseUrl: 'https://example.com/v1' })
    await putImage(imageA)
    useStore.setState({
      settings: normalizeSettings({
        profiles: [text, image, otherText], activeProfileId: text.id,
        agentApiConfigMode: 'hybrid', agentTextProfileId: text.id, agentImageProfileId: image.id,
        customProviders: [{ id: image.provider, name: 'Example',
          submit: { path: 'example', taskIdPath: 'id', body: { quality: '$params.quality', refs: '$inputImages.dataUrls' } },
          poll: { path: 'jobs/{task_id}', statusPath: 'status', successValues: ['done'], result: { b64JsonPaths: ['image'] } },
          capabilityRules: [{ when: { mode: 'generate' }, params: { quality: { allowed: ['low'] } } }],
        }],
      }),
      params: { ...DEFAULT_PARAMS, quality: 'high' }, inputImages: [imageA],
    })
    for (const [id, prompt] of [['generate', 'example'], ['edit', 'edit <ref id="round-1-reference-1" />']]) {
      vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '', images: [], outputItems: [{
        type: 'function_call', name: 'generate_image', call_id: id, arguments: JSON.stringify({ id, prompt }),
      }] })
    }
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    vi.mocked(callImageApi).mockImplementationOnce(async (request) => {
      request.onCustomTaskEnqueued?.({ taskId: 'example-job' })
      throw new TypeError('Failed to fetch')
    }).mockResolvedValueOnce({ images: [imageA.dataUrl] })

    const poll = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ status: 'done', image: 'YQ==' }))
    vi.useFakeTimers()
    try {
      await submitAgentMessage()
      await vi.waitFor(() => expect(useStore.getState().tasks[0]?.asyncJob).toEqual({ kind: 'custom', jobId: 'example-job', recoverable: true }))
      expect(useStore.getState().tasks[0].params.quality).toBe('low')
      useStore.getState().setParams({ quality: 'medium' })
      const before = useStore.getState().settings
      useStore.setState({ settings: normalizeSettings({
        ...before, agentApiConfigMode: 'off', activeProfileId: otherText.id,
        profiles: [
          ...(change === '删除原文本配置' ? [] : [{ ...text, selectedModel: 'example-next-text', apiKey: 'example-new-text-key' }]),
          { ...image, model: change === '移除原图像模型' ? 'example-next-image' : image.model, selectedModel: 'example-next-image', apiKey: 'example-new-image-key' },
          otherText,
        ],
      }) })
      expect(useStore.getState().agentConversations[0].rounds[0].textProfile).toEqual({ id: text.id, model: 'example-text' })
      await initStore()
      await vi.advanceTimersByTimeAsync(10_000)
      const latestRound = () => useStore.getState().agentConversations[0].rounds[0]
      if (change !== '切换配置和模型') {
        await vi.waitFor(() => expect(latestRound().error).toContain(change === '删除原文本配置' ? '文本配置或模型已不存在' : '图像配置或模型已不存在'))
        expect(callImageApi).toHaveBeenCalledOnce()
        expect(callAgentResponsesApi).toHaveBeenCalledOnce()
        return
      }
      await vi.waitFor(() => expect(latestRound().status).toBe('done'))
      expect(vi.mocked(callAgentResponsesApi).mock.calls[1][0]).toMatchObject({
        settings: { agentApiConfigMode: 'hybrid' },
        profile: { id: text.id, model: 'example-text', apiKey: 'example-new-text-key' },
      })
      expect(getActiveApiProfile(vi.mocked(callImageApi).mock.calls[1][0].settings)).toMatchObject({
        id: image.id, model: 'example-image', apiKey: 'example-new-image-key',
      })
      expect(poll).toHaveBeenCalledWith('https://example.com/v1/jobs/example-job', expect.objectContaining({ method: 'GET' }))
      expect(vi.mocked(callImageApi).mock.calls.map(([request]) => [request.inputImageDataUrls.length, request.params.quality]))
        .toEqual([[0, 'low'], [1, 'high']])
      expect(useStore.getState().tasks[0].params.quality).toBe('high')
    } finally {
      vi.useRealTimers()
      poll.mockRestore()
    }
  })

  it('normalizes Agent image params with the Hybrid image profile', async () => {
    const imageProfile = createDefaultOpenAIProfile({
      id: 'codex-image-profile',
      apiKey: 'image-key',
      apiMode: 'images',
      codexCli: true,
    })
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      params: { ...DEFAULT_PARAMS, size: '2048x2048' },
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [],
      responseId: 'response-normalized-params',
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].params.size).toBe('1024x1024')
  })

  it('does not apply Codex text-profile limits to a non-Codex image profile', async () => {
    const textProfile = createDefaultOpenAIProfile({
      ...responsesProfile,
      id: 'codex-text-profile',
      codexCli: true,
    })
    const imageProfile = createDefaultOpenAIProfile({
      id: 'standard-image-profile',
      apiKey: 'image-key',
      apiMode: 'images',
    })
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      params: { ...DEFAULT_PARAMS, size: '2048x2048', quality: 'high' },
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [],
      responseId: 'response-standard-image-params',
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))

    expect(vi.mocked(callAgentResponsesApi).mock.calls[0][0].params).toMatchObject({
      size: '2048x2048',
      quality: 'high',
    })
  })

  it.each(['single', 'batch'])('skips Hybrid %s requests deleted while their task is being saved', async (mode) => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 3,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '', images: [], responseId: 'prepare-delete',
        outputItems: [{
          type: 'function_call',
          name: mode === 'single' ? 'generate_image' : 'generate_image_batch',
          call_id: 'prepare-call',
          arguments: JSON.stringify(mode === 'single'
            ? { id: 'deleted', prompt: 'deleted prompt' }
            : { images: [{ id: 'deleted', prompt: 'deleted prompt' }, { id: 'live', prompt: 'live prompt' }] }),
        }],
      })
      .mockResolvedValueOnce({ text: '完成', images: [], outputItems: [], responseId: 'prepare-done' })
    vi.mocked(callImageApi).mockResolvedValue({ images: ['data:image/png;base64,live'], actualParams: {} })
    const db = await import('../lib/db')
    const original = db.putTask
    const pending = deferred<void>()
    const saving = vi.spyOn(db, 'putTask').mockImplementationOnce(async (task) => {
      const id = await original(task)
      await pending.promise
      return id
    })
    try {
      await submitAgentMessage()
      await vi.waitFor(() => expect(saving).toHaveBeenCalled())
      const deleted = useStore.getState().tasks.find((task) => task.prompt === 'deleted prompt')!
      expect(deleted).toBeDefined()
      expect(callImageApi).not.toHaveBeenCalled()
      await removeTask(deleted)
      pending.resolve()
      await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
      expect(callImageApi).toHaveBeenCalledTimes(mode === 'single' ? 0 : 1)
      expect(useStore.getState().tasks.some((task) => task.id === deleted.id)).toBe(false)
      if (mode === 'batch') {
        expect(vi.mocked(callImageApi).mock.calls[0][0].prompt).toBe('live prompt')
        expect(useStore.getState().tasks).toEqual([expect.objectContaining({ prompt: 'live prompt', status: 'done' })])
      }
      expect(JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)).not.toContain('deleted prompt')
    } finally {
      pending.resolve()
      saving.mockRestore()
    }
  })

  it('does not commit or report a deleted Hybrid single-image result', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 1,
      }),
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [{
        type: 'function_call',
        name: 'generate_image',
        call_id: 'hybrid-single-call',
        arguments: JSON.stringify({ id: 'single', prompt: 'single prompt' }),
      }],
      responseId: 'response-function',
    })
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'hybrid-single-call')
    expect(runningTask).toBeDefined()
    await removeTask(runningTask!)
    request.resolve({
      images: ['data:image/png;base64,deleted-hybrid-single'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: ['single prompt'],
    })

    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    const conversation = useStore.getState().agentConversations[0]
    expect(useStore.getState().tasks).toEqual([])
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(conversation.rounds[0].responseOutput)).not.toContain('hybrid-single-call')
    expect(conversation.messages.find((message) => message.role === 'assistant')?.content).not.toContain('已达到最大工具调用次数')
  })

  it('reports only committed Hybrid batch results and counts only those tools', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const deletedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const liveRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 3,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'hybrid-batch-call',
          arguments: JSON.stringify({ images: [
            { id: 'deleted-item', prompt: 'deleted prompt' },
            { id: 'live-item', prompt: 'live prompt' },
          ] }),
        }],
        responseId: 'response-batch-function',
      })
      .mockResolvedValueOnce({
        text: 'batch complete',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'batch complete' }] }],
        responseId: 'response-batch-done',
      })
    vi.mocked(callImageApi)
      .mockImplementationOnce(() => deletedRequest.promise)
      .mockImplementationOnce(() => liveRequest.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'hybrid-batch-call')).toHaveLength(2))
    const deletedTask = useStore.getState().tasks.find((item) => item.prompt === 'deleted prompt')
    expect(deletedTask).toBeDefined()
    expect(deletedTask).toMatchObject({ agentBatchCallId: 'hybrid-batch-call' })
    await removeTask(deletedTask!)
    expect(JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)).not.toContain('deleted-item')
    deletedRequest.resolve({ images: ['data:image/png;base64,deleted-batch'], actualParams: {}, actualParamsList: [{}], revisedPrompts: ['deleted prompt'] })
    liveRequest.resolve({ images: ['data:image/png;base64,live-batch'], actualParams: {}, actualParamsList: [{}], revisedPrompts: ['live prompt'] })

    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(2))
    const continuationInput = JSON.stringify(vi.mocked(callAgentResponsesApi).mock.calls[1][0].input)
    expect(continuationInput).not.toContain('deleted-item')
    expect(continuationInput).not.toContain('deleted prompt')
    expect(continuationInput).toContain('live-item')
    expect(continuationInput).toContain('\\"status\\":\\"done\\"')
    expect(continuationInput).toContain('Tool-call budget: 1/3 used.')
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0]).toMatchObject({ prompt: 'live prompt', status: 'done' })
    const finalOutput = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(finalOutput).not.toContain('deleted-item')
    expect(finalOutput).toContain('live-item')
    expect(finalOutput).toContain('function_call_output')
  })

  it('canonicalizes batch identities across tasks, round output, and continuation without deletion', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const requests = Array.from({ length: 4 }, () => deferred<Awaited<ReturnType<typeof callImageApi>>>())
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'normalized-batch-call',
          arguments: JSON.stringify({ images: [
            { id: ' duplicate ', prompt: ' deleted duplicate ' },
            { id: 'duplicate', prompt: 'live duplicate' },
            { id: '   ', prompt: 'blank id' },
            { prompt: 'missing id' },
            { id: 'ignored', prompt: '   ' },
          ] }),
        }],
        responseId: 'response-normalized-batch',
      })
      .mockResolvedValueOnce({
        text: 'complete',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: 'complete' }] }],
        responseId: 'response-normalized-complete',
      })
    for (const request of requests) vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'normalized-batch-call')).toHaveLength(4))
    for (let index = 0; index < requests.length; index++) {
      requests[index].resolve({
        images: [`data:image/png;base64,normalized-${index}`],
        actualParams: {},
        actualParamsList: [{}],
        revisedPrompts: [],
      })
    }

    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(useStore.getState().tasks.map((item) => item.agentBatchItemId).sort()).toEqual(['duplicate', 'duplicate_2', 'image_3', 'image_4'])
    expect(callImageApi).toHaveBeenCalledTimes(4)
    const output = useStore.getState().agentConversations[0].rounds[0].responseOutput ?? []
    const functionCall = output.find((item) => item.type === 'function_call' && item.call_id === 'normalized-batch-call')
    const functionOutput = output.find((item) => item.type === 'function_call_output' && item.call_id === 'normalized-batch-call')
    expect(JSON.parse(functionCall?.arguments ?? '{}').images).toEqual([
      { id: 'duplicate', prompt: 'deleted duplicate' },
      { id: 'duplicate_2', prompt: 'live duplicate' },
      { id: 'image_3', prompt: 'blank id' },
      { id: 'image_4', prompt: 'missing id' },
    ])
    expect(JSON.parse(typeof functionOutput?.output === 'string' ? functionOutput.output : '{}').images.map((item: { id: string }) => item.id)).toEqual(['duplicate', 'duplicate_2', 'image_3', 'image_4'])
    const continuationInput = JSON.stringify(vi.mocked(callAgentResponsesApi).mock.calls[1][0].input)
    expect(continuationInput).toContain('duplicate_2')
    expect(continuationInput).not.toContain(' duplicate ')
    expect(continuationInput).not.toContain('ignored')
  })

  it('keeps live batch output through repeated cleanup when deleted items fail or reject', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const failedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const rejectedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const liveRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'batch-failure-call',
          arguments: JSON.stringify({ images: [
            { id: 'failed-deleted', prompt: 'failed deleted prompt' },
            { id: 'rejected-deleted', prompt: 'rejected deleted prompt' },
            { id: 'live-item', prompt: 'live prompt' },
          ] }),
        }],
        responseId: 'response-batch-failures',
      })
      .mockImplementationOnce(async () => {
        useStore.setState((state) => ({
          agentConversations: state.agentConversations.map((conversation) => ({
            ...conversation,
            rounds: conversation.rounds.map((round) => round.id === conversation.activeRoundId
              ? {
                  ...round,
                  responseOutput: [
                    {
                      type: 'function_call',
                      name: 'generate_image_batch',
                      call_id: 'batch-failure-call',
                      arguments: JSON.stringify({ images: [
                        { id: 'failed-deleted', prompt: 'failed deleted prompt' },
                        { id: 'rejected-deleted', prompt: 'rejected deleted prompt' },
                        { id: 'live-item', prompt: 'live prompt' },
                      ] }),
                    },
                    {
                      type: 'function_call_output',
                      call_id: 'batch-failure-call',
                      output: JSON.stringify({ images: [
                        { id: 'failed-deleted', status: 'error' },
                        { id: 'rejected-deleted', status: 'error' },
                        { id: 'live-item', status: 'done' },
                      ] }),
                    },
                  ],
                }
              : round),
          })),
        }))
        throw new Error('continuation failed')
      })
    vi.mocked(callImageApi)
      .mockImplementationOnce(() => failedRequest.promise)
      .mockImplementationOnce(() => rejectedRequest.promise)
      .mockImplementationOnce(() => liveRequest.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'batch-failure-call')).toHaveLength(3))
    await removeTask(useStore.getState().tasks.find((item) => item.agentBatchItemId === 'failed-deleted')!)
    await removeTask(useStore.getState().tasks.find((item) => item.agentBatchItemId === 'rejected-deleted')!)
    const afterRepeatedCleanup = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(afterRepeatedCleanup).not.toContain('failed-deleted')
    expect(afterRepeatedCleanup).not.toContain('rejected-deleted')
    expect(afterRepeatedCleanup).toContain('live-item')

    failedRequest.resolve({
      images: [],
      actualParams: {},
      actualParamsList: [],
      revisedPrompts: [],
      failedRequests: [{ requestIndex: 0, error: 'deleted null result' }],
    })
    rejectedRequest.reject(new Error('deleted rejection'))
    liveRequest.resolve({ images: ['data:image/png;base64,live'], actualParams: {}, actualParamsList: [{}], revisedPrompts: ['live prompt'] })

    await vi.waitFor(() => {
      const round = useStore.getState().agentConversations[0].rounds[0]
      expect(round?.status).toBe('error')
      expect(JSON.stringify(round.responseOutput)).not.toContain('failed-deleted')
      expect(JSON.stringify(round.responseOutput)).not.toContain('rejected-deleted')
    })
    const finalOutput = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(finalOutput).not.toContain('failed-deleted')
    expect(finalOutput).not.toContain('rejected-deleted')
    expect(finalOutput).not.toContain('deleted null result')
    expect(finalOutput).not.toContain('deleted rejection')
    expect(finalOutput).toContain('live-item')
    expect(finalOutput).toContain('function_call_output')
    expect(useStore.getState().tasks).toHaveLength(1)
    expect(useStore.getState().tasks[0]).toMatchObject({ agentBatchItemId: 'live-item', status: 'done' })
    await vi.waitFor(async () => {
      const persistedOutput = JSON.stringify((await getAllAgentConversations())[0]?.rounds[0]?.responseOutput)
      expect(persistedOutput).not.toContain('failed-deleted')
      expect(persistedOutput).not.toContain('rejected-deleted')
      expect(persistedOutput).toContain('live-item')
    })
  })

  it('removes the function pair without reporting success when an entire batch is deleted', async () => {
    const imageProfile = createDefaultOpenAIProfile({ id: 'image-profile', apiKey: 'image-key', apiMode: 'images' })
    const failedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const rejectedRequest = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    useStore.setState({
      settings: normalizeSettings({
        ...useStore.getState().settings,
        profiles: [responsesProfile, imageProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '',
      images: [],
      outputItems: [{
        type: 'function_call',
        name: 'generate_image_batch',
        call_id: 'all-deleted-batch',
        arguments: JSON.stringify({ images: [
          { id: 'deleted-a', prompt: 'deleted a' },
          { id: 'deleted-b', prompt: 'deleted b' },
        ] }),
      }],
      responseId: 'response-all-deleted',
    })
    vi.mocked(callImageApi)
      .mockImplementationOnce(() => failedRequest.promise)
      .mockImplementationOnce(() => rejectedRequest.promise)

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks.filter((item) => item.agentBatchCallId === 'all-deleted-batch')).toHaveLength(2))
    await removeMultipleTasks(useStore.getState().tasks.map((item) => item.id))
    failedRequest.resolve({
      images: [],
      actualParams: {},
      actualParamsList: [],
      revisedPrompts: [],
      failedRequests: [{ requestIndex: 0, error: 'deleted failure' }],
    })
    rejectedRequest.reject(new Error('deleted rejection'))

    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    expect(useStore.getState().tasks).toEqual([])
    const conversation = useStore.getState().agentConversations[0]
    expect(JSON.stringify(conversation.rounds[0].responseOutput)).not.toContain('all-deleted-batch')
    expect(conversation.messages.find((message) => message.role === 'assistant')?.content).not.toContain('图像已生成')
  })

  it('marks a started built-in image task as error when the stream fails', async () => {
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-fail' })
      await opts.onImagePartialImage?.({
        toolCallId: 'ig-fail',
        image: 'data:image/png;base64,cGFydGlhbA==',
        partialImageIndex: 0,
      })
      throw new Error('image_generation failed')
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().tasks[0]?.status).toBe('error'))

    const state = useStore.getState()
    const failedTask = state.tasks[0]
    expect(failedTask).toMatchObject({
      status: 'error',
      error: 'image_generation failed',
      agentToolCallId: 'ig-fail',
      sourceMode: 'agent',
    })
    expect(state.streamPreviews[failedTask.id]).toBeUndefined()
    expect(state.streamPreviewSlots[failedTask.id]).toBeUndefined()

    const round = state.agentConversations[0].rounds[0]
    expect(round).toMatchObject({
      status: 'error',
      error: 'image_generation failed',
      outputTaskIds: [failedTask.id],
    })
  })

  it('marks a failed built-in image task as error while the Agent stream continues', async () => {
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-fail' })
      await opts.onImagePartialImage?.({
        toolCallId: 'ig-fail',
        image: 'data:image/png;base64,cGFydGlhbA==',
        partialImageIndex: 0,
      })
      await opts.onImageToolFailed?.({ toolCallId: 'ig-fail', error: 'safety rejected' })
      opts.onTextDelta?.('图片失败，但回复继续。')
      return {
        text: '图片失败，但回复继续。',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '图片失败，但回复继续。' }] }],
        responseId: 'response-continued',
      }
    })

    await submitAgentMessage()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[0]?.status).toBe('done'))

    const state = useStore.getState()
    const failedTask = state.tasks[0]
    expect(failedTask).toMatchObject({
      status: 'error',
      error: 'safety rejected',
      agentToolCallId: 'ig-fail',
      sourceMode: 'agent',
    })
    expect(state.streamPreviews[failedTask.id]).toBeUndefined()
    expect(state.streamPreviewSlots[failedTask.id]).toBeUndefined()

    const round = state.agentConversations[0].rounds[0]
    expect(round).toMatchObject({
      status: 'done',
      error: null,
      outputTaskIds: [failedTask.id],
    })
    expect(state.agentConversations[0].messages.find((message) => message.role === 'assistant')).toMatchObject({
      content: '图片失败，但回复继续。',
      outputTaskIds: [failedTask.id],
    })
  })

  it.each([false, true])('does not restore a deleted Agent task when its final response arrives late (already generated %s)', async (alreadyGenerated) => {
    let deletedTaskId = ''
    let liveTaskId = ''
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted' })
      await opts.onImageToolStarted?.({ toolCallId: 'ig-live' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted')
      const liveTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-live')
      if (!runningTask) throw new Error('Agent task was not created')
      if (!liveTask) throw new Error('Live Agent task was not created')
      deletedTaskId = runningTask.id
      liveTaskId = liveTask.id
      if (alreadyGenerated) {
        await opts.onImageToolCompleted?.({ toolCallId: 'ig-deleted', dataUrl: 'data:image/png;base64,generated' })
      }
      await removeTask(runningTask)
      await opts.onImageToolCompleted?.({
        toolCallId: 'ig-deleted',
        dataUrl: 'data:image/png;base64,late-agent-output',
      })
      const outputItems = [
        { type: 'image_generation_call' as const, id: 'ig-deleted', result: 'late-agent-base64' },
        { type: 'image_generation_call' as const, id: 'ig-live', result: 'live-agent-base64' },
      ]
      return {
        text: '',
        images: [],
        outputItems,
        rawResponsePayload: JSON.stringify({ output: outputItems }),
        responseId: 'response-late',
      }
    })

    await submitAgentMessage()
    await vi.waitFor(() => {
      const state = useStore.getState()
      expect(state.agentConversations[0].rounds[0]?.status).toBe('done')
      expect(state.tasks[0]?.rawResponsePayload).not.toContain('ig-deleted')
    })

    const state = useStore.getState()
    const round = state.agentConversations[0].rounds[0]
    const assistantMessage = state.agentConversations[0].messages.find((message) => message.role === 'assistant')
    expect(deletedTaskId).not.toBe('')
    expect(liveTaskId).not.toBe('')
    expect(state.tasks.map((item) => item.id)).toEqual([liveTaskId])
    expect((await getAllTasks()).map((item) => item.id)).toEqual([liveTaskId])
    expect(await getAllImageIds()).toEqual([])
    expect(round.outputTaskIds).toEqual(alreadyGenerated ? [deletedTaskId, liveTaskId] : [liveTaskId])
    expect(collectAgentRoundOutputImageSlots(round, state.tasks)).toEqual(alreadyGenerated ? [null] : [])
    expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted')
    expect(JSON.stringify(round.responseOutput)).not.toContain('late-agent-base64')
    expect(JSON.stringify(round.responseOutput)).toContain('ig-live')
    expect(state.tasks[0].rawResponsePayload).not.toContain('ig-deleted')
    expect(state.tasks[0].rawResponsePayload).toContain('ig-live')
    expect(assistantMessage?.outputTaskIds).toEqual([liveTaskId])
  })

  it('cleans late response output after an Agent failure', async () => {
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted-failure' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted-failure')
      if (!runningTask) throw new Error('Agent task was not created')
      await removeTask(runningTask)
      opts.onOutputItems?.([{ type: 'image_generation_call', id: 'ig-deleted-failure', result: 'late-failure-base64' }])
      throw new Error('stream failed')
    })

    await submitAgentMessage()
    await vi.waitFor(() => {
      const round = useStore.getState().agentConversations[0].rounds[0]
      expect(round).toMatchObject({ status: 'error', error: 'stream failed' })
      expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-failure')
    })

    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'error', error: 'stream failed' })
    expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-failure')
    expect(JSON.stringify(round.responseOutput)).not.toContain('late-failure-base64')
  })

  it('cleans late response output after an Agent abort', async () => {
    let ready: () => void = () => {}
    const outputWritten = new Promise<void>((resolve) => { ready = resolve })
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted-abort' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted-abort')
      if (!runningTask) throw new Error('Agent task was not created')
      await removeTask(runningTask)
      opts.onOutputItems?.([{ type: 'image_generation_call', id: 'ig-deleted-abort', result: 'late-abort-base64' }])
      ready()
      const signal = opts.signal
      if (!signal) throw new Error('Abort signal was not provided')
      return new Promise((_, reject) => {
        const abort = () => reject(new DOMException('Agent 请求已停止', 'AbortError'))
        if (signal.aborted) abort()
        else signal.addEventListener('abort', abort, { once: true })
      })
    })

    await submitAgentMessage()
    await outputWritten
    stopAgentResponse('conversation-a')
    await vi.waitFor(() => {
      const round = useStore.getState().agentConversations[0].rounds[0]
      expect(round).toMatchObject({ status: 'error', error: '已停止生成。' })
      expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-abort')
    })

    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'error', error: '已停止生成。' })
    expect(JSON.stringify(round.responseOutput)).not.toContain('ig-deleted-abort')
    expect(JSON.stringify(round.responseOutput)).not.toContain('late-abort-base64')
  })

  it('deletes a stopped round while its aborted controller is still awaiting cleanup', async () => {
    const response = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => response.promise)
    vi.mocked(commitTaskDeletion).mockImplementation(dbDefaults.commitTaskDeletion)

    await submitAgentMessage()
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))
    const roundId = useStore.getState().agentConversations[0].rounds[0].id
    stopAgentResponse('conversation-a')
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
    })

    const result = await deleteAgentRound('conversation-a', roundId)

    expect(result).toBe('deleted')
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])
    expect(useStore.getState().tasks).toEqual([])

    response.resolve({
      text: '不应复活',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '不应复活' }] }],
      responseId: 'late-response',
    })
    await response.promise
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])
    expect(useStore.getState().tasks).toEqual([])
  })

  it('cleans late response output when Agent execution pauses for recovery', async () => {
    const { callImageApi } = await import('../providers/registry')
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile, falProfile],
        activeProfileId: responsesProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id,
        agentImageProfileId: falProfile.id,
      }),
    })
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: 'ig-deleted-recovery' })
      const runningTask = useStore.getState().tasks.find((item) => item.agentToolCallId === 'ig-deleted-recovery')
      if (!runningTask) throw new Error('Agent task was not created')
      await removeTask(runningTask)
      const outputItems = [
        { type: 'image_generation_call' as const, id: 'ig-deleted-recovery', result: 'late-recovery-base64' },
        { type: 'function_call' as const, name: 'generate_image', call_id: 'recovery-call', arguments: JSON.stringify({ id: 'image', prompt: '画一张图' }) },
      ]
      opts.onOutputItems?.(outputItems)
      return { text: '', images: [], outputItems, responseId: 'response-recovery' }
    })
    vi.mocked(callImageApi).mockImplementationOnce(async (opts) => {
      opts.onFalRequestEnqueued?.({ requestId: 'fal-request', endpoint: 'fal-endpoint' })
      throw new Error('Failed to fetch')
    })

    await submitAgentMessage()
    await vi.waitFor(() => {
      const state = useStore.getState()
      const recoveryTask = state.tasks.find((item) => item.agentToolCallId === 'recovery-call')
      const responseOutput = JSON.stringify(state.agentConversations[0].rounds[0]?.responseOutput)
      expect(recoveryTask?.asyncJob?.recoverable).toBe(true)
      expect(responseOutput).not.toContain('ig-deleted-recovery')
    })

    const state = useStore.getState()
    const recoveryTask = state.tasks.find((item) => item.agentToolCallId === 'recovery-call')
    expect(recoveryTask).toMatchObject({ status: 'error', asyncJob: { kind: 'fal', recoverable: true } })
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    expect(state.agentConversations[0].rounds[0].status).toBe('running')
    expect(JSON.stringify(state.agentConversations[0].rounds[0].responseOutput)).not.toContain('ig-deleted-recovery')
    expect(JSON.stringify(state.agentConversations[0].rounds[0].responseOutput)).not.toContain('late-recovery-base64')
    await removeTask(recoveryTask!)
  })
})

describe('agent batch reference resolution', () => {
  const responsesProfile = createDefaultOpenAIProfile({
    id: 'responses-profile',
    apiKey: 'test-key',
    apiMode: 'responses',
    model: DEFAULT_RESPONSES_MODEL,
  })

  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        apiMode: 'responses',
        model: DEFAULT_RESPONSES_MODEL,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
      }),
      prompt: '继续生成',
      appMode: 'agent',
      tasks: [
        task({ id: 'task-branch-a', outputImages: [imageA.id], sourceMode: 'agent', agentRoundId: 'round-2-a' }),
        task({ id: 'task-branch-b', outputImages: [imageB.id], sourceMode: 'agent', agentRoundId: 'round-2-b' }),
      ],
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: 'round-2-b',
        rounds: [
          {
            id: 'round-1',
            index: 1,
            parentRoundId: null,
            userMessageId: 'user-1',
            assistantMessageId: 'assistant-1',
            prompt: '画基础图',
            inputImageIds: [],
            outputTaskIds: [],
            status: 'done',
            error: null,
            createdAt: 1,
            finishedAt: 2,
          },
          {
            id: 'round-2-a',
            index: 2,
            parentRoundId: 'round-1',
            userMessageId: 'user-2-a',
            assistantMessageId: 'assistant-2-a',
            prompt: '分支 A',
            inputImageIds: [],
            outputTaskIds: ['task-branch-a'],
            status: 'done',
            error: null,
            createdAt: 3,
            finishedAt: 4,
          },
          {
            id: 'round-2-b',
            index: 2,
            parentRoundId: 'round-1',
            userMessageId: 'user-2-b',
            assistantMessageId: 'assistant-2-b',
            prompt: '分支 B',
            inputImageIds: [],
            outputTaskIds: ['task-branch-b'],
            status: 'done',
            error: null,
            createdAt: 5,
            finishedAt: 6,
          },
        ],
        messages: [
          { id: 'user-1', role: 'user', content: '画基础图', roundId: 'round-1', createdAt: 1 },
          { id: 'assistant-1', role: 'assistant', content: '完成', roundId: 'round-1', createdAt: 2 },
          { id: 'user-2-a', role: 'user', content: '分支 A', roundId: 'round-2-a', createdAt: 3 },
          { id: 'assistant-2-a', role: 'assistant', content: '完成', roundId: 'round-2-a', outputTaskIds: ['task-branch-a'], createdAt: 4 },
          { id: 'user-2-b', role: 'user', content: '分支 B', roundId: 'round-2-b', createdAt: 5 },
          { id: 'assistant-2-b', role: 'assistant', content: '完成', roundId: 'round-2-b', outputTaskIds: ['task-branch-b'], createdAt: 6 },
        ],
      })],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    await putImage(imageA)
    await putImage(imageB)
  })

  it.each(['native-single', 'native-batch', 'hybrid-single', 'hybrid-batch'])('keeps the mask and its target together on %s retry', async (mode) => {
    const state = useStore.getState()
    const mask = { id: 'edit-mask', dataUrl: 'data:image/png;base64,bWFzaw==' }
    await putImage(mask)
    const imageProfile = createDefaultOpenAIProfile({ id: 'mask-images', apiKey: 'test', apiMode: 'images' })
    if (mode.startsWith('hybrid')) {
      state.setSettings(normalizeSettings({ ...state.settings, profiles: [responsesProfile, imageProfile], agentApiConfigMode: 'hybrid',
        agentTextProfileId: responsesProfile.id, agentImageProfileId: imageProfile.id }))
    }
    const conversation = state.agentConversations[0]
    useStore.setState({ agentConversations: [{ ...conversation, rounds: conversation.rounds.map((round) =>
      round.id === 'round-2-b' ? { ...round, inputImageIds: [imageA.id], maskImageId: mask.id, maskTargetImageId: imageA.id }
      : round.id === 'round-1' ? { ...round, inputImageIds: [imageB.id] } : round) }] })
    const pending = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => pending.promise)
      .mockResolvedValue({ text: '完成', outputItems: [], images: [], responseId: 'done' })
    vi.mocked(callImageApi).mockResolvedValue({ images: [imageB.dataUrl] })
    vi.mocked(callBatchImageSingle).mockResolvedValue({ batchItemId: 'item', image: { dataUrl: imageB.dataUrl }, error: null })

    await retryAgentMessage(conversation.id, 'round-2-b', 'assistant')
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalled())
    const firstCall = vi.mocked(callAgentResponsesApi).mock.calls[0][0]
    expect(firstCall.maskDataUrl).toBe(mask.dataUrl)
    if (mode.startsWith('native')) {
      const messages = firstCall.input as { content: { type: string; image_url?: string }[] }[]
      expect(messages.flatMap((message) => message.content).filter((part) => part.type === 'input_image').map((part) => part.image_url))
        .toEqual([imageA.dataUrl, imageB.dataUrl])
    }
    expect(await deleteAgentRound(conversation.id, 'round-1')).toBe('running')
    expect(await deleteAgentAssistantMessage(conversation.id, 'assistant-1')).toBe('running')

    const item = { id: 'item', prompt: '配合 <ref id="round-1-reference-1" /> 编辑底图' }
    const single = mode.endsWith('single')
    pending.resolve({ text: '', responseId: 'tool',
      images: mode === 'native-single' ? [{ dataUrl: imageB.dataUrl, toolCallId: 'builtin' }] : [],
      outputItems: mode === 'native-single' ? [] : [{ type: 'function_call', call_id: 'fn',
        name: single ? 'generate_image' : 'generate_image_batch', arguments: JSON.stringify(single ? item : { images: [item] }) }] })
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds.find((round) => round.id === useStore.getState().agentConversations[0].activeRoundId)?.status).toBe('done'))
    if (mode.startsWith('hybrid')) {
      expect(vi.mocked(callImageApi).mock.lastCall?.[0]).toMatchObject({
        maskDataUrl: mask.dataUrl, inputImageDataUrls: [imageA.dataUrl, imageB.dataUrl],
      })
    } else if (!single) {
      expect(vi.mocked(callBatchImageSingle).mock.lastCall?.[0]).toMatchObject({
        maskDataUrl: mask.dataUrl, referenceImageDataUrls: [imageA.dataUrl, imageB.dataUrl],
        referenceIds: ['round-2-reference-1', 'round-1-reference-1'],
      })
    }
    const activeRoundId = useStore.getState().agentConversations[0].activeRoundId
    expect(useStore.getState().tasks.find((task) => task.agentRoundId === activeRoundId)).toMatchObject({
      maskTargetImageId: imageA.id, maskImageId: mask.id, inputImageIds: mode === 'native-single' ? [imageA.id] : [imageA.id, imageB.id],
    })
  })

  it('keeps ancestor references stable while preparing a new round', async () => {
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({ text: '完成', images: [], outputItems: [] })
    const submission = submitAgentMessage()
    const state = useStore.getState()
    expect(state.agentConversations[0].rounds.some((round) => round.status === 'running')).toBe(false)
    expect(await deleteAgentRound('conversation-a', 'round-1')).toBe('running')
    await submission
  })

  it('does not submit a partially resolved batch item when a referenced slot is missing', async () => {
    vi.mocked(callAgentResponsesApi).mockResolvedValueOnce({
      text: '', images: [], responseId: 'missing-ref',
      outputItems: [{ type: 'function_call', name: 'generate_image_batch', call_id: 'missing',
        arguments: JSON.stringify({ images: [{ id: 'item', prompt: '<ref id="round-2-image-1" /> <ref id="round-2-image-2" />' }] }) }],
    })
    await submitAgentMessage()
    await vi.waitFor(() => {
      const conversation = useStore.getState().agentConversations[0]
      expect(conversation.rounds.find((round) => round.id === conversation.activeRoundId)).toMatchObject({
        status: 'error', error: '参考图片 round-2-image-2 已不存在',
      })
    })
    expect(callBatchImageSingle).not.toHaveBeenCalled()
  })

  it('resolves batch references from the active branch path only', async () => {
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'batch-call',
          arguments: JSON.stringify({
            images: [{
              id: 'next-image',
              prompt: '参考 <ref id="round-2-image-1" /> 生成',
            }],
          }),
        }],
        responseId: 'response-1',
      })
      .mockResolvedValueOnce({
        text: '完成',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }],
        responseId: 'response-2',
      })

    await submitAgentMessage()

    await vi.waitFor(() => expect(callBatchImageSingle).toHaveBeenCalled())
    expect(callBatchImageSingle).toHaveBeenCalled()
    const batchArgs = vi.mocked(callBatchImageSingle).mock.calls[0][0]
    expect(batchArgs.referenceImageDataUrls).toEqual([imageB.dataUrl])
    expect(batchArgs.referenceImageDataUrls).not.toContain(imageA.dataUrl)
    expect(batchArgs.referenceIds).toEqual(['round-2-image-1'])
  })

  it('resolves batch references to current round input images', async () => {
    useStore.setState({ inputImages: [imageA] })
    vi.mocked(callAgentResponsesApi)
      .mockResolvedValueOnce({
        text: '',
        images: [],
        outputItems: [{
          type: 'function_call',
          name: 'generate_image_batch',
          call_id: 'batch-call',
          arguments: JSON.stringify({
            images: [{
              id: 'variant-image',
              prompt: '参考 <ref id="round-3-reference-1" /> 生成变体',
            }],
          }),
        }],
        responseId: 'response-1',
      })
      .mockResolvedValueOnce({
        text: '完成',
        images: [],
        outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '完成' }] }],
        responseId: 'response-2',
      })

    await submitAgentMessage()

    await vi.waitFor(() => expect(callBatchImageSingle).toHaveBeenCalled())
    expect(callBatchImageSingle).toHaveBeenCalled()
    const batchArgs = vi.mocked(callBatchImageSingle).mock.calls[0][0]
    expect(batchArgs.referenceImageDataUrls).toEqual([imageA.dataUrl])
    expect(batchArgs.referenceIds).toEqual(['round-3-reference-1'])
  })

  afterEach(async () => {
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })
})

describe('agent assistant regeneration', () => {
  const responsesProfile = createDefaultOpenAIProfile({ id: 'openai-responses', apiKey: 'openai-key', apiMode: 'responses' })
  let response: ReturnType<typeof deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>>

  beforeEach(async () => {
    response = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [responsesProfile],
        activeProfileId: responsesProfile.id,
        alwaysShowRetryButton: false,
      }),
      appMode: 'agent',
      activeAgentConversationId: 'conversation-a',
      params: { ...DEFAULT_PARAMS, n: 4 },
      agentEditingRoundId: 'round-a',
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [{
            id: 'round-a',
            index: 1,
            parentRoundId: null,
            userMessageId: 'user-a',
            assistantMessageId: 'assistant-a',
            prompt: '画一只猫',
            inputImageIds: [imageA.id],
            outputTaskIds: [],
            status: 'done',
            error: null,
            createdAt: 1,
            finishedAt: 2,
          }],
          messages: [
            { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', inputImageIds: [imageA.id], createdAt: 1 },
            { id: 'assistant-a', role: 'assistant', content: '已完成。', roundId: 'round-a', createdAt: 2 },
          ],
        }),
      ],
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
    await putImage(imageA)
    vi.mocked(callAgentResponsesApi).mockImplementation(() => response.promise)
  })

  afterEach(async () => {
    response.resolve({
      text: '已完成。',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '已完成。' }] }],
      responseId: 'response-regenerated',
    })
    await response.promise
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })

  it.each([
    { streamImages: false, scope: 'reply' }, { streamImages: true, scope: 'reply' },
    { streamImages: true, scope: 'conversation' }, { streamImages: true, scope: 'conversation-and-tasks' },
  ])('discards late image writes after deleting $scope (streaming $streamImages)', async ({ streamImages, scope }) => {
    const profile = { ...responsesProfile, streamImages }
    useStore.setState({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }) })
    await putImage({ ...imageA, source: 'upload', createdAt: 1 })
    const originalWrite = vi.mocked(storeImageWithSize).getMockImplementation()!
    const release = deferred<void>()
    const entered = deferred<void>()
    vi.mocked(storeImageWithSize).mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      return originalWrite(...args)
    })
    const image = { dataUrl: 'data:image/png;base64,late-branch-result', toolCallId: 'late-branch-image' }
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(async (opts) => {
      await opts.onImageToolStarted?.({ toolCallId: image.toolCallId })
      await opts.onImageToolCompleted?.(image)
      return { images: [image], text: '迟到回复', outputItems: [], responseId: 'late-response' }
    })
    const keep = task({ id: 'previous-output', sourceMode: 'agent', agentConversationId: 'conversation-a', outputImages: [imageB.id] })
    useStore.setState({ tasks: [keep] })
    await putDbTask(keep)
    await putImage({ ...imageB, source: 'generated', createdAt: 1 })
    await retryAgentMessage('conversation-a', 'round-a', 'assistant')
    await entered.promise
    const [conversation] = useStore.getState().agentConversations
    const id = conversation.activeRoundId!
    if (scope === 'reply') {
      stopAgentResponse(conversation.id)
      const stopped = useStore.getState().agentConversations[0].messages.find((message) => message.roundId === id && message.role === 'assistant')!
      expect(await deleteAgentAssistantMessage(conversation.id, stopped.id)).toBe('deleted')
    } else {
      await deleteAgentConversation(conversation.id, scope === 'conversation-and-tasks')
    }
    const deletes = vi.mocked(deleteDbImage).mock.calls.length
    release.resolve()
    await vi.waitFor(() => expect(vi.mocked(deleteDbImage).mock.calls.length).toBeGreaterThan(deletes))
    const state = useStore.getState()
    if (scope === 'reply') {
      expect(state.tasks.some((task) => task.agentRoundId === id)).toBe(false)
      expect(state.agentConversations[0].messages.some((message) => message.roundId === id)).toBe(false)
      expect(state.agentConversations[0].rounds.map((round) => round.id)).toEqual(['round-a'])
    } else {
      expect(state.agentConversations).toHaveLength(0)
      expect(state.tasks.some((task) => task.status === 'running')).toBe(false)
      if (scope === 'conversation-and-tasks') {
        expect(state.tasks).toEqual([])
        expect(await getAllImageIds()).not.toContain(imageB.id)
      } else {
        expect(state.tasks.find((item) => item.id === keep.id)).toEqual(keep)
        expect(await getAllImageIds()).toContain(imageB.id)
      }
    }
  })

  it('gives repeated image tool IDs independent tasks in each reply', async () => {
    const profile = { ...responsesProfile, streamImages: true }
    useStore.setState({ settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [profile], activeProfileId: profile.id }), tasks: [] })
    await putImage({ ...imageA, source: 'upload', createdAt: 1 })
    vi.mocked(callAgentResponsesApi).mockImplementation(async (opts) => {
      const image = { toolCallId: 'same-call', dataUrl: `data:image/png;base64,${useStore.getState().tasks.length}` }
      await opts.onImageToolStarted?.({ toolCallId: image.toolCallId })
      await opts.onImageToolCompleted?.(image)
      return { images: [image], text: '完成', outputItems: [], responseId: 'response' }
    })
    for (let i = 0; i < 2; i++) {
      await retryAgentMessage('conversation-a', 'round-a', 'assistant')
      await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds.every((round) => round.status !== 'running')).toBe(true))
    }
    const [first, second] = useStore.getState().agentConversations[0].rounds.slice(1)
    expect(first.outputTaskIds).toHaveLength(1)
    expect(second.outputTaskIds).toHaveLength(1)
    expect(first.outputTaskIds[0]).not.toBe(second.outputTaskIds[0])
    expect(useStore.getState().tasks.filter((task) => task.agentToolCallId === 'same-call').map((task) => task.agentRoundId).sort()).toEqual([first.id, second.id].sort())
  })

  it('keeps the edited message and its attachments when reselecting Agent mode', () => {
    const state = useStore.getState()
    state.setPrompt('编辑中的消息')
    state.setInputImages([imageA])
    state.setAppMode('agent')
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: 'round-a', prompt: '编辑中的消息', inputImages: [imageA] })
  })

  it('shows a submitted followup while keeping the newly opened ancestor edit', async () => {
    const state = useStore.getState()
    useStore.setState({ agentEditingRoundId: null, prompt: '带图追问', inputImages: [imageA], maskDraft: null })
    const pending = submitAgentMessage()
    state.setAgentEditingRoundId('round-a')
    state.setPrompt('正在修改原消息')
    await pending
    const latest = useStore.getState()
    const [conversation] = latest.agentConversations
    expect(getActiveAgentRounds(conversation).map((round) => round.prompt)).toEqual(['画一只猫', '带图追问'])
    expect(latest).toMatchObject({ agentEditingRoundId: 'round-a', prompt: '正在修改原消息' })
    state.setAgentEditingRoundId(null)
    expect(useStore.getState().agentConversations[0].activeRoundId).toBe(conversation.rounds[1].id)
  })

  it('continues the current conversation after leaving privacy mode while editing its first message', async () => {
    const state = useStore.getState()
    state.togglePrivacyMode()
    state.setAppMode('agent')
    const id = state.createAgentConversation()
    const conversation = () => useStore.getState().agentConversations.find((item) => item.id === id)!
    const api = vi.mocked(callAgentResponsesApi)
    api.mockResolvedValue({ text: '收到', images: [], outputItems: [], responseId: 'reply' })
    for (const prompt of ['第一轮', '第二轮']) {
      state.setPrompt(prompt)
      await submitAgentMessage()
      await vi.waitFor(() => expect(conversation().rounds.every((round) => round.status === 'done')).toBe(true))
    }
    const [first, second] = conversation().rounds
    await editAgentRoundMessage(id, first, first.prompt)
    expect(useStore.getState().agentEditingRoundId).toBe(first.id)
    state.togglePrivacyMode()
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: null, prompt: '' })

    state.setPrompt('继续追问')
    await submitAgentMessage()
    expect(conversation().rounds[2].parentRoundId).toBe(second.id)
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(3))
    expect(api.mock.calls[2][0].input).toMatchObject([
      { role: 'user', content: [{ text: '第一轮' }] },
      { role: 'assistant', content: [{ text: '收到' }] },
      { role: 'user', content: [{ text: '第二轮' }] },
      { role: 'assistant', content: [{ text: '收到' }] },
      { role: 'user', content: [{ text: '继续追问' }] },
    ])
  })

  it('ignores images loaded after switching to another edit', async () => {
    const [conversation] = useStore.getState().agentConversations
    const original = { ...conversation.rounds[0], id: 'edit-a', inputImageIds: ['slow-edit-image'] }
    const other = { ...original, id: 'edit-b', inputImageIds: [] }
    useStore.setState({ agentConversations: [{ ...conversation, rounds: [original, other] }] })
    const loading = deferred<Awaited<ReturnType<typeof getImage>>>()
    vi.mocked(getImage).mockImplementationOnce(() => loading.promise)
    const pending = editAgentRoundMessage(conversation.id, original, '编辑 A')
    await editAgentRoundMessage(conversation.id, other, '编辑 B')
    loading.resolve(undefined)
    await pending
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: other.id, prompt: '编辑 B', inputImages: [] })
  })

  it('keeps the visible draft when the historical mask is unavailable and blocks a submit while it loads', async () => {
    const state = useStore.getState()
    const conversation = state.agentConversations[0]
    const original = { ...conversation.rounds[0], inputImageIds: ['delayed-base'], maskTargetImageId: 'delayed-base', maskImageId: 'lost-edit-mask' }
    useStore.setState({
      agentConversations: [{ ...conversation, rounds: [original] }], agentEditingRoundId: null, agentInputDrafts: {},
      prompt: '尚未发出的追问', inputImages: [], maskDraft: null,
    })
    const loading = deferred<Awaited<ReturnType<typeof getImage>>>()
    vi.mocked(getImage).mockImplementationOnce(() => loading.promise)
    const pending = editAgentRoundMessage(conversation.id, original, original.prompt)
    await submitAgentMessage()
    expect(state.showToast).toHaveBeenCalledWith('正在读取待编辑消息的图片，请稍候', 'info')
    loading.resolve({ ...imageA, id: 'delayed-base' })
    await pending
    expect(state.showToast).toHaveBeenCalledWith('遮罩或底图已不存在，无法编辑此消息', 'error')
    expect(useStore.getState()).toMatchObject({ agentEditingRoundId: null, prompt: '尚未发出的追问' })
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
  })

  it.each([false, true])('consumes a pending public submission while preserving the private draft (first message %s)', async (first) => {
    const state = useStore.getState()
    if (first) useStore.setState({ agentConversations: [], activeAgentConversationId: null })
    useStore.setState({ agentEditingRoundId: null, maskDraft: null, agentInputDrafts: {} })
    state.setPrompt('公开会话的带图消息')
    state.setInputImages([imageA])
    const pending = submitAgentMessage()
    const id = useStore.getState().activeAgentConversationId!
    state.togglePrivacyMode()
    expect(useStore.getState().privacyMode?.hiddenConversationIds.has(id)).toBe(true)
    state.setAppMode('agent')
    const privateId = state.createAgentConversation()
    expect(privateId).not.toBe(id)
    state.setPrompt('隐私模式的草稿')
    await pending
    const current = useStore.getState()
    expect(current.prompt).toBe('隐私模式的草稿')
    expect(current.privacyMode?.inputSnapshot).toMatchObject({ prompt: '', inputImages: [] })
    expect(current.privacyMode?.inputSnapshot.agentInputDrafts[id]).toBeUndefined()
    const rounds = current.agentConversations.find((item) => item.id === id)!.rounds
    expect(rounds[rounds.length - 1].prompt).toBe('公开会话的带图消息')
    state.togglePrivacyMode()
    state.setActiveAgentConversationId(id)
    expect(useStore.getState()).toMatchObject({ prompt: '', inputImages: [] })
  })

  it('cancels a preparing submission when deleting a conversation and clears its privacy snapshot', async () => {
    const state = useStore.getState()
    state.setAgentEditingRoundId(null)
    state.setPrompt('删除前的追问')
    state.setInputImages([imageA])
    const pending = submitAgentMessage()
    state.togglePrivacyMode()
    expect(useStore.getState().privacyMode?.inputSnapshot.activeAgentConversationId).toBe('conversation-a')
    await deleteAgentConversation('conversation-a')
    await pending
    const snapshot = useStore.getState().privacyMode!.inputSnapshot
    expect(snapshot).toMatchObject({ activeAgentConversationId: null, prompt: '', inputImages: [] })
    expect(snapshot.agentInputDrafts).not.toHaveProperty('conversation-a')
    state.togglePrivacyMode()
    expect(useStore.getState().agentConversations).toEqual([])
    expect(useStore.getState().agentInputDrafts).not.toHaveProperty('conversation-a')
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
  })

  it('keeps a pending send on its captured branch and consumes the submitted draft only once', async () => {
    const state = useStore.getState()
    const original = state.agentConversations[0]
    const other = { ...original.rounds[0], id: 'round-b', userMessageId: 'user-b' }
    useStore.setState({
      appMode: 'agent', activeAgentConversationId: original.id, agentEditingRoundId: null,
      agentConversations: [{ ...original, rounds: [...original.rounds, other] }],
      prompt: '追问 A', inputImages: [imageA], maskDraft: null, agentInputDrafts: {},
    })
    const pending = submitAgentMessage()
    const duplicate = submitAgentMessage()
    state.setActiveAgentRoundId(original.id, other.id)
    state.setPrompt('追问 B')
    await Promise.all([pending, duplicate])
    const latest = useStore.getState()
    const [conversation] = latest.agentConversations
    expect(conversation.rounds).toHaveLength(3)
    expect(conversation.rounds[2]).toMatchObject({ parentRoundId: 'round-a', prompt: '追问 A' })
    expect(conversation.activeRoundId).toBe(other.id)
    expect(latest.prompt).toBe('追问 B')
    expect(Object.values(latest.agentInputDrafts).some((draft) => draft.prompt === '追问 A')).toBe(false)
  })

  it.each(['assistant', 'user'] as const)('blocks a %s retry while a gallery batch is active', async (role) => {
    useStore.getState().setBatchProgress({ started: 1, finished: 0, total: 2 })
    try {
      await retryAgentMessage('conversation-a', 'round-a', role)
      expect(useStore.getState().showToast).toHaveBeenCalledWith('画廊批量任务进行中，请等待完成或回到画廊停止后再提交', 'error')
      expect(useStore.getState().agentConversations[0].rounds).toHaveLength(1)
      expect(callAgentResponsesApi).not.toHaveBeenCalled()
    } finally {
      useStore.getState().setBatchProgress(null)
    }
  })

  it.each(['assistant', 'user'] as const)('fails a %s retry before sending when its stored attachment is missing', async (role) => {
    const original = useStore.getState().agentConversations[0]
    useStore.setState({ agentConversations: [{ ...original, rounds: [{ ...original.rounds[0], inputImageIds: ['missing-source'] }] }] })
    await retryAgentMessage(original.id, original.rounds[0].id, role)
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds[1]).toMatchObject({
      status: 'error', error: '第 1 张输入图片已不存在',
    }))
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('done')
  })

  it('creates a sibling round from the assistant message regardless of retry setting', async () => {
    await retryAgentMessage('conversation-a', 'round-a', 'assistant')

    const conversation = useStore.getState().agentConversations[0]
    const newRound = conversation.rounds.find((round) => round.id !== 'round-a')
    expect(newRound).toMatchObject({
      index: 1,
      parentRoundId: null,
      prompt: '画一只猫',
      inputImageIds: [imageA.id],
      status: 'running',
      outputTaskIds: [],
    })
    expect(conversation.activeRoundId).toBe(newRound?.id)
    expect(conversation.messages).toContainEqual(expect.objectContaining({
      role: 'user',
      content: '画一只猫',
      roundId: newRound?.id,
      inputImageIds: [imageA.id],
    }))
    expect(useStore.getState().agentEditingRoundId).toBeNull()
  })

  it.each(['user', 'assistant'] as const)('preserves the failed round when retrying the %s card', async (role) => {
    useStore.setState({
      agentConversations: [
        agentConversation({
          id: 'conversation-a',
          activeRoundId: 'round-a',
          rounds: [{
            id: 'round-a',
            index: 1,
            parentRoundId: null,
            userMessageId: 'user-a',
            assistantMessageId: 'assistant-a',
            prompt: '画一只猫',
            inputImageIds: [imageA.id],
            outputTaskIds: ['task-a'],
            status: 'error',
            error: '失败',
            createdAt: 1,
            finishedAt: 2,
          }],
          messages: [
            { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', inputImageIds: [imageA.id], createdAt: 1 },
            { id: 'assistant-a', role: 'assistant', content: '请求失败：失败', roundId: 'round-a', outputTaskIds: ['task-a'], createdAt: 2 },
          ],
        }),
      ],
    })

    await retryAgentMessage('conversation-a', 'round-a', role)

    const conversation = useStore.getState().agentConversations[0]
    expect(conversation.rounds).toHaveLength(2)
    const [original, retry] = conversation.rounds
    expect(original).toMatchObject({ status: 'error', error: '失败', outputTaskIds: ['task-a'] })
    expect(conversation.messages.find((message) => message.id === 'assistant-a')?.content).toBe('请求失败：失败')
    expect(conversation.activeRoundId).toBe(retry.id)
    expect(retry.userBranchId).toBe(role === 'assistant' ? original.userMessageId : retry.userMessageId)
    expect(retry.userMessageId).not.toBe(original.userMessageId)
    expect(retry.outputTaskIds).toEqual([])
  })
})

describe('Gemini hybrid Agent routing', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('routes Gemini text profile through callGeminiAgentApi, executes generate_image, and replays thoughtSignature on continuation', async () => {
    const geminiTextProfile = createDefaultOpenAIProfile({
      id: 'gemini-text-profile',
      provider: 'new-api',
      baseUrl: 'https://relay.example.com/v1',
      apiKey: 'gemini-test-key',
      apiMode: 'responses',
      model: 'gemini-3-pro-preview',
      streamImages: true,
      reasoningEffort: 'high',
    })
    const imageProfile = createDefaultOpenAIProfile({
      id: 'hybrid-image-profile',
      apiKey: 'image-key',
      apiMode: 'images',
    })

    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [geminiTextProfile, imageProfile],
        activeProfileId: geminiTextProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: geminiTextProfile.id,
        agentImageProfileId: imageProfile.id,
        agentWebSearch: true,
      }),
      prompt: '查一下然后画一只橘猫',
      appMode: 'agent',
      agentConversations: [agentConversation({
        id: 'conversation-gemini',
        activeRoundId: null,
        rounds: [],
        messages: [],
      })],
      activeAgentConversationId: 'conversation-gemini',
      showToast: vi.fn(),
    }, { agentPersistenceReady: true })

    const turnOneSse = [
      {
        responseId: 'gem_turn_1',
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { text: 'internal plan', thought: true },
              { toolCall: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['orange cat'] } }, thoughtSignature: 'sig-tc' },
              { toolResponse: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true } } },
              { text: '正在为你画一只橘猫。' },
              { functionCall: { id: 'fc_cat', name: 'generate_image', args: { id: 'cat', prompt: 'cute orange cat' } }, thoughtSignature: 'sig-fc-1' },
            ],
          },
        }],
      },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')

    const turnTwoSse = [
      {
        responseId: 'gem_turn_2',
        candidates: [{
          content: {
            role: 'model',
            parts: [{ text: '橘猫已经画好了！' }],
          },
        }],
      },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join('')

    const streamResponses = [
      new Response(turnOneSse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
      new Response(turnTwoSse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    ]
    const streamCalls: Array<[string, RequestInit | undefined]> = []
    const titleCalls: Array<[string, RequestInit | undefined]> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes(':generateContent')) {
        titleCalls.push([url, init])
        return Response.json({
          candidates: [{ content: { role: 'model', parts: [{ text: '<title>查询并画橘猫</title>' }] } }],
        })
      }
      streamCalls.push([url, init])
      return streamResponses.shift()!
    })

    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,b3JhbmdlLWNhdA=='],
      actualParams: {},
    })

    await submitAgentMessage()

    await vi.waitFor(() => {
      const conversation = useStore.getState().agentConversations[0]
      expect(conversation.rounds[0]?.status).toBe('done')
      expect(conversation.title).toBe('查询并画橘猫')
    })

    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    expect(callImageApi).toHaveBeenCalledTimes(1)
    expect(titleCalls).toHaveLength(1)
    expect(titleCalls[0][0]).toBe('https://relay.example.com/v1beta/models/gemini-3-pro-preview:generateContent')
    expect(streamCalls).toHaveLength(2)
    expect(streamCalls[0][0]).toBe('https://relay.example.com/v1beta/models/gemini-3-pro-preview:streamGenerateContent?alt=sse')

    const secondBody = JSON.parse(String(streamCalls[1][1]?.body))
    expect(secondBody.contents).toHaveLength(3)
    expect(secondBody.contents[1]).toEqual({
      role: 'model',
      parts: [
        { toolCall: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', args: { queries: ['orange cat'] } }, thoughtSignature: 'sig-tc' },
        { toolResponse: { id: 'tc_1', toolType: 'GOOGLE_SEARCH_WEB', response: { ok: true } } },
        { text: '正在为你画一只橘猫。' },
        { functionCall: { id: 'fc_cat', name: 'generate_image', args: { id: 'cat', prompt: 'cute orange cat' } }, thoughtSignature: 'sig-fc-1' },
      ],
    })
    expect(secondBody.contents[2].role).toBe('user')
    expect(secondBody.contents[2].parts[0]).toEqual({
      functionResponse: { id: 'fc_cat', name: 'generate_image', response: { id: 'cat', status: 'done' } },
    })
    expect(secondBody.contents[2].parts).toContainEqual({
      inlineData: { mimeType: 'image/png', data: 'b3JhbmdlLWNhdA==' },
    })

    const conversation = useStore.getState().agentConversations[0]
    const assistant = conversation.messages.find((msg) => msg.role === 'assistant')
    expect(assistant?.content).toBe('正在为你画一只橘猫。\n\n橘猫已经画好了！')
    expect(conversation.rounds[0].responseOutput).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'web_search_call', status: 'completed', action: { type: 'search' } }),
      expect.objectContaining({ type: 'gemini_tool_call', call_id: 'tc_1', thoughtSignature: 'sig-tc' }),
      expect.objectContaining({ type: 'function_call', call_id: 'fc_cat', thoughtSignature: 'sig-fc-1' }),
    ]))
  })

  it('fills error function_call_output for unknown tool calls alongside known hybrid tool calls', async () => {
    const geminiProfile = createDefaultOpenAIProfile({
      id: 'gemini-hybrid-unknown',
      provider: 'google',
      apiKey: 'AIza-key',
      model: 'gemini-3-pro-preview',
      streamImages: true,
    })
    const imageProfile = createDefaultOpenAIProfile({
      id: 'nb3-hybrid-unknown',
      provider: 'google',
      apiKey: 'AIza-key',
      model: 'gemini-nano-banana-3',
    })
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [geminiProfile, imageProfile],
        activeProfileId: imageProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: geminiProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      appMode: 'agent',
      prompt: '画一只小狗',
    })

    const sse = (chunks: unknown[]) => new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        for (const chunk of chunks) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`))
        }
        controller.close()
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })

    const streamResponses = [
      sse([{
        candidates: [{
          content: {
            role: 'model',
            parts: [
              { functionCall: { id: 'fc_dog', name: 'generate_image', args: { id: 'dog', prompt: 'cute dog' } }, thoughtSignature: 'sig-dog' },
              { functionCall: { id: 'fc_unknown', name: 'hallucinated_tool', args: {} } },
            ],
          },
        }],
      }]),
      sse([{
        candidates: [{
          content: { role: 'model', parts: [{ text: '小狗已生成。' }] },
          finishReason: 'STOP',
        }],
      }]),
    ]

    const streamCalls: Array<[string, RequestInit | undefined]> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes(':generateContent')) {
        return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: '<title>画小狗</title>' }] } }] })
      }
      streamCalls.push([url, init])
      return streamResponses.shift()!
    })
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,ZG9n'],
      actualParams: {},
    })

    await submitAgentMessage()

    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations[0]?.rounds[0]?.status).toBe('done')
    })

    const secondBody = JSON.parse(String(streamCalls[1][1]?.body))
    expect(secondBody.contents[2].parts).toEqual(expect.arrayContaining([
      { functionResponse: { id: 'fc_dog', name: 'generate_image', response: { id: 'dog', status: 'done' } } },
      { functionResponse: { id: 'fc_unknown', name: 'hallucinated_tool', response: { error: 'Unsupported tool: hallucinated_tool' } } },
    ]))
  })

  it('preserves function_call_output in final round.responseOutput when reaching maxToolCalls', async () => {
    const geminiProfile = createDefaultOpenAIProfile({
      id: 'gemini-max-tools',
      provider: 'google',
      apiKey: 'AIza-key',
      model: 'gemini-3-pro-preview',
      streamImages: true,
    })
    const imageProfile = createDefaultOpenAIProfile({
      id: 'nb3-max-tools',
      provider: 'google',
      apiKey: 'AIza-key',
      model: 'gemini-nano-banana-3',
    })
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        agentMaxToolRounds: 1,
        profiles: [geminiProfile, imageProfile],
        activeProfileId: imageProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: geminiProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      appMode: 'agent',
      prompt: '画一只小熊',
    })

    const sse = new Response(new ReadableStream({
      start(controller) {
        const encoder = new TextEncoder()
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({
          candidates: [{
            content: {
              role: 'model',
              parts: [{ functionCall: { id: 'fc_bear', name: 'generate_image', args: { id: 'bear', prompt: 'cute bear' } }, thoughtSignature: 'sig-bear' }],
            },
          }],
        })}\n\n`))
        controller.close()
      },
    }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      if (String(input).includes(':generateContent')) {
        return Response.json({ candidates: [{ content: { role: 'model', parts: [{ text: '<title>画小熊</title>' }] } }] })
      }
      return sse
    })
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,YmVhcg=='],
      actualParams: {},
    })

    await submitAgentMessage()

    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations[0]?.rounds[0]?.status).toBe('done')
    })

    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round.responseOutput).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'function_call', call_id: 'fc_bear' }),
      expect.objectContaining({ type: 'function_call_output', call_id: 'fc_bear' }),
    ]))
  })
})
