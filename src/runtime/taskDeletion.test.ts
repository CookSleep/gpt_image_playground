import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PARAMS } from '../types'
import type { AgentConversation } from '../types'
import { createDefaultFalProfile, createDefaultOpenAIProfile } from '../providers/profileConfig'
import { DEFAULT_SETTINGS, normalizeSettings } from '../store/settingsSchema'
import { deleteAgentRoundFromConversation, getActiveAgentRounds, getAgentConversationTaskIds, getAgentRoundTaskIds, normalizeAgentConversations, remapAgentRoundMentionsForPathChange } from '../lib/agentConversationState'
import { buildAgentApiInput } from '../lib/agentInputBuilder'
import { collectAgentRoundOutputImageSlots } from '../lib/agentImageReferences'
import { agentDraftKey } from '../lib/inputDraftState'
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

import { clearAgentConversations, clearImages, clearTasks, commitTaskDeletion, deleteImage as deleteDbImage, deleteTask as deleteDbTask, getAllAgentConversations, getAllImageIds, getAllTasks, getImage, putAgentConversation, putImage, putTask as putDbTask } from '../lib/db'
import { callImageApi } from '../providers/registry'
import { removeKeyedBackgroundFromDataUrl } from '../lib/transparentImage'
import { clearData, clearFailedTasks, deleteAgentAssistantMessage, deleteAgentRound, importData, initStore, removeMultipleTasks, removeTask, removeTaskOutput, submitTask, useStore } from '../store'
import { agentConversation, dbDefaults, deferred, imageA, importFile, resetStoreTestState, task } from '../test/storeTestHarness'

describe('custom task deletion cancels polling', () => {
  const profile = createDefaultOpenAIProfile({
    id: 'cancel-profile', provider: 'custom-async', model: 'seedream-5.5',
    baseUrl: 'https://example.com/v1', apiKey: 'test-key',
  })
  beforeEach(async () => {
    await resetStoreTestState({
      settings: normalizeSettings({
        profiles: [profile], activeProfileId: profile.id,
        customProviders: [{
          id: 'custom-async', name: '测试',
          submit: { path: 'submit', taskIdPath: 'id' },
          poll: { path: 'jobs/{task_id}', intervalSeconds: 1, statusPath: 'status',
            successValues: ['done'], failureValues: ['failed'], result: { b64JsonPaths: ['data.*.b64_json'] } },
        }],
      }),
      prompt: 'test',
    })
  })

  it.each(['submitted', 'recovered', 'inflight', 'clear'])('stops %s polling and keeps deleted tasks absent', async (mode) => {
    vi.useFakeTimers()
    let pollingSignal: AbortSignal | undefined
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      if (init?.method === 'POST') return Response.json({ id: 'job-1' })
      pollingSignal = init?.signal ?? undefined
      if (mode === 'inflight') return new Promise<Response>((_, reject) => {
        pollingSignal?.addEventListener('abort', () => reject(pollingSignal?.reason), { once: true })
      })
      return Response.json({ status: 'pending' })
    })
    try {
      if (mode === 'submitted') {
        const api = await vi.importActual<typeof import('../providers/registry')>('../providers/registry')
        vi.mocked(callImageApi).mockImplementationOnce(api.callImageApi)
        await submitTask()
      } else {
        await putDbTask(task({
          id: 'cancel-task', apiProvider: profile.provider, apiProfileId: profile.id, apiModel: profile.model,
          status: 'running', customTaskId: 'job-1',
        }))
        await initStore()
      }
      await vi.advanceTimersByTimeAsync(1)
      expect(pollingSignal).toBeDefined()
      expect(pollingSignal?.aborted).toBe(false)
      const callsBeforeDeletion = fetchMock.mock.calls.length
      const removal = mode === 'clear'
        ? clearData({ clearConfig: false, clearTasks: true })
        : removeTask(useStore.getState().tasks[0])
      expect(useStore.getState().tasks).toEqual([])
      expect(pollingSignal?.aborted).toBe(true)
      await removal
      await vi.advanceTimersByTimeAsync(10000)
      expect(fetchMock).toHaveBeenCalledTimes(callsBeforeDeletion)
      expect(await getAllTasks()).toEqual([])
      expect(useStore.getState().tasks).toEqual([])
    } finally {
      fetchMock.mockRestore()
      vi.useRealTimers()
    }
  })
})

describe('agent round deletion', () => {
  function setupReplies() {
    const rounds: AgentConversation['rounds'] = ['first', 'variant', 'followup', 'other'].map((id) => ({
      id, index: id === 'followup' ? 2 : 1, parentRoundId: id === 'followup' ? 'first' : null,
      userMessageId: `user-${id}`, assistantMessageId: `reply-${id}`,
      ...(id === 'variant' ? { userBranchId: 'user-first' } : {}),
      prompt: id, inputImageIds: [], outputTaskIds: [`task-${id}`],
      responseId: `response-${id}`, responseOutput: [{ type: 'message', content: [{ type: 'output_text', text: id }] }],
      status: 'done', error: null, createdAt: 1, finishedAt: 2,
    }))
    const conversation = agentConversation({
      activeRoundId: 'variant',
      visitedRoundIds: ['followup', 'first', 'variant'],
      rounds,
      messages: rounds.flatMap((round) => [
        { id: round.userMessageId, roundId: round.id, role: 'user' as const, content: round.prompt, createdAt: 1 },
        { id: round.assistantMessageId!, roundId: round.id, role: 'assistant' as const, content: round.id, createdAt: 2 },
      ]),
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: rounds.map((round) => task({ id: round.outputTaskIds[0], agentRoundId: round.id })),
    })
    return conversation
  }

  it('deletes every reply to the selected input and preserves followups and other inputs', async () => {
    const conversation = setupReplies()
    expect(await deleteAgentRound(conversation.id, 'variant')).toBe('deleted')
    const updated = useStore.getState().agentConversations[0]
    expect(updated.rounds.map((round) => round.id)).toEqual(['followup', 'other'])
    expect(updated.rounds[0]).toMatchObject({ parentRoundId: null, index: 1 })
    expect(updated.messages.map((message) => message.roundId)).toEqual(['followup', 'followup', 'other', 'other'])
    expect(updated.visitedRoundIds).toEqual(['followup'])
    expect(useStore.getState().tasks.map((task) => task.id)).toEqual(['task-followup', 'task-other'])
  })

  it('removes only the selected reply leaf and switches to the surviving reply path', async () => {
    const conversation = setupReplies()
    useStore.setState({ appMode: 'agent', activeAgentConversationId: conversation.id, agentEditingRoundId: null, agentInputDrafts: {} })
    useStore.getState().setPrompt('只发给当前分支')
    useStore.getState().setInputImages([imageA])
    expect(await deleteAgentAssistantMessage(conversation.id, 'reply-variant')).toBe('deleted')
    const updated = useStore.getState().agentConversations[0]
    expect(updated.rounds.map((round) => round.id)).toEqual(['first', 'followup', 'other'])
    expect(useStore.getState()).toMatchObject({ prompt: '', inputImages: [] })
    expect(updated.activeRoundId).toBe('followup')
    expect(updated.visitedRoundIds).not.toContain('variant')
    expect(useStore.getState().tasks.map((task) => task.id)).toEqual(['task-first', 'task-followup', 'task-other'])
  })

  it.each(['user', 'assistant'] as const)('isolates %s deletion when imported conversations reuse round and message IDs', async (role) => {
    const a = setupReplies()
    const variant = a.rounds[1]
    variant.outputTaskIds.push('shared-legacy')
    const b = agentConversation({
      id: 'conversation-b', activeRoundId: variant.id,
      rounds: [{ ...variant, outputTaskIds: ['task-b', 'legacy-b', 'shared-legacy'] }],
      messages: a.messages.filter((message) => message.roundId === variant.id)
        .map((message) => ({ ...message, outputTaskIds: ['task-b', 'legacy-b', 'shared-legacy'] })),
    })
    const tasks = [
      ...useStore.getState().tasks,
      task({ id: 'task-b', agentConversationId: b.id, agentRoundId: variant.id, agentMessageId: variant.assistantMessageId }),
      task({ id: 'shared-legacy' }),
      task({ id: 'legacy-b', agentRoundId: variant.id, agentMessageId: variant.assistantMessageId }),
    ]
    await clearTasks()
    await clearAgentConversations()
    useStore.setState({ tasks: [], agentConversations: [], activeAgentConversationId: null })
    expect(await importData(importFile({
      version: 3, exportedAt: new Date(0).toISOString(), tasks, agentConversations: [a, b], imageFiles: {},
    }), { importConfig: false, importTasks: true })).toBe(true)
    const key = agentDraftKey(b.id, 'edit', variant.id)
    const draft = { prompt: 'B 编辑中的内容', inputImages: [], maskDraft: null, maskEditorImageId: null }
    useStore.setState({
      appMode: 'agent', activeAgentConversationId: b.id, agentEditingRoundId: variant.id,
      agentInputDrafts: { [key]: draft }, prompt: draft.prompt,
    })
    const savedB = useStore.getState().agentConversations.find((item) => item.id === b.id)!
    expect(getAgentConversationTaskIds(a, tasks)).not.toContain('task-b')
    expect(getAgentConversationTaskIds(a, tasks)).not.toContain('legacy-b')
    expect(getAgentConversationTaskIds(a, tasks, [a, b])).not.toContain('shared-legacy')
    const result = role === 'user'
      ? await deleteAgentRound(a.id, variant.id)
      : await deleteAgentAssistantMessage(a.id, variant.assistantMessageId!)
    expect(result).toBe('deleted')
    const remaining = (await getAllTasks()).map((item) => item.id)
    expect(remaining).toEqual(expect.arrayContaining(['task-b', 'legacy-b', 'shared-legacy']))
    expect(remaining).not.toContain('task-variant')
    expect((await getAllAgentConversations()).find((item) => item.id === b.id)).toEqual(savedB)
    expect(useStore.getState()).toMatchObject({
      agentEditingRoundId: variant.id, agentInputDrafts: { [key]: draft }, prompt: draft.prompt,
    })
  })

  it('keeps separate replay prompts for imported conversations that share a legacy task', async () => {
    const conversation = setupReplies()
    const other = agentConversation({ id: 'other', rounds: [conversation.rounds[0], conversation.rounds[2]], activeRoundId: 'followup' })
    const prompt = '参考 @第2轮图1'
    useStore.setState({
      agentConversations: [conversation, other],
      tasks: useStore.getState().tasks.map((item) => ({ ...item, prompt })),
    })
    const original = useStore.getState().tasks.find((item) => item.id === 'task-followup')!
    await putDbTask(original)
    expect(await deleteAgentRound(conversation.id, 'first')).toBe('deleted')
    const stored = await getAllAgentConversations()
    const affected = stored.find((item) => item.id === conversation.id)!.rounds.find((item) => item.id === 'followup')!
    expect(affected.outputTaskPrompts).toEqual({ 'task-followup': '参考 @第1轮图1' })
    expect((await getAllTasks()).find((item) => item.id === 'task-followup')?.prompt).toBe(prompt)
    expect(useStore.getState().agentConversations.find((item) => item.id === other.id)).toEqual(other)
  })

  it('persists renumbered descendant prompts with the conversation when deleting its parent', async () => {
    const conversation = setupReplies()
    const prompt = '参考 @第2轮图1'
    const tasks = useStore.getState().tasks.map((item) => ({ ...item, prompt }))
    await Promise.all(tasks.map((item) => putDbTask(item)))
    useStore.setState({ tasks })
    expect(await deleteAgentRound(conversation.id, 'first')).toBe('deleted')
    const stored = await getAllTasks()
    expect(stored.find((item) => item.id === 'task-followup')?.prompt).toBe('参考 @第1轮图1')
    expect(stored.find((item) => item.id === 'task-other')?.prompt).toBe(prompt)
    expect((await getAllAgentConversations()).find((item) => item.id === conversation.id)?.rounds[0].index).toBe(1)
  })

  it('keeps the original input and its followup when deleting their intermediate reply', async () => {
    const conversation = setupReplies()
    expect(await deleteAgentAssistantMessage(conversation.id, 'reply-first')).toBe('deleted')
    const updated = useStore.getState().agentConversations[0]
    expect(updated.rounds[0]).toMatchObject({ id: 'first', assistantMessageId: undefined, responseId: undefined, responseOutput: undefined, outputTaskIds: [] })
    expect(updated.rounds[1]).toEqual(conversation.rounds[1])
    expect(updated.rounds[2].parentRoundId).toBe('first')
    expect(updated.messages.map((message) => message.id)).toContain('user-first')
    expect(updated.messages.map((message) => message.id)).not.toContain('reply-first')
    expect(useStore.getState().tasks.map((task) => task.id)).toEqual(['task-variant', 'task-followup', 'task-other'])
  })

  it('renumbers later rounds and remaps image mentions after deleting a middle round', () => {
    const conversation = agentConversation({
      activeRoundId: 'round-3',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          assistantMessageId: 'assistant-1',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: ['task-1'],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          assistantMessageId: 'assistant-2',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-2'],
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
        {
          id: 'round-3',
          index: 3,
          parentRoundId: 'round-2',
          userMessageId: 'user-3',
          assistantMessageId: 'assistant-3',
          prompt: '第三轮',
          inputImageIds: [],
          outputTaskIds: ['task-3'],
          status: 'done',
          error: null,
          createdAt: 5,
          finishedAt: 6,
        },
      ],
      messages: [
        { id: 'user-1', role: 'user', content: '第一轮', roundId: 'round-1', createdAt: 1 },
        { id: 'assistant-1', role: 'assistant', content: '完成', roundId: 'round-1', createdAt: 2 },
        { id: 'user-2', role: 'user', content: '第二轮', roundId: 'round-2', createdAt: 3 },
        { id: 'assistant-2', role: 'assistant', content: '完成', roundId: 'round-2', createdAt: 4 },
        { id: 'user-3', role: 'user', content: '参考 @第1轮图1、@第2轮图1、@第3轮图1', roundId: 'round-3', createdAt: 5 },
        { id: 'assistant-3', role: 'assistant', content: '完成', roundId: 'round-3', createdAt: 6 },
      ],
    })

    const deleted = deleteAgentRoundFromConversation(conversation, 'round-2', 10)

    expect(deleted.rounds.map((round) => ({ id: round.id, index: round.index, parentRoundId: round.parentRoundId }))).toEqual([
      { id: 'round-1', index: 1, parentRoundId: null },
      { id: 'round-3', index: 2, parentRoundId: 'round-1' },
    ])
    expect(deleted.messages.map((message) => message.id)).toEqual(['user-1', 'assistant-1', 'user-3', 'assistant-3'])
    expect(deleted.messages.find((message) => message.id === 'user-3')?.content).toBe('参考 @第1轮图1、@已删除轮次图1、@第2轮图1')
    expect(deleted.activeRoundId).toBe('round-3')
    expect(deleted.updatedAt).toBe(10)
  })

  it('can remap draft mentions using the old and new active paths after deletion', () => {
    const conversation = agentConversation({
      activeRoundId: 'round-3',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: ['task-1'],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-2'],
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
        {
          id: 'round-3',
          index: 3,
          parentRoundId: 'round-2',
          userMessageId: 'user-3',
          prompt: '第三轮',
          inputImageIds: [],
          outputTaskIds: ['task-3'],
          status: 'done',
          error: null,
          createdAt: 5,
          finishedAt: 6,
        },
      ],
      messages: [],
    })
    const oldPath = getActiveAgentRounds(conversation)
    const deleted = deleteAgentRoundFromConversation(conversation, 'round-2', 10)
    const newPath = getActiveAgentRounds(deleted)

    expect(remapAgentRoundMentionsForPathChange('继续参考 @第1轮图1、@第2轮图1、@第3轮图1', oldPath, newPath))
      .toBe('继续参考 @第1轮图1、@已删除轮次图1、@第2轮图1')
  })

  it('deletes a round and tasks added after the confirmation snapshot from the latest state', async () => {
    const latestConversation = agentConversation({
      activeRoundId: 'round-3',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-before-confirm'],
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
        {
          id: 'round-3',
          index: 3,
          parentRoundId: 'round-2',
          userMessageId: 'user-3',
          prompt: '第三轮',
          inputImageIds: [],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 5,
          finishedAt: 6,
        },
      ],
      messages: [
        { id: 'user-1', role: 'user', content: '第一轮', roundId: 'round-1', createdAt: 1 },
        { id: 'user-2', role: 'user', content: '第二轮', roundId: 'round-2', createdAt: 3 },
        { id: 'user-3', role: 'user', content: '保留 @第3轮图1', roundId: 'round-3', createdAt: 5 },
      ],
    })
    const unrelatedConversation = agentConversation({ id: 'conversation-b', title: '并发新增对话' })
    useStore.setState({
      appMode: 'agent',
      agentConversations: [latestConversation, unrelatedConversation],
      activeAgentConversationId: latestConversation.id,
      prompt: '继续参考 @第1轮图1、@第2轮图1、@第3轮图1',
      agentInputDrafts: {
        [latestConversation.id]: {
          prompt: '草稿参考 @第2轮图1 和 @第3轮图1',
          inputImages: [imageA],
          maskDraft: null,
          maskEditorImageId: null,
          updatedAt: 99,
        },
      },
      agentEditingRoundId: 'round-2',
      tasks: [
        task({ id: 'task-before-confirm', sourceMode: 'agent', agentConversationId: latestConversation.id, agentRoundId: 'round-2' }),
        task({ id: 'task-unrelated' }),
      ],
    })
    useStore.setState((state) => ({
      tasks: [
        task({ id: 'task-after-confirm', sourceMode: 'agent', agentConversationId: latestConversation.id, agentRoundId: 'round-2' }),
        ...state.tasks,
      ],
    }))

    const result = await deleteAgentRound(latestConversation.id, 'round-2')

    const state = useStore.getState()
    const updated = state.agentConversations.find((item) => item.id === latestConversation.id)!
    expect(updated.rounds.map((round) => ({ id: round.id, index: round.index, parentRoundId: round.parentRoundId }))).toEqual([
      { id: 'round-1', index: 1, parentRoundId: null },
      { id: 'round-3', index: 2, parentRoundId: 'round-1' },
    ])
    expect(updated.activeRoundId).toBe('round-3')
    expect(updated.messages.map((message) => message.id)).toEqual(['user-1', 'user-3'])
    expect(updated.messages.find((message) => message.id === 'user-3')?.content).toBe('保留 @第2轮图1')
    expect(state.prompt).toBe('继续参考 @第1轮图1、@已删除轮次图1、@第2轮图1')
    expect(state.agentInputDrafts[latestConversation.id]).toMatchObject({
      prompt: '草稿参考 @已删除轮次图1 和 @第2轮图1',
      inputImages: [imageA],
      updatedAt: 99,
    })
    expect(state.agentConversations.find((item) => item.id === unrelatedConversation.id)).toBe(unrelatedConversation)
    expect(state.activeAgentConversationId).toBe(latestConversation.id)
    expect(state.agentEditingRoundId).toBeNull()
    expect(state.tasks.map((item) => item.id)).toEqual(['task-unrelated'])
    expect(result).toBe('deleted')
  })

  it('deletes an assistant message using latest associations and cleans mismatched references', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(20)
    const latestConversation = agentConversation({
      activeRoundId: 'round-2',
      rounds: [
        {
          id: 'round-1',
          index: 1,
          parentRoundId: null,
          userMessageId: 'user-1',
          assistantMessageId: 'assistant-a',
          prompt: '第一轮',
          inputImageIds: [],
          outputTaskIds: ['task-message', 'task-keep'],
          outputTaskPrompts: { 'task-message': '删除', 'task-keep': '保留' },
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        },
        {
          id: 'round-2',
          index: 2,
          parentRoundId: 'round-1',
          userMessageId: 'user-2',
          assistantMessageId: 'assistant-a',
          prompt: '第二轮',
          inputImageIds: [],
          outputTaskIds: ['task-round', 'task-missing'],
          outputTaskPrompts: { 'task-missing': '删除' },
          deletedOutputTaskWidths: { 'task-missing': 2 },
          status: 'done',
          error: null,
          createdAt: 3,
          finishedAt: 4,
        },
      ],
      messages: [
        { id: 'user-1', role: 'user', content: '第一轮', roundId: 'round-1', createdAt: 1 },
        { id: 'user-2', role: 'user', content: '第二轮', roundId: 'round-2', createdAt: 3 },
        { id: 'assistant-a', role: 'assistant', content: '待删除', roundId: 'round-2', outputTaskIds: ['task-message', 'task-missing'], createdAt: 4 },
        { id: 'assistant-keep', role: 'assistant', content: '保留', roundId: 'round-1', outputTaskIds: ['task-round', 'task-keep'], createdAt: 5 },
      ],
    })
    useStore.setState({
      agentConversations: [latestConversation],
      agentEditingRoundId: 'round-2',
      tasks: [
        task({ id: 'task-round', sourceMode: 'agent', agentConversationId: latestConversation.id, agentRoundId: 'round-2' }),
        task({ id: 'task-message', sourceMode: 'agent', agentConversationId: latestConversation.id, agentMessageId: 'assistant-a' }),
        task({ id: 'task-keep' }),
      ],
    })
    vi.mocked(commitTaskDeletion).mockClear()

    const result = await deleteAgentAssistantMessage(latestConversation.id, 'assistant-a')

    const state = useStore.getState()
    const updated = state.agentConversations[0]
    expect(updated.updatedAt).toBe(20)
    expect(updated.rounds.every((item) => item.assistantMessageId === undefined)).toBe(true)
    expect(updated.rounds[0].outputTaskIds).toEqual(['task-keep'])
    expect(updated.rounds[1].outputTaskIds).toEqual([])
    expect(updated.rounds[0].outputTaskPrompts).toEqual({ 'task-keep': '保留' })
    expect(updated.rounds[1].outputTaskPrompts).toBeUndefined()
    expect(updated.rounds[1].deletedOutputTaskWidths).toBeUndefined()
    expect(updated.messages.map((message) => message.id)).toEqual(['user-1', 'user-2', 'assistant-keep'])
    expect(updated.messages.find((message) => message.id === 'assistant-keep')?.outputTaskIds).toEqual(['task-keep'])
    expect(state.tasks.map((item) => item.id)).toEqual(['task-keep'])
    expect(state.agentEditingRoundId).toBe('round-2')
    expect(result).toBe('deleted')
    const commitCalls = vi.mocked(commitTaskDeletion).mock.calls
    const storedConversation = commitCalls[commitCalls.length - 1]?.[2][0]
    expect(storedConversation).toEqual(updated)
    now.mockRestore()
  })

  it('rejects deletion while the round is running without changing tasks or persistence', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-running',
      rounds: [{
        id: 'round-running',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-running',
        prompt: '生成中',
        inputImageIds: [],
        outputTaskIds: ['task-running'],
        status: 'running',
        error: null,
        createdAt: 1,
        finishedAt: null,
      }],
      messages: [{ id: 'user-running', role: 'user', content: '生成中', roundId: 'round-running', createdAt: 1 }],
    })
    const runningTask = task({
      id: 'task-running',
      sourceMode: 'agent',
      agentConversationId: conversation.id,
      agentRoundId: 'round-running',
      status: 'running',
      finishedAt: null,
    })
    useStore.setState({ agentConversations: [conversation], tasks: [runningTask] })
    vi.mocked(commitTaskDeletion).mockClear()

    const result = await deleteAgentRound(conversation.id, 'round-running')

    expect(result).toBe('running')
    expect(useStore.getState().agentConversations[0]).toBe(conversation)
    expect(useStore.getState().tasks).toEqual([runningTask])
    expect(commitTaskDeletion).not.toHaveBeenCalled()
  })

  it('does nothing when the assistant message disappeared after confirmation', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '保留',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '保留', roundId: 'round-a', createdAt: 1 }],
    })
    const remainingTask = task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })
    useStore.setState({ agentConversations: [conversation], tasks: [remainingTask] })
    vi.mocked(commitTaskDeletion).mockClear()

    const result = await deleteAgentAssistantMessage(conversation.id, 'assistant-gone')

    expect(result).toBe('not-found')
    expect(useStore.getState().tasks).toEqual([remainingTask])
    expect(commitTaskDeletion).not.toHaveBeenCalled()
  })

  it('does not overwrite state added while the deletion transaction is pending', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '删除',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })],
    })
    let releaseCommit: (() => void) | undefined
    vi.mocked(commitTaskDeletion).mockImplementationOnce((...args) => new Promise((resolve) => {
      releaseCommit = () => {
        void dbDefaults.commitTaskDeletion(...args).then(resolve)
      }
    }))

    const deletion = deleteAgentRound(conversation.id, 'round-a')
    useStore.setState((state) => ({
      agentConversations: state.agentConversations.map((item) => item.id === conversation.id
        ? {
            ...item,
            activeRoundId: 'round-concurrent',
            rounds: [...item.rounds, {
              id: 'round-concurrent',
              index: 1,
              parentRoundId: null,
              userMessageId: 'message-concurrent',
              prompt: '并发写入',
              inputImageIds: [],
              outputTaskIds: [],
              status: 'done' as const,
              error: null,
              createdAt: 10,
              finishedAt: 11,
            }],
            messages: [...item.messages, { id: 'message-concurrent', role: 'user' as const, content: '并发写入', roundId: 'round-concurrent', createdAt: 10 }],
          }
        : item),
      tasks: [task({ id: 'task-concurrent' }), ...state.tasks],
    }))
    releaseCommit?.()

    expect(await deletion).toBe('deleted')
    expect(useStore.getState().tasks.map((item) => item.id)).toEqual(['task-concurrent'])
    expect(useStore.getState().agentConversations[0].rounds.map((round) => round.id)).toEqual(['round-concurrent'])
    expect(useStore.getState().agentConversations[0].messages.map((message) => message.id)).toEqual(['message-concurrent'])
  })

  it.each(['updated', 'removed'])('uses current conversation state when deletion fallback runs after it was %s', async (change) => {
    await initStore()
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a', index: 1, parentRoundId: null, userMessageId: 'user-a',
        prompt: '删除', inputImageIds: [], outputTaskIds: ['task-a'],
        status: 'done', error: null, createdAt: 1, finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })],
    })
    const pending = deferred<undefined>()
    vi.mocked(commitTaskDeletion).mockImplementationOnce(() => pending.promise)
    const deletion = deleteAgentRound(conversation.id, 'round-a')
    await vi.waitFor(() => expect(useStore.getState().agentConversations[0].rounds).toEqual([]))
    const latest = { ...useStore.getState().agentConversations[0], title: '新回复后的会话' }
    useStore.setState({ agentConversations: change === 'updated' ? [latest] : [] })
    await vi.waitFor(async () => expect((await getAllAgentConversations()).map((item) => item.title)).toEqual(change === 'updated' ? [latest.title] : []))
    pending.reject(new Error('atomic failed'))
    await deletion
    expect((await getAllAgentConversations()).map((item) => item.title)).toEqual(change === 'updated' ? [latest.title] : [])
  })

  it('reports a warning when both atomic persistence and its fallback fail after deletion', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '删除',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({ id: 'task-a', sourceMode: 'agent', agentConversationId: conversation.id, agentRoundId: 'round-a' })],
    })
    vi.mocked(commitTaskDeletion).mockRejectedValueOnce(new Error('atomic failed'))
    vi.mocked(deleteDbTask).mockRejectedValueOnce(new Error('fallback failed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await deleteAgentRound(conversation.id, 'round-a')

    expect(result).toBe('deleted-with-warning')
    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(warn).toHaveBeenCalledWith('Agent 轮次已删除，但持久化或图片清理失败', expect.any(Error))
    warn.mockRestore()
    vi.mocked(commitTaskDeletion).mockImplementation(dbDefaults.commitTaskDeletion)
    vi.mocked(deleteDbTask).mockImplementation(dbDefaults.deleteTask)
  })

  it('reports a warning when image cleanup fails after persistence succeeds', async () => {
    const conversation = agentConversation({
      activeRoundId: 'round-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        prompt: '删除',
        inputImageIds: [],
        outputTaskIds: ['task-a'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [{ id: 'user-a', role: 'user', content: '删除', roundId: 'round-a', createdAt: 1 }],
    })
    const imageId = 'image-cleanup-failure'
    await putImage({ id: imageId, dataUrl: 'data:image/png;base64,cleanup', source: 'generated' })
    useStore.setState({
      agentConversations: [conversation],
      tasks: [task({
        id: 'task-a',
        sourceMode: 'agent',
        agentConversationId: conversation.id,
        agentRoundId: 'round-a',
        outputImages: [imageId],
      })],
    })
    vi.mocked(commitTaskDeletion).mockImplementation(dbDefaults.commitTaskDeletion)
    vi.mocked(deleteDbImage).mockRejectedValueOnce(new Error('image cleanup failed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const result = await deleteAgentRound(conversation.id, 'round-a')

    expect(result).toBe('deleted-with-warning')
    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().agentConversations[0].rounds).toEqual([])
    expect(await getImage(imageId)).toBeDefined()
    expect(warn).toHaveBeenCalledWith('Agent 轮次已删除，但持久化或图片清理失败', expect.any(Error))
    warn.mockRestore()
    vi.mocked(deleteDbImage).mockImplementation(dbDefaults.deleteImage)
    await clearImages()
  })

  it('collects agent round and conversation tasks even when some failed tasks are not in outputTaskIds', () => {
    const conversation = agentConversation({
      id: 'conversation-a',
      rounds: [{
        id: 'round-a',
        index: 1,
        parentRoundId: null,
        userMessageId: 'user-a',
        assistantMessageId: 'assistant-a',
        prompt: '第一轮',
        inputImageIds: [],
        outputTaskIds: ['task-success', 'task-missing'],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
      messages: [],
    })
    const tasks = [
      task({ id: 'task-success', agentConversationId: 'conversation-a', agentRoundId: 'round-a', status: 'done', outputImages: ['image-a'] }),
      task({ id: 'task-failed', agentConversationId: 'conversation-a', agentRoundId: 'round-a', status: 'error', error: '失败' }),
      task({ id: 'task-unrelated', agentConversationId: 'other', agentRoundId: 'other-round', status: 'error', error: '失败' }),
    ]

    expect(getAgentRoundTaskIds(conversation.rounds[0], tasks)).toEqual(['task-success', 'task-failed'])
    expect(getAgentConversationTaskIds(conversation, tasks)).toEqual(['task-success', 'task-failed'])
  })
})

describe('task deletion', () => {
  beforeEach(async () => {
    await resetStoreTestState({
      showToast: vi.fn(),
      setConfirmDialog: vi.fn(),
    })
  })

  it('removes a deleted task from the current selection', async () => {
    const deleted = task({ id: 'task-deleted' })
    const remaining = task({ id: 'task-remaining' })
    await putDbTask(deleted)
    await putDbTask(remaining)
    useStore.setState({ tasks: [deleted, remaining], selectedTaskIds: [deleted.id, remaining.id] })

    await removeTask(deleted)

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual([remaining.id])
    expect(state.selectedTaskIds).toEqual([remaining.id])
    expect((await getAllTasks()).map((item) => item.id)).toEqual([remaining.id])
    expect(state.showToast).toHaveBeenCalledWith('任务已删除', 'success')
  })

  it('preserves historical image numbers after deleting failed, individual and whole task outputs', async () => {
    const failed = task({ id: 'failed', status: 'error' })
    const animals = task({ id: 'animals', outputImages: ['cat', 'dog', 'fox'], removedOutputImageIndices: {} as number[] })
    const last = task({ id: 'last', outputImages: ['fish'] })
    const tasks = [failed, animals, last]
    const first = {
      id: 'first', index: 1, parentRoundId: null, userMessageId: 'u1', prompt: '生成', inputImageIds: [],
      outputTaskIds: tasks.map((item) => item.id), status: 'done' as const, error: null, createdAt: 1, finishedAt: 2,
    }
    const second = { ...first, id: 'second', index: 2, parentRoundId: first.id, userMessageId: 'u2', outputTaskIds: [] }
    const conversation = agentConversation({
      activeRoundId: second.id, rounds: [first, second],
      messages: [
        { id: 'u1', roundId: first.id, role: 'user', content: '生成', createdAt: 1 },
        { id: 'u2', roundId: second.id, role: 'user', content: '@第1轮图1 @第1轮图2 @第1轮图3 @第1轮图4', createdAt: 3 },
      ],
    })
    await putAgentConversation(conversation)
    await Promise.all(tasks.map(putDbTask))
    useStore.setState({ tasks, agentConversations: [conversation] })
    await removeTask(failed)
    expect(collectAgentRoundOutputImageSlots(useStore.getState().agentConversations[0].rounds[0], useStore.getState().tasks))
      .toEqual(['cat', 'dog', 'fox', 'fish'])
    await removeTaskOutput(animals.id, getTaskOutputSlots(animals)[0])
    const assertReplay = async (slots: Array<string | null>) => {
      const [stored] = normalizeAgentConversations(JSON.parse(JSON.stringify(await getAllAgentConversations())))
      const storedTasks = await getAllTasks()
      expect(collectAgentRoundOutputImageSlots(stored.rounds[0], storedTasks)).toEqual(slots)
      const input = await buildAgentApiInput({
        conversation: stored, currentRound: stored.rounds[1], tasks: storedTasks, loadImage: async (id) => id,
      })
      const refs = slots.map((id, i) => `<${id ? 'ref' : 'removed_ref'} id="round-1-image-${i + 1}"`)
      expect(input[2]).toEqual({ role: 'user', content: slots.flatMap((id, i) => [
        ...(id ? [{ type: 'input_image', image_url: id }] : []),
        { type: 'input_text', text: expect.stringContaining(refs[i]) },
      ]) })
      expect(input[3]).toMatchObject({ content: [{ text: refs.map((ref) => ref + ' />').join(' ') }] })
    }
    await assertReplay([null, 'dog', 'fox', 'fish'])
    const updated = useStore.getState().tasks.find((item) => item.id === animals.id)!
    await removeTaskOutput(updated.id, getTaskOutputSlots(updated)[1])
    await assertReplay([null, 'dog', null, 'fish'])
    await removeTask(updated)
    await assertReplay([null, null, null, 'fish'])
  })

  it('删除中间图片并保存剩余结果、原图和图片参数', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 3 },
      outputImages: ['a', 'b', 'c'],
      transparentOriginalImages: ['original-a', 'original-b', ''],
      actualParamsByImage: { a: { quality: 'high' }, b: { quality: 'low' } },
      revisedPromptByImage: { a: 'A', b: 'B', c: 'C' },
    })
    for (const id of ['a', 'b', 'c', 'original-a', 'original-b']) {
      await putImage({ id, dataUrl: `data:image/png;base64,${id}`, createdAt: 1 })
    }
    await putDbTask(source)
    useStore.setState({ tasks: [source], detailTaskId: source.id })

    await removeTaskOutput(source.id, getTaskOutputSlots(source)[1])

    const updated = useStore.getState().tasks[0]
    expect(updated.outputImages).toEqual(['a', 'c'])
    expect(updated.transparentOriginalImages).toEqual(['original-a', ''])
    expect(updated.actualParamsByImage).toEqual({ a: { quality: 'high' } })
    expect(updated.revisedPromptByImage).toEqual({ a: 'A', c: 'C' })
    expect(updated.params.n).toBe(3)
    expect(useStore.getState().detailTaskId).toBe(source.id)
    expect(await getAllTasks()).toEqual([updated])
    expect((await getAllImageIds()).sort()).toEqual(['a', 'c', 'original-a'])
  })

  it('删除结果时保留其他任务及输入草稿引用的图片', async () => {
    const source = task({ outputImages: ['a', 'b'], transparentOriginalImages: ['original-a', ''] })
    const other = task({ id: 'other', inputImageIds: ['a'] })
    await putImage({ id: 'a', dataUrl: 'data:image/png;base64,a', createdAt: 1 })
    await putImage({ id: 'original-a', dataUrl: 'data:image/png;base64,original', createdAt: 1 })
    useStore.setState({ tasks: [source, other], inputImages: [{ id: 'original-a', dataUrl: 'data:image/png;base64,original' }] })

    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])

    expect(useStore.getState().tasks[0].outputImages).toEqual(['b'])
    expect((await getAllImageIds()).sort()).toEqual(['a', 'original-a'])
  })

  it('按槽位删除重复图片并保留剩余同图的元数据', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 4 },
      outputImages: ['a', 'a', 'b'],
      outputErrors: [{ requestIndex: 1, error: '没有返回图片' }],
      transparentOriginalImages: ['original-first', 'original-second', ''],
      actualParamsByImage: { a: { quality: 'high' } },
      revisedPromptByImage: { a: 'A' },
    })
    await putImage({ id: 'a', dataUrl: 'data:image/png;base64,a', createdAt: 1 })
    useStore.setState({ tasks: [source] })

    await removeTaskOutput(source.id, getTaskOutputSlots(source)[2])

    const updated = useStore.getState().tasks[0]
    expect(getTaskOutputSlots(updated).map((slot) => slot.imageId || slot.error)).toEqual(['a', '没有返回图片', 'b'])
    expect(updated.transparentOriginalImages).toEqual(['original-first', ''])
    expect(updated.actualParamsByImage).toEqual(source.actualParamsByImage)
    expect(updated.revisedPromptByImage).toEqual(source.revisedPromptByImage)
    expect(await getImage('a')).toBeDefined()
    expect(await getAllTasks()).toEqual([updated])
  })

  it('删除成功图片后清除失败记录会删除仅剩失败结果的任务', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 3 },
      outputImages: ['a'],
      outputErrors: [{ requestIndex: 1, error: '失败' }, { requestIndex: 2, error: '失败' }],
    })
    await putDbTask(source)
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    expect(getTaskOutputSlots(useStore.getState().tasks[0])).toHaveLength(2)
    expect(useStore.getState().tasks[0].status).toBe('error')

    await clearFailedTasks()

    expect(useStore.getState().tasks).toEqual([])
    expect(await getAllTasks()).toEqual([])
  })

  it('连续删除图片和失败结果后保持翻页顺序，不按请求数量补空页', async () => {
    const source = task({
      params: { ...DEFAULT_PARAMS, n: 4 },
      outputImages: ['a', 'b'],
      outputErrors: [{ requestIndex: 1, error: '生成失败' }, { requestIndex: 3, error: '没有返回图片' }],
    })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])
    let updated = useStore.getState().tasks[0]
    expect(getTaskOutputSlots(updated).map((slot) => slot.imageId || slot.error)).toEqual(['生成失败', 'b', '没有返回图片'])
    await removeTaskOutput(source.id, getTaskOutputSlots(updated)[0])
    updated = useStore.getState().tasks[0]
    expect(getTaskOutputSlots(updated).map((slot) => slot.imageId || slot.error)).toEqual(['b', '没有返回图片'])
    await removeTaskOutput(source.id, getTaskOutputSlots(updated)[1])
    updated = useStore.getState().tasks[0]
    expect(updated.outputImages).toEqual(['b'])
    expect(updated.outputErrors).toEqual([])
    expect(getTaskOutputSlots(updated)).toHaveLength(1)
    expect(await getAllTasks()).toEqual([updated])
  })

  it('保留最后一个结果，不修改运行中的任务或已删除的结果', async () => {
    const source = task({ outputImages: ['a', 'b'] })
    useStore.setState({ tasks: [source] })
    await removeTaskOutput(source.id, { imageId: 'missing', requestIndex: 0, error: '' })
    expect(useStore.getState().tasks[0]).toBe(source)
    await removeTaskOutput(source.id, getTaskOutputSlots(source)[1])
    const updated = useStore.getState().tasks[0]
    await removeTaskOutput(source.id, getTaskOutputSlots(updated)[0])
    expect(useStore.getState().tasks[0]).toBe(updated)
    const running = { ...source, status: 'running' as const }
    useStore.setState({ tasks: [running] })
    await removeTaskOutput(source.id, getTaskOutputSlots(running)[0])
    expect(useStore.getState().tasks[0]).toBe(running)
  })

  it('保存失败时恢复结果并保留图片资源', async () => {
    const source = task({ outputImages: ['a', 'b'] })
    await putDbTask(source)
    await putImage({ id: 'a', dataUrl: 'data:image/png;base64,a', createdAt: 1 })
    useStore.setState({ tasks: [source] })
    const saving = vi.spyOn(await import('../lib/db'), 'putTask').mockRejectedValueOnce(new Error('写入失败'))
    try {
      expect(await removeTaskOutput(source.id, getTaskOutputSlots(source)[0])).toBe(false)
      expect(useStore.getState().tasks[0]).toBe(source)
      expect(await getAllTasks()).toEqual([source])
      expect(await getImage('a')).toBeDefined()
      expect(useStore.getState().showToast).toHaveBeenCalledWith('删除失败，请重试', 'error')
    } finally {
      saving.mockRestore()
    }
  })

  it('still deletes the target DB record when sibling payload persistence fails', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted' },
        { type: 'image_generation_call', id: 'live-call', result: 'live' },
      ],
    })
    const deleted = task({
      id: 'task-deleted',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'deleted-call',
    })
    const remaining = task({
      id: 'task-live',
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    const conversation = agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        userMessageId: 'message-a',
        prompt: 'prompt',
        inputImageIds: [],
        outputTaskIds: [deleted.id, remaining.id],
        responseOutput: JSON.parse(rawResponsePayload).output,
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
    })
    await putDbTask(deleted)
    await putDbTask(remaining)
    await putAgentConversation(conversation)
    useStore.setState({ tasks: [deleted, remaining], agentConversations: [conversation] })
    vi.mocked(commitTaskDeletion).mockRejectedValueOnce(new Error('payload write failed'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await removeTask(deleted)

    expect((await getAllTasks()).map((item) => item.id)).toEqual([remaining.id])
    expect(useStore.getState().tasks[0].rawResponsePayload).not.toContain('deleted-call')
    expect((await getAllTasks())[0].rawResponsePayload).not.toContain('deleted-call')
    expect(JSON.stringify(await getAllAgentConversations())).not.toContain('deleted-call')
    expect(warn).toHaveBeenCalledWith('原子清理任务关联数据失败，改用逐项持久化', expect.any(Error))
    warn.mockRestore()
  })

  it('keeps Agent conversation references unchanged for unrelated gallery deletion', async () => {
    const conversations = [agentConversation({
      rounds: [{
        id: 'round-a',
        index: 1,
        userMessageId: 'message-a',
        prompt: 'prompt',
        inputImageIds: [],
        outputTaskIds: ['agent-task'],
        responseOutput: [{ type: 'image_generation_call', id: 'agent-call', result: 'agent-result' }],
        status: 'done',
        error: null,
        createdAt: 1,
        finishedAt: 2,
      }],
    })]
    const galleryTask = task({ id: 'gallery-task' })
    useStore.setState({ tasks: [galleryTask], agentConversations: conversations })

    await removeTask(galleryTask)

    expect(useStore.getState().agentConversations).toBe(conversations)
  })

  it('matches anonymous image items after identified items when scrubbing', async () => {
    const live = task({
      id: 'task-live',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    const deleted = task({
      id: 'task-deleted',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
    })
    useStore.setState({
      tasks: [live, deleted],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [live.id, deleted.id],
          responseOutput: [
            { type: 'image_generation_call', id: 'live-call', result: 'live-result' },
            { type: 'image_generation_call', result: 'anonymous-deleted-result' },
          ],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })

    await removeTask(deleted)

    const output = JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)
    expect(output).toContain('live-result')
    expect(output).not.toContain('anonymous-deleted-result')
  })

  it.each([
    { label: 'first', deletedIndex: 0, liveId: 'duplicate_2', livePrompt: 'second prompt' },
    { label: 'second', deletedIndex: 1, liveId: 'duplicate', livePrompt: 'first prompt' },
  ])('migrates legacy duplicate batch ids when deleting the $label occurrence', async ({ deletedIndex, liveId, livePrompt }) => {
    const functionCall = {
      type: 'function_call',
      name: 'generate_image_batch',
      call_id: 'legacy-batch-call',
      arguments: JSON.stringify({ images: [
        { id: ' duplicate ', prompt: ' first prompt ' },
        { id: 'duplicate', prompt: 'second prompt' },
        { prompt: 'missing prompt' },
        { id: 'skipped', prompt: '   ' },
      ] }),
    }
    const functionOutput = {
      type: 'function_call_output',
      call_id: 'legacy-batch-call',
      output: JSON.stringify({ images: [
        { id: 'duplicate', status: 'done' },
        { id: 'duplicate', status: 'done' },
        { id: 'image_3', status: 'done' },
      ] }),
    }
    const rawResponsePayload = JSON.stringify({ output: [functionCall, functionOutput] })
    const batchTasks = [
      task({
        id: 'legacy-task-first',
        prompt: 'first prompt',
        rawResponsePayload,
        sourceMode: 'agent',
        agentConversationId: 'conversation-a',
        agentRoundId: 'round-a',
        agentToolCallId: 'legacy-tool-first',
        agentBatchCallId: 'legacy-batch-call',
      }),
      task({
        id: 'legacy-task-second',
        prompt: 'second prompt',
        rawResponsePayload,
        sourceMode: 'agent',
        agentConversationId: 'conversation-a',
        agentRoundId: 'round-a',
        agentToolCallId: 'legacy-tool-second',
        agentBatchCallId: 'legacy-batch-call',
      }),
      task({
        id: 'legacy-task-missing',
        prompt: 'missing prompt',
        rawResponsePayload,
        sourceMode: 'agent',
        agentConversationId: 'conversation-a',
        agentRoundId: 'round-a',
        agentToolCallId: 'legacy-tool-missing',
        agentBatchCallId: 'legacy-batch-call',
      }),
    ]
    const trigger = task({
      id: 'legacy-cleanup-trigger',
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentBatchCallId: 'legacy-batch-call',
    })
    useStore.setState({
      tasks: [...batchTasks, trigger],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: batchTasks.map((item) => item.id),
          responseOutput: [functionCall, functionOutput],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })
    for (const item of batchTasks) await putDbTask(item)

    await removeTask(batchTasks[deletedIndex])

    const roundOutput = useStore.getState().agentConversations[0].rounds[0].responseOutput ?? []
    const cleanedCall = roundOutput.find((item) => item.type === 'function_call')
    const cleanedOutput = roundOutput.find((item) => item.type === 'function_call_output')
    expect(JSON.parse(cleanedCall?.arguments ?? '{}').images).toEqual([
      { id: liveId, prompt: livePrompt },
      { id: 'image_3', prompt: 'missing prompt' },
    ])
    expect(JSON.parse(typeof cleanedOutput?.output === 'string' ? cleanedOutput.output : '{}').images).toEqual([
      { id: liveId, status: 'done' },
      { id: 'image_3', status: 'done' },
    ])
    expect(useStore.getState().tasks.find((item) => item.id.startsWith('legacy-task'))?.agentBatchItemId).toBeUndefined()
    const firstCleanup = JSON.stringify(roundOutput)

    await removeTask(trigger)

    expect(JSON.stringify(useStore.getState().agentConversations[0].rounds[0].responseOutput)).toBe(firstCleanup)
    const persistedPayload = (await getAllTasks()).find((item) => item.id.startsWith('legacy-task'))?.rawResponsePayload ?? ''
    expect(JSON.parse(persistedPayload).output.find((item: { type: string }) => item.type === 'function_call_output')).toMatchObject({
      output: JSON.stringify({ images: [
        { id: liveId, status: 'done' },
        { id: 'image_3', status: 'done' },
      ] }),
    })
  })

  it('does not open deleted gallery task details after a late rejection', async () => {
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce(() => request.promise)
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    await removeTask(useStore.getState().tasks[0])
    request.reject(new Error('late gallery rejection'))
    await request.promise.catch(() => {})

    expect(useStore.getState().tasks).toEqual([])
    expect(useStore.getState().detailTaskId).toBeNull()
  })

  it('does not schedule fal recovery after a deleted task rejects late', async () => {
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const falProfile = createDefaultFalProfile({ id: 'fal-profile', apiKey: 'fal-key' })
    vi.mocked(callImageApi).mockImplementationOnce((opts) => {
      opts.onFalRequestEnqueued?.({ requestId: 'fal-request', endpoint: 'fal-endpoint' })
      return request.promise
    })
    useStore.setState({
      settings: normalizeSettings({ ...DEFAULT_SETTINGS, profiles: [falProfile], activeProfileId: falProfile.id }),
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    await removeTask(useStore.getState().tasks[0])
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    request.reject(new Error('Failed to fetch'))
    await request.promise.catch(() => {})

    expect(useStore.getState().tasks).toEqual([])
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    setTimeoutSpy.mockRestore()
  })

  it('does not schedule custom recovery after a deleted task rejects late', async () => {
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    const customProfile = {
      ...createDefaultOpenAIProfile({ id: 'custom-profile', apiKey: 'custom-key', apiMode: 'images' }),
      provider: 'custom-async',
    }
    vi.mocked(callImageApi).mockImplementationOnce((opts) => {
      opts.onCustomTaskEnqueued?.({ taskId: 'custom-task' })
      return request.promise
    })
    useStore.setState({
      settings: normalizeSettings({
        ...DEFAULT_SETTINGS,
        profiles: [customProfile],
        activeProfileId: customProfile.id,
        customProviders: [{
          id: 'custom-async',
          name: 'Custom Async',
          submit: { path: 'submit', taskIdPath: 'data.id' },
          poll: {
            path: 'tasks/{task_id}',
            statusPath: 'data.status',
            successValues: ['done'],
            failureValues: ['failed'],
            result: { imageUrlPaths: ['data.images.*.url'] },
          },
        }],
      }),
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    await removeTask(useStore.getState().tasks[0])
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
    request.reject(new Error('Failed to fetch'))
    await request.promise.catch(() => {})

    expect(useStore.getState().tasks).toEqual([])
    expect(setTimeoutSpy).not.toHaveBeenCalled()
    expect(useStore.getState().detailTaskId).toBeNull()
    setTimeoutSpy.mockRestore()
  })

  it('preserves concurrent task deletion, creation, and updates', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'image_generation_call', id: 'call-a', result: 'base64-a' },
        { type: 'image_generation_call', id: 'call-b', result: 'base64-b' },
      ],
    })
    const deletedA = task({ id: 'task-a', sourceMode: 'agent', agentConversationId: 'conversation-a', agentRoundId: 'round-a', agentToolCallId: 'call-a' })
    const deletedB = task({ id: 'task-b', sourceMode: 'agent', agentConversationId: 'conversation-a', agentRoundId: 'round-a', agentToolCallId: 'call-b' })
    const existing = task({ id: 'task-existing', rawResponsePayload, sourceMode: 'agent', agentConversationId: 'conversation-a', agentRoundId: 'round-a' })
    const created = task({ id: 'task-created' })
    await putDbTask(deletedA)
    await putDbTask(deletedB)
    await putDbTask(existing)
    useStore.setState({
      tasks: [deletedA, deletedB, existing],
      selectedTaskIds: [deletedA.id, deletedB.id],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [deletedA.id, deletedB.id],
          responseOutput: JSON.parse(rawResponsePayload).output,
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })
    const firstCommitStarted = deferred<void>()
    const releaseFirstCommit = deferred<void>()
    let transactionQueue = Promise.resolve()
    let commitCount = 0
    vi.mocked(commitTaskDeletion).mockImplementation((...args) => {
      const commitIndex = ++commitCount
      const transaction = transactionQueue.then(async () => {
        if (commitIndex === 1) {
          firstCommitStarted.resolve()
          await releaseFirstCommit.promise
        }
        await dbDefaults.commitTaskDeletion(...args)
        return undefined
      })
      transactionQueue = transaction.catch(() => {})
      return transaction
    })

    const deletionA = removeTask(deletedA)
    await firstCommitStarted.promise
    useStore.setState((state) => ({
      tasks: [created, ...state.tasks.map((item) => item.id === existing.id ? { ...item, prompt: 'updated' } : item)],
    }))
    const createTask = putDbTask(created)
    const updateTask = putDbTask({ ...existing, prompt: 'updated' })
    const deletionB = removeTask(deletedB)
    releaseFirstCommit.resolve()
    await Promise.all([deletionA, deletionB, createTask, updateTask])
    await transactionQueue

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual([created.id, existing.id])
    expect(state.tasks.find((item) => item.id === existing.id)?.prompt).toBe('updated')
    expect(state.tasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-a')
    expect(state.tasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-b')
    expect(JSON.stringify(state.agentConversations)).not.toContain('call-a')
    expect(JSON.stringify(state.agentConversations)).not.toContain('call-b')
    expect(state.selectedTaskIds).toEqual([])
    expect(commitTaskDeletion).toHaveBeenCalledTimes(2)
    const firstStoredUpdate = vi.mocked(commitTaskDeletion).mock.calls[0][1].find((item) => item.id === existing.id)
    const secondStoredUpdate = vi.mocked(commitTaskDeletion).mock.calls[1][1].find((item) => item.id === existing.id)
    expect(firstStoredUpdate?.rawResponsePayload).not.toContain('call-a')
    expect(firstStoredUpdate?.rawResponsePayload).toContain('call-b')
    expect(secondStoredUpdate?.prompt).toBe('updated')
    expect(secondStoredUpdate?.rawResponsePayload).not.toContain('call-a')
    expect(secondStoredUpdate?.rawResponsePayload).not.toContain('call-b')
    const storedTasks = await getAllTasks()
    expect(storedTasks.map((item) => item.id).sort()).toEqual([created.id, existing.id].sort())
    expect(storedTasks.find((item) => item.id === existing.id)?.prompt).toBe('updated')
    expect(storedTasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-a')
    expect(storedTasks.find((item) => item.id === existing.id)?.rawResponsePayload).not.toContain('call-b')
    const storedConversations = await getAllAgentConversations()
    expect(JSON.stringify(storedConversations)).not.toContain('call-a')
    expect(JSON.stringify(storedConversations)).not.toContain('call-b')
  })

  it('counts duplicate and missing ids only when they match an existing task', async () => {
    const deleted = task({ id: 'task-deleted' })
    const remaining = task({ id: 'task-remaining' })
    await putDbTask(deleted)
    await putDbTask(remaining)
    useStore.setState({ tasks: [deleted, remaining], selectedTaskIds: [deleted.id, 'task-missing'] })

    await removeMultipleTasks([deleted.id, deleted.id, 'task-missing'])

    const state = useStore.getState()
    expect(state.tasks.map((item) => item.id)).toEqual([remaining.id])
    expect(state.selectedTaskIds).toEqual([])
    expect((await getAllTasks()).map((item) => item.id)).toEqual([remaining.id])
    expect(state.showToast).toHaveBeenCalledWith('已删除 1 个任务', 'success')
  })

  it('uses singular and plural English toasts for batch deletion and partial failure clearing', async () => {
    setLanguage('en')
    try {
      const t1 = task({ id: 'en-del-1' })
      const t2 = task({ id: 'en-del-2' })
      const t3 = task({ id: 'en-del-3' })
      const partial1 = task({ id: 'en-partial-1', status: 'done', outputImages: ['img-1'], outputErrors: [{ requestIndex: 1, error: 'err' }] })
      const partial2 = task({ id: 'en-partial-2', status: 'done', outputImages: ['img-2'], outputErrors: [{ requestIndex: 1, error: 'err' }] })
      const partial3 = task({ id: 'en-partial-3', status: 'done', outputImages: ['img-3'], outputErrors: [{ requestIndex: 1, error: 'err' }] })
      const showToast = vi.fn()
      useStore.setState({ tasks: [t1, t2, t3, partial1, partial2, partial3], showToast })

      await removeMultipleTasks([t1.id])
      expect(showToast).toHaveBeenLastCalledWith('Deleted 1 task', 'success')

      await removeMultipleTasks([t2.id, t3.id])
      expect(showToast).toHaveBeenLastCalledWith('Deleted 2 tasks', 'success')

      await clearFailedTasks([partial1.id])
      expect(showToast).toHaveBeenLastCalledWith('Cleared failures from 1 task', 'success')

      await clearFailedTasks([partial2.id, partial3.id])
      expect(showToast).toHaveBeenLastCalledWith('Cleared failures from 2 tasks', 'success')
    } finally {
      setLanguage('zh-CN')
    }
  })

  it('does not show a success toast when no task id exists', async () => {
    const showToast = vi.fn()
    useStore.setState({ selectedTaskIds: ['task-missing'], showToast })

    await removeMultipleTasks(['task-missing', 'task-missing'])
    await removeTask(task({ id: 'another-missing-task' }))

    expect(useStore.getState().selectedTaskIds).toEqual([])
    expect(showToast).not.toHaveBeenCalled()
  })

  it('removes gallery output images stored while the task is being deleted', async () => {
    const { callImageApi } = await import('../providers/registry')
    const postProcess = deferred<string>()
    vi.mocked(callImageApi).mockResolvedValueOnce({
      images: ['data:image/png;base64,late-gallery-output'],
      actualParams: {},
      actualParamsList: [],
      revisedPrompts: [],
    })
    vi.mocked(removeKeyedBackgroundFromDataUrl).mockImplementationOnce(() => postProcess.promise)
    useStore.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        apiKey: 'test-key',
        profiles: DEFAULT_SETTINGS.profiles.map((profile) => ({ ...profile, transparentBackgroundMethod: 'local' })),
      },
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS, output_format: 'png', background: 'transparent', transparent_output: true },
    })

    await submitTask()
    await vi.waitFor(() => expect(removeKeyedBackgroundFromDataUrl).toHaveBeenCalledTimes(1))
    const runningTask = useStore.getState().tasks[0]
    expect(runningTask?.status).toBe('running')
    expect(await getAllImageIds()).toHaveLength(1)

    await removeTask(runningTask)
    postProcess.resolve('data:image/png;base64,late-transparent-output')
    await postProcess.promise
    await vi.waitFor(async () => expect(await getAllImageIds()).toEqual([]))

    expect(useStore.getState().tasks).toEqual([])
    expect(await getAllImageIds()).toEqual([])
  })

  it('clears stream previews and ignores partial images arriving after deletion', async () => {
    const { callImageApi } = await import('../providers/registry')
    let emitPartialImage: () => void = () => {}
    const request = deferred<Awaited<ReturnType<typeof callImageApi>>>()
    vi.mocked(callImageApi).mockImplementationOnce((opts) => {
      emitPartialImage = () => opts.onPartialImage?.({ image: 'data:image/png;base64,partial', requestIndex: 1 })
      return request.promise
    })
    useStore.setState({
      settings: { ...DEFAULT_SETTINGS, apiKey: 'test-key' },
      appMode: 'gallery',
      prompt: 'prompt',
      params: { ...DEFAULT_PARAMS },
    })

    await submitTask()
    await vi.waitFor(() => expect(callImageApi).toHaveBeenCalledTimes(1))
    const runningTask = useStore.getState().tasks[0]
    emitPartialImage()
    expect(useStore.getState().streamPreviews[runningTask.id]).toContain('partial')
    expect(useStore.getState().streamPreviewSlots[runningTask.id]?.['1']).toContain('partial')

    await removeTask(runningTask)
    expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
    expect(useStore.getState().streamPreviewSlots[runningTask.id]).toBeUndefined()
    emitPartialImage()
    expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
    expect(useStore.getState().streamPreviewSlots[runningTask.id]).toBeUndefined()

    request.resolve({ images: [], actualParams: {}, actualParamsList: [], revisedPrompts: [] })
    await request.promise
    await vi.waitFor(() => {
      expect(useStore.getState().tasks).toEqual([])
      expect(useStore.getState().streamPreviews[runningTask.id]).toBeUndefined()
      expect(useStore.getState().streamPreviewSlots[runningTask.id]).toBeUndefined()
    })
  })

  afterEach(async () => {
    await vi.waitFor(() => {
      expect(useStore.getState().agentConversations.flatMap((conversation) => conversation.rounds).every((round) => round.status !== 'running')).toBe(true)
    })
  })

  it('keeps deleted-task images that remain referenced by tasks, Agent state, or drafts', async () => {
    const imageIds = ['shared-task', 'shared-agent', 'shared-agent-draft', 'shared-gallery-draft', 'orphan']
    for (const id of imageIds) await putImage({ id, dataUrl: `data:image/png;base64,${id}` })

    const deleted = task({ id: 'task-deleted', outputImages: imageIds })
    const remaining = task({ id: 'task-remaining', inputImageIds: ['shared-task'] })
    useStore.setState({
      tasks: [deleted, remaining],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: ['shared-agent'],
          outputTaskIds: [],
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
      agentInputDrafts: {
        'conversation-draft': {
          prompt: '',
          inputImages: [{ id: 'shared-agent-draft', dataUrl: '' }],
          maskDraft: null,
          maskEditorImageId: null,
          updatedAt: 1,
        },
      },
      galleryInputDraft: {
        prompt: '',
        inputImages: [{ id: 'shared-gallery-draft', dataUrl: '' }],
        maskDraft: null,
        maskEditorImageId: null,
        updatedAt: 1,
      },
    })

    await removeTask(deleted)

    await expect(getImage('shared-task')).resolves.toBeDefined()
    await expect(getImage('shared-agent')).resolves.toBeDefined()
    await expect(getImage('shared-agent-draft')).resolves.toBeDefined()
    await expect(getImage('shared-gallery-draft')).resolves.toBeDefined()
    await expect(getImage('orphan')).resolves.toBeUndefined()
  })

  it('scrubs Agent raw payloads through the batch deletion path', async () => {
    const rawResponsePayload = JSON.stringify({
      output: [
        { type: 'image_generation_call', id: 'deleted-call', result: 'deleted-base64' },
        { type: 'image_generation_call', id: 'live-call', result: 'live-base64' },
      ],
    }, null, 2)
    const deleted = task({
      id: 'task-deleted',
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'deleted-call',
    })
    const remaining = task({
      id: 'task-remaining',
      rawResponsePayload,
      sourceMode: 'agent',
      agentConversationId: 'conversation-a',
      agentRoundId: 'round-a',
      agentToolCallId: 'live-call',
    })
    await putDbTask(deleted)
    await putDbTask(remaining)
    useStore.setState({
      tasks: [deleted, remaining],
      agentConversations: [agentConversation({
        rounds: [{
          id: 'round-a',
          index: 1,
          userMessageId: 'message-a',
          prompt: 'prompt',
          inputImageIds: [],
          outputTaskIds: [deleted.id, remaining.id],
          responseOutput: JSON.parse(rawResponsePayload).output,
          status: 'done',
          error: null,
          createdAt: 1,
          finishedAt: 2,
        }],
      })],
    })

    await removeMultipleTasks([deleted.id])

    const state = useStore.getState()
    const remainingPayload = state.tasks[0].rawResponsePayload ?? ''
    expect(remainingPayload).not.toContain('deleted-base64')
    expect(remainingPayload).toContain('live-base64')
    expect(JSON.stringify(state.agentConversations)).not.toContain('deleted-base64')
    const persistedPayload = (await getAllTasks())[0].rawResponsePayload ?? ''
    expect(persistedPayload).not.toContain('deleted-call')
    expect(persistedPayload).toContain('live-call')
  })
})
