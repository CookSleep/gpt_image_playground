import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import { createDefaultFalProfile, createDefaultOpenAIProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'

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

import { deleteImage as deleteDbImage, getAllImageIds, getAllTasks, getImage, putAgentConversation, putTask as putDbTask, storeImageWithSize } from '../lib/db'
import { callAgentResponsesApi } from '../lib/agentApi'
import { getFalQueuedImageResult } from '../providers/fal'
import { removeKeyedBackgroundFromDataUrl } from '../lib/transparentImage'
import { deleteAgentConversation, deleteAgentRound, initStore, removeTask, retryAgentMessage, stopAgentResponse, useStore } from '../store'
import { agentConversation, deferred, imageA, resetStoreTestState, task } from '../test/storeTestHarness'

describe('fal task recovery', () => {
  beforeEach(async () => {
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    await resetStoreTestState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [falProfile],
        activeProfileId: falProfile.id,
      }),
      showToast: vi.fn(),
    })
    vi.mocked(callAgentResponsesApi).mockResolvedValue({ text: '', images: [], outputItems: [], responseId: 'response-default' })
  })

  it('persists interrupted fal submissions and polls only the complete receipt after restart', async () => {
    const base = task({ status: 'running', apiProvider: 'fal', apiProfileId: 'fal-profile', finishedAt: null, elapsed: null })
    await putDbTask({ ...base, id: 'example-no-receipt' })
    await putDbTask({ ...base, id: 'example-no-endpoint', falRequestId: 'example-request' })
    await putDbTask({ ...base, id: 'example-complete', falRequestId: 'example-request', falEndpoint: 'example/queue' })
    await initStore()
    await vi.waitFor(() => expect(useStore.getState().tasks.find((t) => t.id === 'example-complete')?.status).toBe('done'))
    expect(getFalQueuedImageResult).toHaveBeenCalledTimes(1)
    const saved = await getAllTasks()
    for (const id of ['example-no-receipt', 'example-no-endpoint']) {
      expect(saved.find((t) => t.id === id)).toMatchObject({ status: 'error', error: '请求中断', finishedAt: expect.any(Number) })
    }
  })

  it.each(['成功', '失败'])('旧回执迟到%s时保留同一任务的新回执', async (outcome) => {
    const pending = task({ id: 'example-pending', status: 'running', apiProvider: 'fal', apiProfileId: 'fal-profile', falRequestId: 'old', falEndpoint: 'example/queue' })
    const response = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => response.promise)
    await putDbTask(pending)
    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalledOnce())
    const replacement = { ...pending, falRequestId: 'new' }
    useStore.setState({ tasks: [replacement] })
    await putDbTask(replacement)
    if (outcome === '成功') response.resolve({ images: ['data:image/png;base64,example'] })
    else response.reject(new Error('旧请求失败'))
    await response.promise.catch(() => {})
    expect(useStore.getState().tasks).toEqual([replacement])
    expect(await getAllTasks()).toEqual([replacement])
    expect(await getAllImageIds()).toEqual([])
  })

  it('恢复期间删除任务后清理正在写入的结果图片', async () => {
    const pending = task({ id: 'example-pending', status: 'running', apiProvider: 'fal', apiProfileId: 'fal-profile', falRequestId: 'req', falEndpoint: 'example/queue' })
    const write = vi.mocked(storeImageWithSize).getMockImplementation()!
    const entered = deferred<void>()
    const release = deferred<void>()
    const stored = deferred<string>()
    vi.mocked(storeImageWithSize).mockImplementationOnce(async (...args) => {
      entered.resolve()
      await release.promise
      const result = await write(...args)
      stored.resolve(result.id)
      return result
    })
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({ images: ['data:image/png;base64,example'] })
    await putDbTask(pending)
    await initStore()
    await entered.promise
    try {
      await removeTask(pending)
    } finally {
      release.resolve()
    }
    const id = await stored.promise
    await vi.waitFor(() => expect(deleteDbImage).toHaveBeenCalledWith(id))
    expect(await getImage(id)).toBeUndefined()
    expect(await getAllTasks()).toEqual([])
    expect(useStore.getState().tasks).toEqual([])
  })

  it('applies transparent post-processing when a fal task recovers', async () => {
    const falTask = task({
      id: 'fal-transparent-task',
      apiProvider: 'fal',
      apiProfileId: 'fal-profile',
      apiProfileName: 'fal',
      apiModel: 'fal-model',
      params: {
        ...DEFAULT_PARAMS,
        output_format: 'png',
        background: 'transparent',
        transparent_output: true,
      },
      transparentOutput: true,
      transparentPrompt: 'transparent:prompt',
      status: 'error',
      error: '连接已断开，等待自动恢复',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      finishedAt: null,
      elapsed: null,
    })
    await putDbTask(falTask)
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({
      images: ['data:image/png;base64,fal-recovered'],
      searchGrounding: [{ sources: [{ uri: 'https://example.com/source', title: 'Source' }] }],
      actualParams: { output_format: 'png' },
      actualParamsList: [{ output_format: 'png' }],
      revisedPrompts: [],
    })

    await initStore()
    await vi.waitFor(() => {
      expect(useStore.getState().tasks.find((item) => item.id === falTask.id)).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false } })
    })

    expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledWith('data:image/png;base64,fal-recovered')
    const recovered = useStore.getState().tasks.find((item) => item.id === falTask.id)
    expect(recovered).toMatchObject({
      status: 'done',
      asyncJob: { kind: 'fal', recoverable: false },
      transparentOutput: true,
    })
    expect(recovered?.transparentOriginalImages).toHaveLength(1)
    expect(recovered?.searchGrounding).toEqual([{ sources: [{ uri: 'https://example.com/source', title: 'Source' }] }])
    const outputImage = await getImage(recovered!.outputImages[0])
    const originalImage = await getImage(recovered!.transparentOriginalImages![0])
    expect(outputImage?.dataUrl).toBe('transparent:data:image/png;base64,fal-recovered')
    expect(originalImage?.dataUrl).toBe('data:image/png;base64,fal-recovered')
  })

  it('deletes a normalized error round with an in-flight recoverable task without reviving it', async () => {
    const agentTask = task({
      id: 'agent-restart-task',
      apiProvider: 'fal',
      apiProfileId: 'fal-profile',
      apiProfileName: 'fal',
      apiModel: 'fal-model',
      status: 'error',
      error: '等待自动恢复',
      falRequestId: 'restart-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '重启恢复',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '重启恢复', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    const recovery = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => recovery.promise)
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalledTimes(1))
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({
      status: 'error',
      error: '上次请求已中断',
    })

    const result = await deleteAgentRound('conversation-a', 'round-a')

    expect(result).toBe('deleted')
    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])

    recovery.resolve({
      images: ['data:image/png;base64,late-recovery'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    await recovery.promise
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(useStore.getState().agentConversations[0].messages).toEqual([])
    expect(await getAllImageIds()).toEqual([])
  })

  it('continues an Agent round after all fal image tasks recover', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    const polling = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => polling.promise)
    const recoveredImages = {
      images: ['data:image/png;base64,agent-recovered', 'data:image/png;base64,extra'],
      remoteOutputs: [{ requestIndex: 2, url: 'https://example.com/extra.png' }],
      actualParamsList: [{ quality: 'high' as const }, {}],
      revisedPrompts: [],
    }
    const continuation = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => continuation.promise)
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: conversation.id,
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalled())
    await retryAgentMessage(conversation.id, 'round-a', 'assistant')
    expect(useStore.getState().agentConversations[0].rounds).toHaveLength(1)
    expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('running')
    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    polling.resolve(recoveredImages)
    await vi.waitFor(() => expect(callAgentResponsesApi).toHaveBeenCalledTimes(1))
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'running', error: null })
    expect(await deleteAgentRound(conversation.id, 'round-a')).toBe('running')
    continuation.resolve({
      text: '已完成。',
      images: [],
      outputItems: [{ type: 'message', content: [{ type: 'output_text', text: '已完成。' }] }],
      responseId: 'response-done',
    })
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0]?.rounds[0]?.status).toBe('done'))

    const recoveredTask = useStore.getState().tasks.find((item) => item.id === agentTask.id)
    expect(recoveredTask).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false }, actualParams: { n: 1, quality: 'high' } })
    expect(recoveredTask?.outputImages).toHaveLength(1)
    expect(recoveredTask?.remoteOutputs).toBeUndefined()
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    const agentInputJson = JSON.stringify(vi.mocked(callAgentResponsesApi).mock.calls[0][0].input)
    expect(agentInputJson).toContain('function_call_output')
    expect(agentInputJson).toContain('\\"status\\":\\"done\\"')
    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'done', error: null, responseId: 'response-done' })
    expect(round.responseOutput).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'function_call_output', call_id: 'tool-a' }),
    ]))
  })

  it('serializes restored reply branches and releases rounds with incomplete recovery data', async () => {
    const text = createDefaultOpenAIProfile({ apiKey: 'text-key', apiMode: 'responses' })
    const fal = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const ids = ['first', 'second', 'broken']
    const conversation = agentConversation({
      activeRoundId: 'first',
      rounds: ids.map((id) => ({
        id, index: 1, userBranchId: 'group', userMessageId: `user-${id}`, parentRoundId: null,
        prompt: '画图', inputImageIds: [], outputTaskIds: [`task-${id}`],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: id === 'broken' ? 'missing' : id, arguments: '{}' }],
        status: 'running', error: null, createdAt: 1, finishedAt: null,
      })),
      messages: ids.map((id) => ({ id: `user-${id}`, role: 'user', content: '画图', roundId: id, createdAt: 1 })),
    })
    useStore.setState({ settings: normalizeSettings({
      ...DEFAULT_SETTINGS, profiles: [text, fal], activeProfileId: text.id,
      agentApiConfigMode: 'hybrid', agentTextProfileId: text.id, agentImageProfileId: fal.id,
    }) })
    await putAgentConversation(conversation)
    for (const id of ids) {
      await putDbTask(task({ id: `task-${id}`, apiProvider: 'fal', apiProfileId: fal.id, status: 'error',
        falRequestId: id, falEndpoint: 'fal', falRecoverable: true, sourceMode: 'agent',
        agentConversationId: conversation.id, agentRoundId: id, agentToolCallId: id }))
    }
    vi.mocked(getFalQueuedImageResult).mockResolvedValue({ images: [imageA.dataUrl], actualParams: {}, actualParamsList: [{}], revisedPrompts: [] })
    const firstReply = deferred<Awaited<ReturnType<typeof callAgentResponsesApi>>>()
    vi.mocked(callAgentResponsesApi).mockImplementationOnce(() => firstReply.promise)
    await initStore()
    await vi.waitFor(() => expect(useStore.getState().tasks.every((task) => task.status === 'done')).toBe(true))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(1)
    firstReply.resolve({ text: '完成', images: [], outputItems: [], responseId: 'first' })
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds.map((round) => round.status)).toEqual(['done', 'done', 'error']))
    expect(callAgentResponsesApi).toHaveBeenCalledTimes(2)
  })

  it('records recovered Agent tool failures without continuing the Agent round', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    vi.mocked(getFalQueuedImageResult).mockRejectedValueOnce(new Error('quota exceeded'))
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations[0]?.rounds[0]).toMatchObject({ status: 'error', error: 'quota exceeded' })
    })

    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    const failedTask = useStore.getState().tasks.find((item) => item.id === agentTask.id)
    expect(failedTask).toMatchObject({ status: 'error', error: 'quota exceeded', asyncJob: { kind: 'fal', recoverable: false } })
    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'error', error: 'quota exceeded' })
    const toolOutput = round.responseOutput?.find((item) => item.type === 'function_call_output')
    expect(toolOutput).toMatchObject({ call_id: 'tool-a' })
    expect(toolOutput?.output).toContain('"status":"error"')
    expect(toolOutput?.output).toContain('quota exceeded')
  })

  it('does not call Agent again when recovered tasks already reached the tool limit', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'limit-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({
      images: ['data:image/png;base64,agent-recovered-limit'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
        agentMaxToolRounds: 1,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: conversation.id,
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0]?.rounds[0]?.status).toBe('done'))

    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    const round = useStore.getState().agentConversations[0].rounds[0]
    expect(round).toMatchObject({ status: 'done', error: null })
    expect(useStore.getState().agentConversations[0].messages.find((message) => message.id === 'assistant-a')?.content).toContain('已达到最大工具调用次数（1）')
  })

  it('does not continue a stopped Agent round when a recoverable fal task later completes', async () => {
    const textProfile = createDefaultOpenAIProfile({ id: 'agent-text-profile', apiKey: 'text-key', apiMode: 'responses' })
    const imageProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: imageProfile.id,
      apiProfileName: imageProfile.name,
      apiModel: imageProfile.model,
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: JSON.stringify({ id: 'cat', prompt: '画一只猫' }) }],
        status: 'error',
        error: '已停止生成。',
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '已停止生成。', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    vi.mocked(getFalQueuedImageResult).mockResolvedValueOnce({
      images: ['data:image/png;base64,agent-recovered-after-stop'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [textProfile, imageProfile],
        activeProfileId: textProfile.id,
        agentApiConfigMode: 'hybrid',
        agentTextProfileId: textProfile.id,
        agentImageProfileId: imageProfile.id,
      }),
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => {
      expect(useStore.getState().tasks.find((item) => item.id === agentTask.id)).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false } })
    })

    expect(callAgentResponsesApi).not.toHaveBeenCalled()
    expect(useStore.getState().tasks.find((item) => item.id === agentTask.id)).toMatchObject({ status: 'done', asyncJob: { kind: 'fal', recoverable: false } })
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({ status: 'error', error: '已停止生成。' })
  })

  it.each(['success', 'error', 'deleted'])('does not overwrite a stopped Agent task after a late fal %s', async (result) => {
    const agentTask = task({
      id: 'agent-fal-task',
      prompt: '画一只猫',
      apiProvider: 'fal',
      apiProfileId: 'fal-profile',
      apiProfileName: 'fal',
      apiModel: 'fal-model',
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
      finishedAt: Date.now(),
      elapsed: 10,
    })
    const recovery = deferred<Awaited<ReturnType<typeof getFalQueuedImageResult>>>()
    vi.mocked(getFalQueuedImageResult).mockImplementationOnce(() => recovery.promise)
    const conversation = agentConversation({
      id: 'conversation-a',
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '画一只猫',
        inputImageIds: [],
        outputTaskIds: [agentTask.id],
        responseOutput: [{ type: 'function_call', name: 'generate_image', call_id: 'tool-a', arguments: '{}' }],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [
        { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
        { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
      ],
    })
    useStore.setState({
      tasks: [],
      agentConversations: [],
      activeAgentConversationId: 'conversation-a',
      showToast: vi.fn(),
    })
    await putDbTask(agentTask)
    await putAgentConversation(conversation)

    await initStore()
    await vi.waitFor(() => expect(getFalQueuedImageResult).toHaveBeenCalledTimes(1))
    expect(useStore.getState().agentConversations[0].rounds[0].status).toBe('running')
    if (result === 'deleted') await deleteAgentConversation('conversation-a')
    else stopAgentResponse('conversation-a')
    if (result === 'error') recovery.reject(new Error('fal returned an error'))
    else recovery.resolve({
      images: ['data:image/png;base64,should-not-write'],
      actualParams: {},
      actualParamsList: [{}],
      revisedPrompts: [],
    })
    await recovery.promise.catch(() => {})
    await vi.waitFor(() => {
      expect(useStore.getState().tasks[0]).toMatchObject({ status: 'error', error: '已停止生成。', asyncJob: { kind: 'fal', recoverable: false } })
    })

    expect(useStore.getState().tasks[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
      asyncJob: { kind: 'fal', recoverable: false },
      outputImages: [],
    })
  })

  it('clears recoverable Agent image tasks when stopping the Agent round', () => {
    const agentTask = task({
      id: 'agent-fal-task',
      apiProvider: 'fal',
      status: 'error',
      error: '与 fal.ai 的连接已断开，之后会继续查询任务结果。',
      falRequestId: 'fal-request-id',
      falEndpoint: 'fal-endpoint',
      falRecoverable: true,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentMessageId: 'assistant-a',
      agentToolCallId: 'tool-a',
    })
    useStore.setState({
      tasks: [agentTask],
      activeAgentConversationId: 'conversation-a',
      agentConversations: [agentConversation({
        id: 'conversation-a',
        activeRoundId: 'round-a',
        rounds: [{
          id: 'round-a',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-a',
          assistantMessageId: 'assistant-a',
          prompt: '画一只猫',
          inputImageIds: [],
          outputTaskIds: [agentTask.id],
          status: 'running',
          error: null,
          createdAt: 1,
          finishedAt: null,
        }],
        messages: [
          { id: 'user-a', role: 'user', content: '画一只猫', roundId: 'round-a', createdAt: 1 },
          { id: 'assistant-a', role: 'assistant', content: '', roundId: 'round-a', outputTaskIds: [agentTask.id], createdAt: 2 },
        ],
      })],
      showToast: vi.fn(),
    })

    stopAgentResponse('conversation-a')

    expect(useStore.getState().tasks[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
      asyncJob: { kind: 'fal', recoverable: false },
    })
    expect(useStore.getState().agentConversations[0].rounds[0]).toMatchObject({
      status: 'error',
      error: '已停止生成。',
    })
  })
})
