import { describe, expect, it } from 'vitest'
import { DEFAULT_PARAMS, IMAGE_PARAMETER_VALUES, IMAGE_THINKING_LEVELS } from '../types'
import type { TaskParams, TaskRecord } from '../types'
import { normalizeStoredTaskParams, pickActualParams } from '../domain/image'
import {
  normalizeActualParams,
  normalizeTaskImageMetadata,
  createTaskDonePatch,
  createTaskErrorPatch,
  deriveAgentImageActualParams,
  deriveGalleryActualParams,
  firstActualParams,
  getRecoverableTaskJob,
  getTaskAsyncJob,
  getTaskRecoveryKind,
  getTaskLifecycle,
  mapActualParamsByImage,
  mapRevisedPromptsByImage,
  markInterruptedRunningTasks,
} from './taskState'

it('草稿与响应接受定义表中的质量选项，各自处理未知值', () => {
  for (const quality of IMAGE_PARAMETER_VALUES.quality) {
    expect(normalizeStoredTaskParams({ quality }, DEFAULT_PARAMS).quality).toBe(quality)
    expect(pickActualParams({ quality })).toEqual({ quality })
  }
  for (const thinking_level of IMAGE_THINKING_LEVELS) {
    expect(normalizeStoredTaskParams({ thinking_level }, DEFAULT_PARAMS).thinking_level).toBe(thinking_level)
  }
  expect(normalizeStoredTaskParams({ quality: 'unknown' }, DEFAULT_PARAMS).quality).toBe(DEFAULT_PARAMS.quality)
  expect(pickActualParams({ quality: 'unknown' })).toEqual({})
})

function task(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: 'task-a',
    prompt: 'prompt',
    params: { ...DEFAULT_PARAMS },
    inputImageIds: [],
    outputImages: [],
    status: 'done',
    error: null,
    createdAt: 1,
    finishedAt: 2,
    elapsed: 1,
    ...overrides,
  }
}

describe('task lifecycle patches', () => {
  it('derives done and error terminal fields from the caller time', () => {
    const source = task({ createdAt: 1_000 })

    expect(createTaskDonePatch(source, 4_000)).toEqual({
      status: 'done',
      error: null,
      finishedAt: 4_000,
      elapsed: 3_000,
    })
    expect(createTaskErrorPatch(source, '失败', 4_000)).toEqual({
      status: 'error',
      error: '失败',
      finishedAt: 4_000,
      elapsed: 3_000,
    })
  })

  it('measures a retried attempt from its latest start without changing creation time', () => {
    const source = task({ createdAt: 1_000, startedAt: 7_000 })
    expect(createTaskDonePatch(source, 10_000).elapsed).toBe(3_000)
    expect(createTaskErrorPatch(source, '失败', 10_000).elapsed).toBe(3_000)
    expect(markInterruptedRunningTasks([{ ...source, status: 'running' }], 10_000).tasks[0].elapsed).toBe(3_000)
  })

  it('interrupts running tasks without a complete polling receipt', () => {
    const now = 10_000
    const legacyRunning = task({ id: 'legacy-running', status: 'running', createdAt: 1_000, finishedAt: null, elapsed: null })
    const openAIRunning = task({ id: 'openai-running', apiProvider: 'openai', status: 'running', createdAt: 2_000, finishedAt: null, elapsed: null })
    const falRunning = task({ id: 'fal-running', apiProvider: 'fal', status: 'running', createdAt: 3_000, finishedAt: null, elapsed: null })
    const falWithIdOnly = { ...falRunning, id: 'example-fal-id-only', falRequestId: 'example-request' }
    const falWithReceipt = { ...falWithIdOnly, id: 'example-fal-complete', falEndpoint: 'example/queue' }
    const customAsyncRunning = task({ id: 'custom-running', apiProvider: 'custom-provider', customTaskId: 'task-1', status: 'running', createdAt: 4_000, finishedAt: null, elapsed: null })
    const customSyncRunning = task({ id: 'custom-sync-running', apiProvider: 'custom-provider', status: 'running', createdAt: 5_000, finishedAt: null, elapsed: null })
    const doneTask = task({ id: 'done-task', apiProvider: 'openai', status: 'done' })

    const result = markInterruptedRunningTasks([legacyRunning, openAIRunning, falRunning, falWithIdOnly, falWithReceipt, customAsyncRunning, customSyncRunning, doneTask], now)

    expect(result.interruptedTasks.map((item) => item.id)).toEqual(['legacy-running', 'openai-running', 'fal-running', 'example-fal-id-only', 'custom-sync-running'])
    expect(result.tasks.find((item) => item.id === 'legacy-running')).toMatchObject({
      status: 'error',
      error: '请求中断',
      finishedAt: now,
      elapsed: 9_000,
    })
    expect(result.tasks.find((item) => item.id === 'openai-running')).toMatchObject({
      status: 'error',
      error: '请求中断',
      finishedAt: now,
      elapsed: 8_000,
    })
    expect(result.tasks.find((item) => item.id === falWithReceipt.id)).toBe(falWithReceipt)
    expect(result.tasks.find((item) => item.id === 'custom-running')).toEqual(customAsyncRunning)
    expect(result.tasks.find((item) => item.id === 'custom-sync-running')).toMatchObject({ status: 'error', error: '请求中断' })
    expect(result.tasks.find((item) => item.id === 'done-task')).toEqual(doneTask)
  })

  it('corrects saved cross-origin download failures only when the generated link is known', () => {
    const url = 'https://images.example.com/generated.png'
    const old = task({ status: 'error', rawImageUrls: [url], error: '图片已生成，但因服务商未允许跨域，图片链接下载失败。 可点链接按钮复制结果链接。' })
    expect(normalizeTaskImageMetadata(old)).toMatchObject({ status: 'done', error: null, remoteOutputs: [{ requestIndex: 0, url }] })
    const unknown = { ...old, error: '图片链接下载失败（可能因跨域限制、链接过期或网络异常）。' }
    expect(normalizeTaskImageMetadata(unknown)).toMatchObject({ status: 'done', remoteOutputs: [{ url, downloadError: unknown.error }] })
    const noLinks = { ...unknown, rawImageUrls: [] }
    expect(normalizeTaskImageMetadata(noLinks)).toBe(noLinks)
  })

  it.each(['fal', 'custom'] as const)('迁移旧 %s 回执，统一回执优先且重复清洗保留引用', (kind) => {
    const fal = kind === 'fal'
    const legacy = task({
      status: 'error', apiProvider: fal ? 'fal' : 'custom-example',
      ...(fal ? { falRequestId: 'old', falEndpoint: 'example/queue', falRecoverable: true }
        : { customTaskId: 'old', customRecoverable: true }),
    })
    const job = { kind, jobId: 'old', ...(fal ? { endpoint: 'example/queue' } : {}), recoverable: true }
    expect(getTaskAsyncJob(legacy)).toEqual(job)
    const migrated = normalizeTaskImageMetadata(legacy)
    expect(migrated.asyncJob).toEqual(job)
    for (const key of ['falRequestId', 'falEndpoint', 'falRecoverable', 'customTaskId', 'customRecoverable']) {
      expect(migrated).not.toHaveProperty(key)
    }
    expect(getTaskRecoveryKind(migrated)).toBe(kind)
    expect(normalizeTaskImageMetadata(migrated)).toBe(migrated)
    const current = { ...job, jobId: 'new', recoverable: false }
    const mixed = { ...legacy, asyncJob: current }
    expect(normalizeTaskImageMetadata(mixed).asyncJob).toEqual(current)
    expect(getTaskRecoveryKind(mixed)).toBeNull()
    for (const patch of [createTaskDonePatch(legacy, 10), createTaskErrorPatch(legacy, '失败', 10)]) {
      const terminal = { ...legacy, ...patch }
      expect(terminal.asyncJob).toEqual({ ...job, recoverable: false })
      expect(terminal[fal ? 'falRecoverable' : 'customRecoverable']).toBe(false)
      expect(getTaskRecoveryKind(terminal)).toBeNull()
    }
  })

  it('缺少 fal 端点或回执与服务商不匹配时中断任务', () => {
    const running = task({ status: 'running', apiProvider: 'fal', falRequestId: 'old', falEndpoint: 'old' })
    const partial = { ...running, asyncJob: { kind: 'fal' as const, jobId: 'new', recoverable: true } }
    const mismatch = { ...running, asyncJob: { kind: 'custom' as const, jobId: 'new', recoverable: true } }
    const result = markInterruptedRunningTasks([partial, mismatch], 10)
    expect(result.interruptedTasks).toHaveLength(2)
    expect(result.tasks[0].asyncJob?.recoverable).toBe(false)
    expect(result.tasks.map(normalizeTaskImageMetadata).map(getTaskRecoveryKind)).toEqual([null, null])
  })

  it.each<Partial<TaskRecord>>([
    { asyncJob: { kind: 'fal', jobId: 'job', endpoint: 'example/queue', recoverable: true } },
    { asyncJob: { kind: 'custom', jobId: 'job', recoverable: true } },
    { falRequestId: 'job', falEndpoint: 'example/queue', falRecoverable: true },
    { customTaskId: 'job', customRecoverable: true },
  ])('缺少服务商时不恢复持久化任务 %o', (receipt) => {
    const running = task({ ...receipt, status: 'running' })
    expect(getRecoverableTaskJob(running)).toBeNull()
    expect(markInterruptedRunningTasks([running], 10).tasks[0]).toMatchObject({ status: 'error', error: '请求中断' })
    expect(getTaskLifecycle({ ...running, status: 'error' })).toBe('error')
  })

  it('only treats a disconnected error with matching recovery data as pending', () => {
    const fal = task({ status: 'error', apiProvider: 'fal', falRequestId: 'example-id', falEndpoint: 'example/queue', falRecoverable: true })
    expect(getTaskLifecycle(fal)).toBe('recovering')
    expect(getTaskLifecycle({ ...fal, falEndpoint: ' ', customTaskId: 'example-id', customRecoverable: true })).toBe('error')
    expect(getTaskLifecycle({ ...fal, status: 'done' })).toBe('done')
    const custom = task({ status: 'error', apiProvider: 'custom-example', customTaskId: 'example-id', customRecoverable: true })
    expect(getTaskLifecycle(custom)).toBe('recovering')
    expect(getTaskLifecycle({ ...custom, customRecoverable: false })).toBe('error')
    expect(getTaskLifecycle({ ...custom, customTaskId: undefined })).toBe('error')
    expect(getTaskLifecycle({ ...custom, status: 'running' })).toBe('running')
  })
})

describe('task actual params', () => {
  it('清理尺寸类响应字段，保留请求参数和其他响应属性', () => {
    const source = task({
      outputImages: ['a', 'b'],
      actualParams: { size: '2K', aspect_ratio: '1:1', resolution: '2K', quality: 'high' },
      actualParamsByImage: { a: { size: '1024x1024' }, b: { resolution: '1K', output_format: 'png' } },
    })
    const result = normalizeTaskImageMetadata(source)
    expect(result.actualParams).toEqual({ quality: 'high' })
    expect(result.actualParamsByImage).toEqual({ b: { output_format: 'png' } })
    expect(result.params).toBe(source.params)
    expect(source.actualParams?.size).toBe('2K')
    expect(normalizeTaskImageMetadata(result)).toBe(result)
    expect(normalizeActualParams({ size: '2K' })).toBeUndefined()
  })

  it('清理不属于剩余输出的逐图参数和提示词，保留同图的其他槽位', () => {
    const source = task({
      outputImages: ['a', 'a'],
      actualParamsByImage: { a: { quality: 'high' }, deleted: { quality: 'low' } },
      revisedPromptByImage: { a: 'A', deleted: 'Deleted' },
    })
    const result = normalizeTaskImageMetadata(source)
    expect(result.actualParamsByImage).toEqual({ a: { quality: 'high' } })
    expect(result.revisedPromptByImage).toEqual({ a: 'A' })
    expect(normalizeTaskImageMetadata(result)).toBe(result)
    expect(source.revisedPromptByImage?.deleted).toBe('Deleted')
  })

  it('maps only non-empty actual params to matching output ids', () => {
    const paramsList: Array<Partial<TaskParams> | undefined> = [undefined, {}, { size: '1024x1024', quality: 'high' }, { output_format: 'webp' }]

    expect(firstActualParams(paramsList)).toEqual({ quality: 'high' })
    expect(mapActualParamsByImage(['image-a', 'image-b', 'image-c'], paramsList)).toEqual({
      'image-c': { quality: 'high' },
    })
  })

  it('derives Agent single-image params with a fixed output count', () => {
    expect(deriveAgentImageActualParams({ output_format: 'webp' })).toEqual({
      output_format: 'webp',
      n: 1,
    })
    expect(deriveAgentImageActualParams({ size: '1024x1024' })).toEqual({
      n: 1,
    })
  })

  it('keeps fal and async custom params per image while deriving gallery totals for other providers', () => {
    const paramsList: Array<Partial<TaskParams>> = [{ output_format: 'png', size: '1254x1254' }]

    expect(deriveGalleryActualParams('fal', false, { n: 8 }, paramsList, 1)).toEqual({ output_format: 'png' })
    expect(deriveGalleryActualParams('custom-provider', true, { n: 8 }, paramsList, 1)).toEqual({ output_format: 'png' })
    expect(deriveGalleryActualParams('openai', false, { output_format: 'png' }, paramsList, 2)).toEqual({
      output_format: 'png',
      n: 2,
    })
  })

  it('maps only non-blank revised prompts without trimming stored values', () => {
    expect(mapRevisedPromptsByImage(['image-a', 'image-b', 'image-c'], [' revised ', ' ', undefined])).toEqual({
      'image-a': ' revised ',
    })
    expect(mapRevisedPromptsByImage(['image-a'], [])).toBeUndefined()
  })
})
